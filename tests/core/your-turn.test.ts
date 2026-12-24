import { execFileSync } from "node:child_process";
import { mkdir, readdir, readFile, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { resumeCommand } from "../../src/board/ask.js";
import { changedFiles, gitState } from "../../src/core/git-state.js";
import { closeTurnItem, collectFromSessions, describeGit, isSameThing, loadYourTurn, mergeTurns, postponeTurnItem } from "../../src/core/your-turn.js";
import type { YourTurnItem } from "../../src/core/your-turn.js";
import { saveTurn } from "../../src/guard/stop-guard.js";
import type { SessionTurn, TurnItem } from "../../src/guard/stop-guard.js";
import { projectFolderName } from "../../src/scan/sessions.js";
import { tempFolder } from "../helpers/temp.js";

const NOW = new Date("2026-12-24T12:00:00Z");
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

let base = "";
let env: Record<string, string> = {};
let shop = "";

const list = (...texts: string[]): TurnItem[] => texts.map((text) => ({ kind: "list", text }));
const ago = (ms: number): string => new Date(NOW.getTime() - ms).toISOString();

function turn(session: string, at: string, items: TurnItem[], root = shop): SessionTurn {
  return { agent: "claude", session, root, cwd: root, at, items };
}

async function load(): Promise<string[]> {
  return (await loadYourTurn({ env, now: NOW })).map(({ text }) => text);
}

async function idOf(text: string): Promise<string> {
  return (await loadYourTurn({ env, now: NOW })).find((item) => item.text === text)?.id ?? "";
}

const merged = (...turns: SessionTurn[]): string[] => mergeTurns(turns, NOW).map(({ text }) => text);

const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", ...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    env: { PATH: process.env.PATH, HOME: base, GIT_CONFIG_NOSYSTEM: "1", GIT_COMMITTER_DATE: "2026-12-21T10:00:00Z", GIT_AUTHOR_DATE: "2026-12-21T10:00:00Z" },
  });

const from = (agent: "claude" | "codex" | "gemini" | "antigravity", cwd = "/home/dev/it's here", session = "abc-1"): Pick<YourTurnItem, "from"> => ({ from: { agent, session, cwd } });

const there = (): boolean => true;

/** A Claude Code session file with one turn. */
function sessionFile(at: string, says: string, extra: Record<string, unknown> = {}): string {
  const line = (type: string, content: unknown): string => JSON.stringify({ type, timestamp: at, cwd: shop, message: { content }, ...extra });
  return [line("user", "Go"), line("assistant", [{ type: "text", text: says }])].join("\n");
}

beforeEach(async () => {
  base = await tempFolder({ "home/.aftercheck/projects/x": "", "shop/readme": "" });
  env = { HOME: path.join(base, "home") };
  shop = path.join(base, "shop");
});

describe("isSameThing", () => {
  it.each([
    ["Test the upload on the S23", "test the upload on the S23", true],
    ["Approve the new privacy text", "Approve the privacy text", true],
    ["PR #12: which colours to use", "PR #14: which colours to use", false],
    ["Send the form", "Pay the bill", false],
    ["பதிவை சரிபார்", "பதிவை சரிபார்", true],
    ["பதிவை சரிபார்", "விலையை சரிபார்", false],
  ])("%j and %j: %s", (a, b, expected) => {
    expect(isSameThing(a, b)).toBe(expected);
  });
});

describe("mergeTurns", () => {
  it("shows a thing two sessions say once, from the newest", () => {
    const items = mergeTurns([turn("old", ago(2 * DAY), list("Approve the privacy text")), turn("new", ago(DAY), list("Approve the new privacy text"))], NOW);
    expect(items).toMatchObject([{ text: "Approve the new privacy text", from: { session: "new" } }]);
  });

  it("lets a list that was written again replace the old one", () => {
    expect(merged(turn("old", ago(2 * DAY), list("Approve the privacy text", "Pay the server bill")), turn("new", ago(DAY), list("Approve the privacy text", "Test the upload")))).toEqual([
      "Approve the privacy text",
      "Test the upload",
    ]);
  });

  it("keeps two lists about different things, and other projects", () => {
    const other = turn("c", ago(3 * DAY), list("Approve the privacy text"), path.join(base, "web"));
    expect(merged(turn("a", ago(DAY), list("Approve the privacy text")), turn("b", ago(2 * DAY), list("Pay the server bill")), other)).toEqual([
      "Approve the privacy text",
      "Pay the server bill",
      "Approve the privacy text",
    ]);
  });

  it("waits half an hour with a question, and forgets everything after two weeks", () => {
    const question: TurnItem[] = [{ kind: "question", text: "Shall I push it?" }];
    expect(merged(turn("a", ago(HOUR / 4), question))).toEqual([]);
    expect(merged(turn("a", ago(HOUR), question))).toEqual(["Shall I push it?"]);
    expect(merged(turn("a", ago(14 * DAY), list("Old")))).toEqual([]);
  });
});

