/** "Remembers what worked": results reach the next agent in the same project, and nobody else. */
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { findResults, resultText } from "../../src/core/results.js";
import type { PastResult } from "../../src/core/results.js";
import { shouldRemind } from "../../src/guard/stop-guard.js";
import { createTools } from "../../src/mcp/tools.js";
import { runCli } from "../helpers/cli.js";
import type { CliRun } from "../helpers/cli.js";
import { tempFolder } from "../helpers/temp.js";

const NOW = new Date("2026-12-24T09:00:00Z");

let base = "";
let env: Record<string, string> = {};

async function cli(cwd: string, args: string[], now = NOW, stdin = ""): Promise<CliRun> {
  const run = await runCli(args, { cwd: path.join(base, cwd), env, now, stdin });
  if (run.code !== 0) throw new Error(run.stderr);
  return run;
}

async function call(cwd: string, name: string, args: Record<string, unknown>): Promise<string> {
  const tool = createTools({ cwd: path.join(base, cwd), env, fetch: globalThis.fetch, now: () => NOW }).find((candidate) => candidate.name === name);
  if (!tool) throw new Error(name);
  return (await tool.call(args)).text;
}

/** Records a follow-up and closes it. */
async function finish(cwd: string, title: string, day: string, ...closing: string[]): Promise<void> {
  const now = new Date(`${day}T09:00:00Z`);
  await cli(cwd, ["add", title, "--due", "today", "--expect", "Better than before"], now);
  await cli(cwd, ["done", title.split(" ")[0]?.toLowerCase() ?? "", ...closing], now);
}

async function start(cwd: string, format = "claude"): Promise<Record<string, unknown>> {
  const { stdout } = await cli(cwd, ["hook", "session-start", "--format", format], NOW, JSON.stringify({ cwd: path.join(base, cwd), workspacePaths: [path.join(base, cwd)] }));
  return stdout === "" ? {} : JSON.parse(stdout);
}

function result(title: string, closed: string, more: Partial<PastResult> = {}): PastResult {
  return { id: title, title, project: "shop", root: "/shop", isPrivate: false, closed, expect: "Fine", ...more };
}

beforeEach(async () => {
  base = await tempFolder({ "home/x": "", "web/x": "", "shop/x": "" });
  env = { HOME: path.join(base, "home"), CLAUDE_CONFIG_DIR: path.join(base, "claude") };
  await cli("shop", ["init", "--private"]);
});

describe("findResults", () => {
  const results = [
    result("Shorter welcome text", "2026-12-20", { result: "fail", note: "Sign-ups fell from 18% to 16%" }),
    result("Faster search", "2026-12-22", { result: "pass" }),
    result("Welcome picture", "2026-12-01", { result: "pass", change: "A photo above the welcome text" }),
    result("தேடல் வேகம்", "2026-11-01", { result: "pass" }),
  ];

  it("puts the one that shares the most words first, the newer one when it's even", () => {
    expect(findResults(results, "a shorter welcome text for sign-ups").map(({ title }) => title)).toEqual(["Shorter welcome text", "Welcome picture"]);
    expect(findResults(results, "welcome text").map(({ title }) => title)).toEqual(["Shorter welcome text", "Welcome picture"]);
    expect(findResults(results, "தேடல்").map(({ title }) => title)).toEqual(["தேடல் வேகம்"]);
    expect(findResults(results, "delivery")).toEqual([]);
    expect(findResults(results, "faster checkout", 2)).toEqual([]);
  });

  it("says each in one line", () => {
    expect(resultText(results[0] ?? result("", ""))).toBe("Shorter welcome text: failed on 2026-12-20. Sign-ups fell from 18% to 16%");
    expect(resultText(result("Ads", "2026-12-20", { result: "pass", rounds: 3 }))).toBe("Ads: passed on 2026-12-20, after 3 rounds.");
    expect(resultText(result("Ads", "2026-12-20", { note: `Two\nlines ${"and more ".repeat(40)}` })).length).toBeLessThan(240);
  });
});

describe("aftercheck results", () => {
  it("lists this project's results, newest first, without dropped ones", async () => {
    await finish("shop", "Welcome text", "2026-12-10", "--result", "fail", "--note", "Sign-ups fell");
    await finish("shop", "Search speed", "2026-12-20", "--result", "pass", "--note", "120 ms");
    await finish("shop", "Banner colour", "2026-12-21", "--result", "dropped", "--note", "Not needed");
    await finish("shop", "Quiet one", "2026-12-21");
    await finish("web", "Prices page", "2026-12-22", "--result", "pass");
    expect((await cli("shop", ["results"])).stdout.split("\n")).toEqual([
      "- Search speed: passed on 2026-12-20. 120 ms",
      "  2026-12-20-search-speed",
      "- Welcome text: failed on 2026-12-10. Sign-ups fell",
      "  2026-12-10-welcome-text",
      "",
    ]);
    expect((await cli("shop", ["results", "welcome"])).stdout).not.toContain("Search");
    expect((await cli("shop", ["results", "delivery"])).stdout).toContain('Nothing about "delivery"');
    expect((await cli("shop", ["results", "--all-projects"])).stdout).toContain("  web, 2026-12-22-prices-page");
    expect(JSON.parse((await cli("web", ["results", "--json"])).stdout)).toMatchObject([{ title: "Prices page", result: "pass", isPrivate: true }]);
  });

  it("counts a repeating follow-up once, with its last round", async () => {
    await cli("shop", ["add", "Ads", "--due", "today", "--expect", "Up", "--repeat", "7d", "--times", "3"]);
    await cli("shop", ["done", "ads", "--result", "fail"]);
    await cli("shop", ["done", "ads", "--result", "pass", "--note", "+4%"]);
    expect((await cli("shop", ["results"])).stdout).toContain("- Ads: passed on 2026-12-24, after 2 rounds. +4%");
  });
});

