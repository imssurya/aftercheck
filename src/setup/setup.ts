/**
 * Plans and applies `aftercheck init`: works out every file change first (so
 * --dry-run can show them), then writes them.
 */
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, rmdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Env } from "../guard/stop-guard.js";
import { AGENTS, detectAgents } from "./agents.js";
import type { AgentId, AgentSetup, HookSetup, InstructionFile, McpTarget } from "./agents.js";
import {
  mergeHooks,
  mergeJsonServer,
  mergeNamedHooks,
  mergeSnippet,
  mergeTomlServer,
  removeHooks,
  removeJsonServer,
  removeNamedHooks,
  removeTomlServer,
  SetupError,
} from "./writers.js";
import type { HookSpec, Merged } from "./writers.js";

/** What setting up a repo and setting up someone's own agents have in common. */
export interface CommonOptions {
  hooks: boolean;
  mcp: boolean;
  /** How hooks and MCP configs start aftercheck, e.g. "npx --yes aftercheck@0". */
  cli: string;
  /** The follow-up guard script, copied next to each agent's hooks. */
  guardScript: string;
}

export interface SetupOptions extends CommonOptions {
  /** Set up these agents instead of the detected ones. */
  agents?: readonly AgentId[];
  workflow: "auto" | "always" | "never";
  /** Claude Code hooks go to .claude/settings.local.json instead of settings.json. */
  local: boolean;
  /** Legacy --hook-command: the whole SessionStart command. */
  sessionStartCommand?: string;
  /** More files to add the agent instructions to (--snippet). */
  extraInstructionFiles: readonly string[];
  snippet: string;
  workflowTemplate: string;
  folderReadme: string;
}

export const GUARD_NAME = "aftercheck-guard.mjs";

/** Where the follow-up guard goes. Plain `node` runs it in ~40 ms; through npx it took ~1 s per turn. */
export function guardFile(hooksFile: string): string {
  // A repo's settings are shared, so their paths are the same on every system.
  const { join, dirname } = path.isAbsolute(hooksFile) ? path : path.posix;
  return join(dirname(hooksFile), "hooks", GUARD_NAME);
}

export interface PlannedChange {
  /** Relative to the repo root; absolute for someone's own agent settings. */
  file: string;
  what: string;
  action: "create" | "update" | "unchanged" | "skip" | "delete";
  /** The new content, when something will be written. */
  text?: string;
}

export interface SetupPlan {
  agents: AgentSetup[];
  detected: boolean;
  changes: PlannedChange[];
  notes: string[];
}

async function readIfExists(file: string): Promise<string | undefined> {
  try {
    return await readFile(file, "utf8");
  } catch {
    return undefined;
  }
}

/** Collects the changes. Two changes to one file (Gemini CLI keeps hooks and MCP servers together) build on each other. */
class Changes {
  readonly list: PlannedChange[] = [];
  readonly #planned = new Map<string, string | undefined>();

  constructor(readonly root: string) {}

  async add(file: string, what: string, merge: (existing: string | undefined) => Merged): Promise<void> {
    const target = path.resolve(this.root, file);
    const existing = this.#planned.get(target) ?? (await readIfExists(target));
    const merged = merge(existing);
    if (!merged.changed) {
      this.list.push({ file, what, action: "unchanged" });
      return;
    }
    this.#planned.set(target, merged.text);
    this.list.push({ file, what, action: existing === undefined ? "create" : "update", text: merged.text });
  }

  /** Changes a file that's there. What `edit` gives back is the new content, or nothing to delete the file. */
  async remove(file: string, what: string, edit: (existing: string) => string | undefined): Promise<void> {
    const existing = this.#planned.has(file) ? this.#planned.get(file) : await readIfExists(file);
    if (existing === undefined) return;
    const text = edit(existing);
    if (text === existing) return;
    this.#planned.set(file, text);
    this.list.push(text === undefined ? { file, what, action: "delete" } : { file, what, action: "update", text });
  }

  skip(file: string, what: string): void {
    this.list.push({ file, what, action: "skip" });
  }

  async addMcp(file: string, target: McpTarget, agent: AgentSetup, cli: string): Promise<void> {
    const [command = "npx", ...rest] = cli.trim().split(/\s+/);
    const args = [...rest, "mcp"];
    await this.add(file, `MCP server (${agent.name})`, (existing) =>
      target.format === "toml"
        ? mergeTomlServer(existing, { name: "aftercheck", command, args })
        : mergeJsonServer(existing, { file, key: target.key, name: "aftercheck", server: { ...target.extra, command, args } }),
    );
  }

