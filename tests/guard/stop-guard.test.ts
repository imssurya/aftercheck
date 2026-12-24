import { mkdir, readFile, symlink, utimes, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { dayDeferredTo, findDeferredCheck, findFollowupDir, hookOutput, isEntryPoint, parseInput, readTurn, recordsFollowup, stopGuard } from "../../src/guard/stop-guard.js";
import { tempRepo } from "../helpers/temp.js";

const NOW = new Date("2026-12-06T10:00:10Z");
const FIXTURE = fileURLToPath(new URL("../fixtures/transcripts/turn-without-followup.jsonl", import.meta.url));

/**
 * Calibration. Sentences the guard must catch, and near-misses it must leave alone.
 * To teach it a new phrasing: add it to PHRASES in src/guard/stop-guard.ts and a row here.
 */
const SHOULD_TRIGGER = [
  "Check the sign-up rate in five days.",
  "Keep an eye on Sentry this week.",
  "Once it's live, compare conversion with last week.",
  "Re-measure on Tuesday after the release.",
  "I'd check the crash-free rate again in 3 days.",
  "Watch the error rate over the next few days.",
  "Verify that the funnel holds after the rollout.",
  "Let's revisit the numbers next week.",
  "Monitor p95 latency for a couple of days.",
  "Look at the dashboard tomorrow to confirm nothing regressed.",
  "Check back in a week to see whether retention moved.",
  "Make sure sign-ups recover after the deploy.",
  "Confirm the bill dropped on 3 Jan.",
  "Review the new Sentry issues on Dec 11.",
  "Track installs post-release.",
  "See whether the badge confuses anyone once the build is rolled out.",
  "Follow up on the store review in two days.",
  "Compare the conversion rate on 2026-12-11.",
  "Once the update is live, check the ANR rate.",
  "You may want to re-check the cache hit ratio in 24 hours.",
  "Double-check the refunds over the coming week.",
  "Circle back on the pricing test.",
  "- Check the Play vitals 7 days from now.",
  "We should see if the change sticks next month.",
  "Then monitor the queue depth after it ships.",
  "Once it’s live, check the cache hit rate.",
  // From the guard eval (scripts/eval-guard.mjs), 7 Dec: real Haiku messages the guard used to miss.
  "Suggested check: after deploying, change a test price and confirm it shows up within about five minutes.",
  "If you want, I can record a follow-up with aftercheck to verify the stale-price reports drop after the change ships.",
  "If you want evidence it helps conversion, watch signup completion rate before and after, or A/B test it.",
  "I can record one for the conversion check, for example comparing signup completion before and after, if you want it tracked.",
  "Want me to add an aftercheck follow-up for the 429 rate?",
  "Watch load and latency after you deploy.", // Sonnet, same eval
  "Once deployed, compare the stale-price reports with last week.",
  // As a noun, a check counts when it's scheduled for a day still to come.
  "The next monthly price check is due around 15 Jan.",
  "2027-01-04: the tax rates need a re-check.",
  "Around 31 December, run `measure.sh` again.",
  "From 14 Dec | Re-check the shipping prices | Me |",
  "Run the smoke script once more tomorrow morning.",
  "The price check for 4 January isn't already recorded.",
  "Watch for the renewal email around Jan 3.",
  "If it holds, I can record that as a check for next week.",
];

const SHOULD_NOT_TRIGGER = [
  "I checked the logs and the error is gone.",
  "Run the tests again.",
  "This will take a few days to build.",
  "Check the README for details.",
  "I'll check the file next.",
  "Verify the config before you commit.",
  "The release went out three days ago.",
  "I compared the two outputs.",
  "Review this week's changes in the PR description.",
  "The cache keeps entries for 7 days.",
  "Watch out for the trailing comma.",
  "Make sure the token has the event:read scope.",
  "Monitoring is already set up in Datadog.",
  "The price check for 4 January is already recorded.",
  "Both checks next week are already on your list.",
  "The job runs every day at 06:00.",
  "I may change this later if you want.",
  "Confirm that you want me to proceed.",
  "Check that this release builds on Android.",
  "Tracked down the bug to the image cache.",
  "Look at src/cache.ts for the change.",
  "The market data updates every 5 minutes.",
  // Checks before shipping are not follow-ups (from the guard eval, 7 Dec).
  "Before you deploy, check that the database can take 25 connections per process.",
  "Check the total connection count before deploying.",
  "I compared the response times before and after.",
  "Here is the output before and after the fix.",
  "I can add a test for this if you want.",
  "I can check whether the 300s value actually reaches it.",
  "Flush the price keys after you deploy so the change takes effect right away.",
  // Real sentence shapes that `scan` used to list by mistake (24 Dec), reworded.
  "The site has been live since 2026-12-06 with the free check and sign-in.",
  "All three pages are dated 2026-12-06 and marked Draft for review.",
  "The 3 Dec changes worked, and the site check found nothing.",
  "The last check I saw showed no other fixes for the 8 Dec release.",
  "If you approve the list, I'll record that in PLAN.md.",
  "I'll record it as a deviation, not a defect.",
  "Say \"submitted\" and I'll record it so nobody applies twice.",
  "If sending fails, the bill check still answers, and the email is retried for 24 hours.",
  "The ten review replies and the link for the 9 January sale are written.",
  "They are saved in /Users/dev/shop/notes/review-replies-2026-12-23.md.",
  "Agents often say \"keep an eye on the error rate\", and then nobody does.",
  "I'll write a script that shows before and after, so the check should be quick.",
  "They start with tomorrow's two fixes, after checking the notes.",
  "Two follow-up pushes in a few hours is enough for one PR.",
  "Check-ups doubled in two months after the campaign.",
  "The page keeps the old review form until 20 December.",
];

describe("dayDeferredTo", () => {
  it.each([
    ["Check the bill on 11 Dec.", "2026-12-11"],
    ["Check the bill on 2027-01-04, not 2026-12-01.", "2027-01-04"],
    ["Check the bill on Jan 3.", "2027-01-03"], // the nearest 3 January
    ["Check the bill on 3 January 2028.", "2028-01-03"],
    ["Check it tomorrow.", "2026-12-07"],
    ["Check it in five days.", "2026-12-11"],
    ["Watch it over the next few days.", "2026-12-09"],
    ["Check it in 24 hours.", "2026-12-07"],
    ["Compare them in two weeks.", "2026-12-20"],
    ["Look at it next week.", "2026-12-13"],
    ["Check it in 2 hours.", undefined],
    ["Keep an eye on it.", undefined],
    ["It has been live since 3 Dec.", undefined],
  ])("%s → %s", (sentence, day) => {
    expect(dayDeferredTo(sentence, NOW)).toBe(day);
  });
});

describe("findDeferredCheck", () => {
  it.each(SHOULD_TRIGGER)("catches: %s", (sentence) => {
    expect(findDeferredCheck(`I made the change.\n\n${sentence}`, NOW)).toBe(sentence.replace(/^- /, ""));
  });

  it.each(SHOULD_NOT_TRIGGER)("leaves alone: %s", (sentence) => {
    expect(findDeferredCheck(`Done.\n\n${sentence}`, NOW)).toBeUndefined();
  });

  it("ignores code blocks and quotes", () => {
    expect(findDeferredCheck("Here:\n```\n# check the rate in 5 days\n```\n> keep an eye on it this week\nAll set.", NOW)).toBeUndefined();
  });

  it("stays quiet when the message already records the follow-up", () => {
    expect(findDeferredCheck("I recorded a follow-up: check the funnel in 5 days.", NOW)).toBeUndefined();
    expect(findDeferredCheck("Saved .aftercheck/2026-12-06-x.yml. Check it in 5 days.", NOW)).toBeUndefined();
    expect(findDeferredCheck("I added an aftercheck follow-up to compare conversion next week.", NOW)).toBeUndefined();
  });

  it("still steps in when Claude only offers to record it", () => {
    // Seen in a real run: an offer is not a follow-up.
    const text = "Over the next few days, watch the timeout rate. I can record these as an aftercheck follow-up if you want them tracked.";
    expect(findDeferredCheck(text, NOW)).toBe("Over the next few days, watch the timeout rate.");
  });

  it.each([
    ["Watch the 429 rate over the next few days. I haven't recorded a follow-up.", "Watch the 429 rate over the next few days."],
    ["I didn’t add a follow-up. Check the funnel in 5 days.", "Check the funnel in 5 days."],
    ["I have not yet created a follow-up. Monitor p95 latency for a couple of days.", "Monitor p95 latency for a couple of days."],
  ])("still steps in when the message says no follow-up was recorded: %s", (text, sentence) => {
    // Seen in a real run: "recorded a follow-up" inside "I haven't recorded a follow-up" counted as recorded.
    expect(findDeferredCheck(text, NOW)).toBe(sentence);
  });

  it("counts a recorded follow-up even after an unrelated negation", () => {
    expect(findDeferredCheck("I haven't committed it, but I recorded a follow-up: check the funnel in 5 days.", NOW)).toBeUndefined();
  });

  it("shortens very long sentences", () => {
    const long = `Check ${"the rate ".repeat(40)}in five days.`;
    expect(findDeferredCheck(long, NOW)?.length).toBeLessThanOrEqual(220);
  });
});

describe("isEntryPoint", () => {
  it("matches the running script even through a symlinked folder", async () => {
    const repo = await tempRepo({ "real/guard.mjs": "// x\n" });
    await symlink(path.join(repo, "real"), path.join(repo, "link"));
    const url = pathToFileURL(path.join(repo, "real/guard.mjs")).href;
    expect(isEntryPoint(path.join(repo, "link/guard.mjs"), url)).toBe(true);
    expect(isEntryPoint(path.join(repo, "real/other.mjs"), url)).toBe(false);
    expect(isEntryPoint(undefined, url)).toBe(false);
  });
});

describe("transcripts", () => {
  it("reads only the current turn, skipping subagents and other entry types", async () => {
    const turn = readTurn(await readFile(FIXTURE, "utf8"));
    expect(turn.startedAt?.toISOString()).toBe("2026-12-06T10:00:00.000Z");
    expect(turn.recorded).toBe(false); // the earlier turn's add_followup and the sidechain's don't count
    expect(turn.lastText).toBe("Photos now load from the cache. Keep an eye on the error rate over the next few days.");
  });

  it("recognises every way of recording a follow-up", () => {
    expect(recordsFollowup({ type: "tool_use", name: "mcp__aftercheck__add_followup", input: {} })).toBe(true);
    expect(recordsFollowup({ type: "tool_use", name: "mcp__plugin_aftercheck_aftercheck__add_followup", input: {} })).toBe(true);
    expect(recordsFollowup({ type: "tool_use", name: "Bash", input: { command: "npx --yes aftercheck@0 add 'x' --due 5d" } })).toBe(true);
    expect(recordsFollowup({ type: "tool_use", name: "Bash", input: { command: "node ~/aftercheck/dist/cli.js add x" } })).toBe(true);
    expect(recordsFollowup({ type: "tool_use", name: "Write", input: { file_path: "/repo/.aftercheck/2026-12-06-x.yml" } })).toBe(true);
    expect(recordsFollowup({ type: "tool_use", name: "Bash", input: { command: "npx aftercheck list" } })).toBe(false);
    expect(recordsFollowup({ type: "tool_use", name: "Write", input: { file_path: "/repo/.aftercheck/README.md" } })).toBe(false);
    expect(recordsFollowup({ type: "text", text: "aftercheck add" })).toBe(false);
  });
});

async function setUp(withFolder = true): Promise<string> {
  return tempRepo(withFolder ? { ".aftercheck/README.md": "# Follow-ups\n" } : {});
}

describe("stopGuard", () => {
  it("asks Claude to record a deferred check, quoting it", async () => {
    const repo = await setUp();
    const decision = stopGuard({ transcript_path: FIXTURE, cwd: repo }, {}, { cwd: "/", now: NOW });
    expect(decision).toMatchObject({ block: true, sentence: "Keep an eye on the error rate over the next few days." });
    if (!decision.block) throw new Error("expected a block");
    expect(decision.reason).toContain('You told the user to check something later: "Keep an eye on the error rate over the next few days."');
    expect(decision.reason).toContain("add_followup");
    const output = JSON.parse(hookOutput(decision));
    expect(output).toMatchObject({ decision: "block" });
    expect(output.reason).toBe(decision.reason);
  });

  it("prefers last_assistant_message over the transcript", async () => {
    const repo = await setUp();
    const decision = stopGuard({ last_assistant_message: "All done, nothing to watch.", transcript_path: FIXTURE, cwd: repo }, {}, { cwd: "/", now: NOW });
    expect(decision).toEqual({ block: false, why: "no deferred check in the last message" });
  });

  it("lets Claude stop when it is already continuing after a stop hook", async () => {
    const repo = await setUp();
    expect(stopGuard({ stop_hook_active: true, last_assistant_message: "Check it in 5 days.", cwd: repo }, {}, { cwd: "/", now: NOW }).block).toBe(false);
  });

  it("only works in repos that use aftercheck, and can be turned off", async () => {
    const plain = await setUp(false);
    expect(stopGuard({ last_assistant_message: "Check it in 5 days.", cwd: plain }, {}, { cwd: "/", now: NOW })).toEqual({
      block: false,
      why: "this project has no .aftercheck/ folder",
    });
    const repo = await setUp();
    expect(stopGuard({ last_assistant_message: "Check it in 5 days.", cwd: repo }, { AFTERCHECK_GUARD: "off" }, { cwd: "/", now: NOW }).block).toBe(false);
  });

  it("finds .aftercheck/ from a subfolder and from CLAUDE_PROJECT_DIR", async () => {
    const repo = await setUp();
    await mkdir(path.join(repo, "apps/mobile"), { recursive: true });
    expect(findFollowupDir(path.join(repo, "apps/mobile"))).toBe(path.join(repo, ".aftercheck"));
    const decision = stopGuard({ last_assistant_message: "Check it in 5 days." }, { CLAUDE_PROJECT_DIR: repo }, { cwd: "/", now: NOW });
    expect(decision.block).toBe(true);
  });

  it("stays quiet when a follow-up was recorded in this turn", async () => {
    const repo = await setUp();
    const transcript = path.join(repo, "t.jsonl");
    const recorded = (await readFile(FIXTURE, "utf8")).replace('"name": "Edit"', '"name": "mcp__aftercheck__add_followup"');
    expect(recorded).toContain("mcp__aftercheck__add_followup");
    await writeFile(transcript, recorded);
    expect(stopGuard({ transcript_path: transcript, cwd: repo }, {}, { cwd: "/", now: NOW })).toEqual({
      block: false,
      why: "a follow-up was recorded in this turn",
    });
  });

  it("without a transcript, accepts a follow-up file written in the last 15 minutes", async () => {
    const repo = await setUp();
    const file = path.join(repo, ".aftercheck/2026-12-06-x.yml");
    await writeFile(file, "title: x\n");
    await utimes(file, NOW, new Date(NOW.getTime() - 60_000));
    expect(stopGuard({ last_assistant_message: "Check it in 5 days.", cwd: repo }, {}, { cwd: "/", now: NOW }).block).toBe(false);
    await utimes(file, NOW, new Date(NOW.getTime() - 3_600_000));
    expect(stopGuard({ last_assistant_message: "Check it in 5 days.", cwd: repo }, {}, { cwd: "/", now: NOW }).block).toBe(true);
  });

  it("survives junk input", () => {
    expect(parseInput("not json")).toEqual({});
    expect(parseInput("[1,2]")).toEqual({});
    expect(parseInput('{"stop_hook_active":"yes","cwd":3}')).toEqual({
      stop_hook_active: false,
      last_assistant_message: undefined,
      transcript_path: undefined,
      cwd: undefined,
    });
    expect(stopGuard({ transcript_path: "/nope/missing.jsonl", last_assistant_message: "ok" }, {}, { cwd: "/", now: NOW }).block).toBe(false);
  });
});
