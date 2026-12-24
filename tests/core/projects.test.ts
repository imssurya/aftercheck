import { spawnSync } from "node:child_process";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it } from "vitest";
import { listProjects } from "../../src/core/projects.js";
import { resolveStore } from "../../src/core/store.js";
import { mayBeDue, placeOf, privateDir, stopGuard } from "../../src/guard/stop-guard.js";
import { createTools } from "../../src/mcp/tools.js";
import { runCli } from "../helpers/cli.js";
import type { CliRun } from "../helpers/cli.js";
import { tempFolder, tempRepo } from "../helpers/temp.js";
import { native } from "../helpers/native.js";

const NOW = new Date("2026-12-24T09:00:00Z");
const ADD = ["--expect", "it holds"];

/** A home folder and work folders: `oss` and `oss/tools` outside git, `shop` a git repo with a worktree. */
let base = "";
let env: Record<string, string> = {};

async function cli(cwd: string, ...args: string[]): Promise<CliRun> {
  return runCli(args, { cwd: path.join(base, cwd), env, now: NOW });
}

async function dueIn(cwd: string): Promise<string[]> {
  const run = await cli(cwd, "due", "--json");
  return JSON.parse(run.stdout).map((item: { title: string }) => item.title);
}

beforeEach(async () => {
  base = await tempFolder({ "oss/tools/x.txt": "", "web/x.txt": "", "shop/.git/worktrees/fix/HEAD": "", "shop-fix/.git": "" });
  await writeFile(path.join(base, "shop-fix/.git"), `gitdir: ${base}/shop/.git/worktrees/fix\n`);
  env = { HOME: path.join(base, "home") };
  await mkdir(env.HOME ?? "");
});

describe("without the private store", () => {
  it("keeps to the repo and writes nothing in the home folder", async () => {
    const added = await cli("shop", "add", "Orders", "--due", "today", ...ADD);
    expect(added.stdout).toContain(native("Created .aftercheck/2026-12-24-orders.yml"));
    expect(added.stdout).toContain("Commit it with the change.");
    expect(await readdir(env.HOME ?? "")).toEqual([]);
    expect(await listProjects(env)).toEqual([]);
  });

  it("a worktree reads its main checkout's follow-ups, and adds to its own branch", async () => {
    await cli("shop", "add", "Orders", "--due", "today", ...ADD);
    expect(await dueIn("shop-fix")).toEqual(["Orders"]);
    expect((await cli("shop-fix", "add", "Fix", "--due", "today", ...ADD)).stdout).toContain(native("Created .aftercheck/2026-12-24-fix.yml"));
    expect(await dueIn("shop-fix")).toEqual(["Fix"]);
  });
});

