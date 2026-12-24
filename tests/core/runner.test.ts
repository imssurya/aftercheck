import { describe, expect, it } from "vitest";
import { computeWindows, followupState, overallStatus, runFollowup } from "../../src/core/runner.js";
import type { Followup } from "../../src/core/schema.js";
import type { LoadedFollowup } from "../../src/core/types.js";
import { fixtureFetch } from "../helpers/fixture-fetch.js";

function followup(overrides: Partial<Followup> = {}): Followup {
  return {
    title: "Photos still load",
    due: "2026-12-11",
    expect: "No new crashes",
    checks: [],
    notify: [],
    status: "open",
    created: "2026-12-04",
    history: [],
    ...overrides,
  };
}

function loaded(data: Followup): LoadedFollowup {
  return { id: "2026-12-04-photos", path: "/repo/.aftercheck/2026-12-04-photos.yml", data };
}

const NOW = new Date("2026-12-11T09:00:00Z");

describe("overallStatus", () => {
  it("ranks fail over error over pending over pass", () => {
    expect(overallStatus(["pass", "pending", "error", "fail"])).toBe("fail");
    expect(overallStatus(["pass", "pending", "error"])).toBe("error");
    expect(overallStatus(["pass", "pending"])).toBe("pending");
    expect(overallStatus(["pass", "pass"])).toBe("pass");
    expect(overallStatus([])).toBe("pending");
  });
});

function items(done: boolean): Followup["checks"] {
  return [{ source: "manual", items: [{ text: "Look", done }] }];
}

describe("if_pass and if_fail", () => {
  const options = { fetch: fixtureFetch([]).fetch, env: {}, now: NOW };
  const base = { if_pass: "Delete the old path", if_fail: "Turn the flag off" };

  it("reports only the one that applies, and neither while waiting", async () => {
    expect((await runFollowup(loaded(followup({ ...base, checks: items(true) })), options)).next).toBe("Delete the old path");
    expect((await runFollowup(loaded(followup({ ...base, checks: items(false) })), options)).next).toBeUndefined();
    const reading = { at: "2026-12-11T08:00:00Z", values: { n: 5 }, evidence: "x" };
    const failing = followup({ ...base, checks: [{ source: "agent", measure: "m", pass: "n < 1", results: [reading] }] });
    expect(await runFollowup(loaded(failing), options)).toMatchObject({ status: "fail", next: "Turn the flag off" });
  });
});

describe("followupState", () => {
  it("knows done, overdue, due and upcoming", () => {
    expect(followupState(followup({ status: "done" }), "2026-12-20")).toBe("done");
    expect(followupState(followup(), "2026-12-12")).toBe("overdue");
    expect(followupState(followup(), "2026-12-11")).toBe("due");
    expect(followupState(followup(), "2026-12-10")).toBe("upcoming");
  });
});

describe("computeWindows", () => {
  it("measures from change.shipped for `window`, with a baseline just before", () => {
    const data = followup({ change: { shipped: "2026-12-04T06:00:00Z" } });
    const windows = computeWindows(data, "2026-12-01-x", { window: "5d", baseline: "7d" }, NOW);
    expect(windows.anchor.toISOString()).toBe("2026-12-04T06:00:00.000Z");
    expect(windows.after.to.toISOString()).toBe("2026-12-09T06:00:00.000Z");
    expect(windows.baseline.from.toISOString()).toBe("2026-11-27T06:00:00.000Z");
    expect(windows.isComplete).toBe(true);
  });

  it("defaults to anchor → end of the due day, cut at now, and a same-length baseline", () => {
    const windows = computeWindows(followup(), "2026-12-04-photos", {}, NOW);
    expect(windows.anchor.toISOString()).toBe("2026-12-04T00:00:00.000Z");
    expect(windows.after.to.toISOString()).toBe(NOW.toISOString());
    expect(windows.baseline.from.toISOString()).toBe("2026-11-26T00:00:00.000Z");
    expect(windows.isComplete).toBe(false);
  });

  it("falls back to the date in the id when created is missing", () => {
    const windows = computeWindows(followup({ created: undefined }), "2026-12-02-x", {}, NOW);
    expect(windows.anchor.toISOString()).toBe("2026-12-02T00:00:00.000Z");
  });
});

