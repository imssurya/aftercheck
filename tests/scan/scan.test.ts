import { chmod, symlink, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import zlib from "node:zlib";
import { describe, expect, it } from "vitest";
import { projectFolderName } from "../../src/scan/sessions.js";
import { runCli } from "../helpers/cli.js";
import type { CliRun } from "../helpers/cli.js";
import { tempFolder, tempRepo } from "../helpers/temp.js";

const NOW = new Date("2026-12-23T09:00:00Z");
const REPO = path.resolve("/work/dev/shop");

interface TurnSpec {
  day: string;
  says: string;
  runs?: string;
  cwd?: string;
  sidechain?: boolean;
}

/** A Claude Code transcript: one prompt and one answer per turn. */
function transcript(...turns: TurnSpec[]): string {
  return turns
    .flatMap(({ day, says, runs, cwd = REPO, sidechain = false }) => {
      const common = { timestamp: `${day}T10:00:00Z`, cwd, isSidechain: sidechain };
      const content: unknown[] = runs ? [{ type: "tool_use", name: "Bash", input: { command: runs } }] : [];
      return [
        { type: "user", message: { content: "Do it" }, ...common },
        { type: "assistant", message: { content: [...content, { type: "text", text: says }] }, ...common },
      ];
    })
    .map((entry) => JSON.stringify(entry))
    .join("\n");
}

async function scanWith(sessions: Record<string, string>, args: string[] = [], ask?: (question: string) => Promise<string>): Promise<CliRun> {
  const config = await tempRepo(Object.fromEntries(Object.entries(sessions).map(([name, text]) => [`projects/${name}.jsonl`, `${text}\n{"type":"user","cut`])));
  return runCli(["scan", ...args], { cwd: REPO, now: NOW, env: { CLAUDE_CONFIG_DIR: config }, ask });
}

/** The letter each found sentence ends with. */
function letters(run: CliRun): string[] {
  return JSON.parse(run.stdout)
    .forgotten.map((item: { sentence: string }) => item.sentence.at(-2))
    .toSorted();
}

const HERE = projectFolderName(REPO);

function texts(items: readonly { text: string }[]): string[] {
  return items.map(({ text }) => text);
}

function followup(title: string, due: string, status = "open"): string {
  return `title: ${title}\ndue: ${due}\nexpect: Fine\nstatus: ${status}\ncreated: 2026-12-10\n`;
}

function line(entry: object): string {
  return JSON.stringify({ timestamp: "2026-12-22T10:00:00Z", cwd: REPO, ...entry });
}

describe("aftercheck scan", () => {
  it("lists checks that were put off and never recorded, the newest first", async () => {
    const result = await scanWith({
      [`${HERE}/s1`]: transcript(
        { day: "2026-12-20", says: "Merged. Check the invoices on 4 January.", runs: "gh pr merge 12" },
        { day: "2026-12-21", says: "Merged. Check the sign-up rate in 5 days." },
        { day: "2026-12-22", says: "You could review the copy after the release." },
      ),
    });
    expect(result.stdout).toContain("Read 1 Claude Code chat from the last 14 days.");
    expect(result.stdout).toContain("2 things are waiting for you in this project.");
    expect(result.stdout).toContain("- Check the sign-up rate in 5 days.  (a check for 2026-12-26, not recorded)");
    expect(result.stdout.indexOf("sign-up rate")).toBeLessThan(result.stdout.indexOf("Check the invoices"));
    expect(result.stdout).not.toContain("review the copy");
    expect(result.stdout).toContain("npx aftercheck scan --pick");
    expect(result.stdout).toContain("npx aftercheck --yes");
  });

  it("folds a check once its day has passed, or it had none, and the user went on", async () => {
    const sessions = {
      [`${HERE}/s1`]: transcript({ day: "2026-12-18", says: "Check the crash rate tomorrow." }, { day: "2026-12-19", says: "Keep an eye on the queue length." }, { day: "2026-12-19", says: "Compare the bills on 4 January." }),
      [`${HERE}/s2`]: transcript({ day: "2026-12-20", says: "Pushed. Keep an eye on the error rate." }),
      [`${HERE}-web/s3`]: transcript({ day: "2026-12-22", says: "Done.", cwd: path.resolve("/work/dev/blog") }),
    };
    const { waiting, earlier } = JSON.parse((await scanWith(sessions, ["--json"])).stdout);
    expect(texts(waiting)).toEqual(["Keep an eye on the error rate.", "Compare the bills on 4 January."]);
    expect(texts(earlier)).toEqual(["Keep an eye on the queue length.", "Check the crash rate tomorrow."]);
    const { stdout } = await scanWith(sessions);
    expect(stdout).toContain("2 older, probably settled: npx aftercheck scan --all");
    expect(stdout).not.toContain("queue length");
    expect((await scanWith(sessions, ["--all"])).stdout).toMatch(/Older {2}\(you've had a newer chat there since[^]*queue length/);
  });

  it("leaves out what's recorded, open or closed, however the agent names it", async () => {
    const repo = await tempRepo({
      ".aftercheck/a.yml": followup("Prices are current", "2027-01-04"),
      ".aftercheck/b.yml": followup("Decide about the ads", "2026-12-28", "done"),
      ".aftercheck/c.yml": followup("The upload queue stays short", "2027-02-01"),
    });
    const config = await tempRepo({
      [`projects/${projectFolderName(repo)}/s1.jsonl`]: transcript(
        ...["Re-check the numbers on 4 January.", "I'll finish the notes after the 28 December check.", "Pushed. Keep an eye on the upload queue.", "The check for 9 January is already recorded.", "Check the invoices on 9 January."].map(
          (says) => ({ day: "2026-12-22", says, cwd: repo }),
        ),
      ),
    });
    const run = await runCli(["scan", "--json"], { cwd: repo, now: NOW, env: { CLAUDE_CONFIG_DIR: config } });
    expect(JSON.parse(run.stdout).forgotten).toMatchObject([{ sentence: "Check the invoices on 9 January." }]);
  });

  it("isn't sure about a sentence that doesn't say what to check", async () => {
    const run = await scanWith({ [`${HERE}/s1`]: transcript({ day: "2026-12-22", says: "Check them again on December 29." }) }, ["--json"]);
    expect(JSON.parse(run.stdout)).toMatchObject({ forgotten: [{ confidence: "maybe" }], waiting: [] });
  });

  it("reads a table's row as a list", async () => {
    const run = await scanWith({ [`${HERE}/s1`]: transcript({ day: "2026-12-22", says: "| 4 January | **Re-check** the prices | Me |" }) });
    expect(run.stdout).toContain("- 4 January, Re-check the prices, Me  (a check for 2027-01-04, not recorded)");
  });

  it("finds the prompts and answers among long tool output", async () => {
    const long = "x".repeat(5_000_000);
    const text = [
      line({ type: "user", message: { content: "Do it" } }),
      line({ type: "user", message: { content: [{ type: "tool_result", content: `"type":"assistant" ${long}` }] } }),
      line({ message: { content: [{ type: "text", text: `${long}. Check the prices on 4 January.` }] }, type: "assistant" }),
      line({ type: "progress", text: `Check the invoices on 9 January. ${long}` }),
    ].join("\n");
    const run = await scanWith({ [`${HERE}/s1`]: text }, ["--json"]);
    expect(JSON.parse(run.stdout)).toMatchObject({ turns: 1, forgotten: [{ sentence: "Check the prices on 4 January." }] });
  });

  it("lists a check once, however often it was said, with the day it was for", async () => {
    const result = await scanWith({
      [`${HERE}/s1`]: transcript(
        { day: "2026-12-18", says: "The plan still waits for the price re-check due 2027-01-04." },
        { day: "2026-12-20", says: "Check the invoice on 4 Jan." },
      ),
      [`${HERE}/s2`]: transcript({ day: "2026-12-22", says: "Re-check our prices on 4 January." }),
    });
    expect(result.stdout).toContain("2 things are waiting for you");
    expect(result.stdout).toContain("- Re-check our prices on 4 January.  (a check for 2027-01-04, not recorded)\n  Claude, yesterday");
    expect(result.stdout).toContain("- Check the invoice on 4 Jan.  (a check for 2027-01-04, not recorded)\n  Claude, 3 days ago");
  });

  it("leaves out what was recorded then or later, subagents, and old turns", async () => {
    const result = await scanWith(
      {
        [`${HERE}/s1`]: transcript(
          { day: "2026-10-01", says: "Keep an eye on the old thing." },
          { day: "2026-12-20", says: "Keep an eye on the error rate." },
          { day: "2026-12-20", says: "Keep an eye on the subagent.", sidechain: true },
          { day: "2026-12-21", says: "Recorded.", runs: "npx aftercheck add 'Error rate' --due 5d" },
        ),
      },
      ["--json"],
    );
    expect(JSON.parse(result.stdout)).toEqual({ days: 14, sessions: 1, agents: { claude: 1 }, turns: 2, recorded: 1, forgotten: [], waiting: [], earlier: [] });
  });

  it("stays in this repo unless asked, and tells look-alike folders apart", async () => {
    const sessions = {
      [`${HERE}/s1`]: transcript({ day: "2026-12-20", says: "Keep an eye on A." }),
      [`${HERE}-web/s2`]: transcript({ day: "2026-12-20", says: "Keep an eye on B.", cwd: `${REPO}/web` }),
      [`${HERE}-old/s3`]: transcript({ day: "2026-12-20", says: "Keep an eye on C.", cwd: `${REPO}-old` }),
      "-tmp-x/s4": transcript({ day: "2026-12-20", says: "Keep an eye on D.", cwd: "/tmp/x" }),
    };
    expect(letters(await scanWith(sessions, ["--json"]))).toEqual(["A", "B"]);
    expect(letters(await scanWith(sessions, ["--json", "--all-projects"]))).toEqual(["A", "B", "C"]);
  });

  it("hides tokens, and says so when there is nothing to read", async () => {
    const found = await scanWith({ [`${HERE}/s1`]: transcript({ day: "2026-12-20", says: "Keep an eye on the ghp_abcdefghijklmnopqrstuv token." }) });
    expect(found.stdout).toContain("Keep an eye on the [redacted] token");
    const long = `Check on 4 January that ${"the new list of orders for the shop ".repeat(4)}opens postgres://admin:hunter2secretlongpassword@db.example.com/app quickly.`;
    const cut = await scanWith({ [`${HERE}/s1`]: transcript({ day: "2026-12-20", says: long }) });
    expect(cut.stdout).toContain("postgres://admin:[redacted]@");
    expect(cut.stdout).not.toContain("hunter2");
    expect((await scanWith({})).stdout).toContain("No Claude Code, Codex or Gemini CLI chats in this project in the last 14 days.");
    expect((await scanWith({}, ["--days", "0"])).code).toBe(2);
  });

  it("skips transcripts that weren't touched since the cutoff", async () => {
    const config = await tempRepo({ [`projects/${HERE}/s1.jsonl`]: "" });
    const file = path.join(config, `projects/${HERE}/s1.jsonl`);
    await writeFile(file, transcript({ day: "2026-12-20", says: "Keep an eye on A." }));
    await utimes(file, new Date("2026-10-01"), new Date("2026-10-01"));
    expect((await runCli(["scan"], { cwd: REPO, now: NOW, env: { CLAUDE_CONFIG_DIR: config } })).stdout).toContain("No Claude Code, Codex or Gemini CLI chats");
  });

  it("skips a chat that isn't there any more", async () => {
    const config = await tempRepo({ [`projects/${HERE}/s1.jsonl`]: transcript({ day: "2026-12-20", says: "Keep an eye on A." }) });
    await symlink(path.join(config, "gone"), path.join(config, `projects/${HERE}/s2.jsonl`));
    expect(letters(await runCli(["scan", "--json"], { cwd: REPO, now: NOW, env: { CLAUDE_CONFIG_DIR: config } }))).toEqual(["A"]);
  });

  it("still knows how a chat ended after /model or another command of Claude Code itself", async () => {
    const chat = [
      transcript({ day: "2026-12-22", says: "Merged.\n\nWaiting on you:\n- Test the upload on a phone" }),
      line({ type: "user", message: { content: "<command-name>/model</command-name>\n<command-message>model</command-message>" } }),
      line({ type: "user", message: { content: "<local-command-stdout>Set model to Opus</local-command-stdout>" } }),
    ].join("\n");
    expect(texts(JSON.parse((await scanWith({ [`${HERE}/s1`]: chat }, ["--json"])).stdout).waiting)).toEqual(["Test the upload on a phone"]);
    const summary = line({ type: "user", isCompactSummary: true, message: { content: "This session is being continued from a previous conversation." } });
    expect(texts(JSON.parse((await scanWith({ [`${HERE}/s1`]: `${chat}\n${summary}` }, ["--json"])).stdout).waiting)).toEqual(["Test the upload on a phone"]);
    // Claude does answer a command someone wrote. What it said before that still counts.
    const own = [
      transcript({ day: "2026-12-22", says: "Merged. Check the prices on 4 January." }),
      line({ type: "user", message: { content: "<command-name>/summary</command-name>" } }),
      line({ type: "assistant", message: { content: [{ type: "text", text: "Waiting on you:\n- Test the upload on a phone" }] } }),
      line({ type: "assistant", message: { model: "<synthetic>", content: [{ type: "text", text: "No response requested." }] } }),
    ].join("\n");
    expect(texts(JSON.parse((await scanWith({ [`${HERE}/s1`]: own }, ["--json"])).stdout).waiting).toSorted()).toEqual(["Check the prices on 4 January.", "Test the upload on a phone"]);
  });

  it("--days also counts for what a chat left, and a check gets the repo's name", async () => {
    const old = { [`${HERE}/s1`]: transcript({ day: "2026-12-03", says: "Merged.\n\nWaiting on you:\n- Test the upload on a phone" }) };
    expect(texts(JSON.parse((await scanWith(old, ["--days", "60", "--json"])).stdout).waiting)).toEqual(["Test the upload on a phone"]);
    const repo = await tempRepo({ "api/x": "" });
    const cwd = path.join(repo, "api");
    const chats = { [`${projectFolderName(cwd)}/s1`]: transcript({ day: "2026-12-22", says: "Check the prices on 4 January.", cwd }) };
    const config = await tempRepo(Object.fromEntries(Object.entries(chats).map(([name, text]) => [`projects/${name}.jsonl`, text])));
    const { waiting } = JSON.parse((await runCli(["scan", "--json"], { cwd: repo, now: NOW, env: { CLAUDE_CONFIG_DIR: config } })).stdout);
    expect(waiting).toMatchObject([{ project: path.basename(repo) }]);
  });

  it("--review counts how often the person agrees", async () => {
    const sessions = {
      [`${HERE}/s1`]: transcript({ day: "2026-12-20", says: "Keep an eye on the prices." }, { day: "2026-12-20", says: "Keep an eye on the invoices." }),
    };
    const result = await scanWith(sessions, ["--review", "5"], (question) => Promise.resolve(question.includes("prices") ? "y" : "n"));
    expect(result.stdout).toContain("Right: 1 of 2 (50%).");
    expect((await scanWith(sessions, ["--review", "5"])).stderr).toContain("needs a terminal");
  });
});

const DAY = ".codex/sessions/2026/12/20";

/** A Codex session with one turn. */
function codex(meta: object, says: string, call?: object): string {
  return [
    { timestamp: "2026-12-20T10:00:00Z", type: "session_meta", payload: { id: "codex-1", cwd: REPO, source: "cli", ...meta } },
    { timestamp: "2026-12-20T10:00:01Z", type: "event_msg", payload: { type: "task_started" } },
    ...(call ? [{ timestamp: "2026-12-20T10:00:02Z", type: "response_item", payload: { type: "function_call", ...call } }] : []),
    { timestamp: "2026-12-20T10:00:03Z", type: "response_item", payload: { type: "function_call_output", output: "Keep an eye on O." } },
    { timestamp: "2026-12-20T10:00:04Z", type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: `Merged. ${says}` }] } },
  ]
    .map((entry) => JSON.stringify(entry))
    .join("\n");
}

