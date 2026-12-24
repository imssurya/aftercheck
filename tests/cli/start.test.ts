/** `npx aftercheck` and `aftercheck remove`, in a made-up home folder. */
import { chmod, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { RunProgram } from "../../src/setup/connect.js";
import { releaseOf } from "../../src/setup/connect.js";
import { runCli } from "../helpers/cli.js";
import type { CliOptions, CliRun } from "../helpers/cli.js";
import { tempFolder } from "../helpers/temp.js";

const NOW = new Date("2026-12-23T12:00:00Z");
const SAYS = "The upload works again. Re-check the error rate on 28 December.\n\nWaiting on you:\n- Test the photo upload on a phone.";
const CHAT = [
  { type: "user", content: "Fix the upload" },
  { type: "assistant", content: [{ type: "text", text: SAYS }] },
]
  .map(({ type, content }) => JSON.stringify({ type, timestamp: "2026-12-21T10:00:00Z", cwd: "/work/shop", message: { content } }))
  .join("\n");

interface Home {
  home: string;
  /** What Claude Code was asked to do. */
  ran: string[];
  cli(args: readonly string[], options?: Partial<CliOptions>): Promise<CliRun>;
}

/** Everything in a folder, so two moments can be compared. */
async function snapshot(folder: string): Promise<Record<string, string>> {
  const names = await readdir(folder, { recursive: true, withFileTypes: true });
  const files = names.filter((entry) => entry.isFile()).map((entry) => path.join(entry.parentPath, entry.name));
  return Object.fromEntries(await Promise.all(files.map(async (file) => [path.relative(folder, file), await readFile(file, "utf8")] as const)));
}

/** A home folder with a chat, and a Claude Code that does as it's told. */
async function homeWith(files: Record<string, string> = {}, answer: Partial<ReturnType<RunProgram>> = {}): Promise<Home> {
  const home = await tempFolder({ ".claude/projects/-work-shop/s1.jsonl": CHAT, "bin/claude": "", "bin/claude.exe": "", ...files });
  await chmod(path.join(home, "bin", "claude"), 0o755);
  const ran: string[] = [];
  const installed = new Set<string>();
  const run: RunProgram = (program, args) => {
    expect(path.basename(program)).toMatch(/^claude(?:\.exe)?$/);
    const [, command, id = ""] = args;
    if (command === "list") return { ok: true, stdout: JSON.stringify([...installed].map((name) => ({ id: name, scope: "user" }))), stderr: "" };
    ran.push(args.join(" "));
    const ok = answer.ok ?? true;
    if (ok && command === "install") installed.add(id);
    if (ok && command === "uninstall") installed.delete(id);
    return { ok, stdout: "", stderr: "", ...answer };
  };
  const env = { HOME: home, PATH: path.join(home, "bin"), NO_COLOR: "1" };
  return { home, ran, cli: (args, options) => runCli(args, { cwd: home, now: NOW, env, run, ...options }) };
}

/** Claude Code's own note of what's installed. */
function installedAt(installPath: string): string {
  return JSON.stringify({ version: 2, plugins: { "aftercheck@my-copy": [{ scope: "user", installPath }] } });
}

/** Answers questions in order, and remembers them. */
function answers(...given: string[]): Pick<CliOptions, "ask" | "isTTY"> & { asked: string[] } {
  const asked: string[] = [];
  const ask = (question: string): Promise<string> => {
    asked.push(question);
    return Promise.resolve(given.shift() ?? "n");
  };
  return { asked, ask, isTTY: true };
}

describe("npx aftercheck", () => {
  it("shows older things with --all, and everything as JSON", async () => {
    const newer = CHAT.replaceAll("2026-12-21", "2026-12-22").replace("Test the photo upload on a phone.", "Pick a name.");
    const { cli } = await homeWith({ ".claude/projects/-work-shop/s2.jsonl": newer });
    expect((await cli([])).stdout).toContain("1 older, probably settled: npx aftercheck --all");
    expect((await cli(["--all"])).stdout).toMatch(/Older {2}[^]*Test the photo upload on a phone\./);
    expect(JSON.parse((await cli(["--json"])).stdout)).toMatchObject({ days: 14, sessions: 2, earlier: [{ text: "Test the photo upload on a phone." }] });
  });

  it("shows the list, and without a terminal never asks and never writes", async () => {
    const { home, cli, ran } = await homeWith({ ".codex/config.toml": "" });
    const before = await snapshot(home);
    const run = await cli([]);
    expect(run.stdout).toContain("2 things are waiting for you.");
    expect(run.stdout).toContain("- Test the photo upload on a phone.");
    expect(run.stdout).toContain("To keep this list up to date by itself: npx aftercheck --yes");
    // Output that goes to a file isn't a terminal either.
    const { asked, ask } = answers("y");
    await cli([], { ask, isTTY: false });
    expect(asked).toEqual([]);
    expect(ran).toEqual([]);
    expect(await snapshot(home)).toEqual(before);
  });

  it("says what changes, and does nothing after a no", async () => {
    const { home, cli, ran } = await homeWith({ ".codex/config.toml": "" });
    const before = await snapshot(home);
    const terminal = answers("what?", "s", "n");
    const run = await cli([], terminal);
    expect(run.stdout).toContain("It adds aftercheck to Claude Code and Codex.");
    expect(run.stdout).toMatch(/create {4}\.codex.hooks\.json/);
    expect(run.stdout).toContain("claude plugin install aftercheck@aftercheck");
    expect(run.stdout).toContain("Nothing was changed.");
    expect(terminal.asked).toHaveLength(3);
    expect(ran).toEqual([]);
    expect(await snapshot(home)).toEqual(before);
  });

  it("sets everything up after a yes, and the list stays complete", async () => {
    const { home, cli, ran } = await homeWith({ ".codex/config.toml": "" });
    const run = await cli([], answers("y"));
    expect(run.code).toBe(0);
    expect(run.stdout).toContain("aftercheck is now in Claude Code and Codex.");
    expect(ran).toEqual(["plugin marketplace add imssurya/aftercheck", "plugin install aftercheck@aftercheck"]);
    expect(await readFile(path.join(home, ".codex/hooks.json"), "utf8")).toContain("aftercheck-guard.mjs");
    const list = await cli([]);
    expect(list.stdout).toMatch(/Your turn\n- Test the photo upload on a phone\./);
    expect(list.stdout).toMatch(/This week\n- Re-check the error rate on 28 December\. {2}\(shop, 2026-12-28\)/);
  });

  it("leaves agents alone that have it, and says which one is new", async () => {
    const plugin = { "plugin/hooks/hooks.json": "{}" };
    const { home, cli, ran } = await homeWith(plugin);
    await mkdir(path.join(home, ".claude/plugins"));
    const file = path.join(home, ".claude/plugins/installed_plugins.json");
    // The small version from Claude's own directory has no hooks, so it can't keep the list.
    await writeFile(file, installedAt(path.join(home, "nothing")));
    expect((await cli([], answers("n"))).stdout).toContain("It adds aftercheck to Claude Code.");
    await writeFile(file, installedAt(path.join(home, "plugin")));
    const run = await cli([], answers("y"));
    expect(run.stdout).toContain("Claude Code already has aftercheck, so this only makes your list.");
    expect(ran).toEqual([]);
    await mkdir(path.join(home, ".codex"));
    expect((await cli([])).stdout).toContain("Not in Codex yet. To add it: npx aftercheck --yes");
    expect((await cli(["--yes"])).stdout).toContain("aftercheck is now in Codex.");
    expect((await cli(["--yes"])).stdout).toContain("Already set up.");
  });

  it("says what to type when Claude Code can't be set up", async () => {
    const { cli } = await homeWith({}, { ok: false, stderr: "✘ no network" });
    const run = await cli(["--yes"]);
    expect(run.code).toBe(1);
    expect(run.stdout).toContain("✘ no network");
    expect(run.stdout).toContain("  /plugin install aftercheck@aftercheck");
  });

  it("a beta names its own version, because 0 is the newest release", () => {
    expect(releaseOf("0.5.0")).toEqual({ cli: "npx --yes aftercheck@0", marketplace: "imssurya/aftercheck" });
    expect(releaseOf("0.5.0-beta.1")).toEqual({ cli: "npx --yes aftercheck@0.5.0-beta.1", marketplace: "imssurya/aftercheck#v0.5.0-beta.1" });
  });
});

/** Settings people already have, each in its own style. */
const SETTINGS = {
  ".codex/config.toml": 'model = "o5"\n\n[mcp_servers.other]\ncommand = "other"\n',
  ".codex/hooks.json": `${JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: "command", command: "say done" }] }], PreToolUse: [] } }, null, "\t")}\n`,
  ".gemini/config/mcp_config.json": JSON.stringify({ mcpServers: { other: { command: "other" } } }, null, 4),
  ".gemini/config/hooks.json": `${JSON.stringify({ mine: { Stop: [] } }, null, 2)}\n`,
};

describe("aftercheck remove", () => {
  it("gives every settings file back exactly as it was", async () => {
    const { home, cli, ran } = await homeWith(SETTINGS);
    const before = await snapshot(home);
    await cli(["--yes"]);
    expect((await cli(["remove", "--dry-run"])).stdout).toContain("claude plugin uninstall aftercheck@aftercheck");
    expect(await readFile(path.join(home, ".codex/hooks.json"), "utf8")).toContain("aftercheck-guard.mjs");
    const run = await cli(["remove"]);
    expect(run.stdout).toContain("Your list stays in .aftercheck.");
    expect(ran.slice(2)).toEqual(["plugin uninstall aftercheck@aftercheck", "plugin marketplace remove aftercheck"]);
    const after = Object.entries(await snapshot(home)).filter(([file]) => !file.startsWith(".aftercheck"));
    expect(Object.fromEntries(after)).toEqual(before);
    expect((await cli(["remove"])).stdout).toContain("aftercheck isn't in any agent's own settings");
  });

  it("deletes files that only had aftercheck in them, and keeps what was added since", async () => {
    const { home, cli } = await homeWith({ ".codex/x": "x" });
    await cli(["--yes"]);
    const config = path.join(home, ".codex/config.toml");
    await writeFile(config, `${await readFile(config, "utf8")}\n[mcp_servers.aftercheck.env]\nA = "1"\n\n[tui]\ntheme = "dark"\n`);
    await cli(["remove"]);
    expect(await readFile(config, "utf8")).toBe('[tui]\ntheme = "dark"\n');
    expect(await readdir(path.join(home, ".codex"))).toEqual(["config.toml", "x"]);
  });

  it("deletes the list only when asked twice, and nothing in it that isn't aftercheck's", async () => {
    const { home, cli } = await homeWith({ ".aftercheck/projects/my-novel/chapter.md": "x" });
    await cli(["--yes"]);
    await cli(["add", "Check it", "--due", "3d", "--expect", "Fine"]);
    expect((await cli(["remove", "--with-list"])).stderr).toContain("Add --yes if you're sure");
    expect((await cli(["remove", "--with-list"], answers("n"))).stdout).toContain("Kept .aftercheck.");
    const run = await cli(["remove", "--with-list"], answers("y"));
    expect(run.stdout).toContain("Deleted .aftercheck.");
    expect(Object.keys(await snapshot(path.join(home, ".aftercheck")))).toEqual([path.join("projects", "my-novel", "chapter.md")]);
  });
});
