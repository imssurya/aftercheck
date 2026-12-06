import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import {
  addFollowup,
  checklistItems,
  closeFollowup,
  closeNotified,
  dueFollowups,
  InvalidFollowupError,
  notifyReports,
  snoozeFollowup,
  tickItems,
} from "../../src/core/actions.js";
import { loadFollowups, resolveStore } from "../../src/core/store.js";
import type { Store } from "../../src/core/store.js";
import { fixtureFetch } from "../helpers/fixture-fetch.js";
import { sampleReport } from "../helpers/report.js";
import { tempRepo } from "../helpers/temp.js";

const TODAY = "2026-12-06";

async function store(files: Record<string, string> = {}): Promise<Store> {
  return resolveStore({ cwd: await tempRepo(files) });
}

describe("addFollowup", () => {
  it("writes a dated file with the checks as given and a checklist", async () => {
    const target = await store();
    const created = await addFollowup(
      target,
      {
        title: "Photos still load",
        due: "5d",
        expect: "No new image crashes",
        owner: "@octocat",
        change: { pr: 412, shipped: "2026-12-04" },
        checks: [{ window: "7d", source: "sentry", project: "mobile-app" }],
        checklist: ["Open the home feed on a small phone"],
        notify: ["github-issue"],
      },
      TODAY,
    );
    expect(created.id).toBe("2026-12-06-photos-still-load");
    expect(created.data.due).toBe("2026-12-11");
    const text = await readFile(created.path, "utf8");
    expect(text).toContain("  - source: sentry\n    window: 7d\n    project: mobile-app\n");
    expect(text).toContain("  - source: manual\n    items:\n      - Open the home feed on a small phone\n");
    expect(text).toContain("notify: [github-issue]");
    expect(text).toContain("created: 2026-12-06");
    expect(text).not.toContain("math:");
  });

  it("never overwrites: a second file with the same slug gets a suffix", async () => {
    const target = await store();
    const input = { title: "Same title", due: "tomorrow", expect: "e" };
    await addFollowup(target, input, TODAY);
    const second = await addFollowup(target, input, TODAY);
    expect(second.id).toBe("2026-12-06-same-title-2");
  });

  it("refuses invalid input with every problem listed", async () => {
    const target = await store();
    const error = await addFollowup(
      target,
      { title: "x", due: "2026-12-11", expect: "e", checks: [{ source: "posthog", window: "soon" }], notify: ["fax"] },
      TODAY,
    ).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(InvalidFollowupError);
    expect(error instanceof InvalidFollowupError ? error.problems : []).toEqual([
      "checks[0].window: Use a duration like 12h, 5d or 2w",
      "checks[0]: A PostHog check needs either funnel: (2+ events) or event:, not both.",
    ]);
    await expect(addFollowup(target, { title: "x", due: "someday", expect: "e" }, TODAY)).rejects.toThrow(/due: "someday" is not a date/);
    await expect(addFollowup(target, { title: "x", due: "1d", expect: "e", notify: ["fax"] }, TODAY)).rejects.toThrow(/unknown notifier "fax"/);
    expect(target.exists).toBe(false);
  });
});

