/**
 * The agents `aftercheck init` knows how to set up. To add one, add an entry here
 * (markers, instruction file, MCP config) and a row to tests/setup/setup.test.ts.
 * For hooks, the agent also needs an entry in HOOK_FORMATS (src/guard/stop-guard.ts).
 *
 * Formats checked against each vendor's docs in December 2026. Several tools were
 * renamed that year (Cursor → Grok Build, Windsurf → Devin Desktop, Gemini CLI →
 * Antigravity CLI) but kept their project folders.
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { homeOf } from "../guard/stop-guard.js";
import type { Env } from "../guard/stop-guard.js";

export type AgentId = "claude" | "codex" | "cursor" | "gemini" | "antigravity" | "copilot" | "devin";

/** Where an agent reads instructions from. Most read AGENTS.md. */
export type InstructionFile = "CLAUDE.md" | "AGENTS.md" | "GEMINI.md";

export interface JsonMcpTarget {
  format: "json";
  file: string;
  /** The object that holds servers, e.g. "mcpServers". */
  key: string;
  /** Extra fields some tools want, e.g. { type: "stdio" }. */
  extra?: Readonly<Record<string, string>>;
}

export interface TomlMcpTarget {
  format: "toml";
  file: string;
}

export type McpTarget = JsonMcpTarget | TomlMcpTarget;

/** How an agent takes hooks: due follow-ups at session start, and the follow-up guard at the end of a turn. */
export interface HookSetup {
  /** The hooks file, relative to the repo root. The guard script goes in `hooks/` next to it. */
  file: string;
  /** Its event for the end of a turn. The other one is SessionStart everywhere. */
  stop: "Stop" | "AfterAgent";
  /** How many of its timeout units make a second. */
  second: 1 | 1000;
  /** events: event names, then groups of hooks (Claude Code's shape). named: our own name, then event names. */
  shape: "events" | "named";
  /** It shows a hook's name to the person, so ours should have one. */
  showsName?: true;
  /** Shell that goes to the project root from the folder the agent runs project hooks in. */
  toRoot: string;
  /** It takes another command for Windows, which it runs with cmd.exe. */
  hasWindowsCommand?: true;
}

/** An agent's own settings on this machine, for hooks and tools in every project. */
export interface UserSetup {
  folder(env: Env): string | undefined;
  /** Relative to that folder, like the MCP file. */
  hooks: string;
  mcp: McpTarget;
}

function inHome(home: string | undefined, ...parts: readonly string[]): string | undefined {
  return home ? path.join(home, ...parts) : undefined;
}

export interface AgentSetup {
  id: AgentId;
  name: string;
  /** Files or folders (relative to the repo root) that show the repo uses this agent. */
  markers: readonly string[];
  instructions: InstructionFile;
  mcp: McpTarget;
  /** Left out: `init` can't add hooks for this agent yet. */
  hooks?: HookSetup;
  /** Left out: `init --private` can't set it up. Claude Code has the plugin for that. */
  user?: UserSetup;
  /** Printed after setup when this agent was set up. */
  note?: string;
}

export const AGENTS: readonly AgentSetup[] = [
  {
    id: "claude",
    name: "Claude Code",
    markers: [".claude", "CLAUDE.md"],
    instructions: "CLAUDE.md",
    mcp: { format: "json", file: ".mcp.json", key: "mcpServers", extra: { type: "stdio" } },
    hooks: { file: ".claude/settings.json", stop: "Stop", second: 1, shape: "events", toRoot: 'cd "$CLAUDE_PROJECT_DIR"' },
    note: "Claude Code asks each person to approve the project MCP server the first time.",
  },
  {
    id: "codex",
    name: "Codex",
    markers: [".codex"],
    instructions: "AGENTS.md",
    mcp: { format: "toml", file: ".codex/config.toml" },
    hooks: { file: ".codex/hooks.json", stop: "Stop", second: 1, shape: "events", toRoot: 'cd "$(git rev-parse --show-toplevel 2>/dev/null || pwd)"', hasWindowsCommand: true },
    user: {
      folder: (env) => env.CODEX_HOME ?? inHome(homeOf(env), ".codex"),
      hooks: "hooks.json",
      mcp: { format: "toml", file: "config.toml" },
    },
    note: "Codex reads .codex/ only in projects you have marked as trusted, and runs a new hook only after you approve it: type /hooks in Codex.",
  },
  {
    id: "cursor",
    name: "Cursor (Grok Build)",
    markers: [".cursor", ".cursorrules"],
    instructions: "AGENTS.md",
    mcp: { format: "json", file: ".cursor/mcp.json", key: "mcpServers", extra: { type: "stdio" } },
  },
  {
    id: "gemini",
    name: "Gemini CLI",
    markers: [".gemini", "GEMINI.md"],
    instructions: "GEMINI.md",
    mcp: { format: "json", file: ".gemini/settings.json", key: "mcpServers" },
    hooks: { file: ".gemini/settings.json", stop: "AfterAgent", second: 1000, shape: "events", showsName: true, toRoot: 'cd "$GEMINI_PROJECT_DIR"' },
    user: {
      folder: (env) => inHome(env.GEMINI_CLI_HOME ?? homeOf(env), ".gemini"),
      hooks: "settings.json",
      mcp: { format: "json", file: "settings.json", key: "mcpServers" },
    },
    note: "Gemini CLI runs a project's hooks and MCP servers only in folders you trust.",
  },
  {
    id: "antigravity",
    name: "Antigravity CLI",
    markers: [".agents"],
    instructions: "AGENTS.md",
    mcp: { format: "json", file: ".agents/mcp_config.json", key: "mcpServers" },
    // Antigravity runs hooks in the folder that holds hooks.json.
    hooks: { file: ".agents/hooks.json", stop: "Stop", second: 1, shape: "named", toRoot: "cd .." },
    user: {
      folder: (env) => inHome(homeOf(env), ".gemini", "config"),
      hooks: "hooks.json",
      mcp: { format: "json", file: "mcp_config.json", key: "mcpServers" },
    },
    note: "Antigravity runs a project's hooks only in folders you trust.",
  },
  {
    id: "copilot",
    name: "GitHub Copilot",
    markers: [".github/copilot-instructions.md", ".github/instructions", ".github/mcp.json"],
    instructions: "AGENTS.md",
    mcp: { format: "json", file: ".mcp.json", key: "mcpServers", extra: { type: "stdio" } },
  },
  {
    id: "devin",
    name: "Devin Desktop (Windsurf)",
    markers: [".devin", ".windsurf", ".windsurfrules"],
    instructions: "AGENTS.md",
    mcp: { format: "json", file: ".devin/mcp_config.json", key: "mcpServers" },
  },
];

export function getAgent(id: string): AgentSetup | undefined {
  return AGENTS.find((agent) => agent.id === id);
}

/** The agents whose marker files exist in the repo, in AGENTS order. */
export function detectAgents(root: string): AgentSetup[] {
  return AGENTS.filter((agent) => agent.markers.some((marker) => existsSync(path.join(root, marker))));
}
