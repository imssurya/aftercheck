import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { dueFollowups } from "../../core/actions.js";
import { loadProjects } from "../../core/projects.js";
import { endTurn, HOOK_FORMATS, hookOutput, isTemporary, parseInput, privateHome, turnRoot } from "../../guard/stop-guard.js";
import type { HookFormat } from "../../guard/stop-guard.js";
import { parseCommandArgs } from "../args.js";
import { createContext, UsageError } from "../context.js";
import type { CliIo, CommandContext } from "../context.js";
import { whenText } from "../../core/dates.js";
import { projectResults, resultText } from "../../core/results.js";
import type { PastResult } from "../../core/results.js";
import { loadYourTurn, shortTitle, sourceText } from "../../core/your-turn.js";
import type { YourTurnItem } from "../../core/your-turn.js";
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
  /** What earlier sessions left for the user in this project. */
  yourTurn?: readonly YourTurnItem[];
}

function elsewhereText(elsewhere: readonly DueElsewhere[]): string {
  return elsewhere.map(({ project, count }) => `${project} (${count})`).join(", ");
}

/** How many of the things left for the user the one-line reminder names. */
const NAMED = 3;

function dueLines({ due, today, isPrivate }: SessionStartInput): string[] {
  const lines = [`aftercheck: ${dueCount(due)} in this ${isPrivate ? "project" : "repo"} (today is ${today}):`];
  for (const item of due) {
    const checks = item.checks.length > 0 ? `checks: ${item.checks.join(", ")}` : "no checks (a reminder)";
    lines.push(`- ${item.id}: "${item.title}", ${whenText(item.due, today)}; ${checks}${item.owner ? `; owner ${item.owner}` : ""}`);
    lines.push(`  Expected: ${item.expect}`);
    if (item.if_pass) lines.push(`  If it passes: ${item.if_pass}`);
    if (item.if_fail) lines.push(`  If it fails: ${item.if_fail}`);
  }
  return lines;
}

function dueCount(due: readonly FollowupSummary[]): string {
  return `${due.length} follow-up${due.length === 1 ? " is" : "s are"} due`;
}

function dueAdvice({ isPrivate, cli }: SessionStartInput): string[] {
  return [
    "Tell the user about these early in the session, in a sentence or two.",
    `If they want, run the checks (\`${cli} run <id>\`, or the run_check MCP tool) and report the numbers and pass/fail.`,
    "For an agent check, measure what it asks for with your tools and save it with record_result (or `record`), with the evidence; never a guess.",
    `Close one only when the user agrees it is settled: \`${cli} done <id> --result pass|fail --note "what happened, and what we learned"\` (or close_followup)${isPrivate ? "" : ", then commit the file"}.`,
    `To push one back: \`${cli} snooze <id> 3d\`.`,
  ];
}

function turnLines(items: readonly YourTurnItem[], { today, cli }: SessionStartInput): string[] {
  if (items.length === 0) return [];
  return [
    "aftercheck: earlier sessions in this project left these for the user:",
    ...items.map((item) => `- ${item.id}: ${item.text} (${sourceText(item, today)})`),
    "Mention them in one sentence; don't start on them unless the user asks. What the user says here is enough: as soon as they answer one, " +
      `or you can see that it's done, take it off the list yourself: \`${cli} done <id>\` (or close_followup). Never ask them to do that. ` +
      "They're private: don't copy them into the repo.",
  ];
}

function turnBanner(items: readonly YourTurnItem[]): string {
  const named = items.slice(0, NAMED).map(({ text }) => `"${shortTitle(text)}"`).join("; ");
  const more = items.length > NAMED ? `; and ${items.length - NAMED} more` : "";
  return `${items.length} thing${items.length === 1 ? " is" : "s are"} waiting for you here: ${named}${more}`;
}

