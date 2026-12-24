import { readFile, realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import { createPrivateStore } from "../../core/projects.js";
import { collectFromSessions } from "../../core/your-turn.js";
import { inThisVersion, packageVersion } from "../../core/version.js";
import { homeOf, placeOf, privateHome, privateProjects } from "../../guard/stop-guard.js";
import { AGENTS, detectAgents, getAgent } from "../../setup/agents.js";
import type { AgentId, AgentSetup } from "../../setup/agents.js";
import { agentsHere, connectionOf, releaseOf } from "../../setup/connect.js";
import { applySetup, applyUserSetup, planSetup, planUserSetup } from "../../setup/setup.js";
import type { CommonOptions, PlannedChange } from "../../setup/setup.js";
import { parseCommandArgs } from "../args.js";
import { createContext, relativePath, UsageError } from "../context.js";
import type { CliIo, CommandContext } from "../context.js";

const DEFAULT_CLI = releaseOf(packageVersion()).cli;

const FOLDER_README = `# Follow-ups

Each file here is a follow-up on a shipped change: what should happen, when to check, and how
(a PostHog funnel, Sentry issues, a checklist…). They are written by people and agents with
[aftercheck](https://github.com/imssurya/aftercheck) and committed with the change.

- What's due: \`npx aftercheck due\`
- Run the checks: \`npx aftercheck run <id>\`
- Close one: \`npx aftercheck done <id> --note "what happened"\`
`;

const USAGE = `aftercheck init [--dry-run] [--agents claude,cursor,…] [options]
aftercheck init --private [--agents codex,gemini,antigravity]

  Sets up aftercheck in this repo for the AI agents it uses (detected from their files, else the ones on this computer):
  agent instructions, the MCP server, hooks (due follow-ups at session start, the follow-up
  guard at the end of a turn; for Claude Code, Codex, Gemini CLI and Antigravity) and the daily
  GitHub workflow. Safe to re-run.

  --private          keep follow-ups in ~/.aftercheck instead: for every folder on this machine
                     without its own .aftercheck/, git or not. Changes nothing in the repo.
                     With --agents, also adds the hooks and the MCP server to those agents' own
                     settings (~/.codex, ~/.gemini), so they work in every folder.
  --dry-run          show what would change, write nothing
  --agents LIST      set up these agents instead: ${AGENTS.map((agent) => agent.id).join(", ")}
  --no-hooks         skip the hooks (e.g. when you use the aftercheck plugin for Claude Code)
  --local            Claude Code hooks in .claude/settings.local.json (just for you)
  --no-mcp           skip MCP server configs
  --workflow         add the GitHub workflow even without .github/workflows/
  --no-workflow      never add the GitHub workflow
  --snippet FILE     also add the agent instructions to FILE
  --cli COMMAND      how hooks and MCP start aftercheck (default: ${DEFAULT_CLI})`;

/** Files shipped in the package (snippets/, examples/), read from the package root. */
export async function packageFile(relative: string): Promise<string> {
  return inThisVersion(await readFile(new URL(`../../../${relative}`, import.meta.url), "utf8"));
}

/** The plugin's guard script, with a header that says how to update it. */
export async function guardScript(): Promise<string> {
  const body = (await packageFile("claude-plugin/scripts/stop-guard.mjs")).replace(/^\/\/ Generated from .*\n/, "");
  const header = "// The aftercheck follow-up guard (runs at the end of an agent's turn), written by `aftercheck init`.\n// Re-run `npx aftercheck@latest init` to update it. Turn it off with AFTERCHECK_GUARD=off.\n";
  return `${inThisVersion(header)}${body}`;
}

function parseAgents(list: string | undefined): AgentId[] | undefined {
  if (list === undefined) return undefined;
  const ids = list
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);
  const agents = ids.map((id) => {
    const agent = getAgent(id);
    if (!agent) throw new UsageError(`Unknown agent "${id}". Choose from: ${AGENTS.map((known) => known.id).join(", ")}`);
    return agent.id;
  });
  return agents;
}

const ACTION_STYLE = { create: "green", update: "cyan", unchanged: "dim", skip: "dim", delete: "red" } as const;

