import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { dueFollowups } from "../../core/actions.js";
import { loadProjects } from "../../core/projects.js";
import { HOOK_FORMATS, hookOutput, parseInput, privateHome, stopGuard } from "../../guard/stop-guard.js";
import type { HookFormat } from "../../guard/stop-guard.js";
import { parseCommandArgs } from "../args.js";
import { createContext, UsageError } from "../context.js";
import type { CliIo, CommandContext } from "../context.js";
import { whenText } from "../../core/dates.js";
import { summarize } from "./list.js";
import type { FollowupSummary } from "./list.js";

export interface SessionStartMessage {
  /** One line for the person. */
  banner: string;
  /** Fuller text for the agent's context. */
  context: string;
}

/** How many follow-ups are due in another project. */
export interface DueElsewhere {
  project: string;
  count: number;
}

export interface SessionStartInput {
  due: readonly FollowupSummary[];
  today: string;
  cli: string;
  invalidFiles: number;
  isPrivate: boolean;
  elsewhere: readonly DueElsewhere[];
}

function elsewhereText(elsewhere: readonly DueElsewhere[]): string {
  return elsewhere.map(({ project, count }) => `${project} (${count})`).join(", ");
}

export function sessionStartMessage({ due, today, cli, invalidFiles, isPrivate, elsewhere }: SessionStartInput): SessionStartMessage {
  const count = `${due.length} follow-up${due.length === 1 ? " is" : "s are"} due`;
  const titles = due.map((item) => `"${item.title}" (${whenText(item.due, today)})`).join("; ");
  const lines = [`aftercheck: ${count} in this ${isPrivate ? "project" : "repo"} (today is ${today}):`];
  for (const item of due) {
    const checks = item.checks.length > 0 ? `checks: ${item.checks.join(", ")}` : "no checks (a reminder)";
    lines.push(`- ${item.id}: "${item.title}", ${whenText(item.due, today)}; ${checks}${item.owner ? `; owner ${item.owner}` : ""}`);
    lines.push(`  Expected: ${item.expect}`);
    if (item.if_pass) lines.push(`  If it passes: ${item.if_pass}`);
    if (item.if_fail) lines.push(`  If it fails: ${item.if_fail}`);
  }
  if (elsewhere.length > 0) lines.push(`Also due in other projects: ${elsewhereText(elsewhere)}. \`${cli} next\` lists them; leave them unless the user asks.`);
  if (invalidFiles > 0) lines.push(`(${invalidFiles} follow-up file(s) are invalid; \`${cli} validate\` shows why.)`);
  lines.push(
    "",
    "Tell the user about these early in the session, in a sentence or two.",
    `If they want, run the checks (\`${cli} run <id>\`, or the run_check MCP tool) and report the numbers and pass/fail.`,
    "For an agent check, measure what it asks for with your tools and save it with record_result (or `record`), with the evidence; never a guess.",
    `Close one only when the user agrees it is settled: \`${cli} done <id> --note "what happened"\` (or close_followup)${isPrivate ? "" : ", then commit the file"}.`,
    `To push one back: \`${cli} snooze <id> 3d\`.`,
  );
  const others = elsewhere.length > 0 ? `. Also due: ${elsewhereText(elsewhere)}` : "";
  return { banner: `aftercheck: ${count}: ${titles}${others}`, context: lines.join("\n") };
}

async function dueElsewhere(context: CommandContext): Promise<DueElsewhere[]> {
  const projects = await loadProjects(context.io.env);
  return projects
    .filter((project) => project.store.dir !== context.store.dir)
    .map((project) => ({ project: project.name, count: dueFollowups(project.followups, context.today).length }))
    .filter(({ count }) => count > 0);
}

/** True the first time each day, so what's due in other projects doesn't come up in every session. */
async function isFirstToday(context: CommandContext): Promise<boolean> {
  const home = privateHome(context.io.env);
  if (!home) return false;
  const file = path.join(home, "last-reminder");
  const last = await readFile(file, "utf8").catch(() => "");
  if (last.trim() === context.today) return false;
  await writeFile(file, `${context.today}\n`);
  return true;
}

interface DueMessage {
  banner: string;
  context?: string;
}

const TEMP = /^(?:\/private)?\/(?:tmp|var\/folders)\//;

