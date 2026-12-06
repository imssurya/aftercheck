/**
 * Plans and applies `aftercheck init`: works out every file change first (so
 * --dry-run can show them), then writes them.
 */
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { AGENTS, detectAgents } from "./agents.js";
import type { AgentId, AgentSetup, InstructionFile } from "./agents.js";
import { mergeHooks, mergeJsonServer, mergeSnippet, mergeTomlServer } from "./writers.js";
import type { HookSpec, Merged } from "./writers.js";

export interface SetupOptions {
  /** Set up these agents instead of the detected ones. */
  agents?: readonly AgentId[];
  hooks: boolean;
  mcp: boolean;
  workflow: "auto" | "always" | "never";
  /** Claude Code hooks go to .claude/settings.local.json instead of settings.json. */
  local: boolean;
  /** How hooks and MCP configs start aftercheck, e.g. "npx --yes aftercheck@0". */
  cli: string;
  /** Legacy --hook-command: the whole SessionStart command. */
  sessionStartCommand?: string;
  /** More files to add the agent instructions to (--snippet). */
  extraInstructionFiles: readonly string[];
  snippet: string;
  workflowTemplate: string;
  folderReadme: string;
  /** The follow-up guard script (Claude Code Stop hook), copied into .claude/hooks/. */
  guardScript: string;
}

/** Where `init` puts the follow-up guard. Plain `node` runs it in ~40 ms; through npx it took ~1 s per turn. */
export const GUARD_FILE = ".claude/hooks/aftercheck-guard.mjs";

export interface PlannedChange {
  /** Relative to the repo root. */
  file: string;
  what: string;
  action: "create" | "update" | "unchanged" | "skip";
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

async function change(root: string, file: string, what: string, merge: (existing: string | undefined) => Merged): Promise<PlannedChange> {
  const existing = await readIfExists(path.join(root, file));
  const merged = merge(existing);
  if (!merged.changed) return { file, what, action: "unchanged" };
  return { file, what, action: existing === undefined ? "create" : "update", text: merged.text };
}

function splitCli(cli: string): { command: string; args: string[] } {
  const [command = "npx", ...args] = cli.trim().split(/\s+/);
  return { command, args };
}

/** Runs only in projects that use aftercheck, and never fails the session. */
function guarded(command: string): string {
  return `[ -d "$CLAUDE_PROJECT_DIR/.aftercheck" ] && ${command} || true`;
}

function claudeHooks(options: SetupOptions): HookSpec[] {
  const guard = `"$CLAUDE_PROJECT_DIR/${GUARD_FILE}"`;
  return [
    {
      event: "SessionStart",
      command: options.sessionStartCommand ?? guarded(`${options.cli} hook session-start`),
      timeout: 30,
      marker: "hook session-start",
    },
    // Stop runs after every turn, so it runs the copied script with plain node, not npx.
    { event: "Stop", command: `[ -f ${guard} ] && node ${guard} || true`, timeout: 10, marker: "aftercheck-guard" },
  ];
}

export async function planSetup(root: string, options: SetupOptions): Promise<SetupPlan> {
  const detected = detectAgents(root);
  const agents = options.agents ? AGENTS.filter((agent) => options.agents?.includes(agent.id)) : detected;
  const changes: PlannedChange[] = [];
  const notes: string[] = [];

  changes.push(
    await change(root, ".aftercheck/README.md", "what this folder is", (existing) =>
      existing === undefined ? { text: options.folderReadme, changed: true } : { text: existing, changed: false },
    ),
  );

  const instructionFiles = new Set<string>(agents.map((agent) => agent.instructions));
  if (agents.length === 0) instructionFiles.add("AGENTS.md" satisfies InstructionFile);
  for (const file of options.extraInstructionFiles) instructionFiles.add(file);
  for (const file of instructionFiles) {
    changes.push(await change(root, file, "agent instructions", (existing) => mergeSnippet(existing, options.snippet)));
  }

  const hookAgents = agents.filter((agent) => agent.hooks);
  if (hookAgents.length > 0) {
    const file = path.join(".claude", options.local ? "settings.local.json" : "settings.json");
    if (options.hooks) {
      changes.push(
        await change(root, GUARD_FILE, "the follow-up guard (Stop hook script)", (existing) => ({
          text: options.guardScript,
          changed: existing !== options.guardScript,
        })),
        await change(root, file, "hooks: due follow-ups at start, the follow-up guard at stop", (existing) =>
          mergeHooks(existing, claudeHooks(options), file),
        ),
      );
    } else {
      changes.push({ file, what: "hooks (--no-hooks)", action: "skip" });
    }
  }

  if (options.mcp) {
    const { command, args } = splitCli(options.cli);
    const mcpArgs = [...args, "mcp"];
    const seen = new Set<string>();
    for (const agent of agents) {
      const target = agent.mcp;
      if (seen.has(target.file)) continue;
      seen.add(target.file);
      changes.push(
        await change(root, target.file, `MCP server (${agent.name})`, (existing) =>
          target.format === "toml"
            ? mergeTomlServer(existing, { name: "aftercheck", command, args: mcpArgs })
            : mergeJsonServer(existing, {
                file: target.file,
                key: target.key,
                name: "aftercheck",
                server: { ...target.extra, command, args: mcpArgs },
              }),
        ),
      );
    }
  }

  const workflowFile = path.join(".github", "workflows", "aftercheck.yml");
  const usesActions = existsSync(path.join(root, ".github", "workflows"));
  if (options.workflow === "always" || (options.workflow === "auto" && usesActions)) {
    changes.push(
      await change(root, workflowFile, "daily run that opens an issue per due follow-up", (existing) =>
        existing === undefined ? { text: options.workflowTemplate, changed: true } : { text: existing, changed: false },
      ),
    );
  } else {
    const why = options.workflow === "never" ? "--no-workflow" : "the repo has no .github/workflows/; add it with --workflow";
    changes.push({ file: workflowFile, what: `daily GitHub workflow (${why})`, action: "skip" });
  }

  for (const agent of agents) if (agent.note && (options.mcp || agent.hooks)) notes.push(agent.note);
  if (hookAgents.length > 0 && options.hooks) {
    notes.push("If you also install the aftercheck Claude Code plugin, re-run with --no-hooks so the hooks don't run twice.");
  }
  if (agents.length === 0) {
    notes.push(
      "No agent settings found, so only AGENTS.md was set up (Codex, Cursor, Copilot, Devin and Antigravity read it). Pick agents with --agents claude,cursor,….",
    );
  }
  return { agents, detected: !options.agents, changes, notes };
}

export async function applySetup(root: string, plan: SetupPlan): Promise<void> {
  for (const item of plan.changes) {
    if (item.text === undefined) continue;
    const file = path.join(root, item.file);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, item.text);
  }
}
