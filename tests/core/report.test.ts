import { describe, expect, it } from "vitest";
import { headline, idMarker, readStatusMarker, renderMarkdown, renderText, statusMarker } from "../../src/core/report.js";
import { sampleReport } from "../helpers/report.js";

describe("reports", () => {
  it("renders the Markdown issue body", () => {
    const markdown = renderMarkdown(sampleReport(), { cli: "npx aftercheck" });
    expect(markdown).toMatchInlineSnapshot(`
      "<!-- aftercheck:id=2026-12-04-photos-still-load -->
      <!-- aftercheck:status=fail -->
      ## ❌ Photos still load after the resizer change (FAIL)

      @octocat, this follow-up was due on **2026-12-11**.

      **Change:** Resize photos in the image service · #412 · commit 3f9c2e1b7a4d · shipped 2026-12-04  
      **Expected:** Listing views hold within 5% and no new image crashes

      | Check | Result | Numbers | Pass rule |
      |---|---|---|---|
      | PostHog funnel: app_opened → listing_viewed | ✅ pass | conversion 45.0% (540/1200) vs 46.0% (506/1100) before | \`after >= baseline - 0.02\` |
      | Sentry: new or regressed issues | ❌ FAIL | 1 new, 0 regressed (3 issues with events in the window) | \`new_issues == 0 and regressed_issues == 0\` |
      | Checklist | ⏳ waiting | 0 of 1 done; needs a person |  |

      <details><summary>Sentry: new or regressed issues</summary>

      - new MOBILE-APP-1A: TypeError: x | y (14 events, 9 users)
      - [MOBILE-APP-1A](https://example-org.sentry.io/issues/1/)

      </details>

      <details><summary>Checklist</summary>

      - [ ] Open the home feed on a low-end Android phone

      </details>

      _Checked 2026-12-11 06:17 UTC from \`.aftercheck/2026-12-04-photos-still-load.yml\`._

      **Next:**
      - Close it: \`npx aftercheck done 2026-12-04-photos-still-load --note "what happened"\`
      - Not ready yet: \`npx aftercheck snooze 2026-12-04-photos-still-load 3d\`
      - Run it again: \`npx aftercheck run 2026-12-04-photos-still-load\`
      "
    `);
  });

  it("handles reminders with no checks and no owner", () => {
    const markdown = renderMarkdown(sampleReport({ checks: [], owner: undefined, change: undefined, status: "pending" }));
    expect(markdown).toContain("This follow-up was due on");
    expect(markdown).toContain("No checks to run: this is a reminder for a person.");
    expect(markdown).not.toContain("**Change:**");
  });

  it("round-trips the status marker", () => {
    expect(readStatusMarker(`x ${statusMarker("pending")} y`)).toBe("pending");
    expect(readStatusMarker("<!-- aftercheck:status=bogus -->")).toBeUndefined();
    expect(idMarker("a")).toBe("<!-- aftercheck:id=a -->");
  });

  it("renders compact text for terminals", () => {
    const text = renderText(sampleReport());
    expect(text.split("\n").slice(0, 4)).toEqual([
      `${headline(sampleReport())}  [2026-12-04-photos-still-load]`,
      "  due 2026-12-11 · expected: Listing views hold within 5% and no new image crashes",
      "  ✅ PostHog funnel: app_opened → listing_viewed: conversion 45.0% (540/1200) vs 46.0% (506/1100) before",
      "     pass rule: after >= baseline - 0.02",
    ]);
    expect(text).toContain("MOBILE-APP-1A: https://example-org.sentry.io/issues/1/");
  });
});

describe("what was decided beforehand", () => {
  it("is shown in both reports, only when there is something to do", () => {
    const report = sampleReport({ next: "Turn the flag off" });
    expect(renderText(report)).toContain("→ decided beforehand, if it fails: Turn the flag off");
    expect(renderMarkdown(report)).toContain("**Decided beforehand, if it fails:** Turn the flag off");
    expect(renderText(sampleReport())).not.toContain("decided beforehand");
  });
});