export function printChanges(context: CommandContext, changes: readonly PlannedChange[]): void {
  const width = Math.max(34, ...changes.map((item) => item.file.length));
  for (const item of changes) {
    const action = context.style(item.action.padEnd(9), ACTION_STYLE[item.action]);
    context.out(`  ${action} ${item.file.padEnd(width)} ${context.style(item.what, "dim")}`);
  }
}

const PRIVATE_README = `# Private follow-ups

Written by [aftercheck](https://github.com/imssurya/aftercheck): one folder per project, only on this machine.
A repo with its own \`.aftercheck/\` keeps its follow-ups there instead.

- What's due here: \`npx aftercheck due\`
- Move a project's follow-ups in or out: \`npx aftercheck move --private\` or \`--repo\`
`;

/** Turns the private store on, and fills it with what the last chats left for the user. */
export async function turnOnPrivate(env: CliIo["env"], now: Date): Promise<{ home: string; created: boolean; waiting: number }> {
  const store = await createPrivateStore(env);
  await writeFile(path.join(store.home, "README.md"), inThisVersion(PRIVATE_README), { flag: "wx" }).catch(() => undefined); // Keep an edited one.
  return { ...store, waiting: await collectFromSessions(env, now) };
}

function planJson({ agents, detected, changes, notes }: { agents: readonly AgentSetup[]; detected: boolean; changes: readonly PlannedChange[]; notes: readonly string[] }): Record<string, unknown> {
  return { agents: agents.map(({ id }) => id), detected, changes: changes.map(({ file, what, action }) => ({ file, what, action })), notes };
}

/** In the home folder, a repo's settings are the person's own: they'd run in every project, without the files they need. */
async function isHome(root: string, env: CliIo["env"]): Promise<boolean> {
  const home = homeOf(env);
  if (!home) return false;
  const [a, b] = await Promise.all([root, home].map((folder) => realpath(folder).catch(() => path.resolve(folder))));
  return a === b;
}

async function initPrivate(context: CommandContext, agents: readonly AgentId[], options: CommonOptions, dryRun: boolean): Promise<number> {
  const { env } = context.io;
  // Claude Code gets its hooks from the plugin.
  const others = AGENTS.filter((agent) => agent.id !== "claude" && agents.includes(agent.id));
  const missing = others.find((agent) => !agent.user);
  if (missing) throw new UsageError(`${missing.name} can't be set up for every folder yet. In a repo: ${context.cli} init --agents ${missing.id}`);
  const plan = await planUserSetup(others, options, env);
  let created = privateProjects(env) === undefined;
  let home = privateHome(env) ?? "";
  let waiting = 0;
  if (!dryRun) {
    ({ home, created, waiting } = await turnOnPrivate(env, context.io.now));
    plan.problems.push(...(await applyUserSetup(plan)));
  }
  if (context.json) {
    const problems = plan.problems.map(({ agent, message }) => ({ agent: agent.id, message }));
    context.printJson({ home, created, yourTurn: waiting, ...(others.length > 0 ? { dryRun, ...planJson({ ...plan, agents: others, detected: false }), problems } : {}) });
    return plan.problems.length > 0 ? 1 : 0;
  }
  const where = relativePath(context, home);
  const done = dryRun ? "Would create" : "Created";
  context.out(created ? `${context.style(done, "green")} ${where}. Follow-ups ${dryRun ? "would then" : "now"} work in every folder on this machine.` : `${where} is already set up.`);
  if (waiting > 0) context.out(`Your agents left ${waiting} thing${waiting === 1 ? "" : "s"} for you in the last 14 days: ${context.cli} next`);
  if (others.length > 0) {
    context.out(`\n${context.style("In every folder", "bold")}: ${others.map((agent) => agent.name).join(", ")}${dryRun ? context.style("  [dry run: nothing written]", "yellow") : ""}`);
    printChanges(context, plan.changes.map((item) => ({ ...item, file: relativePath(context, item.file) })));
    context.out("");
    for (const note of plan.notes) context.out(`- ${note}`);
    for (const { agent, message } of plan.problems) context.out(context.style(`- ${agent.name} isn't set up: ${message}`, "yellow"));
    if (dryRun) context.out("\nRun it again without --dry-run to write these files.");
    if (plan.problems.length > 0) return 1;
    if (!agents.includes("claude")) return 0;
  }
  if (context.store.exists && !context.store.isPrivate) {
    context.out(`This project keeps its own in ${relativePath(context, context.store.dir)}. To make them private: ${context.cli} move --private`);
  }
  const unconnected = agentsHere(env).filter((agent) => connectionOf(agent, env) !== "connected");
  if (unconnected.length > 0) context.out(`\nTo have ${unconnected.map((agent) => agent.name).join(" and ")} record them and bring them back in every project: ${context.cli} --yes`);
  return 0;
}

