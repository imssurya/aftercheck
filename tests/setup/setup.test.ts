import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { AGENTS, detectAgents } from "../../src/setup/agents.js";
import type { AgentId } from "../../src/setup/agents.js";
import { applySetup, planSetup, planUserSetup } from "../../src/setup/setup.js";
import type { SetupOptions } from "../../src/setup/setup.js";
import { mergeHooks, mergeJsonServer, mergeSnippet, mergeTomlServer, removeTomlServer, SetupError } from "../../src/setup/writers.js";
import { tempFolder, tempRepo } from "../helpers/temp.js";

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
    // Without a shell, so they also run on Windows.
    const guard = "${CLAUDE_PROJECT_DIR}/.claude/hooks/aftercheck-guard.mjs";
    expect(settings.hooks).toEqual({
      SessionStart: [{ hooks: [{ type: "command", command: "node", args: [guard, "session-start", "--format", "claude", "npx", "--yes", "aftercheck@0"], timeout: 30 }] }],
      Stop: [{ hooks: [{ type: "command", command: "node", args: [guard], timeout: 10 }] }],
    });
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
    expect(await json(repo, ".gemini/settings.json")).toMatchObject({ theme: "dark", mcpServers: { aftercheck: MCP_SERVER } });
  });

  it.each([
    ["codex", ".codex/hooks.json", "Stop", 1],
    ["gemini", ".gemini/settings.json", "AfterAgent", 1000],
    ["antigravity", ".agents/hooks.json", "Stop", 1],
  ] as const)("%s: both hooks in %s, and a second run changes nothing", async (agent, file, stop, second) => {
    const options = { agents: [agent] };
    const { repo, files } = await setUp({}, options);
    const guard = `${path.posix.dirname(file)}/hooks/aftercheck-guard.mjs`;
    expect(files).toEqual(expect.arrayContaining([guard, file]));
    const start = expect.objectContaining({ type: "command", timeout: 30 * second, command: expect.stringContaining(`npx --yes aftercheck@0 hook session-start --format ${agent}`) });
    const end = expect.objectContaining({ type: "command", timeout: 10 * second, command: expect.stringContaining(`node ${guard} --format ${agent}`) });
    // Only Codex takes a second command for Windows.
    expect(JSON.stringify(await json(repo, file)).split('"commandWindows"')).toHaveLength(agent === "codex" ? 3 : 1);
    // Gemini CLI shows the whole command to the person when a hook has no name.
    expect(JSON.stringify(await json(repo, file)).split('"name":"aftercheck"')).toHaveLength(agent === "gemini" ? 3 : 1);
    // Antigravity names each set of hooks, and lists them without groups.
    const expected =
      agent === "antigravity"
        ? { aftercheck: { SessionStart: [start], [stop]: [end] } }
        : { hooks: { SessionStart: [{ hooks: [start] }], [stop]: [{ hooks: [end] }] } };
    expect(await json(repo, file)).toMatchObject(expected);
    const again = await planSetup(repo, { ...OPTIONS, ...options });
    expect(new Set(again.changes.filter((item) => item.action !== "skip").map((item) => item.action))).toEqual(new Set(["unchanged"]));
  });

  it("Cursor, Copilot and Devin get no hooks yet", async () => {
    const { files } = await setUp({}, { agents: ["cursor", "copilot", "devin"] });
    expect(files.filter((file) => file.includes("hooks"))).toEqual([]);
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

describe("planUserSetup", () => {
  const agents = AGENTS.filter((agent) => agent.user);

  it("adds hooks and the MCP server to each agent's own settings, once, and keeps what's there", async () => {
    const home = await tempFolder({ ".gemini/settings.json": '{ "theme": "dark" }', ".codex/config.toml": 'model = "o5"\n' });
    const plan = await planUserSetup(agents, OPTIONS, { HOME: home });
    await applySetup(home, plan);
    expect(plan.changes.map((item) => path.relative(home, item.file).replaceAll("\\", "/"))).toEqual([
      ".codex/config.toml",
      ".codex/hooks/aftercheck-guard.mjs",
      ".codex/hooks.json",
      ".gemini/settings.json",
      ".gemini/hooks/aftercheck-guard.mjs",
      ".gemini/settings.json",
      ".gemini/config/mcp_config.json",
      ".gemini/config/hooks/aftercheck-guard.mjs",
      ".gemini/config/hooks.json",
    ]);
    const gemini = await json(home, ".gemini/settings.json");
    expect(gemini).toMatchObject({ theme: "dark", mcpServers: { aftercheck: MCP_SERVER } });
    const guard = JSON.stringify(path.join(home, ".gemini", "hooks", "aftercheck-guard.mjs")).slice(1, -1);
    expect(JSON.stringify(gemini.hooks)).toContain(`node \\"${guard}\\" session-start --format gemini npx --yes aftercheck@0`);
    expect(await readFile(path.join(home, ".codex/config.toml"), "utf8")).toMatch(/^model = "o5"\n\n\[mcp_servers\.aftercheck\]/);
    expect(plan.notes.join(" ")).toContain("/hooks");
    const again = await planUserSetup(agents, OPTIONS, { HOME: home });
    expect(new Set(again.changes.map((item) => item.action))).toEqual(new Set(["unchanged"]));
  });

  it("follows CODEX_HOME and GEMINI_CLI_HOME, and needs a home folder otherwise", async () => {
    const plan = await planUserSetup(agents.slice(0, 2), OPTIONS, { CODEX_HOME: "/x/codex", GEMINI_CLI_HOME: "/y" });
    expect(plan.changes.map((item) => item.file)).toEqual(expect.arrayContaining([path.resolve("/x/codex/hooks.json"), path.resolve("/y/.gemini/settings.json")]));
    await expect(planUserSetup(agents, OPTIONS, {})).rejects.toThrow("home folder");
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
      { event: "SessionStart", command: "new", timeout: 30, markers: ["hook session-start"] },
      { event: "Stop", command: "npx aftercheck hook stop", timeout: 15, markers: ["hook stop"] },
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
    const options = { file: "config.toml", name: "aftercheck", command: "npx", args: ["aftercheck@0", "mcp"] };
    const first = mergeTomlServer(undefined, options);
    expect(mergeTomlServer(first.text, options).changed).toBe(false);
  });

  it.each([
    "[mcp_servers.aftercheck] # follow-ups\n",
    '[ mcp_servers."aftercheck" ]\n',
    '[mcp_servers]\naftercheck = { command = "npx" }\n',
    'mcp_servers.aftercheck.command = "npx"\n',
    'mcp_servers = { aftercheck = { command = "npx" } }\n',
  ])("mergeTomlServer never adds a second one to %j", (existing) => {
    expect(mergeTomlServer(existing, { file: "config.toml", name: "aftercheck", command: "npx", args: [] })).toEqual({ text: existing, changed: false });
  });

  it("mergeTomlServer won't break a file that has its servers on one line, and isn't confused by other tables", () => {
    const options = { file: "config.toml", name: "aftercheck", command: "npx", args: [] };
    expect(() => mergeTomlServer('mcp_servers = { fs = { command = "x" } }\n', options)).toThrow("on one line");
    expect(mergeTomlServer('[tools]\naftercheck = true\n[mcp_servers]\n[mcp_servers.db]\ncommand = "db"\n', options).changed).toBe(true);
  });

  it.each([
    '[mcp_servers."aftercheck"]\ncommand = "npx"\n\n[mcp_servers."aftercheck".env]\nA = "1"\n',
    '[ mcp_servers . aftercheck ]\ncommand = "npx"\n[ mcp_servers . aftercheck . env ]\nA = "1"\n',
    '[mcp_servers.aftercheck] # ours\r\ncommand = "npx"\r\n\n[mcp_servers.db]\ncommand = "db"\n\n[mcp_servers.aftercheck.env]\nA = "1"\n',
  ])("removeTomlServer takes out all of it: %j", (existing) => {
    expect(removeTomlServer(existing, "aftercheck") ?? "").toBe(existing.includes("db") ? '[mcp_servers.db]\ncommand = "db"\n' : "");
  });

  it("a file with both kinds of line endings keeps them", async () => {
    const mixed = "# Rules\nOne.\r\nTwo.\n";
    const plan = await planSetup(await tempRepo({ "AGENTS.md": mixed }), { ...OPTIONS, agents: ["codex"] });
    expect(plan.changes.find(({ file }) => file === "AGENTS.md")?.text?.startsWith(mixed)).toBe(true);
  });

  it("moves a repo on from a beta, in every file that names it", async () => {
    const files = { ".github/workflows/ci.yml": "", ".claude/settings.json": "{}", ".codex/config.toml": "", ".gemini/settings.json": "{}", ".agents/x": "" };
    const root = await tempRepo(files);
    const beta = { ...OPTIONS, cli: "npx --yes aftercheck@0.5.0-beta.1", workflowTemplate: "run: npx --yes aftercheck@0.5.0-beta.1 report\n", workflow: "auto" as const };
    const release = { ...beta, cli: "npx --yes aftercheck@0", workflowTemplate: "run: npx --yes aftercheck@0 report\n" };
    await applySetup(root, await planSetup(root, beta));
    await applySetup(root, await planSetup(root, release));
    const all = (await readdir(root, { recursive: true, withFileTypes: true })).filter((item) => item.isFile());
    const texts = await Promise.all(all.map((item) => readFile(path.join(item.parentPath, item.name), "utf8")));
    expect(texts.filter((text) => text.includes("aftercheck@0 ") || text.includes('aftercheck@0"')).length).toBeGreaterThan(5);
    expect(texts.filter((text) => text.includes("-beta."))).toEqual([]);
    expect((await planSetup(root, release)).changes.filter(({ action }) => action !== "unchanged")).toEqual([]);
  });

  it("mergeSnippet replaces only a whole block, and mergeHooks reads a file that starts with a byte order mark", () => {
    const orphan = `${SNIPPET.split("\n")[0]}\nold\n\n# House rules\nNever force-push.\n`;
    const twice = mergeSnippet(mergeSnippet(orphan, SNIPPET).text, SNIPPET.replace("Follow-ups", "Follow-ups v2")).text;
    expect(twice).toContain("Never force-push.");
    expect(twice).toContain("Follow-ups v2");
    expect(JSON.parse(mergeHooks('\uFEFF{"a":1}', [{ event: "Stop", command: "x", timeout: 1, markers: ["x"] }], "hooks.json").text)).toMatchObject({ a: 1 });
  });
});