/** What to say at the start of a session, for the person and (when something is due here) the agent. */
async function dueMessage(context: CommandContext, cwd: string): Promise<DueMessage | undefined> {
  const { followups, problems } = await context.load();
  const due = dueFollowups(followups, context.today).map((item) => summarize(item, context.today));
  const elsewhere = await dueElsewhere(context);
  if (due.length > 0) {
    return sessionStartMessage({ due, today: context.today, cli: context.cli, invalidFiles: problems.length, isPrivate: context.store.isPrivate, elsewhere });
  }
  if (elsewhere.length === 0 || TEMP.test(cwd) || !(await isFirstToday(context))) return undefined;
  return { banner: `aftercheck: due in other projects: ${elsewhereText(elsewhere)}. See them with \`${context.cli} next\`.` };
}

/** The start hook's stdout, in the shape the agent reads. */
function startOutput(message: DueMessage, format: HookFormat | "text"): string {
  if (format === "text") return `${message.context ?? message.banner}\n`;
  if (format === "antigravity") {
    // It has no message for the person here, so the agent passes it on.
    const text = message.context ?? `Tell the user, in one line: ${message.banner}`;
    return `${JSON.stringify({ injectSteps: [{ systemMessage: { systemMessage: text } }] })}\n`;
  }
  return `${JSON.stringify({
    systemMessage: message.banner,
    ...(message.context === undefined ? {} : { hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: message.context } }),
  })}\n`;
}

function parseFormat(given: string | undefined, event: string): HookFormat | "text" {
  if (given === undefined) return "claude";
  if (given === "text" && event === "session-start") return "text";
  const format = HOOK_FORMATS.find((known) => known === given);
  if (!format) throw new UsageError(`--format is ${HOOK_FORMATS.join(", ")}${event === "session-start" ? " or text" : ""}`);
  return format;
}

/**
 * `aftercheck hook session-start`: prints due follow-ups for an agent's
 * session start. Silent when nothing is due, and it never fails the session.
 */
export async function hookCommand(args: string[], io: CliIo): Promise<number> {
  const { values, positionals } = parseCommandArgs(args, { format: { type: "string" }, verbose: { type: "boolean" } });
  if (values.help) {
    io.stdout(
      [
        "aftercheck hook session-start [--format claude|codex|gemini|antigravity|text]",
        "aftercheck hook stop [--format claude|codex|gemini|antigravity] [--verbose]",
        "",
        "  session-start: for an agent's SessionStart hook. Prints nothing when nothing is due.",
        "    claude (default), codex, gemini: JSON with a line for the person and the details for the agent.",
        "    antigravity: JSON with the details for the agent. All but claude and text read the hook's JSON on stdin.",
        "    text: plain text, for agents whose hooks add stdout to the context.",
        "  stop: the follow-up guard, for the hook at the end of a turn (reads the hook's JSON on stdin). When the",
        "    agent's last message defers a check (\"watch the error rate for a few days\") and no follow-up was",
        "    recorded in that turn, it asks the agent to record one. Only in repos with .aftercheck/, or everywhere",
        "    once private follow-ups are set up; AFTERCHECK_GUARD=off turns it off.",
        "    --verbose says why it did or didn't step in (on stderr).",
        "",
      ].join("\n"),
    );
    return 0;
  }
  const event = positionals[0] ?? "session-start";
  if (event !== "session-start" && event !== "stop") throw new UsageError(`Unknown hook "${event}". Supported: session-start, stop`);
  const format = parseFormat(values.format, event);
  if (event === "stop" && format !== "text") {
    try {
      const decision = stopGuard(parseInput(await io.readStdin()), io.env, { cwd: io.cwd, now: io.now, format });
      io.stdout(hookOutput(decision, format));
      const asked = format === "claude" ? "asked Claude" : "asked the agent";
      if (values.verbose) io.stderr(`aftercheck guard: ${decision.block ? `${asked} to record "${decision.sentence}"` : decision.why}\n`);
    } catch (error) {
      io.stderr(`aftercheck hook: ${error instanceof Error ? error.message : String(error)}\n`);
    }
    return 0;
  }
  try {
    // The others may run their hooks in another folder, and say in the input which one the session is in.
    const project = format === "claude" || format === "text" ? io.env.CLAUDE_PROJECT_DIR : parseInput(await io.readStdin()).cwd;
    const cwd = project ?? io.cwd;
    const context = await createContext(io, { dir: values.dir, cwd });
    const message = await dueMessage(context, cwd);
    if (!message) return 0;
    io.stdout(startOutput(message, format));
  } catch (error) {
    // A broken follow-up folder must never break someone's session.
    io.stderr(`aftercheck hook: ${error instanceof Error ? error.message : String(error)}\n`);
  }
  return 0;
}