describe("the private store", () => {
  beforeEach(async () => {
    await cli("oss", "init", "--private");
  });

  it("is set up once, and says how to use it everywhere", async () => {
    expect((await cli("oss", "init", "--private")).stdout).toContain(native("~/.aftercheck is already set up."));
    const run = await runCli(["init", "--private"], { cwd: base, env: { HOME: base }, now: NOW });
    expect(run.stdout).toContain("Created .aftercheck.");
  });

  it("keeps one list for a folder, however Windows writes its drive", async () => {
    const shop = path.join(base, "shop");
    const lower = shop.replace(/^[A-Z]:/, (drive) => drive.toLowerCase());
    expect(placeOf(lower).root).toBe(shop);
    expect(privateDir("p", lower)).toBe(privateDir("p", shop));
  });

  it("works in a folder outside git, and in the folders below it", async () => {
    const added = await cli("oss", "add", "Check the PR replies", "--due", "today", ...ADD);
    expect(added.stdout).toMatch(/Created ~[\\/]\.aftercheck[\\/]projects[\\/]oss-[0-9a-f]{6}[\\/]2026-12-24-check-the-pr-replies\.yml/);
    expect(added.stdout).toContain("Kept privately, only on this machine.");
    expect(await dueIn("oss")).toEqual(["Check the PR replies"]);
    expect(await dueIn("oss/tools")).toEqual(["Check the PR replies"]);
    expect(await dueIn("web")).toEqual([]);
  });

  it("gives a folder its own project once something is added there", async () => {
    await cli("oss", "add", "A", "--due", "today", ...ADD);
    await cli("oss/tools", "add", "B", "--due", "today", ...ADD);
    expect(await dueIn("oss")).toEqual(["A"]);
    expect(await dueIn("oss/tools")).toEqual(["B"]);
  });

  it("shares a repo's private follow-ups with its worktrees", async () => {
    await cli("shop-fix", "add", "Orders", "--due", "today", ...ADD);
    expect(await dueIn("shop")).toEqual(["Orders"]);
    expect((await listProjects(env)).map((project) => project.name)).toEqual(["shop"]);
  });

  it("leaves a repo with its own .aftercheck/ alone, and lists it with the others", async () => {
    await mkdir(path.join(base, "shop/.aftercheck"));
    expect((await cli("shop", "add", "Orders", "--due", "today", ...ADD)).stdout).toContain("Commit it with the change.");
    await cli("web", "add", "Prices", "--due", "today", ...ADD);
    expect((await listProjects(env)).map((project) => [project.name, project.store.isPrivate])).toEqual([
      ["shop", false],
      ["web", true],
    ]);
  });

  it("never takes ~/.aftercheck for a project's own folder", async () => {
    await mkdir(path.join(base, "home/notes"));
    const store = await resolveStore({ cwd: path.join(base, "home/notes"), env });
    expect(store).toMatchObject({ isPrivate: true, root: path.join(base, "home/notes") });
  });

  it("finds a follow-up of another project by its id", async () => {
    await cli("web", "add", "Prices", "--due", "today", ...ADD);
    expect((await cli("oss", "run", "prices")).stdout).toContain("Prices");
    const done = await cli("oss", "done", "prices", "--note", "fine");
    expect(done.stdout).toContain("Closed 2026-12-24-prices: fine");
    expect(done.stdout).toContain(native("Kept privately in ~/.aftercheck/projects/web-"));
    expect(await dueIn("web")).toEqual([]);
    expect((await cli("oss", "done", "nothing-like-this")).stderr).toContain('No follow-up "nothing-like-this"');
  });

  it("moves a project's follow-ups in and out, and never overwrites", async () => {
    await mkdir(path.join(base, "shop/.aftercheck"));
    await writeFile(path.join(base, "shop/.aftercheck/README.md"), "mine");
    await cli("shop", "add", "Orders", "--due", "today", ...ADD);
    expect((await cli("shop", "move", "--private")).stdout).toContain(native("Moved 1 follow-up to ~/.aftercheck/projects/shop-"));
    expect(await readdir(path.join(base, "shop"))).toEqual([".git"]);
    expect(await dueIn("shop-fix")).toEqual(["Orders"]);
    expect((await cli("shop", "move", "--repo")).stdout).toContain("Commit the folder");
    expect(await readFile(path.join(base, "shop/.aftercheck/README.md"), "utf8")).toBe("mine");
    expect(await dueIn("shop")).toEqual(["Orders"]);
    expect((await cli("web", "move", "--private")).code).toBe(2);
    expect((await cli("shop", "move")).code).toBe(2);
  });

  it("is what the MCP tools use too", async () => {
    const tools = createTools({ cwd: path.join(base, "web"), env, fetch: globalThis.fetch, now: () => NOW });
    const call = async (name: string, args: Record<string, unknown>): Promise<string> =>
      (await tools.find((tool) => tool.name === name)?.call(args))?.text ?? "";
    expect(await call("add_followup", { title: "Prices", due: "today", expect: "same" })).toContain("nothing to commit");
    expect(await call("close_followup", { id: "prices" })).toContain("nothing to commit");
  });

  it("the guard covers every folder, except when the agent will come back by itself", async () => {
    const web = path.join(base, "web");
    const says = "Merged. I'll keep an eye on the PR.";
    expect(stopGuard({ last_assistant_message: says, cwd: web }, env, { cwd: "/", now: NOW }).block).toBe(true);
    const transcript = path.join(base, "t.jsonl");
    const entry = { type: "assistant", message: { content: [{ type: "tool_use", name: "ScheduleWakeup", input: {} }] } };
    await writeFile(transcript, `{"type":"user","message":{"content":"Go"}}\n${JSON.stringify(entry)}\n`);
    expect(stopGuard({ last_assistant_message: says, cwd: web, transcript_path: transcript }, env, { cwd: "/", now: NOW })).toEqual({
      block: false,
      why: "the agent scheduled its own return in this turn",
    });
  });
});

async function start(cwd: string): Promise<{ systemMessage?: string; hookSpecificOutput?: { additionalContext: string } }> {
  const run = await cli(cwd, "hook", "session-start");
  return run.stdout ? JSON.parse(run.stdout) : {};
}

describe("session start with the private store", () => {
  beforeEach(async () => {
    await cli("oss", "init", "--private");
    await cli("web", "add", "Prices", "--due", "today", ...ADD);
  });

  it("lists what's due here, and names the other projects", async () => {
    await cli("shop", "add", "Orders", "--due", "today", ...ADD);
    const message = await start("web");
    expect(message.systemMessage).toBe('aftercheck: 1 follow-up is due: "Prices" (due today). Also due: shop (1)');
    expect(message.hookSpecificOutput?.additionalContext).toContain("Also due in other projects: shop (1).");
    expect(message.hookSpecificOutput?.additionalContext).not.toContain("commit");
  });

  it("mentions other projects once a day when nothing is due here", async () => {
    // The test folders are in the temp folder, where the reminder stays quiet, so pretend to be elsewhere.
    const elsewhere = { cwd: "/work/other", env, now: NOW };
    const first = await runCli(["hook", "session-start"], elsewhere);
    expect(JSON.parse(first.stdout)).toEqual({ systemMessage: "aftercheck: due in other projects: web (1). See them with `npx aftercheck next`." });
    expect((await runCli(["hook", "session-start"], elsewhere)).stdout).toBe("");
    expect(await start("oss")).toEqual({});
  });

  it("the plugin's hook starts aftercheck only when something may be due", async () => {
    expect(mayBeDue(env, NOW)).toBe(true);
    expect(mayBeDue(env, new Date("2026-12-20T09:00:00Z"))).toBe(false);
    await cli("web", "done", "prices");
    expect(mayBeDue(env, NOW)).toBe(false);
    const script = fileURLToPath(new URL("../../claude-plugin/scripts/session-start.mjs", import.meta.url));
    // An empty PATH: starting npx would fail, and starting nothing exits cleanly either way.
    const run = spawnSync(process.execPath, [script], { cwd: path.join(base, "web"), env: { ...env, PATH: "" }, encoding: "utf8" });
    expect([run.status, run.stdout, run.stderr]).toEqual([0, "", ""]);
  });
});

it("a repo inside the home folder still finds its own .aftercheck/", async () => {
  const repo = await tempRepo({ ".aftercheck/README.md": "" });
  expect(await resolveStore({ cwd: repo, env: { HOME: path.dirname(repo) } })).toMatchObject({ isPrivate: false, exists: true });
});
