import { readFile } from "node:fs/promises";
import { beforeEach, describe, expect, it } from "vitest";
import { addFollowup, closeFollowup, closeNotified, recordResult, snoozeFollowup, tickItems } from "../../src/core/actions.js";
import { addInterval, resolveDate } from "../../src/core/dates.js";
import { renderMarkdown, renderText } from "../../src/core/report.js";
import { runFollowup } from "../../src/core/runner.js";
import { loadFollowups, parseFollowup, resolveStore } from "../../src/core/store.js";
import type { Store } from "../../src/core/store.js";
import { fixtureFetch } from "../helpers/fixture-fetch.js";
import { tempRepo } from "../helpers/temp.js";

const CHECK = { source: "agent", measure: "Sign-ups per day (after, baseline)", run: "./measure.sh", pass: "after >= baseline * 0.9" };

let store: Store;

beforeEach(async () => {
  const cwd = await tempRepo();
  store = { ...(await resolveStore({ cwd })), exists: true };
});

function at(day: string): { fetch: typeof fetch; env: Record<string, string>; now: Date } {
  return { fetch: fixtureFetch([]).fetch, env: {}, now: new Date(`${day}T09:00:00Z`) };
}

describe("addInterval", () => {
  it.each([
    ["2026-12-24", "7d", 1, "2026-12-31"],
    ["2026-12-24", "2w", 2, "2027-01-21"],
    ["2026-12-24", "1mo", 1, "2027-01-24"],
    ["2027-01-31", "1mo", 1, "2027-02-28"],
    ["2027-01-31", "1mo", 2, "2027-03-31"],
    ["2026-11-30", "3mo", 1, "2027-02-28"],
  ])("%s + %s × %i = %s", (date, interval, count, expected) => {
    expect(addInterval(date, interval, count)).toBe(expected);
  });

  it("also works as a due date, and refuses anything else", () => {
    expect(resolveDate("1mo", "2026-12-24")).toBe("2027-01-24");
    expect(() => addInterval("2026-12-24", "0d")).toThrow("not an interval");
    expect(() => addInterval("2026-12-24", "1y")).toThrow("not an interval");
  });
});

describe("a repeating follow-up", () => {
  const input = { title: "Sign-ups hold", due: "2026-12-11", expect: "Within 10%", repeat: "7d", times: 3, checks: [CHECK], change: { shipped: "2026-12-04" } };

  it("keeps the result of every round, moves the date on, and ends after the last", async () => {
    await addFollowup(store, input, "2026-12-04");
    await recordResult(store, "sign-ups", { values: { after: 95, baseline: 100 }, evidence: "Dashboard, 4–11 Dec" }, at("2026-12-11").now);
    const first = await closeFollowup(store, "sign-ups", { today: "2026-12-11", note: "Steady" });
    expect(first.data).toMatchObject({ status: "open", due: "2026-12-18" });
    expect(first.data.checks[0]).not.toHaveProperty("results");

    await recordResult(store, "sign-ups", { values: { after: 80, baseline: 100 }, evidence: "Dashboard, 11–18 Dec" }, at("2026-12-18").now);
    const second = await closeFollowup(store, "sign-ups", { today: "2026-12-18", note: "Dropped off" });
    expect(second.data).toMatchObject({ status: "open", due: "2026-12-25" });
    expect(second.data.history).toMatchObject([
      { due: "2026-12-11", closed: "2026-12-11", result: "pass", note: "Steady", readings: [{ check: 1, values: { after: 95, baseline: 100 } }] },
      { due: "2026-12-18", closed: "2026-12-18", result: "fail", note: "Dropped off", readings: [{ check: 1, values: { after: 80, baseline: 100 } }] },
    ]);

    const last = await closeFollowup(store, "sign-ups", { today: "2026-12-25", result: "pass", note: "Back to normal" });
    expect(last.data).toMatchObject({ status: "done", closed: "2026-12-25", result: "pass", note: "Back to normal" });
    expect(last.data.history).toHaveLength(2);
    expect((await loadFollowups(store)).problems).toEqual([]);
  });

  it("measures each round from the last one, against the time before the change", async () => {
    await addFollowup(store, input, "2026-12-04");
    await closeFollowup(store, "sign-ups", { today: "2026-12-11", result: "pass", note: "Steady" });
    const [followup] = (await loadFollowups(store)).followups;
    if (!followup) throw new Error("not found");
    const report = await runFollowup(followup, at("2026-12-18"));
    expect(report.checks[0]?.window).toMatchObject({
      after: { from: "2026-12-11T00:00:00.000Z" },
      baseline: { to: "2026-12-04T00:00:00.000Z" },
    });
    expect(renderText(report)).toContain("due 2026-12-18 (2 of 3)");
    expect(renderText(report)).toContain("earlier: 2026-12-11 pass: Steady");
    expect(renderText(report)).toContain("command: ./measure.sh (for you to run in the project's folder, after a look at what it does)");
    expect(renderMarkdown(report)).toContain("**Earlier:**\n- 2026-12-11 pass: Steady");
  });

  it("skips the rounds nobody looked at, and a snooze moves only one round", async () => {
    await addFollowup(store, { ...input, times: undefined }, "2026-12-04");
    expect((await closeFollowup(store, "sign-ups", { today: "2026-12-27" })).data.due).toBe("2027-01-01");
    await snoozeFollowup(store, "sign-ups", { until: "2027-01-03", today: "2026-12-27" });
    expect((await closeFollowup(store, "sign-ups", { today: "2027-01-03" })).data.due).toBe("2027-01-08");
  });

  it("clears the checklist for the next round", async () => {
    await addFollowup(store, { title: "Bill", due: "2027-01-05", expect: "Under $20", repeat: "1mo", checklist: ["Open the bill"] }, "2026-12-24");
    await tickItems(store, "bill", [1]);
    const closed = await closeFollowup(store, "bill", { today: "2027-01-05" });
    expect(closed.data).toMatchObject({ due: "2027-02-05", checks: [{ items: [{ text: "Open the bill", done: false }] }] });
    expect(closed.data.history[0]?.result).toBeUndefined();
  });

  it("stops when it's dropped", async () => {
    await addFollowup(store, input, "2026-12-04");
    const dropped = await closeFollowup(store, "sign-ups", { today: "2026-12-11", result: "dropped", note: "Feature removed" });
    expect(dropped.data).toMatchObject({ status: "done", result: "dropped", history: [] });
  });

  it("gives each round its own GitHub issue, and closes the finished round's", async () => {
    await addFollowup(store, { ...input, notify: ["github-issue"] }, "2026-12-04");
    const { data, id, path } = await closeFollowup(store, "sign-ups", { today: "2026-12-11", result: "pass", note: "Steady" });
    const report = await runFollowup({ id, path, data }, at("2026-12-18"));
    expect(renderMarkdown(report)).toContain(`<!-- aftercheck:id=${id}#2 -->`);
    const issues = "https://api.github.com/repos/acme/app/issues";
    const github = fixtureFetch([
      { url: issues, body: [2, 1].map((number) => ({ number, state: "open", body: `<!-- aftercheck:id=${id}${number > 1 ? "#2" : ""} -->` })) },
      { method: "POST", url: `${issues}/1/comments`, body: {} },
      { method: "PATCH", url: `${issues}/1`, body: { number: 1, state: "closed" } },
    ]);
    const options = { fetch: github.fetch, env: { GITHUB_TOKEN: "t", GITHUB_REPOSITORY: "acme/app" }, now: at("2026-12-12").now };
    expect(await closeNotified([{ id, path, data }], options)).toMatchObject([{ ok: true, result: { action: "closed", message: "closed issue #1" } }]);
  });
});

