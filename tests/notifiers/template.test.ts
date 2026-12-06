/**
 * TEMPLATE for a notifier's test. Copy to `tests/notifiers/<name>.test.ts`.
 * fixtureFetch records each request, so the test can check what was sent.
 */
import { describe, expect, it } from "vitest";
import { templateNotifier } from "../../src/notifiers/template.js";
import { fixtureFetch } from "../helpers/fixture-fetch.js";
import { sampleReport } from "../helpers/report.js";

const WEBHOOK = "https://hooks.example.com/notify/secret-path-0123";

describe("template notifier", () => {
  it("posts a short summary", async () => {
    const fake = fixtureFetch([{ method: "POST", url: WEBHOOK, body: { ok: true } }]);
    const result = await templateNotifier.notify(sampleReport(), {
      fetch: fake.fetch,
      env: { TEMPLATE_WEBHOOK_URL: WEBHOOK },
      secrets: [WEBHOOK],
      now: new Date("2026-12-11T06:17:00Z"),
    });
    expect(result.action).toBe("sent");
    expect(fake.requests[0]?.body).toEqual({
      text: [
        "❌ Photos still load after the resizer change (FAIL)",
        "Due 2026-12-11. Expected: Listing views hold within 5% and no new image crashes",
        "- PostHog funnel: app_opened → listing_viewed: conversion 45.0% (540/1200) vs 46.0% (506/1100) before",
        "- Sentry: new or regressed issues: 1 new, 0 regressed (3 issues with events in the window)",
        "- Checklist: 0 of 1 done; needs a person",
        "Owner: @octocat",
      ].join("\n"),
    });
  });

  it("needs its webhook URL", async () => {
    await expect(
      templateNotifier.notify(sampleReport(), { fetch: fixtureFetch([]).fetch, env: {}, secrets: [], now: new Date() }),
    ).rejects.toThrow("Set TEMPLATE_WEBHOOK_URL");
  });
});
