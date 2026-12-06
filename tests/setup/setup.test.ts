import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { AGENTS, detectAgents } from "../../src/setup/agents.js";
import type { AgentId } from "../../src/setup/agents.js";
import { applySetup, planSetup } from "../../src/setup/setup.js";
import type { SetupOptions } from "../../src/setup/setup.js";
import { mergeHooks, mergeJsonServer, mergeSnippet, mergeTomlServer, SetupError } from "../../src/setup/writers.js";
import { tempRepo } from "../helpers/temp.js";

const SNIPPET = "<!-- aftercheck:start -->\n## Follow-ups\n<!-- aftercheck:end -->\n";
const OPTIONS: SetupOptions = {
  hooks: true,
  mcp: true,
  workflow: "auto",
  local: false,
  cli: "npx --yes aftercheck@0",
  extraInstructionFiles: [],
  snippet: SNIPPET,
  workflowTemplate: "name: aftercheck\n",
  folderReadme: "# Follow-ups\n",
  guardScript: "// guard\n",
};

async function setUp(files: Record<string, string>, options: Partial<SetupOptions> = {}): Promise<{ repo: string; files: string[] }> {
  const repo = await tempRepo(files);
  const plan = await planSetup(repo, { ...OPTIONS, ...options });
  await applySetup(repo, plan);
  return { repo, files: plan.changes.filter((item) => item.action === "create" || item.action === "update").map((item) => item.file) };
}

async function json(repo: string, file: string): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(path.join(repo, file), "utf8"));
}

const MCP_SERVER = { command: "npx", args: ["--yes", "aftercheck@0", "mcp"] };

describe("detectAgents", () => {
  it.each(AGENTS.flatMap((agent) => agent.markers.map((marker): [AgentId, string] => [agent.id, marker])))(
    "%s is detected from %s",
    async (id, marker) => {
      // Detection only checks that the path exists, so a folder stands in for every marker.
      const repo = await tempRepo({ [`${marker}/x`]: "x" });
      expect(detectAgents(repo).map((agent) => agent.id)).toContain(id);
    },
  );
});

