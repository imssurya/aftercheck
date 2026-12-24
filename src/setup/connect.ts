/**
 * Which agents are on this computer, and whether aftercheck is in them, for `npx aftercheck` and `aftercheck remove`.
 * Claude Code gets the plugin, through its own `claude plugin` commands. The others get hooks and tools in their settings.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { isOlder, isPrerelease, packageVersion } from "../core/version.js";
import { homeOf } from "../guard/stop-guard.js";
import type { Env } from "../guard/stop-guard.js";
import { AGENTS } from "./agents.js";
import type { AgentSetup } from "./agents.js";
import { GUARD_NAME, hasOtherBeta } from "./setup.js";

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
  const isBeta = isPrerelease(version);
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

const installedSchema = z.object({
  plugins: z.record(z.string(), z.array(z.looseObject({ scope: z.string().optional(), version: z.string().optional() }))),
});

interface InstalledPlugin {
  id: string;
  version?: string;
}

/**
 * Every aftercheck plugin that Claude Code has for all projects, from its own note of them: this one, the small one from
 * Claude's directory, or a test copy. None when the note can't be read; installing the plugin again then changes nothing.
 */
export function installedPlugins(env: Env): InstalledPlugin[] {
  const folder = claudeFolder(env);
  if (!folder) return [];
  try {
    const { plugins } = installedSchema.parse(JSON.parse(read(path.join(folder, "plugins", "installed_plugins.json"))));
    return Object.entries(plugins).flatMap(([id, copies]) => {
      const own = copies.find(({ scope }) => scope === "user");
      return own && /^aftercheck(?:-follow-ups)?@[\w.-]+$/.test(id) ? [{ id, version: own.version }] : [];
    });
  } catch {
    return [];
  }
}

/** missing: it has no aftercheck. older: it has one from before this version, which can't keep the list. */
export type Connection = "missing" | "older" | "connected";

export function connectionOf(agent: AgentSetup, env: Env): Connection {
  if (agent.id === "claude") {
    // The small one has no hooks, so it doesn't count.
    const plugins = installedPlugins(env).filter(({ id }) => id.startsWith("aftercheck@"));
    if (plugins.length === 0) return "missing";
    // A copy from somewhere else is someone's own, and up to them.
    return plugins.every(({ id, version }) => id === PLUGIN && version !== undefined && isOlder(version, packageVersion())) ? "older" : "connected";
  }
  const folder = agent.user?.folder(env);
  const hooks = folder === undefined || !agent.user ? "" : read(path.resolve(folder, agent.user.hooks));
  if (!hooks.includes(GUARD_NAME)) return "missing";
  return hasOtherBeta(hooks, releaseOf(packageVersion()).cli) ? "older" : "connected";
}

/** What to run to put the plugin in Claude Code, for every project. Each one can be run twice. An older one goes first. */
export function pluginCommands(marketplace: string, connection: Connection): string[][] {
  return [
    ...(connection === "older" ? pluginRemovalCommands([PLUGIN]) : []),
    ["plugin", "marketplace", "add", marketplace],
    ["plugin", "install", PLUGIN],
  ];
}

export function pluginRemovalCommands(plugins: readonly string[]): string[][] {
  return [
    ...plugins.map((id) => ["plugin", "uninstall", id]),
    ...(plugins.includes(PLUGIN) ? [["plugin", "marketplace", "remove", "aftercheck"]] : []),
  ];
}