export async function initCommand(args: string[], io: CliIo): Promise<number> {
  const { values } = parseCommandArgs(args, {
    private: { type: "boolean" },
    "dry-run": { type: "boolean" },
    agents: { type: "string" },
    "no-hooks": { type: "boolean" },
    "no-mcp": { type: "boolean" },
    workflow: { type: "boolean" },
    "no-workflow": { type: "boolean" },
    local: { type: "boolean" },
    snippet: { type: "string", multiple: true },
    cli: { type: "string" },
    "hook-command": { type: "string" },
    hook: { type: "boolean" },
  });
  if (values.help) {
    io.stdout(`${USAGE}\n`);
    return 0;
  }
  if (values.workflow && values["no-workflow"]) throw new UsageError("Use --workflow or --no-workflow, not both.");
  const context = await createContext(io, values);
  const dryRun = values["dry-run"] ?? false;
  const agents = parseAgents(values.agents);
  const common: CommonOptions = {
    hooks: !values["no-hooks"],
    mcp: !values["no-mcp"],
    cli: values.cli ?? DEFAULT_CLI,
    guardScript: await guardScript(),
  };
  if (values.private) return initPrivate(context, agents ?? [], common, dryRun);
  const root = context.store.isPrivate ? placeOf(io.cwd).root : context.store.root;
  if (await isHome(root, io.env)) {
    throw new UsageError(`This is your home folder, so a repo's hooks would run in every project. For all your projects, run: ${context.cli}\nFor one repo, run this in its folder.`);
  }
  // A new repo has no agent files yet, so it gets the agents this person uses.
  const fromHere = agents === undefined && detectAgents(root).length === 0 ? agentsHere(io.env).map(({ id }) => id) : [];
  const plan = await planSetup(root, {
    ...common,
    agents: fromHere.length > 0 ? fromHere : agents,
    workflow: values.workflow ? "always" : values["no-workflow"] ? "never" : "auto",
    local: values.local ?? false,
    sessionStartCommand: values["hook-command"],
    extraInstructionFiles: (values.snippet ?? []).map((file) => path.relative(root, path.resolve(io.cwd, file))),
    snippet: await packageFile("snippets/agents.md"),
    workflowTemplate: await packageFile("examples/github-workflow.yml"),
    folderReadme: inThisVersion(FOLDER_README),
  });
  if (!dryRun) await applySetup(root, plan);

  if (context.json) {
    context.printJson({ dryRun, root, ...planJson(plan) });
    return 0;
  }
  const names = plan.agents.map((agent) => agent.name).join(", ") || "no agent settings found";
  const how = plan.detected ? "detected" : agents === undefined ? "found on this computer" : "chosen";
  context.out(`${context.style("aftercheck init", "bold")}: ${names}${plan.agents.length > 0 ? ` (${how})` : ""}${dryRun ? context.style("  [dry run: nothing written]", "yellow") : ""}`);
  printChanges(context, plan.changes);
  if (plan.notes.length > 0) {
    context.out("");
    for (const note of plan.notes) context.out(`- ${note}`);
  }
  context.out("");
  context.out(
    dryRun
      ? "Run it again without --dry-run to write these files."
      : `Commit these files. Then record a follow-up: ${context.cli} add --help (or ask your agent to).`,
  );
  return 0;
}
