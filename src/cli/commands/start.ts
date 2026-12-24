/** `npx aftercheck`: the list, and the first time an offer to keep it up to date. */
import { addDays } from "../../core/dates.js";
import { packageVersion } from "../../core/version.js";
import { recordPrivately } from "../../core/your-turn.js";
import { claudeProgram } from "../../board/ask.js";
import { privateHome, privateProjects } from "../../guard/stop-guard.js";
import { daysAgo, scan } from "../../scan/scan.js";
import type { LeftItem } from "../../scan/scan.js";
import { AGENTS } from "../../setup/agents.js";
import type { AgentSetup } from "../../setup/agents.js";
import { agentsHere, connectionOf, pluginCommands, releaseOf } from "../../setup/connect.js";
import { applyUserSetup, planUserSetup } from "../../setup/setup.js";
import type { UserPlan } from "../../setup/setup.js";
import { parseCommandArgs } from "../args.js";
import { createContext, hookCommandLine, relativePath, UsageError } from "../context.js";
import type { CliIo, CommandContext } from "../context.js";
import { printWaiting, readText } from "../waiting.js";
import { guardScript, printChanges, turnOnPrivate } from "./init.js";
import { nextCommand } from "./next.js";
import { withoutAnswered } from "./pick.js";

const DAYS = 14;
/** When a check without a day comes back. */
const CHECK_IN_DAYS = 3;

export const START_USAGE = `aftercheck [--all] [--yes] [--json]

  Everything your agents left for you, across every project: things to test or answer, checks they put off, and work
  that was never pushed. The first time it reads your chats from the last ${DAYS} days, and offers to keep the list up to
  date by itself. Nothing leaves this computer.

  --all    also what's probably settled, because you've had a newer chat in that project since
  --yes    set it up without asking: your own list in ~/.aftercheck, and aftercheck in Claude Code, Codex and Antigravity`;

