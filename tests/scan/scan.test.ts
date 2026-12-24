import { utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { projectFolderName } from "../../src/scan/scan.js";
import { runCli } from "../helpers/cli.js";
import type { CliRun } from "../helpers/cli.js";
import { tempRepo } from "../helpers/temp.js";

const NOW = new Date("2026-12-23T09:00:00Z");
const REPO = "/home/dev/shop";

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

describe("aftercheck scan", () => {
  it("lists checks that were put off and never recorded, the certain ones first", async () => {
    const result = await scanWith({
      [`${HERE}/s1`]: transcript(
        { day: "2026-12-20", says: "Shipped. Keep an eye on the error rate." },
        { day: "2026-12-21", says: "Merged. Check the sign-up rate in 5 days.", runs: "gh pr merge 12" },
        { day: "2026-12-22", says: "You could review the copy after the release." },
        { day: "2026-12-22", says: "All done." },
      ),
    });
    expect(result.stdout).toContain("Your agent put off 2 checks in this repo and never recorded them.");
    expect(result.stdout).toContain("1 Claude Code session, last 30 days; 0 turns recorded");
    expect(result.stdout.indexOf("2026-12-21  Check the sign-up rate in 5 days.")).toBeLessThan(result.stdout.indexOf("2026-12-20  Keep an eye on"));
    expect(result.stdout).toContain("claude --resume s1");
    expect(result.stdout).not.toContain("review the copy");
    expect(result.stdout).toContain("1 less certain: add --all to see them.");
    expect(result.stdout).toContain("npx aftercheck init");
  });

  it("lists a check once, however often it was said, with the day it was for", async () => {
    const result = await scanWith({
      [`${HERE}/s1`]: transcript(
        { day: "2026-12-18", says: "The plan still waits for the price re-check due 2027-01-04." },
        { day: "2026-12-20", says: "Check the invoice on 4 Jan." },
      ),
      [`${HERE}/s2`]: transcript({ day: "2026-12-22", says: "Re-check our prices on 4 January." }),
    });
    expect(result.stdout).toContain("Your agent put off 2 checks");
    expect(result.stdout).toContain("2026-12-22  Re-check our prices on 4 January.\n              for 2027-01-04, said 2 times, claude --resume s2");
    expect(result.stdout).toContain("2026-12-20  Check the invoice on 4 Jan.\n              for 2027-01-04, claude --resume s1");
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
    expect(JSON.parse(result.stdout)).toEqual({ days: 30, sessions: 1, turns: 2, recorded: 1, forgotten: [] });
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
    const found = await scanWith({ [`${HERE}/s1`]: transcript({ day: "2026-12-20", says: "Keep an eye on ghp_abcdefghijklmnopqrstuv." }) });
    expect(found.stdout).toContain("Keep an eye on [redacted]");
    expect((await scanWith({})).stdout).toContain("No Claude Code sessions in this repo in the last 30 days.");
    expect((await scanWith({}, ["--days", "0"])).code).toBe(2);
  });

  it("skips transcripts that weren't touched since the cutoff", async () => {
    const config = await tempRepo({ [`projects/${HERE}/s1.jsonl`]: "" });
    const file = path.join(config, `projects/${HERE}/s1.jsonl`);
    await writeFile(file, transcript({ day: "2026-12-20", says: "Keep an eye on A." }));
    await utimes(file, new Date("2026-10-01"), new Date("2026-10-01"));
    expect((await runCli(["scan"], { cwd: REPO, now: NOW, env: { CLAUDE_CONFIG_DIR: config } })).stdout).toContain("No Claude Code sessions");
  });

  it("--review counts how often the person agrees", async () => {
    const sessions = {
      [`${HERE}/s1`]: transcript({ day: "2026-12-20", says: "Keep an eye on A." }, { day: "2026-12-20", says: "Keep an eye on B." }),
    };
    const result = await scanWith(sessions, ["--review", "5"], (question) => Promise.resolve(question.includes("on A") ? "y" : "n"));
    expect(result.stdout).toContain("Right: 1 of 2 (50%).");
    expect((await scanWith(sessions, ["--review", "5"])).stderr).toContain("needs a terminal");
  });
});