describe("what the agent hears", () => {
  it("gets the three newest results at the start, and the user sees nothing", async () => {
    expect(shouldRemind(path.join(base, "shop"), env, NOW)).toBe(false);
    for (const [title, day] of [["One", "2026-12-01"], ["Two", "2026-12-02"], ["Three", "2026-12-03"], ["Four", "2026-12-04"]] as const) {
      await finish("shop", `${title} test`, day, "--result", "pass", "--note", "Fine");
    }
    expect(shouldRemind(path.join(base, "shop"), env, NOW)).toBe(true);
    expect(shouldRemind(path.join(base, "web"), env, NOW)).toBe(false);
    const message = await start("shop");
    expect(Object.keys(message)).toEqual(["hookSpecificOutput"]);
    const text = JSON.stringify(message);
    expect(["Four", "Three", "Two", "One"].map((title) => text.includes(`${title} test`))).toEqual([true, true, true, false]);
    expect(text).toContain("don't copy them into the repo");
    expect(JSON.stringify(await start("shop", "antigravity"))).not.toContain("Tell the user");
    expect(await start("web")).toEqual({});
  });

  it("comes with what's due, or with the reminder about other projects", async () => {
    // Temporary folders don't get the reminder about other projects, so this project is somewhere else.
    const other = { cwd: "/work/other", env, now: NOW };
    await runCli(["add", "Welcome text", "--due", "today", "--expect", "Fine"], other);
    await runCli(["done", "welcome", "--result", "fail"], other);
    await cli("web", ["add", "Prices", "--due", "today", "--expect", "Fine"]);
    const elsewhere = JSON.parse((await runCli(["hook", "session-start"], other)).stdout);
    expect(elsewhere.systemMessage).toContain("due in other projects: web (1)");
    expect(elsewhere.hookSpecificOutput.additionalContext).toContain("- Welcome text: failed on 2026-12-24.");
    await runCli(["add", "Orders", "--due", "today", "--expect", "Fine"], other);
    const here = JSON.parse((await runCli(["hook", "session-start"], other)).stdout);
    expect(here.systemMessage).toMatch(/^aftercheck: 1 follow-up is due: "Orders"/);
    expect(here.hookSpecificOutput.additionalContext).toMatch(/Orders[\s\S]*Welcome text: failed on 2026-12-24/);
  });

  it("looks up only its own project, unless the user asks for all", async () => {
    await finish("shop", "Welcome text", "2026-12-10", "--result", "fail", "--note", "Sign-ups fell");
    await finish("web", "Welcome picture", "2026-12-11", "--result", "pass");
    expect(await call("shop", "past_results", { about: "welcome" })).toBe("- Welcome text: failed on 2026-12-10. Sign-ups fell (private: don't copy it into the repo)");
    expect(await call("shop", "past_results", { about: "welcome", all_projects: true })).toContain("- [web] Welcome picture: passed");
    expect(await call("shop", "past_results", { about: "delivery" })).toBe('Nothing about "delivery" among 1 earlier result(s).');
  });

  it("hears of similar results when it records a follow-up, also from the private store in a repo with its own", async () => {
    await finish("shop", "Welcome text shorter", "2026-12-10", "--result", "fail", "--note", "Sign-ups fell");
    await mkdir(path.join(base, "shop/.aftercheck"));
    const similar = await call("shop", "add_followup", { title: "Even shorter welcome text", due: "3d", expect: "More sign-ups" });
    expect(similar).toContain("Commit it with the change.");
    expect(similar).toContain("- Welcome text shorter: failed on 2026-12-10. Sign-ups fell (private: don't copy it into the repo)");
    expect(await call("shop", "add_followup", { title: "Faster search", due: "3d", expect: "Under 200 ms" })).not.toContain("before");
  });

  it("is asked for pass or fail when it closes one without", async () => {
    await cli("shop", ["add", "Orders", "--due", "today", "--expect", "Fine"]);
    expect(await call("shop", "close_followup", { id: "orders", note: "Looks fine" })).toContain("It has no pass or fail: ask the user which it was, and call this again with result.");
    expect(await call("shop", "close_followup", { id: "orders", result: "pass" })).not.toContain("ask the user");
    expect(await call("shop", "past_results", {})).toContain("- Orders: passed on 2026-12-24. Looks fine");
  });
});