function namesOf(agents: readonly AgentSetup[]): string {
  const names = agents.map(({ name }) => name);
  return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

interface StartPlan {
  /** The agents aftercheck gets added to. */
  agents: AgentSetup[];
  /** Their settings files. Claude Code installs its plugin itself. */
  files: UserPlan;
  /** What Claude Code runs. */
  claude: string[][];
}

async function planStart(context: CommandContext, agents: AgentSetup[]): Promise<StartPlan> {
  const { marketplace } = releaseOf(packageVersion());
  const files = await planUserSetup(agents, { hooks: true, mcp: true, cli: hookCommandLine(context.io), guardScript: await guardScript() }, context.io.env);
  const claude = agents.find(({ id }) => id === "claude");
  return { agents, files, claude: claude ? pluginCommands(marketplace, connectionOf(claude, context.io.env)) : [] };
}

/** The agents that don't have this aftercheck yet, or have one from before it: also one we don't offer it to by ourselves. */
function unconnected(env: CliIo["env"]): AgentSetup[] {
  const here = agentsHere(env);
  return AGENTS.filter((agent) => {
    const connection = connectionOf(agent, env);
    return connection === "older" || (connection === "missing" && here.includes(agent));
  });
}

function printPlan(context: CommandContext, plan: StartPlan): void {
  const home = privateHome(context.io.env) ?? "";
  context.out("\nThis is what changes. All of it is on this computer, and none of it is in your repos.\n");
  printChanges(context, [
    { file: relativePath(context, home), what: "your list, one folder for each project", action: privateProjects(context.io.env) ? "unchanged" : "create" },
    ...plan.files.changes.map((item) => ({ ...item, file: relativePath(context, item.file) })),
  ]);
  for (const args of plan.claude) context.out(`  ${context.style("run      ", "cyan")} claude ${args.join(" ")}`);
  for (const { agent, message } of plan.files.problems) context.out(`  ${context.style("skip     ", "yellow")} ${agent.name}: ${message}`);
  context.out(`\nTo take it out again: ${context.cli} remove`);
}

/** Puts the plugin in Claude Code. Returns what went wrong, if something did. */
function addToClaude(context: CommandContext, commands: readonly string[][]): string | undefined {
  const program = claudeProgram(context.io.env);
  if (!program) return "The claude program wasn't found.";
  for (const args of commands) {
    const { ok, stdout, stderr } = context.io.run(program, args);
    if (!ok) return (stderr.trim() || stdout.trim() || "It gave no reason.").split("\n").slice(-3).join("\n");
  }
  return undefined;
}

/** The list the person just saw stays complete: the checks nobody recorded become checks with a date. */
async function recordChecks(items: readonly LeftItem[], context: CommandContext): Promise<number> {
  const checks = items.filter(({ kind }) => kind === "check");
  const { env, now } = context.io;
  for (const { root, text, due } of checks) {
    const day = due === undefined ? addDays(context.today, CHECK_IN_DAYS) : due < context.today ? context.today : due;
    await recordPrivately({ root, text, due: day }, { env, now });
  }
  return checks.length;
}

async function setUp(context: CommandContext, plan: StartPlan, waiting: readonly LeftItem[]): Promise<number> {
  const { env, now } = context.io;
  const { home } = await turnOnPrivate(env, now);
  // Before anything that can fail: the next run doesn't know of these any more.
  const recorded = await recordChecks(waiting, context);
  if (plan.claude.length > 0) context.out("\nAdding it to Claude Code…");
  const problem = plan.claude.length > 0 ? addToClaude(context, plan.claude) : undefined;
  const failed = [...plan.files.problems, ...(await applyUserSetup(plan.files))];
  const others = failed.map(({ agent, message }) => `${agent.name} isn't connected yet: ${message}`);
  const added = plan.agents.filter((agent) => !failed.some((item) => item.agent === agent) && (agent.id === "claude" ? problem === undefined : connectionOf(agent, env) === "connected"));
  context.out(`\n${context.style("Done.", "green")} ${added.length > 0 ? `aftercheck is now in ${namesOf(added)}.` : `Your list is in ${relativePath(context, home)}.`}`);
  if (recorded > 0) context.out(`- The check${recorded === 1 ? "" : "s"} above ${recorded === 1 ? "has its" : "have their"} day now, and you'll hear about ${recorded === 1 ? "it" : "them"} then.`);
  if (added.length > 0) context.out("- Your next chat tells you what's waiting in that project. Chats that are open now don't have it yet.");
  if (added.some(({ id }) => id === "codex")) context.out("- Codex asks you first: type /hooks there and approve the two from aftercheck.");
  context.out(`- Your list: ${context.cli}    In your browser: ${context.cli} board    Take it out again: ${context.cli} remove`);
  for (const text of others) context.out(`\n${context.style(text, "yellow")}`);
  if (others.length > 0) context.out(`When that's fixed: ${context.cli} --yes`);
  if (problem === undefined) return others.length > 0 ? 1 : 0;
  context.out(`\n${context.style("Claude Code isn't connected yet.", "yellow")} ${problem}\nType these lines in Claude Code instead:`);
  for (const args of plan.claude) context.out(`  /${args.join(" ")}`);
  return 1;
}

/** Asks until the answer is a clear yes or no. */
async function wantsIt(context: CommandContext, ask: (question: string) => Promise<string>, plan: StartPlan): Promise<boolean> {
  let question = "See what changes first (s), yes (y), no (n): ";
  for (;;) {
    const answer = (await ask(question)).trim().toLowerCase();
    if (answer.startsWith("y")) return true;
    if (answer.startsWith("n") || answer.startsWith("q")) return false;
    if (!answer.startsWith("s")) continue;
    printPlan(context, plan);
    question = "\nSet it up? Yes (y), no (n): ";
  }
}

async function offer(context: CommandContext, waiting: readonly LeftItem[], isYes: boolean): Promise<number> {
  const { env, ask, isTTY } = context.io;
  const found = agentsHere(env);
  const missing = unconnected(env);
  if (found.length === 0) {
    context.out("\naftercheck can keep this list up to date with Claude Code, Codex or Antigravity. None of them has run on this computer yet.");
    return 0;
  }
  if (isYes) return setUp(context, await planStart(context, missing), waiting);
  if (!ask || !isTTY) {
    context.out(`\nTo keep this list up to date by itself: ${context.cli} --yes`);
    return 0;
  }
  const what = missing.length > 0 ? `It adds aftercheck to ${namesOf(missing)}.` : `${namesOf(found)} already ${found.length === 1 ? "has" : "have"} aftercheck, so this only makes your list.`;
  context.out(`\n${context.style("Keep this list up to date by itself?", "bold")} ${what}`);
  // Planned again after the answer: the agent may have changed its settings while the question was open.
  if (await wantsIt(context, ask, await planStart(context, missing))) return setUp(context, await planStart(context, missing), waiting);
  context.out(`Nothing was changed. Run ${context.cli} again any time.`);
  return 0;
}

/** Once it's set up: today's list. */
async function showList(context: CommandContext, all: boolean): Promise<number> {
  const { io } = context;
  const code = await nextCommand([...(all ? ["--all"] : []), ...(context.json ? ["--json"] : [])], io);
  if (context.json) return code;
  const agents = unconnected(io.env);
  const older = agents.filter((agent) => connectionOf(agent, io.env) === "older");
  const missing = agents.filter((agent) => !older.includes(agent));
  if (missing.length > 0) context.out(context.style(`\nNot in ${namesOf(missing)} yet. To add it: ${context.cli} --yes`, "dim"));
  if (older.length > 0) context.out(context.style(`\n${namesOf(older)} ${older.length === 1 ? "has" : "have"} an older aftercheck. To update it: ${context.cli} --yes`, "dim"));
  return code;
}

export async function startCommand(args: string[], io: CliIo): Promise<number> {
  const { values } = parseCommandArgs(args, { all: { type: "boolean" }, yes: { type: "boolean", short: "y" } });
  if (values.help) {
    io.stdout(`${START_USAGE}\n`);
    return 0;
  }
  if (values.yes && values.json) throw new UsageError("Use --yes or --json, not both.");
  const context = await createContext(io, values);
  const all = values.all ?? false;
  if (privateProjects(io.env)) {
    if (!values.yes) return showList(context, all);
    const missing = unconnected(io.env);
    if (missing.length > 0) return setUp(context, await planStart(context, missing), []);
    context.out(`Already set up. Your list is in ${relativePath(context, privateHome(io.env) ?? "")}.`);
    return 0;
  }
  const result = await withoutAnswered(await scan({ env: io.env, since: daysAgo(io.now, DAYS), now: io.now }), io.env);
  if (context.json) {
    context.printJson({ days: DAYS, ...result });
    return 0;
  }
  if (result.sessions === 0) context.out(`No Claude Code, Codex or Gemini CLI chats from the last ${DAYS} days on this computer.`);
  else {
    context.out(`${readText(result, DAYS)} Nothing left this computer.\n`);
    printWaiting(context, result, { withProject: true, all, allCommand: `${context.cli} --all` });
  }
  return offer(context, result.waiting, values.yes ?? false);
}
