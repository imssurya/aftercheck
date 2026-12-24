import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { dueFollowups } from "../../core/actions.js";
import { loadProjects } from "../../core/projects.js";
import { hookOutput, parseInput, privateHome, stopGuard } from "../../guard/stop-guard.js";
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

const TEMP = /^(?:\/private)?\/(?:tmp|var\/folders)\//;

/** What to say at the start of a session, for the person and (when something is due here) the agent. */
async function dueMessage(context: CommandContext, cwd: string): Promise<{ banner: string; context?: string } | undefined> {
  const { followups, problems } = await context.load();
  const due = dueFollowups(followups, context.today).map((item) => summarize(item, context.today));
  const elsewhere = await dueElsewhere(context);
  if (due.length > 0) {
    return sessionStartMessage({ due, today: context.today, cli: context.cli, invalidFiles: problems.length, isPrivate: context.store.isPrivate, elsewhere });
  }
  if (elsewhere.length === 0 || TEMP.test(cwd) || !(await isFirstToday(context))) return undefined;
  return { banner: `aftercheck: due in other projects: ${elsewhereText(elsewhere)}. See them with \`${context.cli} next\`.` };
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
        "aftercheck hook session-start [--format claude|text]",
        "aftercheck hook stop [--verbose]",
        "",
        "  session-start: for an agent's SessionStart hook. Prints nothing when nothing is due.",
        "    claude (default): JSON with systemMessage (shown to the person) and additionalContext (for the agent).",
        "    text: plain text, for agents whose hooks add stdout to the context.",
        "  stop: the follow-up guard, for Claude Code's Stop hook (reads the hook's JSON on stdin). When Claude's",
        "    last message defers a check (\"watch the error rate for a few days\") and no follow-up was recorded in",
        "    that turn, it asks Claude to record one. Only in repos with .aftercheck/, or everywhere once private",
        "    follow-ups are set up; AFTERCHECK_GUARD=off turns it off.",
        "    --verbose says why it did or didn't step in (on stderr).",
        "",
      ].join("\n"),
    );
    return 0;
  }
  const event = positionals[0] ?? "session-start";
  if (event === "stop") {
    try {
      const decision = stopGuard(parseInput(await io.readStdin()), io.env, { cwd: io.cwd, now: io.now });
      io.stdout(hookOutput(decision));
      if (values.verbose) io.stderr(`aftercheck guard: ${decision.block ? `asked Claude to record "${decision.sentence}"` : decision.why}\n`);
    } catch (error) {
      io.stderr(`aftercheck hook: ${error instanceof Error ? error.message : String(error)}\n`);
    }
    return 0;
  }
  if (event !== "session-start") throw new UsageError(`Unknown hook "${event}". Supported: session-start, stop`);
  const format = values.format ?? "claude";
  if (format !== "claude" && format !== "text") throw new UsageError("--format is claude or text");
  try {
    const cwd = io.env.CLAUDE_PROJECT_DIR ?? io.cwd;
    const context = await createContext(io, { dir: values.dir, cwd });
    const message = await dueMessage(context, cwd);
    if (!message) return 0;
    if (format === "text") {
      io.stdout(`${message.context ?? message.banner}\n`);
    } else {
      io.stdout(
        `${JSON.stringify({
          systemMessage: message.banner,
          ...(message.context === undefined ? {} : { hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: message.context } }),
        })}\n`,
      );
    }
  } catch (error) {
    // A broken follow-up folder must never break someone's session.
    io.stderr(`aftercheck hook: ${error instanceof Error ? error.message : String(error)}\n`);
  }
  return 0;
}
