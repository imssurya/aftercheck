/** `npx aftercheck` and `aftercheck remove`, in a made-up home folder. */
import { mkdirSync, writeFileSync } from "node:fs";
import { chmod, mkdir, readdir, readFile, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { packageVersion } from "../../src/core/version.js";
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
  const plugins = new Set<string>();
  const run: RunProgram = (program, args) => {
    expect(path.basename(program)).toMatch(/^claude(?:\.exe)?$/);
    const [, command, id = ""] = args;
    ran.push(args.join(" "));
    const ok = answer.ok ?? true;
    if (ok && command === "install") plugins.add(id);
    if (ok && command === "uninstall") plugins.delete(id);
    mkdirSync(path.join(home, ".claude/plugins"), { recursive: true });
    writeFileSync(path.join(home, NOTE), installed(...plugins));
    return { ok, stdout: "", stderr: "", ...answer };
  };
  const env = { HOME: home, PATH: path.join(home, "bin"), NO_COLOR: "1" };
  return { home, ran, cli: (args, options) => runCli(args, { cwd: home, now: NOW, env, run, ...options }) };
}

const NOTE = ".claude/plugins/installed_plugins.json";

/** Claude Code's own note of what's installed. */
function installed(...ids: string[]): string {
  return note(packageVersion(), ...ids);
}