const isEarlier = (...turns: SessionTurn[]): Record<string, boolean> => Object.fromEntries(mergeTurns(turns, NOW).map((item) => [item.text, item.isEarlier]));
const old = (): SessionTurn => turn("old", ago(2 * DAY), [...list("Pay the server bill"), { kind: "question", text: "Shall I push it?" }]);

describe("a newer chat in the same project", () => {
  it("settles what the older ones left, also when it left nothing itself", () => {
    expect(isEarlier(old())).toEqual({ "Pay the server bill": false, "Shall I push it?": false });
    expect(isEarlier(old(), { ...turn("new", ago(HOUR), []), startedAt: ago(DAY) })).toEqual({ "Pay the server bill": true, "Shall I push it?": true });
  });

  it("keeps what it says again", () => {
    expect(isEarlier(old(), { ...turn("new", ago(HOUR), list("Pay the server bill")), startedAt: ago(DAY) })).toEqual({ "Pay the server bill": false, "Shall I push it?": true });
  });

  it("doesn't count when it was already open, is in another project, or a script ran it", () => {
    const stays = { "Pay the server bill": false, "Shall I push it?": false };
    expect(isEarlier(old(), { ...turn("open", ago(HOUR), []), startedAt: ago(3 * DAY) })).toEqual(stays);
    expect(isEarlier(old(), { ...turn("web", ago(HOUR), [], path.join(base, "web")), startedAt: ago(DAY) })).toEqual(stays);
    expect(isEarlier(old(), turn("script", ago(HOUR), []))).toEqual(stays);
  });
});

