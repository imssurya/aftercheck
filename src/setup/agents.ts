/**
 * The agents `aftercheck init` knows how to set up. To add one, add an entry here
 * (markers, instruction file, MCP config) and a row to tests/setup/setup.test.ts.
 *
 * Formats checked against each vendor's docs in December 2026. Several tools were
 * renamed that year (Cursor → Grok Build, Windsurf → Devin Desktop, Gemini CLI →
 * Antigravity CLI) but kept their project folders.
 */
import { existsSync } from "node:fs";
import path from "node:path";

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

export interface AgentSetup {
  id: AgentId;
  name: string;
  /** Files or folders (relative to the repo root) that show the repo uses this agent. */
  markers: readonly string[];
  instructions: InstructionFile;
  mcp: McpTarget;
  /** Claude Code only, for now: SessionStart (due follow-ups) and Stop (the follow-up guard). */
  hooks: boolean;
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
    hooks: true,
    note: "Claude Code asks each person to approve the project MCP server the first time.",
  },
  {
    id: "codex",
    name: "Codex",
    markers: [".codex"],
    instructions: "AGENTS.md",
    mcp: { format: "toml", file: ".codex/config.toml" },
    hooks: false,
    note: "Codex reads .codex/config.toml only in projects you have marked as trusted.",
  },
  {
    id: "cursor",
    name: "Cursor (Grok Build)",
    markers: [".cursor", ".cursorrules"],
    instructions: "AGENTS.md",
    mcp: { format: "json", file: ".cursor/mcp.json", key: "mcpServers", extra: { type: "stdio" } },
    hooks: false,
  },
  {
    id: "gemini",
    name: "Gemini CLI",
    markers: [".gemini", "GEMINI.md"],
    instructions: "GEMINI.md",
    mcp: { format: "json", file: ".gemini/settings.json", key: "mcpServers" },
    hooks: false,
    note: "Gemini CLI connects stdio MCP servers only in trusted folders.",
  },
  {
    id: "antigravity",
    name: "Antigravity CLI",
    markers: [".agents"],
    instructions: "AGENTS.md",
    mcp: { format: "json", file: ".agents/mcp_config.json", key: "mcpServers" },
    hooks: false,
  },
  {
    id: "copilot",
    name: "GitHub Copilot",
    markers: [".github/copilot-instructions.md", ".github/instructions", ".github/mcp.json"],
    instructions: "AGENTS.md",
    mcp: { format: "json", file: ".mcp.json", key: "mcpServers", extra: { type: "stdio" } },
    hooks: false,
  },
  {
    id: "devin",
    name: "Devin Desktop (Windsurf)",
    markers: [".devin", ".windsurf", ".windsurfrules"],
    instructions: "AGENTS.md",
    mcp: { format: "json", file: ".devin/mcp_config.json", key: "mcpServers" },
    hooks: false,
  },
];

export function getAgent(id: string): AgentSetup | undefined {
  return AGENTS.find((agent) => agent.id === id);
}

/** The agents whose marker files exist in the repo, in AGENTS order. */
export function detectAgents(root: string): AgentSetup[] {
  return AGENTS.filter((agent) => agent.markers.some((marker) => existsSync(path.join(root, marker))));
}