function note(version: string, ...ids: string[]): string {
  return JSON.stringify({ version: 2, plugins: Object.fromEntries(ids.map((id) => [id, [{ scope: "user", installPath: "/x", version }]])) });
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
    expect(ran).toEqual([`plugin marketplace add ${releaseOf(packageVersion()).marketplace}`, "plugin install aftercheck@aftercheck"]);
    expect(await readFile(path.join(home, ".codex/hooks.json"), "utf8")).toContain("aftercheck-guard.mjs");
    const list = await cli([]);
    expect(list.stdout).toMatch(/Your turn\n- Test the photo upload on a phone\./);
    expect(list.stdout).toMatch(/This week\n- Re-check the error rate on 28 December\. {2}\(shop, 2026-12-28\)/);
  });

  it("leaves agents alone that have it, and says which one is new", async () => {
    const { home, cli, ran } = await homeWith();
    await mkdir(path.join(home, ".claude/plugins"));
    const file = path.join(home, ".claude/plugins/installed_plugins.json");
    // The small one from Claude's own directory has no hooks, so it can't keep the list.
    await writeFile(file, installed("aftercheck-follow-ups@anthropic-plugin-directory"));
    expect((await cli([], answers("n"))).stdout).toContain("It adds aftercheck to Claude Code.");
    await writeFile(file, installed("aftercheck@my-copy"));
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

  it("puts this version in the place of an older one, which can't keep the list", async () => {
    const { cli, ran } = await homeWith({ [NOTE]: note("0.3.2", "aftercheck@aftercheck") });
    expect((await cli([], answers("y"))).stdout).toContain("aftercheck is now in Claude Code.");
    expect(ran).toEqual([
      "plugin uninstall aftercheck@aftercheck",
      "plugin marketplace remove aftercheck",
      `plugin marketplace add ${releaseOf(packageVersion()).marketplace}`,
      "plugin install aftercheck@aftercheck",
    ]);
  });

  it("offers to move the settings on from another beta, also in Gemini CLI, which it doesn't offer by itself", async () => {
    const { home, cli } = await homeWith({ [NOTE]: installed("aftercheck@aftercheck"), ".codex/config.toml": "", ".gemini/settings.json": "{}" });
    await cli(["--yes"]);
    expect(await readFile(path.join(home, ".gemini/settings.json"), "utf8")).toBe("{}");
    await cli(["init", "--private", "--agents", "gemini"]);
    const pin = releaseOf(packageVersion()).cli.split(" ").at(-1) ?? "";
    const files = [".codex/hooks.json", ".codex/config.toml", ".gemini/settings.json"].map((file) => path.join(home, file));
    const before = await Promise.all(files.map((file) => readFile(file, "utf8")));
    await Promise.all(files.map((file, index) => writeFile(file, (before[index] ?? "").replaceAll(pin, "aftercheck@0.5.0-beta.0"))));
    expect((await cli([])).stdout).toContain("Codex and Gemini CLI have an older aftercheck. To update it: npx aftercheck --yes");
    expect((await cli(["--yes"])).stdout).toContain("aftercheck is now in Codex and Gemini CLI.");
    expect(await Promise.all(files.map((file) => readFile(file, "utf8")))).toEqual(before);
  });

  it("keeps what an agent wrote in its settings while the question was open", async () => {
    const { home, cli } = await homeWith({ ".codex/config.toml": 'model = "o5"\n' });
    const config = path.join(home, ".codex/config.toml");
    const ask = async (): Promise<string> => {
      await writeFile(config, 'model = "o5"\n\n[projects."/work/shop"]\ntrust_level = "trusted"\n');
      return "y";
    };
    await cli([], { ask, isTTY: true });
    expect(await readFile(config, "utf8")).toMatch(/trust_level = "trusted"[^]*\[mcp_servers\.aftercheck\]/);
  });

  it("leaves out an agent whose settings it can't change, and sets up the others", async () => {
    const { home, cli } = await homeWith({ ".codex/hooks.json": "{ // mine\n}", ".gemini/config/x": "" });
    const run = await cli(["--yes"]);
    expect(run.code).toBe(1);
    expect(run.stdout).toContain("aftercheck is now in Claude Code and Antigravity");
    expect(run.stdout).toMatch(/Codex isn't connected yet: .*hooks\.json is not valid JSON/);
    expect(await readdir(path.join(home, ".codex"))).toEqual(["hooks.json"]);
    expect((await cli([])).stdout).toContain("Not in Codex yet.");
  });

  it("a settings file that can't be written doesn't hold up the other agents, in setup and in removal", async () => {
    const { home, cli } = await homeWith({ ".codex/config.toml": 'model = "o5"\n', ".gemini/config/x": "" });
    const config = path.join(home, ".codex/config.toml");
    await chmod(config, 0o444);
    const run = await cli(["--yes"]);
    expect(run.code).toBe(1);
    expect(run.stdout).toContain("aftercheck is now in Claude Code and Antigravity CLI.");
    expect(run.stdout).toMatch(/Codex isn't connected yet: A settings file couldn't be changed: .*config\.toml/);
    expect(await readdir(path.join(home, ".codex"))).toEqual(["config.toml"]);

    await chmod(config, 0o644);
    await cli(["--yes"]);
    await chmod(config, 0o444);
    const removal = await cli(["remove"]);
    expect(removal.code).toBe(1);
    expect(removal.stdout).toMatch(/Codex: A settings file couldn't be changed: .*config\.toml/);
    expect(await readdir(path.join(home, ".gemini/config"))).toEqual(["x"]);
    await chmod(config, 0o644);
    expect((await cli(["remove"])).code).toBe(0);
    expect(await readFile(config, "utf8")).toBe('model = "o5"\n');
    expect(await readdir(path.join(home, ".codex"))).toEqual(["config.toml"]);
  });

  it("wants --yes or --json, not both", async () => {
    const { home, cli } = await homeWith();
    expect((await cli(["--yes", "--json"])).stderr).toContain("not both");
    expect(await readdir(home)).not.toContain(".aftercheck");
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
    const after = Object.entries(await snapshot(home)).filter(([file]) => !file.startsWith(".aftercheck") && file !== path.normalize(NOTE));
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

  it("keeps comments that came after its own part, Windows line endings, and files behind a link", async () => {
    const { home, cli } = await homeWith({ ".codex/config.toml": 'model = "o5"\r\n', "dotfiles/hooks.json": "{}\n" });
    await symlink(path.join(home, "dotfiles/hooks.json"), path.join(home, ".codex/hooks.json"));
    await cli(["--yes"]);
    const config = path.join(home, ".codex/config.toml");
    const installedText = await readFile(config, "utf8");
    expect(installedText.replaceAll("\r\n", "")).not.toContain("\n");
    await writeFile(config, `${installedText}\r\n# Work database. Ask Sam first.\r\n[mcp_servers.db]\r\ncommand = "db"\r\n`);
    expect((await cli(["remove"])).code).toBe(0);
    expect(await readFile(config, "utf8")).toBe('model = "o5"\r\n\r\n# Work database. Ask Sam first.\r\n[mcp_servers.db]\r\ncommand = "db"\r\n');
    expect(await readFile(path.join(home, "dotfiles/hooks.json"), "utf8")).toBe("{}\n");
  });

  it("says so when it can't take something out, and takes out the rest", async () => {
    const { home, cli } = await homeWith({ ".codex/x": "", ".gemini/config/x": "" });
    await cli(["--yes"]);
    const servers = path.join(home, ".gemini/config/mcp_config.json");
    await writeFile(servers, `// my servers\n${await readFile(servers, "utf8")}`);
    const run = await cli(["remove"], { env: { HOME: home, USERPROFILE: home, PATH: "", NO_COLOR: "1" } });
    expect(run.code).toBe(1);
    expect(run.stdout).toContain("/plugin uninstall aftercheck@aftercheck");
    expect(run.stdout).toMatch(/Antigravity CLI: .*mcp_config\.json is not valid JSON/);
    expect(run.stdout).not.toContain("Removed.");
    expect(await readdir(path.join(home, ".codex"))).toEqual(["x"]);
    expect(await readdir(path.join(home, ".gemini/config"))).toContain("hooks.json");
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