describe("planSetup", () => {
  it("with no agent files, writes AGENTS.md and explains how to pick agents", async () => {
    const repo = await tempRepo();
    const plan = await planSetup(repo, OPTIONS);
    expect(plan.changes.map((item) => [item.file, item.action])).toEqual([
      [".aftercheck/README.md", "create"],
      ["AGENTS.md", "create"],
      [".github/workflows/aftercheck.yml", "skip"],
    ]);
    expect(plan.notes.join(" ")).toContain("--agents");
  });

  it("Claude Code: CLAUDE.md, both hooks, .mcp.json with type stdio", async () => {
    const { repo, files } = await setUp({ "CLAUDE.md": "# Project\n" });
    expect(files).toEqual([".aftercheck/README.md", "CLAUDE.md", ".claude/hooks/aftercheck-guard.mjs", ".claude/settings.json", ".mcp.json"]);
    expect(await json(repo, ".mcp.json")).toEqual({ mcpServers: { aftercheck: { type: "stdio", ...MCP_SERVER } } });
    const settings = await json(repo, ".claude/settings.json");
    expect(Object.keys(settings.hooks ?? {})).toEqual(["SessionStart", "Stop"]);
    // A newer guard script replaces the old copy on the next init.
    const again = await planSetup(repo, { ...OPTIONS, guardScript: "// guard v2\n" });
    expect(again.changes.find((item) => item.file === ".claude/hooks/aftercheck-guard.mjs")?.action).toBe("update");
  });

  it("Claude Code and Copilot share one .mcp.json, and Copilot reads AGENTS.md", async () => {
    const { files } = await setUp({ ".claude/x": "x", ".github/copilot-instructions.md": "Be brief.\n" });
    expect(files.filter((file) => file === ".mcp.json")).toHaveLength(1);
    expect(files).toEqual(expect.arrayContaining(["CLAUDE.md", "AGENTS.md"]));
  });

  it("Cursor, Antigravity and Devin get their own MCP files", async () => {
    const { repo } = await setUp({ ".cursor/x": "x", ".agents/x": "x", ".windsurfrules": "x" });
    expect(await json(repo, ".cursor/mcp.json")).toEqual({ mcpServers: { aftercheck: { type: "stdio", ...MCP_SERVER } } });
    expect(await json(repo, ".agents/mcp_config.json")).toEqual({ mcpServers: { aftercheck: MCP_SERVER } });
    expect(await json(repo, ".devin/mcp_config.json")).toEqual({ mcpServers: { aftercheck: MCP_SERVER } });
  });

  it("Gemini CLI: GEMINI.md and its settings, keeping other settings", async () => {
    const { repo, files } = await setUp({ ".gemini/settings.json": '{ "theme": "dark" }' });
    expect(files).toContain("GEMINI.md");
    expect(await json(repo, ".gemini/settings.json")).toEqual({ theme: "dark", mcpServers: { aftercheck: MCP_SERVER } });
  });

  it("Codex: a TOML table in .codex/config.toml, plus a trust note", async () => {
    const repo = await tempRepo({ ".codex/config.toml": 'model = "o5"\n' });
    const plan = await planSetup(repo, OPTIONS);
    await applySetup(repo, plan);
    expect(await readFile(path.join(repo, ".codex/config.toml"), "utf8")).toBe(
      'model = "o5"\n\n[mcp_servers.aftercheck]\ncommand = "npx"\nargs = ["--yes", "aftercheck@0", "mcp"]\n',
    );
    expect(plan.notes.join(" ")).toContain("trusted");
  });

  it("adds the workflow only where Actions are used, unless told otherwise", async () => {
    expect((await setUp({ ".github/workflows/ci.yml": "x" })).files).toContain(".github/workflows/aftercheck.yml");
    expect((await setUp({})).files).not.toContain(".github/workflows/aftercheck.yml");
    expect((await setUp({}, { workflow: "always" })).files).toContain(".github/workflows/aftercheck.yml");
    expect((await setUp({ ".github/workflows/ci.yml": "x" }, { workflow: "never" })).files).not.toContain(".github/workflows/aftercheck.yml");
  });

  it("honours --no-hooks, --no-mcp, --local, --agents and --cli", async () => {
    const noHooks = await planSetup(await tempRepo({ ".claude/x": "x" }), { ...OPTIONS, hooks: false, mcp: false });
    expect(noHooks.changes.map((item) => [item.file, item.action])).toContainEqual([".claude/settings.json", "skip"]);
    expect(noHooks.changes.some((item) => item.file === ".mcp.json")).toBe(false);

    const local = await setUp({ ".claude/x": "x" }, { local: true, cli: "node /opt/aftercheck/dist/cli.js" });
    expect(local.files).toContain(".claude/settings.local.json");
    expect(await json(local.repo, ".mcp.json")).toEqual({
      mcpServers: { aftercheck: { type: "stdio", command: "node", args: ["/opt/aftercheck/dist/cli.js", "mcp"] } },
    });

    const chosen = await planSetup(await tempRepo(), { ...OPTIONS, agents: ["cursor"] });
    expect(chosen.detected).toBe(false);
    expect(chosen.changes.map((item) => item.file)).toContain(".cursor/mcp.json");
  });
});

describe("writers", () => {
  it("mergeSnippet adds once and refreshes in place", () => {
    const first = mergeSnippet("# Notes\n", SNIPPET);
    expect(mergeSnippet(first.text, SNIPPET)).toEqual({ text: first.text, changed: false });
    const refreshed = mergeSnippet(first.text, SNIPPET.replace("Follow-ups", "Follow-ups v2"));
    expect(refreshed.text).toContain("Follow-ups v2");
    expect(refreshed.text.match(/aftercheck:start/g)).toHaveLength(1);
  });

  it("mergeHooks recognises hooks from older versions and refuses broken JSON", () => {
    const old = JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: "command", command: "npx --yes aftercheck hook session-start" }] }] } });
    const merged = mergeHooks(old, [
      { event: "SessionStart", command: "new", timeout: 30, marker: "hook session-start" },
      { event: "Stop", command: "npx aftercheck hook stop", timeout: 15, marker: "hook stop" },
    ], ".claude/settings.json");
    const hooks = JSON.parse(merged.text).hooks;
    expect(hooks.SessionStart).toHaveLength(1);
    expect(hooks.Stop).toHaveLength(1);
    expect(() => mergeHooks("{ nope", [], ".claude/settings.json")).toThrow(SetupError);
  });

  it("mergeJsonServer leaves an existing aftercheck entry alone", () => {
    const existing = JSON.stringify({ mcpServers: { aftercheck: { command: "custom" }, other: { command: "x" } } });
    expect(mergeJsonServer(existing, { file: ".mcp.json", key: "mcpServers", name: "aftercheck", server: MCP_SERVER }).changed).toBe(false);
  });

  it("mergeTomlServer is idempotent", () => {
    const first = mergeTomlServer(undefined, { name: "aftercheck", command: "npx", args: ["aftercheck@0", "mcp"] });
    expect(mergeTomlServer(first.text, { name: "aftercheck", command: "npx", args: [] }).changed).toBe(false);
  });
});