describe("updating follow-ups", () => {
  const FILE = [
    "# The media Worker now resizes photos itself.",
    "title: Photos still load",
    "due: 2026-12-11",
    "expect: e",
    "checks:",
    "  - source: manual",
    "    items:",
    "      - First thing",
    "      - { text: Second thing, done: false }",
    "  - source: manual",
    "    items: [Third thing]",
    "",
  ].join("\n");

  it("closes with a note, keeping comments", async () => {
    const target = await store({ ".aftercheck/2026-12-04-photos.yml": FILE });
    const closed = await closeFollowup(target, "photos", { today: TODAY, note: "Views held at 45%" });
    expect(closed.data).toMatchObject({ status: "done", closed: TODAY, note: "Views held at 45%" });
    const text = await readFile(closed.path, "utf8");
    expect(text).toMatch(/^# The media Worker now resizes photos itself\./);
  });

  it("ticks checklist items by number across checklists", async () => {
    const target = await store({ ".aftercheck/2026-12-04-photos.yml": FILE });
    const updated = await tickItems(target, "photos", [1, 2, 3]);
    expect(checklistItems(updated.data).map((item) => [item.text, item.done])).toEqual([
      ["First thing", true],
      ["Second thing", true],
      ["Third thing", true],
    ]);
    await expect(tickItems(target, "photos", [9])).rejects.toThrow("There is no checklist item 9 (it has 3).");
  });

  it("snoozes to a later day and reopens a done follow-up", async () => {
    const target = await store({ ".aftercheck/2026-12-04-photos.yml": `${FILE}status: done\n` });
    const snoozed = await snoozeFollowup(target, "photos", { until: "3d", today: TODAY });
    expect(snoozed.data).toMatchObject({ due: "2026-12-09", status: "open" });
    await expect(snoozeFollowup(target, "photos", { until: "today", today: TODAY })).rejects.toThrow("Snooze to a day after today");
  });

  it("lists what is due, including overdue, excluding done", async () => {
    const target = await store({
      ".aftercheck/2026-12-01-a.yml": "title: A\ndue: 2026-12-05\nexpect: e\n",
      ".aftercheck/2026-12-01-b.yml": "title: B\ndue: 2026-12-06\nexpect: e\n",
      ".aftercheck/2026-12-01-c.yml": "title: C\ndue: 2026-12-08\nexpect: e\n",
      ".aftercheck/2026-12-01-d.yml": "title: D\ndue: 2026-12-01\nexpect: e\nstatus: done\n",
    });
    const { followups } = await loadFollowups(target);
    expect(dueFollowups(followups, TODAY).map((item) => item.data.title)).toEqual(["A", "B"]);
    expect(dueFollowups(followups, TODAY, 2).map((item) => item.data.title)).toEqual(["A", "B", "C"]);
  });
});

describe("notifications", () => {
  const API = "https://api.github.com/repos/example/app";
  const env = { GITHUB_TOKEN: "ghs_fixture_token_abcdefghijkl", GITHUB_REPOSITORY: "example/app" };

  it("sends each report to its follow-up's notifiers and keeps going after a failure", async () => {
    const target = await store({
      ".aftercheck/2026-12-04-photos-still-load.yml": "title: A\ndue: 2026-12-05\nexpect: e\nnotify: [github-issue]\n",
    });
    const { followups } = await loadFollowups(target);
    const fake = fixtureFetch([
      { url: `${API}/issues`, body: [] },
      { method: "POST", url: `${API}/issues`, status: 403, body: { message: `Resource not accessible by ${env.GITHUB_TOKEN}` } },
    ]);
    const outcomes = await notifyReports([sampleReport(), sampleReport({ id: "other" })], followups, {
      fetch: fake.fetch,
      env,
      now: new Date(),
    });
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]?.ok).toBe(false);
    expect(outcomes[0]?.error).toContain("GitHub answered 403");
    expect(outcomes[0]?.error).not.toContain(env.GITHUB_TOKEN);
  });

  it("lets notifiers close issues of done follow-ups", async () => {
    const target = await store({
      ".aftercheck/2026-12-01-done.yml": "title: D\ndue: 2026-12-05\nexpect: e\nstatus: done\nnote: fine\nnotify: [github-issue]\n",
      ".aftercheck/2026-12-01-open.yml": "title: O\ndue: 2026-12-05\nexpect: e\nnotify: [github-issue]\n",
    });
    const { followups } = await loadFollowups(target);
    const fake = fixtureFetch([{ url: `${API}/issues`, body: [] }]);
    const outcomes = await closeNotified(followups, { fetch: fake.fetch, env, now: new Date() });
    expect(outcomes).toEqual([
      { id: "2026-12-01-done", notifier: "github-issue", ok: true, result: { action: "skipped", message: "no open issue to close" } },
    ]);
  });
});
