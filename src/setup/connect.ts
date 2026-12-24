/**
 * Which agents are on this computer, and whether aftercheck is in them, for `npx aftercheck` and `aftercheck remove`.
 * Claude Code gets the plugin, through its own `claude plugin` commands. The others get hooks and tools in their settings.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { homeOf } from "../guard/stop-guard.js";
import type { Env } from "../guard/stop-guard.js";
import { AGENTS } from "./agents.js";
import type { AgentSetup } from "./agents.js";
import { GUARD_NAME } from "./setup.js";

export interface ProgramResult {
  ok: boolean;
  stdout: string;
  stderr: string;
}

export type RunProgram = (program: string, args: readonly string[]) => ProgramResult;

/** The ones `npx aftercheck` offers to connect. Gemini CLI is being replaced, so it's only set up when someone asks. */
const OFFERED = new Set(["claude", "codex", "antigravity"]);

const PLUGIN = "aftercheck@aftercheck";
const REPO = "imssurya/aftercheck";

/** How hooks start this version, and where its plugin is. A beta has to say which one it is: "0" means the newest release. */
export function releaseOf(version: string): { cli: string; marketplace: string } {
  const isBeta = version.includes("-");
  return {
    cli: `npx --yes aftercheck@${isBeta ? version : version.split(".")[0]}`,
    marketplace: isBeta ? `${REPO}#v${version}` : REPO,
  };
}

function claudeFolder(env: Env): string | undefined {
  const home = homeOf(env);
  return env.CLAUDE_CONFIG_DIR ?? (home && path.join(home, ".claude"));
}

/** Each agent makes its own settings folder the first time it runs. */
export function agentsHere(env: Env): AgentSetup[] {
  return AGENTS.filter((agent) => {
    if (!OFFERED.has(agent.id)) return false;
    const folder = agent.id === "claude" ? claudeFolder(env) : agent.user?.folder(env);
    return folder !== undefined && existsSync(folder);
  });
}

function read(file: string): string {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

const installedSchema = z.object({ plugins: z.record(z.string(), z.array(z.looseObject({ scope: z.string().optional(), installPath: z.string().optional() }))) });

/**
 * Has Claude Code got the plugin, for every project? Its small version, from Claude's own directory, has no hooks, so
 * that one doesn't count. When this can't be read it says no, and installing the plugin again changes nothing.
 */
function hasPlugin(env: Env): boolean {
  const folder = claudeFolder(env);
  if (!folder) return false;
  try {
    const { plugins } = installedSchema.parse(JSON.parse(read(path.join(folder, "plugins", "installed_plugins.json"))));
    return Object.entries(plugins).some(
      ([id, copies]) => id.startsWith("aftercheck@") && copies.some(({ scope, installPath }) => scope === "user" && installPath !== undefined && existsSync(path.join(installPath, "hooks", "hooks.json"))),
    );
  } catch {
    return false;
  }
}

export function isConnected(agent: AgentSetup, env: Env): boolean {
  if (agent.id === "claude") return hasPlugin(env);
  const folder = agent.user?.folder(env);
  return folder !== undefined && agent.user !== undefined && read(path.resolve(folder, agent.user.hooks)).includes(GUARD_NAME);
}

/** What to run to put the plugin in Claude Code, for every project. Each one can be run twice. */
export function pluginCommands(marketplace: string): string[][] {
  return [
    ["plugin", "marketplace", "add", marketplace],
    ["plugin", "install", PLUGIN],
  ];
}

const listSchema = z.array(z.looseObject({ id: z.string(), scope: z.string().optional() }));

/** Every aftercheck plugin in Claude Code's own settings: ours, the small one, or a test copy. */
export function installedPlugins(program: string, run: RunProgram): string[] {
  try {
    const plugins = listSchema.parse(JSON.parse(run(program, ["plugin", "list", "--json"]).stdout));
    return plugins.filter(({ id, scope }) => /^aftercheck@[\w.-]+$/.test(id) && (scope ?? "user") === "user").map(({ id }) => id);
  } catch {
    return [];
  }
}

export function pluginRemovalCommands(plugins: readonly string[]): string[][] {
  return [
    ...plugins.map((id) => ["plugin", "uninstall", id]),
    ...(plugins.includes(PLUGIN) ? [["plugin", "marketplace", "remove", "aftercheck"]] : []),
  ];
}