describe("the list", () => {
  it("is empty without private follow-ups", async () => {
    expect(await loadYourTurn({ env: { HOME: base }, now: NOW })).toEqual([]);
  });

  it("names the project, newest first, and removes files that are too old", async () => {
    saveTurn(env, turn("a", ago(2 * DAY), list("Pay the server bill")));
    saveTurn(env, turn("b", ago(DAY), list("Approve the text"), path.join(base, "web")));
    saveTurn(env, turn("c", ago(20 * DAY), list("Old")));
    await writeFile(path.join(base, "home/.aftercheck/your-turn/claude-broken.json"), "{");
    expect(await loadYourTurn({ env, now: NOW })).toMatchObject([
      { text: "Approve the text", project: "web" },
      { text: "Pay the server bill", project: "shop" },
    ]);
    expect((await readdir(path.join(base, "home/.aftercheck/your-turn"))).toSorted()).toEqual(["claude-a.json", "claude-b.json", "claude-broken.json"]);
    expect(await loadYourTurn({ env, now: NOW, root: shop })).toHaveLength(1);
  });

  it("keeps a closed thing closed when an agent says it again", async () => {
    saveTurn(env, turn("a", ago(DAY), list("Approve the privacy text", "Pay the server bill")));
    await closeTurnItem(await idOf("Approve the privacy text"), { env, now: NOW });
    saveTurn(env, turn("b", ago(HOUR), list("Approve the new privacy text", "Pay the server bill")));
    expect(await load()).toEqual(["Pay the server bill"]);
    await expect(closeTurnItem("turn-00000000", { env, now: NOW })).rejects.toThrow("may already be closed");
  });

  it("makes it a private check for another day, also in a repo with its own follow-ups", async () => {
    await mkdir(path.join(shop, ".git"));
    await mkdir(path.join(shop, ".aftercheck"));
    const long = `Test the upload ${"on a slow phone ".repeat(8)}`.trim();
    saveTurn(env, turn("a", ago(DAY), list("Approve the text", long)));
    const check = await postponeTurnItem(await idOf("Approve the text"), "3d", { env, now: NOW });
    expect(check.path).toContain(path.join(base, "home/.aftercheck/projects/shop-"));
    expect(check.data).toMatchObject({ title: "Approve the text", due: "2026-12-27", expect: "Done" });
    expect((await postponeTurnItem(await idOf(long), "1w", { env, now: NOW })).data.expect).toBe(long);
    expect(await load()).toEqual([]);
    expect(await readdir(path.join(shop, ".aftercheck"))).toEqual([]);
  });

  it("starts with what the last two weeks' sessions left, once", async () => {
    const folder = path.join(base, "home/.claude/projects", projectFolderName(shop));
    await mkdir(folder, { recursive: true });
    await writeFile(path.join(folder, "s1.jsonl"), sessionFile(ago(DAY), "**Waiting on you:**\n- Pay the server bill"));
    await writeFile(path.join(folder, "s2.jsonl"), sessionFile(ago(30 * DAY), "**Waiting on you:**\n- Old"));
    expect(await collectFromSessions(env, NOW)).toBe(1);
    expect(await load()).toEqual(["Pay the server bill"]);
    expect(await collectFromSessions(env, NOW)).toBe(0);
  });

  it("clears up what a hook left when it was stopped halfway", async () => {
    saveTurn(env, turn("a", ago(DAY), list("Pay the server bill")));
    const folder = path.join(base, "home/.aftercheck/your-turn");
    for (const name of ["claude-a.json.12", "claude-b.json.34"]) await writeFile(path.join(folder, name), "{");
    const before = new Date(Date.now() - 2 * HOUR);
    await utimes(path.join(folder, "claude-a.json.12"), before, before);
    await loadYourTurn({ env, now: NOW });
    expect((await readdir(folder)).filter((name) => /\d$/.test(name))).toEqual(["claude-b.json.34"]);
  });

  it("counts only what the last chat left, and scripts aren't chats", async () => {
    const folder = path.join(base, "home/.claude/projects", projectFolderName(shop));
    await mkdir(folder, { recursive: true });
    await writeFile(path.join(folder, "s1.jsonl"), sessionFile(ago(3 * DAY), "**Waiting on you:**\n- Pay the server bill"));
    await writeFile(path.join(folder, "s2.jsonl"), sessionFile(ago(2 * DAY), "Thanks, it's paid.\n\n**Waiting on you:**\n- Approve the text"));
    await writeFile(path.join(folder, "s3.jsonl"), sessionFile(ago(DAY), "Nightly run done.", { entrypoint: "sdk-cli" }));
    expect(await collectFromSessions(env, NOW)).toBe(1);
    expect((await loadYourTurn({ env, now: NOW })).map((item) => [item.text, item.isEarlier])).toEqual([["Approve the text", false], ["Pay the server bill", true]]);
  });
});