export function sessionStartMessage(input: SessionStartInput): SessionStartMessage {
  const { due, today, cli, invalidFiles, elsewhere, yourTurn = [] } = input;
  const lines = due.length > 0 ? dueLines(input) : [];
  if (due.length > 0 && elsewhere.length > 0) lines.push(`Also due in other projects: ${elsewhereText(elsewhere)}. \`${cli} next\` lists them; leave them unless the user asks.`);
  if (due.length > 0 && invalidFiles > 0) lines.push(`(${invalidFiles} follow-up file(s) are invalid; \`${cli} validate\` shows why.)`);
  if (due.length > 0) lines.push("", ...dueAdvice(input));
  if (due.length > 0 && yourTurn.length > 0) lines.push("");
  lines.push(...turnLines(yourTurn, input));
  const banner = [
    due.length > 0 ? `${dueCount(due)}: ${due.map((item) => `"${item.title}" (${whenText(item.due, today)})`).join("; ")}` : undefined,
    yourTurn.length > 0 ? turnBanner(yourTurn) : undefined,
    due.length > 0 && elsewhere.length > 0 ? `Also due: ${elsewhereText(elsewhere)}` : undefined,
  ];
  return { banner: `aftercheck: ${banner.filter(Boolean).join(". ")}`, context: lines.join("\n") };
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

/** Which day unpushed work was last brought up in each project, by the project's folder. */
const MENTIONED_FILE = "last-your-turn.json";
const mentionedSchema = z.record(z.string(), z.string());

async function readMentioned(file: string): Promise<Record<string, string>> {
  try {
    return mentionedSchema.parse(JSON.parse(await readFile(file, "utf8")));
  } catch {
    return {};
  }
}

/**
 * What the last chats left for the user here. Not what this one left itself, when it's opened again. Work that nobody
 * pushed stays true for days, so that comes up once a day.
 */
async function yourTurnHere(context: CommandContext, { cwd, session }: SessionPlace): Promise<YourTurnItem[]> {
  const { env, now } = context.io;
  const home = privateHome(env);
  const root = turnRoot(cwd, env);
  if (!home || !root) return [];
  const file = path.join(home, MENTIONED_FILE);
  const mentioned = await readMentioned(file);
  const isNew = ({ kind, from, isEarlier }: YourTurnItem): boolean =>
    kind === "git" ? mentioned[root] !== context.today : !isEarlier && (session === undefined || from?.session !== session);
  const items = (await loadYourTurn({ env, now, root })).filter(isNew);
  if (items.some(({ kind }) => kind === "git")) await writeFile(file, `${JSON.stringify({ ...mentioned, [root]: context.today }, null, 2)}\n`);
  return items;
}

/** Where a session starts, and its id when the agent says so. */
interface SessionPlace {
  cwd: string;
  session?: string;
}

interface StartMessage {
  /** One line for the person. */
  banner?: string;
  /** For the agent. */
  context?: string;
  /** The agent's part doesn't cover what the banner says. */
  isApart?: boolean;
}

/** How many of the project's newest results a new session starts with. */
const RESULTS = 3;

/** What earlier changes here led to: for the agent, so it doesn't propose again what already failed. */
export function resultsText(results: readonly PastResult[], cli: string): string {
  if (results.length === 0) return "";
  const isPrivate = results.some((item) => item.isPrivate);
  return [
    "aftercheck: how earlier changes in this project turned out. For you, when you plan something similar; it's no news to the user.",
    ...results.map((item) => `- ${resultText(item)}`),
    `More: the past_results tool, or \`${cli} results <words>\`.${isPrivate ? " They're private: don't copy them into the repo." : ""}`,
  ].join("\n");
}

/** What to say at the start of a session, for the person and the agent. */
async function startMessage(context: CommandContext, place: SessionPlace): Promise<StartMessage | undefined> {
  const [message, results] = await Promise.all([dueMessage(context, place), projectResults(context.store, context.io.env)]);
  const learned = resultsText(results.slice(0, RESULTS), context.cli);
  if (!learned) return message;
  if (!message) return { context: learned };
  return { banner: message.banner, context: [message.context, learned].filter(Boolean).join("\n\n"), isApart: message.context === undefined };
}

/** What's due or waiting, for the person and (when it's in this project) the agent. */
async function dueMessage(context: CommandContext, place: SessionPlace): Promise<StartMessage | undefined> {
  const { followups, problems } = await context.load();
  const due = dueFollowups(followups, context.today).map((item) => summarize(item, context.today));
  const elsewhere = await dueElsewhere(context);
  const yourTurn = await yourTurnHere(context, place);
  if (due.length > 0 || yourTurn.length > 0) {
    return sessionStartMessage({ due, today: context.today, cli: context.cli, invalidFiles: problems.length, isPrivate: context.store.isPrivate, elsewhere, yourTurn });
  }
  if (elsewhere.length === 0 || isTemporary(place.cwd) || !(await isFirstToday(context))) return undefined;
  return { banner: `aftercheck: due in other projects: ${elsewhereText(elsewhere)}. See them with \`${context.cli} next\`.` };
}

/** The start hook's stdout, in the shape the agent reads. */
function startOutput({ banner, context, isApart }: StartMessage, format: HookFormat | "text"): string {
  const isUncovered = banner !== undefined && (context === undefined || isApart);
  if (format === "text") return `${[isUncovered ? banner : undefined, context].filter(Boolean).join("\n\n")}\n`;
  if (format === "antigravity") {
    // It has no message for the person here, so the agent passes it on.
    const text = [isUncovered ? `Tell the user, in one line: ${banner}` : undefined, context].filter(Boolean).join("\n\n");
    return `${JSON.stringify({ injectSteps: [{ systemMessage: { systemMessage: text } }] })}\n`;
  }
  return `${JSON.stringify({
    ...(banner === undefined ? {} : { systemMessage: banner }),
    ...(context === undefined ? {} : { hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: context } }),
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
        "  session-start: for an agent's SessionStart hook. Says what's due, and what the last chat left for the user in",
        "    this project. The agent also gets the project's 3 newest results. Prints nothing when there's nothing",
        "    to say.",
        "    claude (default), codex, gemini: JSON with a line for the person and the details for the agent.",
        "    antigravity: JSON with the details for the agent. All but claude and text read the hook's JSON on stdin.",
        "    text: plain text, for agents whose hooks add stdout to the context.",
        "  stop: the follow-up guard, for the hook at the end of a turn (reads the hook's JSON on stdin). When the",
        "    agent's last message defers a check (\"watch the error rate for a few days\") and no follow-up was",
        "    recorded in that turn, it asks the agent to record one. Only in repos with .aftercheck/, or everywhere",
        "    once private follow-ups are set up; AFTERCHECK_GUARD=off turns it off. It also keeps what the message leaves for",
        "    the user (\"Waiting on you: …\") for `aftercheck next`, in ~/.aftercheck; AFTERCHECK_YOUR_TURN=off turns that off.",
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
      const decision = endTurn(parseInput(await io.readStdin()), io.env, { cwd: io.cwd, now: io.now, format });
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
    // Someone who tries the command in a terminal has no input to give.
    const input = format === "text" || io.ask ? {} : parseInput(await io.readStdin());
    const cwd = (format === "claude" || format === "text" ? io.env.CLAUDE_PROJECT_DIR : input.cwd) ?? io.cwd;
    const context = await createContext(io, { dir: values.dir, cwd });
    const message = await startMessage(context, { cwd, session: input.session });
    if (!message) return 0;
    io.stdout(startOutput(message, format));
  } catch (error) {
    // A broken follow-up folder must never break someone's session.
    io.stderr(`aftercheck hook: ${error instanceof Error ? error.message : String(error)}\n`);
  }
  return 0;
}
