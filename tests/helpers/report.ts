import type { FollowupReport } from "../../src/core/types.js";

export function sampleReport(overrides: Partial<FollowupReport> = {}): FollowupReport {
  return {
    id: "2026-12-04-photos-still-load",
    path: "/repo/.aftercheck/2026-12-04-photos-still-load.yml",
    title: "Photos still load after the resizer change",
    due: "2026-12-11",
    expect: "Listing views hold within 5% and no new image crashes",
    owner: "@octocat",
    change: { summary: "Resize photos in the image service", pr: 412, commit: "3f9c2e1b7a4d5c6", shipped: "2026-12-04" },
    state: "due",
    status: "fail",
    ranAt: "2026-12-11T06:17:02.000Z",
    checks: [
      {
        source: "posthog",
        label: "PostHog funnel: app_opened → listing_viewed",
        status: "pass",
        summary: "conversion 45.0% (540/1200) vs 46.0% (506/1100) before",
        values: { after: 0.45, baseline: 0.46 },
        expression: "after >= baseline - 0.02",
        details: [],
        links: [],
      },
      {
        source: "sentry",
        label: "Sentry: new or regressed issues",
        status: "fail",
        summary: "1 new, 0 regressed (3 issues with events in the window)",
        values: { new_issues: 1, regressed_issues: 0 },
        expression: "new_issues == 0 and regressed_issues == 0",
        details: ["new MOBILE-APP-1A: TypeError: x | y (14 events, 9 users)"],
        links: [{ title: "MOBILE-APP-1A", url: "https://example-org.sentry.io/issues/1/" }],
      },
      {
        source: "manual",
        label: "Checklist",
        status: "pending",
        summary: "0 of 1 done; needs a person",
        values: { done: 0, total: 1 },
        details: ["[ ] Open the home feed on a low-end Android phone"],
        links: [],
      },
    ],
    ...overrides,
  };
}
