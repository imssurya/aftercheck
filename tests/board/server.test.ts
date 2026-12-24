import { request } from "node:http";
import type { Server } from "node:http";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { askCommand, findAskAgent } from "../../src/board/ask.js";
import { createBoard, listen } from "../../src/board/server.js";
import type { BoardData } from "../../src/board/server.js";
import { addFollowup } from "../../src/core/actions.js";
import { resolveStore } from "../../src/core/store.js";
import type { Store } from "../../src/core/store.js";
import { saveTurn } from "../../src/guard/stop-guard.js";
import { tempFolder } from "../helpers/temp.js";

const NOW = new Date("2026-12-24T09:00:00Z");
const TODAY = "2026-12-24";
const TOKEN = "test-token";

let base = "";
let env: Record<string, string> = {};
let server: Server;
let port = 0;
let web: Store;

interface Answer {
  status: number;
  headers: Record<string, unknown>;
  body: string;
}

/** Talks to the board on this machine; tests block fetch so nothing reaches the network. */
async function ask(method: string, route: string, options: { headers?: Record<string, string>; body?: unknown } = {}): Promise<Answer> {
  const body = options.body === undefined ? undefined : JSON.stringify(options.body);
  const headers = {
    "x-aftercheck-token": TOKEN,
    ...(body === undefined ? {} : { "content-type": "application/json", "content-length": String(Buffer.byteLength(body)) }),
    ...options.headers,
  };
  return new Promise((resolve, reject) => {
    const sent = request({ host: "127.0.0.1", port, method, path: route, headers }, (response) => {
      let text = "";
      response.on("data", (chunk: Buffer) => (text += chunk.toString()));
      response.on("end", () => resolve({ status: response.statusCode ?? 0, headers: response.headers, body: text }));
    });
    sent.on("error", reject);
    sent.end(body);
  });
}

async function board(): Promise<BoardData> {
  return JSON.parse((await ask("GET", "/api/board")).body);
}

async function act(body: Record<string, unknown>): Promise<{ status: number; message?: string; error?: string }> {
  const answer = await ask("POST", "/api/act", { body });
  return { status: answer.status, ...JSON.parse(answer.body), board: undefined };
}

beforeEach(async () => {
  base = await tempFolder({ "home/.aftercheck/projects/x": "", "web/x": "", "shop/.git/HEAD": "", "shop/.aftercheck/README.md": "" });
  env = { HOME: path.join(base, "home") };
  web = await resolveStore({ cwd: path.join(base, "web"), env, forNew: true });
  await addFollowup(web, { title: "Prices", due: "today", expect: "Same as last month" }, TODAY);
  await addFollowup(web, { title: "Reading", due: "3d", expect: "Up", repeat: "7d", times: 3 }, TODAY);
  const shop = await resolveStore({ cwd: path.join(base, "shop"), env });
  await addFollowup(shop, { title: "Orders", due: "today", expect: "0 failed" }, TODAY);
  server = createBoard({ token: TOKEN, env, now: () => NOW, current: shop, agent: findAskAgent({}, "codex", () => false), assets: { html: "<p>page</p>", css: "p{}", js: "1", icon: "<svg/>" } });
  port = await listen(server);
});

afterEach(() => {
  server.closeAllConnections();
  server.close();
});

describe("who can use the board", () => {
  it("only answers on this machine", () => {
    expect(server.address()).toMatchObject({ address: "127.0.0.1" });
  });

  it("gives the empty page to anyone here, and the data only with the token", async () => {
    const page = await ask("GET", "/", { headers: { "x-aftercheck-token": "" } });
    expect([page.status, page.body]).toEqual([200, "<p>page</p>"]);
    expect(page.headers["content-security-policy"]).toContain("default-src 'none'");
    for (const token of ["", "nope", `${TOKEN}x`]) {
      const answer = await ask("GET", "/api/board", { headers: { "x-aftercheck-token": token } });
      expect([answer.status, answer.body]).toEqual([401, '{"error":"Open the board again: this link is old."}']);
    }
    expect((await ask("POST", "/api/act", { headers: { "x-aftercheck-token": "nope" }, body: { action: "drop", dir: web.dir, id: "2026-12-24-prices" } })).status).toBe(401);
    expect((await board()).open).toHaveLength(3);
  });

  it("shows its own logo, and no pictures from anywhere else", async () => {
    const icon = await ask("GET", "/icon.svg", { headers: { "x-aftercheck-token": "" } });
    expect([icon.status, icon.body, icon.headers["content-type"]]).toEqual([200, "<svg/>", "image/svg+xml; charset=utf-8"]);
    expect(String(icon.headers["content-security-policy"]).split("; ")).toContain("img-src 'self'");
  });

  it("refuses other sites, even with the token", async () => {
    expect((await ask("GET", "/api/board", { headers: { host: `evil.example:${port}` } })).status).toBe(403);
    expect((await ask("GET", "/api/board", { headers: { origin: "https://evil.example" } })).status).toBe(403);
    expect((await ask("GET", "/api/board", { headers: { origin: `http://127.0.0.1:${port}` } })).status).toBe(200);
  });

  it("refuses what it doesn't know", async () => {
    expect((await ask("GET", "/../package.json")).status).toBe(404);
    expect((await ask("POST", "/api/act", { headers: { "content-type": "text/plain" }, body: {} })).status).toBe(415);
    expect((await act({ action: "run", dir: web.dir, id: "2026-12-24-prices" })).status).toBe(400);
    expect((await act({ action: "drop", dir: web.dir, id: "2026-12-24-prices", note: "x".repeat(30_000) })).status).toBe(413);
  });

  it("only changes follow-ups in folders it listed", async () => {
    const other = path.join(base, "other/.aftercheck");
    await mkdir(other, { recursive: true });
    await writeFile(path.join(other, "2026-12-24-x.yml"), "title: x\ndue: 2026-12-24\nexpect: e\n");
    expect(await act({ action: "drop", dir: other, id: "2026-12-24-x" })).toMatchObject({ status: 404 });
    expect(await act({ action: "drop", dir: web.dir, id: "../../../other/.aftercheck/2026-12-24-x" })).toMatchObject({ status: 409 });
  });
});