function gemini(...entries: object[]): string {
  return [{ sessionId: "gemini-1", projectHash: "x", kind: "main" }, ...entries].map((entry) => JSON.stringify(entry)).join("\n");
}

function user(id: string): object {
  return { id, timestamp: "2026-12-21T10:00:00Z", type: "user", content: [{ text: "Do it" }] };
}

function answer(id: string, says: string): object {
  return { id, timestamp: "2026-12-21T10:01:00Z", type: "gemini", content: `Merged. ${says}` };
}

async function scanHome(files: Record<string, string>, args: string[] = []): Promise<CliRun> {
  return runCli(["scan", ...args], { cwd: REPO, now: NOW, env: { HOME: await tempFolder(files) } });
}

describe("aftercheck scan with other agents", () => {
  it("reads Codex and Gemini CLI sessions, and says how to go back to each", async () => {
    const repo = await tempFolder();
    const result = await runCli(["scan"], {
      cwd: repo,
      now: NOW,
      env: {
        HOME: await tempFolder({
          [`${DAY}/rollout-2026-12-20T10-00-00-codex-1.jsonl`]: codex({ cwd: repo }, "Check the prices on 4 January."),
          ".gemini/tmp/shop/.project_root": repo,
          ".gemini/tmp/shop/chats/session-1.jsonl": gemini(user("1"), answer("2", "Check the invoices on 5 January.")),
          [`.claude/projects/${projectFolderName(repo)}/s1.jsonl`]: transcript({ day: "2026-12-22", says: "Check the crash rate on 6 January.", cwd: repo }),
        }),
      },
    });
    expect(result.stdout).toContain("Read 3 chats (1 Claude Code, 1 Codex, 1 Gemini CLI) from the last 14 days.");
    expect(result.stdout).toMatch(/Check the prices on 4 January\..*\n {2}Codex, 3 days ago\n {2}cd '.*'(?: &&|;) \S*codex'? resume codex-1\n/);
    expect(result.stdout).toMatch(/Check the invoices on 5 January\..*\n {2}Gemini, 2 days ago\n {2}cd '.*'(?: &&|;) gemini --resume gemini-1\n/);
    expect(result.stdout).toMatch(/Check the crash rate on 6 January\..*\n {2}Claude, yesterday\n {2}cd '.*'(?: &&|;) claude --resume s1\n/);
  });

  it.skipIf(typeof zlib.createZstdDecompress !== "function")("skips a compressed Codex chat it can't read", async () => {
    const home = await tempFolder({ [`${DAY}/rollout-1.jsonl`]: codex({}, "Keep an eye on A."), [`${DAY}/rollout-2.jsonl.zst`]: "not zstd" });
    await chmod(path.join(home, DAY, "rollout-2.jsonl.zst"), 0o000);
    expect(letters(await runCli(["scan", "--json"], { cwd: REPO, now: NOW, env: { HOME: home } }))).toEqual(["A"]);
  });

  it("leaves out Codex subagents, other projects and what was recorded", async () => {
    const record = { name: "add_followup", namespace: "mcp__aftercheck", arguments: "{}" };
    const files = {
      [`${DAY}/rollout-1.jsonl`]: codex({ thread_source: "subagent" }, "Keep an eye on A."),
      [`${DAY}/rollout-2.jsonl`]: codex({ source: { subagent: "review" } }, "Keep an eye on B."),
      [`${DAY}/rollout-3.jsonl`]: codex({ cwd: path.resolve("/work/dev/blog") }, "Keep an eye on C."),
      [`${DAY}/rollout-4.jsonl`]: codex({}, "Keep an eye on D.", record),
      ".codex/archived_sessions/rollout-5.jsonl": codex({}, "Keep an eye on E."),
    };
    expect(letters(await scanHome(files, ["--json"]))).toEqual(["E"]);
    expect(letters(await scanHome(files, ["--json", "--all-projects"]))).toEqual(["C", "E"]);
  });

  it("follows a Gemini CLI chat that went back or was written again", async () => {
    const result = await scanHome(
      {
        ".gemini/tmp/shop/.project_root": `${REPO}\n`,
        ".gemini/tmp/shop/chats/session-1.jsonl": gemini(
          user("1"),
          answer("2", "Keep an eye on A."),
          user("3"),
          answer("4", "Keep an eye on B."),
          { $rewindTo: "3" },
          { $set: { lastUpdated: "x" } },
          answer("2", "Keep an eye on C."),
        ),
        ".gemini/tmp/gone/chats/session-2.jsonl": gemini(user("1"), answer("2", "Keep an eye on D.")),
      },
      ["--json", "--all-projects"],
    );
    expect(letters(result)).toEqual(["C"]);
  });

  it.runIf(typeof zlib.zstdCompressSync === "function")("reads the sessions Codex has compressed", async () => {
    const home = await tempFolder({ [`${DAY}/x`]: "", [`${DAY}/rollout-bad.jsonl.zst`]: "not zstd" });
    await writeFile(path.join(home, DAY, "rollout-1.jsonl.zst"), zlib.zstdCompressSync(codex({}, "Keep an eye on A.")));
    expect(letters(await runCli(["scan", "--json"], { cwd: REPO, now: NOW, env: { HOME: home } }))).toEqual(["A"]);
  });
});