  async addHooks(file: string, agent: AgentSetup, setup: HookSetup, hooks: readonly HookSpec[], guardScript: string): Promise<void> {
    await this.add(guardFile(file), `the follow-up guard (${agent.name})`, (existing) => ({ text: guardScript, changed: existing !== guardScript }));
    const named = setup.showsName ? hooks.map((hook) => ({ ...hook, name: "aftercheck" })) : hooks;
    await this.add(file, `hooks (${agent.name}): due follow-ups at start, the follow-up guard at stop`, (existing) =>
      setup.shape === "named" ? mergeNamedHooks(existing, "aftercheck", hooks, file) : mergeHooks(existing, named, file),
    );
  }
}

function keep(text: string): (existing: string | undefined) => Merged {
  return (existing) => (existing === undefined ? { text, changed: true } : { text: existing, changed: false });
}

/**
 * Claude Code starts node itself, so this works the same on Windows, with or without Git Bash. The copied script starts
 * aftercheck only in projects that use it, and never fails the session.
 */
function claudeHooks(options: SetupOptions, setup: HookSetup): HookSpec[] {
  const guard = `\${CLAUDE_PROJECT_DIR}/${guardFile(setup.file)}`;
  const start = options.sessionStartCommand
    ? { command: options.sessionStartCommand }
    : { command: "node", args: [guard, "session-start", "--format", "claude", ...options.cli.trim().split(/\s+/)] };
  return [
    { event: "SessionStart", ...start, timeout: 30, markers: ["hook session-start", "aftercheck-guard"] },
    { event: setup.stop, command: "node", args: [guard], timeout: 10, markers: ["aftercheck-guard"] },
  ];
}

/** In cmd.exe: runs the copied script if the repo has it. Without it, or outside git, it does nothing. */
function windowsCommand(guard: string, args: string): string {
  const file = `"%i/${guard}"`;
  return `(for /f "delims=" %i in ('git rev-parse --show-toplevel 2^>nul') do @if exist ${file} node ${file} ${args}) & exit 0`;
}

/** The same two hooks for the other agents, which don't all say where the project is. */
function projectHooks(agent: AgentSetup, setup: HookSetup, cli: string): HookSpec[] {
  const guard = guardFile(setup.file);
  const run = (when: string, command: string): string => `${setup.toRoot} && ${when} && ${command} --format ${agent.id} || true`;
  const onWindows = (args: string): Pick<HookSpec, "commandWindows"> => (setup.hasWindowsCommand ? { commandWindows: windowsCommand(guard, args) } : {});
  return [
    {
      event: "SessionStart",
      command: run("[ -d .aftercheck ]", `${cli} hook session-start`),
      ...onWindows(`session-start --format ${agent.id} ${cli}`),
      timeout: 30 * setup.second,
      markers: ["hook session-start"],
    },
    { event: setup.stop, command: run(`[ -f ${guard} ]`, `node ${guard}`), ...onWindows(`--format ${agent.id}`), timeout: 10 * setup.second, markers: ["aftercheck-guard"] },
  ];
}

/** For every folder: the script decides whether there may be something to say before it starts aftercheck. */
function userHooks(agent: AgentSetup, setup: HookSetup, guard: string, cli: string): HookSpec[] {
  return [
    { event: "SessionStart", command: `node "${guard}" session-start --format ${agent.id} ${cli}`, timeout: 30 * setup.second, markers: ["aftercheck"] },
    { event: setup.stop, command: `node "${guard}" --format ${agent.id}`, timeout: 10 * setup.second, markers: ["aftercheck"] },
  ];
}

