/** "Your turn" from end to end: a chat ends, the list shows it, the next session hears of it, and it goes away. */
import { mkdir, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { shouldRemind } from "../../src/guard/stop-guard.js";
import { createTools } from "../../src/mcp/tools.js";
import { projectFolderName } from "../../src/scan/sessions.js";
import { runCli } from "../helpers/cli.js";
import type { CliRun } from "../helpers/cli.js";
import { tempFolder } from "../helpers/temp.js";
import { THEN } from "../helpers/native.js";

const NOW = new Date("2026-12-24T09:00:00Z");
const TOMORROW = new Date("2026-12-25T09:00:00Z");
const SAYS = "Merged.\n\n**Waiting on you:**\n- Test the upload on your phone.\n- Approve the privacy text.";

let base = "";
let env: Record<string, string> = {};

async function cli(cwd: string, args: string[], now = NOW, stdin = ""): Promise<CliRun> {
  return runCli(args, { cwd: path.join(base, cwd), env, now, stdin });
}

/** A chat in this folder ends with these words. */
async function endChat(cwd: string, says: string, now = NOW, session = "s1"): Promise<CliRun> {
  return cli(cwd, ["hook", "stop"], now, JSON.stringify({ session_id: session, cwd: path.join(base, cwd), last_assistant_message: says }));
}

async function startSession(cwd: string, now = NOW, session = "new"): Promise<{ banner?: string; context?: string }> {
  const { stdout } = await cli(cwd, ["hook", "session-start"], now, JSON.stringify({ session_id: session, cwd: path.join(base, cwd) }));
  if (stdout === "") return {};
  const output = JSON.parse(stdout);
  return { banner: output.systemMessage, context: output.hookSpecificOutput.additionalContext };
}

async function ids(cwd: string): Promise<string[]> {
  const agenda = JSON.parse((await cli(cwd, ["next", "--json"])).stdout);
  return agenda.yourTurn.map((item: { id: string }) => item.id);
}

async function call(name: string, args: Record<string, unknown>, now = NOW): Promise<string> {
  const tool = createTools({ cwd: path.join(base, "shop"), env, fetch: globalThis.fetch, now: () => now }).find((candidate) => candidate.name === name);
  if (!tool) throw new Error(name);
  return (await tool.call(args)).text;
}

beforeEach(async () => {
  base = await tempFolder({ "home/x": "", "web/x": "", "shop/x": "" });
  env = { HOME: path.join(base, "home"), CLAUDE_CONFIG_DIR: path.join(base, "claude") };
  await cli("shop", ["init", "--private"]);
});

describe("your turn", () => {
  it("shows what a chat left, with the command that reopens it", async () => {
    expect(await endChat("shop", SAYS)).toMatchObject({ code: 0, stdout: "" });
    const [first = "", second = ""] = await ids("web");
    const lines = (await cli("web", ["next"])).stdout.split("\n");
    expect(lines.slice(0, 7)).toEqual([
      "Your turn",
      "- Test the upload on your phone.  (shop, Claude, today)",
      `  ${first}`,
      `  cd '${path.join(base, "shop")}'${THEN}claude --resume s1`,
      "- Approve the privacy text.  (shop, Claude, today)",
      `  ${second}`,
      `  cd '${path.join(base, "shop")}'${THEN}claude --resume s1`,
    ]);
  });

  it("takes one off with done or drop, and makes one a check with snooze", async () => {
    await endChat("shop", `${SAYS}\n- Pay the server bill.`);
    const [first = "", second = "", third = ""] = await ids("shop");
    expect((await cli("web", ["done", first])).stdout).toBe("Off your list: Test the upload on your phone.\n");
    expect((await cli("web", ["snooze", second, "3d"])).stdout).toMatch(/^Now a check, due 2026-12-27: 2026-12-24-approve-the-privacy-text/);
    expect((await cli("web", ["drop", third, "--json"])).code).toBe(0);
    expect(await ids("shop")).toEqual([]);
    expect((await cli("web", ["done", first])).code).not.toBe(0);
    expect((await cli("web", ["next"])).stdout).toContain("- Approve the privacy text.  (shop, 2026-12-27)");
  });

  it("tells the next chat in that project, and is settled once the user goes on there", async () => {
    expect(await startSession("shop")).toEqual({});
    await endChat("shop", SAYS);
    expect(shouldRemind(path.join(base, "web"), env, NOW)).toBe(false);
    expect(await startSession("web")).toEqual({});
    expect(shouldRemind(path.join(base, "shop"), env, NOW)).toBe(true);
    const { banner, context } = await startSession("shop");
    expect(banner).toBe('aftercheck: 2 things are waiting for you here: "Test the upload on your phone."; "Approve the privacy text."');
    expect(context).toMatch(/- turn-[0-9a-f]{8}: Test the upload on your phone\. \(Claude, today\)/);
    expect(context).toContain("don't copy them into the repo");
    // The chat that said it knows, also when it's opened again.
    expect(await startSession("shop", NOW, "s1")).toEqual({});
    await endChat("shop", "Good to hear that it works on your phone.", TOMORROW, "s2");
    expect(shouldRemind(path.join(base, "shop"), env, TOMORROW)).toBe(false);
    expect(await startSession("shop", TOMORROW)).toEqual({});
    const all = JSON.parse((await cli("shop", ["next", "--json"], TOMORROW)).stdout);
    expect([all.yourTurn.length, all.earlier.length]).toEqual([0, 2]);
  });

  it("keeps settled things one step away", async () => {
    await endChat("shop", SAYS);
    await endChat("shop", "**Waiting on you:**\n- Pay the server bill.", TOMORROW, "s2");
    const { stdout } = await cli("web", ["next"], TOMORROW);
    expect(stdout).toContain("- Pay the server bill.");
    expect(stdout).not.toContain("Test the upload");
    expect(stdout).toContain("  2 older, probably settled: add --all to see them.");
    const all = (await cli("web", ["next", "--by-project", "--all"], TOMORROW)).stdout;
    expect(all).toMatch(/Earlier {2}\(you've had a newer chat there since, so these may be settled\)\n- Test the upload on your phone\./);
    const id = /turn-[0-9a-f]{8}/.exec(all.slice(all.indexOf("Test the upload")))?.[0] ?? "";
    expect((await cli("web", ["done", id], TOMORROW)).stdout).toBe("Off your list: Test the upload on your phone.\n");
    expect(await call("list_due", {}, TOMORROW)).toMatch(/Pay the server bill[^]*\(1 from before the user's last chat there, probably settled: /);
  });

  it("says it after what's due", async () => {
    await cli("shop", ["add", "Prices", "--due", "today", "--expect", "Fine"]);
    await endChat("shop", SAYS);
    const { banner, context = "" } = await startSession("shop");
    expect(banner).toMatch(/^aftercheck: 1 follow-up is due: "Prices" \(due today\)\. 2 things are waiting for you here: /);
    expect(context.indexOf("Prices")).toBeLessThan(context.indexOf("earlier sessions in this project left these"));
  });

  it("is gone everywhere when it's turned off, and back when it's on", async () => {
    await endChat("shop", SAYS);
    const on = env;
    env = { ...on, AFTERCHECK_YOUR_TURN: "off" };
    expect(await ids("shop")).toEqual([]);
    expect(shouldRemind(path.join(base, "shop"), env, NOW)).toBe(false);
    expect(await startSession("shop")).toEqual({});
    env = on;
    expect(await ids("shop")).toHaveLength(2);
  });

  it("lets agents list and close them", async () => {
    await endChat("shop", SAYS);
    await endChat("web", "**Waiting on you:**\n- Something in another project.", NOW, "s2");
    const due = await call("list_due", {});
    expect(due).toContain("Waiting for the user (left by earlier sessions, private to this machine):");
    expect(due).not.toContain("another project");
    expect(await call("list_due", { all_projects: true })).toContain("[web]");
    const id = /turn-[0-9a-f]{8}(?=: Test the upload)/.exec(due)?.[0];
    expect(await call("close_followup", { id })).toBe("Off the user's list: Test the upload on your phone.");
    expect(await ids("shop")).toHaveLength(2);
  });
});

const session = (cwd: string, says: string): string =>
  [
    { type: "user", timestamp: "2026-12-22T10:00:00Z", cwd, message: { content: "Go" } },
    { type: "assistant", timestamp: "2026-12-22T10:01:00Z", cwd, message: { content: [{ type: "text", text: says }] } },
  ]
    .map((entry) => JSON.stringify(entry))
    .join("\n");

describe("the first look", () => {
  beforeEach(async () => {
    const web = path.join(base, "web");
    const folder = path.join(base, "claude/projects", projectFolderName(web));
    await mkdir(folder, { recursive: true });
    await writeFile(path.join(folder, "s7.jsonl"), session(web, SAYS));
  });

  it("scan shows what past chats left, with nothing set up and nothing written", async () => {
    env = { ...env, HOME: path.join(base, "other") };
    const run = await cli("web", ["scan"]);
    expect(run.stdout).toContain("Read 1 Claude Code chat from the last 14 days. Nothing left this computer.");
    expect(run.stdout).toContain("2 things are waiting for you in this project.");
    // Both come from one chat, so where they're from and how to go back is said once.
    expect(run.stdout).toMatch(/- Test the upload on your phone\.\n- [^\n]+\n {2}Claude, [^\n]+\n {2}cd '[^']+'(?: &&|;) claude --resume s7\n/);
    expect(run.stdout).toContain("npx aftercheck --yes");
    expect(await readdir(base)).not.toContain("other");
  });

  it("init --private fills the list from them", async () => {
    env = { ...env, HOME: path.join(base, "other") };
    expect((await cli("web", ["init", "--private"])).stdout).toContain("Your agents left 2 things for you in the last 14 days");
    expect(await ids("web")).toHaveLength(2);
  });
});
