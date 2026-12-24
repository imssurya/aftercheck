import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { createPrivateStore } from "../../core/projects.js";
import { placeOf } from "../../guard/stop-guard.js";
import { AGENTS, getAgent } from "../../setup/agents.js";
import type { AgentId } from "../../setup/agents.js";
import { applySetup, planSetup } from "../../setup/setup.js";
import type { PlannedChange } from "../../setup/setup.js";
import { parseCommandArgs } from "../args.js";
import { createContext, relativePath, UsageError } from "../context.js";
import type { CliIo, CommandContext } from "../context.js";

const DEFAULT_CLI = "npx --yes aftercheck@0";

const FOLDER_README = `# Follow-ups

Each file here is a follow-up on a shipped change: what should happen, when to check, and how
(a PostHog funnel, Sentry issues, a checklist…). They are written by people and agents with
[aftercheck](https://github.com/imssurya/aftercheck) and committed with the change.

- What's due: \`npx aftercheck due\`
- Run the checks: \`npx aftercheck run <id>\`
- Close one: \`npx aftercheck done <id> --note "what happened"\`
`;

const USAGE = `aftercheck init [--dry-run] [--agents claude,cursor,…] [options]
aftercheck init --private

  Sets up aftercheck in this repo for the AI agents it uses (detected from their files):
  agent instructions, the MCP server, Claude Code's hooks (due follow-ups at session start,
  the follow-up guard at stop) and the daily GitHub workflow. Safe to re-run.

  --private          keep follow-ups in ~/.aftercheck instead: for every folder on this machine
                     without its own .aftercheck/, git or not. Changes nothing in the repo.
  --dry-run          show what would change, write nothing
  --agents LIST      set up these agents instead: ${AGENTS.map((agent) => agent.id).join(", ")}
  --no-hooks         skip Claude Code hooks (e.g. when you use the aftercheck plugin)
  --local            Claude Code hooks in .claude/settings.local.json (just for you)
  --no-mcp           skip MCP server configs
  --workflow         add the GitHub workflow even without .github/workflows/
  --no-workflow      never add the GitHub workflow
  --snippet FILE     also add the agent instructions to FILE
  --cli COMMAND      how hooks and MCP start aftercheck (default: ${DEFAULT_CLI})`;

/** Files shipped in the package (snippets/, examples/), read from the package root. */
export async function packageFile(relative: string): Promise<string> {
  return readFile(new URL(`../../../${relative}`, import.meta.url), "utf8");
}

/** The plugin's guard script, with a header that says how to update it. */
function guardScript(bundled: string): string {
  const body = bundled.replace(/^\/\/ Generated from .*\n/, "");
  return `// The aftercheck follow-up guard (Claude Code Stop hook), written by \`aftercheck init\`.\n// Re-run \`npx aftercheck@latest init\` to update it. Turn it off with AFTERCHECK_GUARD=off.\n${body}`;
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

const ACTION_STYLE = { create: "green", update: "cyan", unchanged: "dim", skip: "dim" } as const;

function printChange(context: CommandContext, item: PlannedChange): void {
  const action = context.style(item.action.padEnd(9), ACTION_STYLE[item.action]);
  context.out(`  ${action} ${item.file.padEnd(34)} ${context.style(item.what, "dim")}`);
}

const PRIVATE_README = `# Private follow-ups

Written by [aftercheck](https://github.com/imssurya/aftercheck): one folder per project, only on this machine.
A repo with its own \`.aftercheck/\` keeps its follow-ups there instead.

- What's due here: \`npx aftercheck due\`
- Move a project's follow-ups in or out: \`npx aftercheck move --private\` or \`--repo\`
`;

async function initPrivate(context: CommandContext): Promise<number> {
  const { home, created } = await createPrivateStore(context.io.env);
  await writeFile(path.join(home, "README.md"), PRIVATE_README, { flag: "wx" }).catch(() => undefined); // Keep an edited one.
  if (context.json) {
    context.printJson({ home, created });
    return 0;
  }
  const where = relativePath(context, home);
  context.out(created ? `${context.style("Created", "green")} ${where}. Follow-ups now work in every folder on this machine.` : `${where} is already set up.`);
  if (context.store.exists && !context.store.isPrivate) {
    context.out(`This project keeps its own in ${relativePath(context, context.store.dir)}. To make them private: ${context.cli} move --private`);
  }
  context.out("\nTo have Claude Code record them and bring them back in every project, install the plugin once:");
  context.out("  /plugin marketplace add imssurya/aftercheck\n  /plugin install aftercheck@aftercheck");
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
  if (values.private) return initPrivate(context);
  const root = context.store.isPrivate ? placeOf(io.cwd).root : context.store.root;
  const plan = await planSetup(root, {
    agents: parseAgents(values.agents),
    hooks: !values["no-hooks"],
    mcp: !values["no-mcp"],
    workflow: values.workflow ? "always" : values["no-workflow"] ? "never" : "auto",
    local: values.local ?? false,
    cli: values.cli ?? DEFAULT_CLI,
    sessionStartCommand: values["hook-command"],
    extraInstructionFiles: (values.snippet ?? []).map((file) => path.relative(root, path.resolve(io.cwd, file))),
    snippet: await packageFile("snippets/agents.md"),
    workflowTemplate: await packageFile("examples/github-workflow.yml"),
    folderReadme: FOLDER_README,
    guardScript: guardScript(await packageFile("claude-plugin/scripts/stop-guard.mjs")),
  });
  const dryRun = values["dry-run"] ?? false;
  if (!dryRun) await applySetup(root, plan);

  if (context.json) {
    context.printJson({
      dryRun,
      root,
      agents: plan.agents.map((agent) => agent.id),
      detected: plan.detected,
      changes: plan.changes.map(({ file, what, action }) => ({ file, what, action })),
      notes: plan.notes,
    });
    return 0;
  }
  const names = plan.agents.map((agent) => agent.name).join(", ") || "no agent settings found";
  const how = plan.detected ? "detected" : "chosen";
  context.out(`${context.style("aftercheck init", "bold")}: ${names}${plan.agents.length > 0 ? ` (${how})` : ""}${dryRun ? context.style("  [dry run: nothing written]", "yellow") : ""}`);
  for (const item of plan.changes) printChange(context, item);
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