export async function planSetup(root: string, options: SetupOptions): Promise<SetupPlan> {
  const detected = detectAgents(root);
  const agents = options.agents ? AGENTS.filter((agent) => options.agents?.includes(agent.id)) : detected;
  const changes = new Changes(root);
  const notes: string[] = [];

  await changes.add(".aftercheck/README.md", "what this folder is", keep(options.folderReadme));

  const instructionFiles = new Set<string>(agents.map((agent) => agent.instructions));
  if (agents.length === 0) instructionFiles.add("AGENTS.md" satisfies InstructionFile);
  for (const file of options.extraInstructionFiles) instructionFiles.add(file);
  for (const file of instructionFiles) {
    await changes.add(file, "agent instructions", (existing) => mergeSnippet(existing, options.snippet));
  }

  for (const agent of agents) {
    if (!agent.hooks) continue;
    const isClaude = agent.id === "claude";
    const file = isClaude && options.local ? ".claude/settings.local.json" : agent.hooks.file;
    if (options.hooks) {
      const hooks = isClaude ? claudeHooks(options, agent.hooks) : projectHooks(agent, agent.hooks, options.cli);
      await changes.addHooks(file, agent, agent.hooks, hooks, options.guardScript);
    } else {
      changes.skip(file, `hooks (${agent.name}, --no-hooks)`);
    }
  }

  if (options.mcp) {
    const seen = new Set<string>();
    for (const agent of agents) {
      if (seen.has(agent.mcp.file)) continue;
      seen.add(agent.mcp.file);
      await changes.addMcp(agent.mcp.file, agent.mcp, agent, options.cli);
    }
  }

  const workflowFile = ".github/workflows/aftercheck.yml";
  const usesActions = existsSync(path.join(root, ".github", "workflows"));
  if (options.workflow === "always" || (options.workflow === "auto" && usesActions)) {
    await changes.add(workflowFile, "daily run that opens an issue per due follow-up", keep(options.workflowTemplate));
  } else {
    const why = options.workflow === "never" ? "--no-workflow" : "the repo has no .github/workflows/; add it with --workflow";
    changes.skip(workflowFile, `daily GitHub workflow (${why})`);
  }

  for (const agent of agents) if (agent.note && (options.mcp || (options.hooks && agent.hooks))) notes.push(agent.note);
  if (options.hooks && agents.some((agent) => agent.id === "gemini" || agent.id === "antigravity")) {
    notes.push("A repo's hooks for Gemini CLI and Antigravity need a Mac or Linux shell. On Windows, use: npx aftercheck init --private --agents gemini,antigravity");
  }
  if (options.hooks && agents.some((agent) => agent.id === "claude")) {
    notes.push("If you also install the aftercheck Claude Code plugin, re-run with --no-hooks so the hooks don't run twice.");
  }
  if (agents.length === 0) {
    notes.push(
      "No agent settings found, so only AGENTS.md was set up (Codex, Cursor, Copilot, Devin and Antigravity read it). Pick agents with --agents claude,cursor,….",
    );
  }
  return { agents, detected: !options.agents, changes: changes.list, notes };
}

/** Sets agents up in someone's own settings, so aftercheck works in every folder on the machine. */
export async function planUserSetup(agents: readonly AgentSetup[], options: CommonOptions, env: Env): Promise<SetupPlan> {
  const changes = new Changes("");
  const notes: string[] = [];
  for (const agent of agents) {
    if (!agent.user || !agent.hooks) continue;
    const folder = agent.user.folder(env);
    if (!folder) throw new SetupError("Your home folder isn't set (HOME).");
    const file = path.resolve(folder, agent.user.hooks);
    if (options.hooks) await changes.addHooks(file, agent, agent.hooks, userHooks(agent, agent.hooks, guardFile(file), options.cli), options.guardScript);
    if (options.mcp) await changes.addMcp(path.resolve(folder, agent.user.mcp.file), agent.user.mcp, agent, options.cli);
    if (agent.id === "codex" && options.hooks) notes.push("Codex runs a new hook only after you approve it: type /hooks in Codex.");
  }
  if (options.hooks) notes.push("In a repo with its own aftercheck hooks for the same agent, both run: you see the reminder twice, and nothing else changes.");
  return { agents: [...agents], detected: false, changes: changes.list, notes };
}

/** Takes what `planUserSetup` added out of every agent's own settings again, and leaves the rest as it is. */
export async function planUserRemoval(env: Env): Promise<PlannedChange[]> {
  const changes = new Changes("");
  for (const { name, hooks, user } of AGENTS) {
    const folder = user?.folder(env);
    if (!hooks || !user || !folder) continue;
    const hooksFile = path.resolve(folder, user.hooks);
    const mcpFile = path.resolve(folder, user.mcp.file);
    const { mcp } = user;
    await changes.remove(guardFile(hooksFile), `the follow-up guard (${name})`, () => undefined);
    await changes.remove(hooksFile, `hooks (${name})`, (existing) =>
      hooks.shape === "named" ? removeNamedHooks(existing, "aftercheck", hooksFile) : removeHooks(existing, GUARD_NAME, hooksFile),
    );
    await changes.remove(mcpFile, `MCP server (${name})`, (existing) =>
      mcp.format === "toml" ? removeTomlServer(existing, "aftercheck") : removeJsonServer(existing, { file: mcpFile, key: mcp.key, name: "aftercheck" }),
    );
  }
  return changes.list;
}

export async function applySetup(root: string, plan: Pick<SetupPlan, "changes">): Promise<void> {
  for (const item of plan.changes) {
    const file = path.resolve(root, item.file);
    if (item.action === "delete") {
      await rm(file, { force: true });
      // The guard's folder too, when nothing else is in it.
      if (path.basename(path.dirname(file)) === "hooks") await rmdir(path.dirname(file)).catch(() => undefined);
    }
    if (item.text === undefined) continue;
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, item.text);
  }
}