describe("work that's only on this machine", () => {
  // Each git command starts a program, which can take long on a busy machine.
  const SLOW = { timeout: 30_000 };

  it("counts commits on no remote and changed files, but not new ones", SLOW, async () => {
    git(shop, "init", "-q", "-b", "main");
    git(shop, "add", "readme");
    git(shop, "commit", "-qm", "one");
    // What a push leaves behind: where the remote's branch is.
    git(shop, "update-ref", "refs/remotes/origin/main", "HEAD");
    git(shop, "checkout", "-qb", "feat/upload");
    git(shop, "commit", "-qm", "two", "--allow-empty");
    git(shop, "commit", "-qm", "three", "--allow-empty");
    await writeFile(path.join(shop, "readme"), "changed");
    await writeFile(path.join(shop, "new.log"), "x");
    const edited = new Date("2026-12-22T10:00:00Z");
    await utimes(path.join(shop, "readme"), edited, edited);
    const state = await gitState(shop);
    expect(state).toEqual({ branch: "feat/upload", unpushed: 2, changed: 1, touched: edited, since: new Date("2026-12-21T10:00:00Z") });
    expect(describeGit(shop, state, NOW)).toMatchObject({ kind: "git", text: "feat/upload: 2 commits not pushed, 1 changed file not committed", at: "2026-12-21T10:00:00.000Z" });
  });

  it("stays on the list when the project's chats left nothing", SLOW, async () => {
    git(shop, "init", "-q", "-b", "main");
    git(shop, "add", "readme");
    git(shop, "commit", "-qm", "one");
    git(shop, "update-ref", "refs/remotes/origin/main", "HEAD");
    git(shop, "commit", "-qm", "two", "--allow-empty");
    saveTurn(env, { agent: "claude", session: "quiet", root: shop, cwd: shop, at: ago(DAY), startedAt: ago(DAY), items: [] });
    expect((await loadYourTurn({ env, now: NOW })).map(({ text }) => text)).toEqual(["main: 1 commit not pushed"]);
  });

  it("has nothing to push in a repo without a remote, and nothing to say outside a repo", SLOW, async () => {
    expect(await gitState(shop)).toBeUndefined();
    git(shop, "init", "-q", "-b", "main");
    git(shop, "add", "readme");
    git(shop, "commit", "-qm", "one");
    expect(await gitState(shop)).toEqual({ branch: "main", unpushed: 0, changed: 0 });
  });

  it("leaves out files that tools change by themselves", SLOW, async () => {
    git(shop, "init", "-q", "-b", "main");
    for (const file of [".DS_Store", "web/.firebase/hosting.cache", ".claude/settings.json", "ios/Runner/GeneratedPluginRegistrant.m"]) {
      await mkdir(path.dirname(path.join(shop, file)), { recursive: true });
      await writeFile(path.join(shop, file), "one");
    }
    git(shop, "add", "-f", ".");
    git(shop, "commit", "-qm", "one");
    for (const file of [".DS_Store", "web/.firebase/hosting.cache", ".claude/settings.json", "ios/Runner/GeneratedPluginRegistrant.m"]) await writeFile(path.join(shop, file), "two, longer");
    expect(await gitState(shop)).toEqual({ branch: "main", unpushed: 0, changed: 0 });
  });

  it("says nothing about work someone is in the middle of", () => {
    const state = { branch: "main", unpushed: 2, changed: 0, touched: new Date(NOW.getTime() - HOUR), since: new Date(NOW.getTime() - 3 * DAY) };
    expect(describeGit(shop, state, NOW)).toBeUndefined();
    expect(describeGit(shop, { branch: "main", unpushed: 0, changed: 0 }, NOW)).toBeUndefined();
  });

  it("reads renamed files, conflicts and names with spaces", () => {
    const status = [
      "# branch.head main",
      "1 .M N... 100644 100644 100644 aaa bbb my file.txt",
      "2 R. N... 100644 100644 100644 aaa bbb R100 new name.txt",
      "old name.txt",
      "u UU N... 100644 100644 100644 100644 aaa bbb ccc both.txt",
      "",
    ].join("\0");
    expect(changedFiles(status)).toEqual(["my file.txt", "new name.txt", "both.txt"]);
  });
});

describe("resumeCommand", () => {
  it("reopens the chat in its own agent and folder", () => {
    const quoted = String.raw`cd '/home/dev/it'\''s here' && `;
    expect(resumeCommand(from("claude"), {}, there, "linux")).toBe(`${quoted}claude --resume abc-1`);
    expect(resumeCommand(from("gemini"), {}, there, "linux")).toBe(`${quoted}gemini --resume abc-1`);
    expect(resumeCommand(from("claude"), {}, there, "win32")).toBe("cd '/home/dev/it''s here'; claude --resume abc-1");
    const brackets = { from: { agent: "claude" as const, session: "abc-1", cwd: String.raw`C:\[2026] Shop` } };
    expect(resumeCommand(brackets, {}, there, "win32")).toBe(String.raw`Set-Location -LiteralPath 'C:\[2026] Shop'; claude --resume abc-1`);
    expect(resumeCommand(from("codex"), {}, there)).toMatch(/codex'? resume abc-1$/);
    expect(resumeCommand(from("antigravity"), {}, there)).toMatch(/agy'? --conversation abc-1$/);
  });

  it("gives none for a folder that's gone, git, or a session id that isn't one", () => {
    expect(resumeCommand(from("claude"), {}, () => false)).toBeUndefined();
    expect(resumeCommand({}, {}, there)).toBeUndefined();
    expect(resumeCommand(from("claude", "/a", "x; rm -rf ~"), {}, there)).toBeUndefined();
    expect(resumeCommand(from("claude", "/a\nb"), {}, there)).toBeUndefined();
  });
});

it("writes what was closed where only this account can read it", async () => {
  saveTurn(env, turn("a", ago(DAY), list("Pay the bill")));
  await closeTurnItem(await idOf("Pay the bill"), { env, now: NOW });
  expect(JSON.parse(await readFile(path.join(base, "home/.aftercheck/your-turn/closed.json"), "utf8"))).toEqual([{ root: shop, text: "Pay the bill", at: NOW.toISOString() }]);
});