describe("what the board does", () => {
  it("lists every project, soonest first, with the count for the menu bar", async () => {
    const data = await board();
    expect(data.dueCount).toBe(2);
    expect(data.open.map((item) => [item.project, item.title, item.due, item.repeats])).toEqual([
      ["shop", "Orders", TODAY, undefined],
      ["web", "Prices", TODAY, undefined],
      ["web", "Reading", "2026-12-27", "1 of 3"],
    ]);
  });

  it("shows what agents left, and takes it off the list or makes it a check", async () => {
    const root = path.join(base, "web");
    const items = [{ kind: "list" as const, text: "Test the upload" }, { kind: "list" as const, text: "Approve the text" }];
    saveTurn(env, { agent: "codex", session: "s1", root, cwd: root, at: "2026-12-23T09:00:00Z", items });
    const before = await board();
    expect(before.dueCount).toBe(2);
    expect(before.yourTurn).toMatchObject([{ text: "Test the upload", project: "web" }, { text: "Approve the text" }]);
    expect(before.yourTurn[0]?.reopen).toMatch(/^cd '.*web'(?: &&|;) .*codex'? resume s1$/);
    const [first, second] = before.yourTurn.map(({ id }) => id);
    expect(await act({ action: "turn-done", id: first })).toMatchObject({ status: 200, message: "Done, off your list." });
    expect(await act({ action: "turn-later", id: second, until: "3d" })).toMatchObject({ status: 200, message: "Now a check, due 2026-12-27." });
    expect((await act({ action: "turn-done", id: first })).status).toBe(400);
    const after = await board();
    expect(after.yourTurn).toEqual([]);
    expect(after.open.map(({ title }) => title)).toContain("Approve the text");
  });

  it("folds what was left before the last chat in that project", async () => {
    const root = path.join(base, "web");
    saveTurn(env, { agent: "claude", session: "s1", root, cwd: root, at: "2026-12-22T09:00:00Z", items: [{ kind: "list", text: "Test the upload" }] });
    saveTurn(env, { agent: "claude", session: "s2", root, cwd: root, at: "2026-12-23T09:00:00Z", startedAt: "2026-12-23T08:00:00Z", items: [] });
    const before = await board();
    expect(before.yourTurn).toEqual([]);
    expect(before.earlier).toMatchObject([{ text: "Test the upload", source: "Claude, 2 days ago" }]);
    expect((await act({ action: "turn-done", id: before.earlier[0]?.id })).status).toBe(200);
    expect((await board()).earlier).toEqual([]);
  });

  it("lists the projects in order, and remembers how the list was sorted", async () => {
    const before = await board();
    expect(before.projects.map(({ project }) => project)).toEqual(["shop", "web"]);
    expect(before.view).toBe("day");
    expect((await act({ action: "view", view: "project" })).status).toBe(200);
    expect((await board()).view).toBe("project");
    expect((await act({ action: "view", view: "colour" })).status).toBe(400);
    expect((await board()).view).toBe("project");
  });

  it("closes, moves and drops, and says what to commit", async () => {
    expect(await act({ action: "done", dir: web.dir, id: "2026-12-24-prices", result: "pass", note: " Same " })).toMatchObject({ status: 200, message: "Passed and closed." });
    expect(await act({ action: "done", dir: web.dir, id: "2026-12-24-reading", result: "fail" })).toMatchObject({ message: "Failed. Round 1 saved, next on 2027-01-03." });
    const orders = { dir: path.join(base, "shop/.aftercheck"), id: "2026-12-24-orders" };
    expect(await act({ action: "later", ...orders, until: "3d" })).toMatchObject({ message: "Moved to 2026-12-27. Commit the changed file in shop." });
    expect(await act({ action: "drop", ...orders, note: "" })).toMatchObject({ message: "Dropped. Commit the changed file in shop." });
    const data = await board();
    expect(data.dueCount).toBe(0);
    expect(data.closed.map((item) => [item.title, item.result, item.note]).toSorted()).toEqual([
      ["Orders", "dropped", undefined],
      ["Prices", "pass", "Same"],
      ["Reading", "fail", undefined],
    ]);
  });

  it("explains a day it can't use, and a check someone else just closed", async () => {
    const prices = { dir: web.dir, id: "2026-12-24-prices" };
    expect(await act({ action: "later", ...prices, until: "2026-12-01" })).toEqual({ status: 400, error: "Snooze to a day after today (2026-12-24)." });
    await act({ action: "drop", ...prices });
    expect(await act({ action: "drop", ...prices })).toEqual({ status: 409, error: "That follow-up was already closed or moved." });
  });
});

const SHELL = { PATH: "/usr/bin:/bin", HOME: "/home/dev" };

/** A machine where just these files can be run. */
function only(...files: string[]): (file: string) => boolean {
  return (file) => files.includes(file);
}

describe("findAskAgent", () => {
  it("picks the first agent that's installed, Claude first", () => {
    expect(findAskAgent(SHELL, undefined, only("/usr/bin/codex", "/bin/claude"), "linux")).toEqual({ id: "claude", name: "Claude", command: "claude", resume: "claude --resume" });
    expect(findAskAgent(SHELL, undefined, only("/usr/bin/gemini", "/bin/codex"), "linux")).toMatchObject({ name: "Codex", command: "codex" });
    expect(findAskAgent(SHELL, undefined, only("/opt/homebrew/bin/gemini"), "darwin")).toMatchObject({ name: "Gemini", command: "gemini -i" });
    expect(findAskAgent(SHELL, undefined, only())).toMatchObject({ name: "Claude" });
  });

  it("uses the whole path for one that isn't on the PATH, and the one that was picked", () => {
    const app = "/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex";
    expect(findAskAgent(SHELL, undefined, only(app), "darwin").command).toBe(`'${app}'`);
    expect(findAskAgent(SHELL, "antigravity", only("/bin/claude", "/home/dev/.gemini/bin/agy"), "linux").command).toBe("'/home/dev/.gemini/bin/agy' -i");
    expect(findAskAgent(SHELL, "gemini", only("/bin/claude"), "linux").command).toBe("gemini -i");
  });

  it("finds Windows programs", () => {
    const windows = { PATH: String.raw`C:\Windows;C:\Users\dev\AppData\Roaming\npm` };
    expect(findAskAgent(windows, undefined, only(String.raw`C:\Users\dev\AppData\Roaming\npm\codex.cmd`), "win32")).toMatchObject({ name: "Codex", command: "codex" });
    expect(findAskAgent(windows, undefined, only(), "win32")).toMatchObject({ name: "Claude", command: "claude" });
  });
});

describe("askCommand", () => {
  it("starts the agent it's given", () => {
    expect(askCommand({ root: "/work", id: "2026-12-24-x" }, "gemini -i", "linux")).toMatch(/^cd '\/work' && gemini -i 'Run the aftercheck follow-up 2026-12-24-x:/);
  });

  it("quotes the folder, and gives no command for odd names", () => {
    expect(askCommand({ root: "/work/it's $HOME", id: "2026-12-24-prices" }, "claude", "linux")).toBe(
      String.raw`cd '/work/it'\''s $HOME' && claude 'Run the aftercheck follow-up 2026-12-24-prices: measure what it asks for, record it, and tell me the result.'`,
    );
    // PowerShell also takes a curly quote as the end of the text.
    expect(askCommand({ root: String.raw`C:\it's \u2019; calc`.replace(String.raw`\u2019`, "\u2019"), id: "2026-12-24-x" }, "claude", "win32")).toMatch(/^cd 'C:\\it''s \u2019\u2019; calc'; claude 'Run /);
    expect(askCommand({ root: "/work", id: "2026-12-24-x$(id)" })).toBeUndefined();
    expect(askCommand({ root: "/work", id: "2026-12-24-x' ; id" })).toBeUndefined();
    expect(askCommand({ root: "/work\nid", id: "2026-12-24-x" })).toBeUndefined();
  });
});