describe("runFollowup", () => {
  it("passes a checklist only when every item is ticked", async () => {
    const report = await runFollowup(
      loaded(followup({ checks: [{ source: "manual", items: ["a", { text: "b", done: true }] }] })),
      { fetch: fixtureFetch([]).fetch, env: {}, now: NOW },
    );
    expect(report.status).toBe("pending");
    expect(report.checks[0]).toMatchObject({ status: "pending", summary: "1 of 2 done; needs a person", details: ["[ ] a", "[x] b"] });
  });

  it("evaluates the pass rule against the source's values", async () => {
    const fake = fixtureFetch([{ url: "https://sentry.io/api/0/organizations/acme/issues/", fixture: "sentry/issues-page-2.json" }]);
    const data = followup({ checks: [{ source: "sentry", org: "acme", window: "7d", pass: "new_issues <= 1" }] });
    const report = await runFollowup(loaded(data), { fetch: fake.fetch, env: { SENTRY_AUTH_TOKEN: "sntrys_token_value" }, now: NOW });
    expect(report.checks[0]).toMatchObject({ status: "pass", expression: "new_issues <= 1", values: { new_issues: 1 } });
  });

  it("reports a missing key as an error without running the source", async () => {
    const fake = fixtureFetch([]);
    const report = await runFollowup(loaded(followup({ checks: [{ source: "sentry", org: "acme" }] })), { fetch: fake.fetch, env: {}, now: NOW });
    expect(report.status).toBe("error");
    expect(report.checks[0]?.summary).toBe("Set SENTRY_AUTH_TOKEN (a Sentry auth token with event:read).");
    expect(fake.requests).toHaveLength(0);
  });

  it("treats an empty variable (an unset Actions secret) as missing", async () => {
    const report = await runFollowup(loaded(followup({ checks: [{ source: "sentry", org: "acme" }] })), {
      fetch: fixtureFetch([]).fetch,
      env: { SENTRY_AUTH_TOKEN: "" },
      now: NOW,
    });
    expect(report.checks[0]?.summary).toMatch(/^Set SENTRY_AUTH_TOKEN/);
  });

  it("waits when the change hasn't shipped yet", async () => {
    const data = followup({ change: { shipped: "2026-12-20" }, checks: [{ source: "sentry", org: "acme" }] });
    const report = await runFollowup(loaded(data), { fetch: fixtureFetch([]).fetch, env: {}, now: NOW });
    expect(report.checks[0]).toMatchObject({ status: "pending", summary: "Waits until the change ships (2026-12-20T00:00:00.000Z)" });
  });

  it("turns a bad pass rule into an error that names the values", async () => {
    const fake = fixtureFetch([{ url: "https://sentry.io/api/0/organizations/acme/issues/", fixture: "sentry/issues-empty.json" }]);
    const data = followup({ checks: [{ source: "sentry", org: "acme", pass: "crashes == 0" }] });
    const report = await runFollowup(loaded(data), { fetch: fake.fetch, env: { SENTRY_AUTH_TOKEN: "sntrys_token_value" }, now: NOW });
    expect(report.checks[0]?.status).toBe("error");
    expect(report.checks[0]?.summary).toMatch(/pass: Unknown value "crashes". Available: baseline_new_issues, baseline_new_issues_per_day, events/);
  });

  it("notes when the window is still running", async () => {
    const fake = fixtureFetch([{ url: "https://sentry.io/api/0/organizations/acme/issues/", fixture: "sentry/issues-empty.json" }]);
    const data = followup({ checks: [{ source: "sentry", org: "acme", window: "14d" }] });
    const report = await runFollowup(loaded(data), { fetch: fake.fetch, env: { SENTRY_AUTH_TOKEN: "sntrys_token_value" }, now: NOW });
    expect(report.checks[0]?.summary).toMatch(/\(window still running: 7.4 of 14 days\)$/);
    expect(report.checks[0]?.window?.complete).toBe(false);
  });

  it("redacts secrets from source errors", async () => {
    const token = "sntrys_live_token_1234567890";
    const fake = fixtureFetch([
      { url: "https://sentry.io/api/0/organizations/acme/issues/", status: 403, body: { detail: `token ${token} lacks event:read` } },
    ]);
    const report = await runFollowup(loaded(followup({ checks: [{ source: "sentry", org: "acme" }] })), {
      fetch: fake.fetch,
      env: { SENTRY_AUTH_TOKEN: token },
      now: NOW,
    });
    expect(report.checks[0]?.summary).toContain("Sentry answered 403");
    expect(JSON.stringify(report)).not.toContain(token);
  });

  it("only gives a source the variables it declared", async () => {
    let seen: Readonly<Record<string, string | undefined>> = {};
    const { SOURCES } = await import("../../src/sources/index.js");
    const manual = SOURCES.find((source) => source.name === "manual");
    expect(manual?.env).toEqual([]);
    const sentry = SOURCES.find((source) => source.name === "sentry");
    const original = sentry?.execute;
    if (!sentry || !original) throw new Error("sentry source missing");
    sentry.execute = (_raw, context) => {
      seen = context.env;
      return Promise.resolve({ values: { new_issues: 0, regressed_issues: 0 } });
    };
    try {
      await runFollowup(loaded(followup({ checks: [{ source: "sentry" }] })), {
        fetch: fixtureFetch([]).fetch,
        env: { SENTRY_AUTH_TOKEN: "t", GITHUB_TOKEN: "other", HOME: "/home/x" },
        now: NOW,
      });
    } finally {
      sentry.execute = original;
    }
    expect(Object.keys(seen).toSorted()).toEqual(["SENTRY_AUTH_TOKEN", "SENTRY_ORG", "SENTRY_PROJECT", "SENTRY_URL"]);
  });
});