describe("the result", () => {
  it("comes from the pass rule only when everything was measured", async () => {
    await addFollowup(store, { title: "Measured", due: "today", expect: "e", checks: [CHECK] }, "2026-12-11");
    expect((await closeFollowup(store, "measured", { today: "2026-12-11" })).data.result).toBeUndefined();
    await snoozeFollowup(store, "measured", { until: "tomorrow", today: "2026-12-11" });
    await recordResult(store, "measured", { values: { after: 50, baseline: 100 }, evidence: "Dashboard" }, at("2026-12-12").now);
    expect((await closeFollowup(store, "measured", { today: "2026-12-12" })).data.result).toBe("fail");
    expect((await snoozeFollowup(store, "measured", { until: "3d", today: "2026-12-12" })).data.result).toBeUndefined();
  });

  it("isn't guessed from a ticked checklist", async () => {
    await addFollowup(store, { title: "Looked at", due: "today", expect: "e", checklist: ["Look"] }, "2026-12-11");
    await tickItems(store, "looked", [1]);
    expect((await closeFollowup(store, "looked", { today: "2026-12-11" })).data.result).toBeUndefined();
  });
});

function problemsWith(extra: string): string[] {
  return parseFollowup(`title: t\ndue: 2026-12-11\nexpect: e\n${extra}\n`, "2026-12-04-x.yml").problems;
}

describe("the file", () => {
  it("shows how the follow-up before this one turned out", async () => {
    const week1 = await addFollowup(store, { title: "Week 1", due: "today", expect: "e" }, "2026-12-11");
    await closeFollowup(store, "week-1", { today: "2026-12-11", result: "pass", note: "+3.7%" });
    await addFollowup(store, { title: "Week 2", due: "7d", expect: "e", follows: week1.id }, "2026-12-11");
    const { followups } = await loadFollowups(store);
    const week2 = followups.find((item) => item.data.title === "Week 2");
    if (!week2) throw new Error("not found");
    expect((await runFollowup(week2, { ...at("2026-12-18"), others: followups })).earlier).toEqual([
      { id: week1.id, due: "2026-12-11", result: "pass", note: "+3.7%" },
    ]);
  });

  it("needs repeat with times, and an interval that makes sense", () => {
    expect(problemsWith("times: 3")).toEqual(["times: Set repeat too, e.g. repeat: 7d"]);
    expect(problemsWith("repeat: often")).toEqual(["repeat: Use days, weeks or months, like 7d, 2w or 1mo"]);
    expect(problemsWith("repeat: 1mo\ntimes: 3")).toEqual([]);
  });

  it("has none of the new fields unless they're used", async () => {
    const created = await addFollowup(store, { title: "Plain", due: "5d", expect: "e" }, "2026-12-04");
    await closeFollowup(store, "plain", { today: "2026-12-09", note: "Fine" });
    expect(await readFile(created.path, "utf8")).not.toMatch(/repeat|times|follows|history|result/);
  });
});
