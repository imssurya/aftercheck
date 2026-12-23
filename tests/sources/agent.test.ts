import { describe, expect, it } from "vitest";
import { agentSource } from "../../src/sources/agent.js";
import { fixtureFetch } from "../helpers/fixture-fetch.js";
import { sourceContext } from "../helpers/source-context.js";

const CHECK = { source: "agent", measure: "Admin panel → Contacts: per 1,000 opens", pass: "after >= baseline * 0.9" };
const context = sourceContext(fixtureFetch([]).fetch);
const reading = (at: string): unknown => ({ at, values: { after: 69, baseline: 68.4 }, evidence: "Admin panel, 4–11 Dec" });

describe("agent source", () => {
  it("tells an agent what to measure, over which dates, and which values to record", async () => {
    expect(await agentSource.execute(CHECK, context)).toEqual({
      values: {},
      status: "pending",
      summary: "waiting for an agent to measure it",
      details: [
        "measure: Admin panel → Contacts: per 1,000 opens",
        "after: 2026-12-04 00:00 → 2026-12-11 00:00 UTC",
        "baseline: 2026-11-27 00:00 → 2026-12-04 00:00 UTC",
        "then record check 1 with evidence and: after, baseline",
      ],
    });
    const named = await agentSource.execute({ ...CHECK, pass: "timeouts_after < timeouts_baseline" }, context);
    expect(named.details).toContain("baseline: 2026-11-27 00:00 → 2026-12-04 00:00 UTC");
    const now = await agentSource.execute({ ...CHECK, pass: "resizes_per_day < 50" }, context);
    expect(now.details?.some((line) => line.startsWith("baseline:"))).toBe(false);
  });

  it("hands the newest reading to the pass rule, without deciding itself", async () => {
    const result = await agentSource.execute(
      { ...CHECK, results: [{ at: "2026-12-11T08:00:00Z", values: { after: 1, baseline: 9 }, evidence: "typo" }, reading("2026-12-12T08:00:00Z")] },
      context,
    );
    expect(result).toEqual({
      values: { after: 69, baseline: 68.4 },
      summary: "after 69, baseline 68.4 (measured 2026-12-12)",
      details: ["evidence: Admin panel, 4–11 Dec"],
    });
  });

  it("keeps waiting after a reading taken before the window ended and before the due day", async () => {
    const early = await agentSource.execute({ ...CHECK, results: [reading("2026-12-08T12:00:00Z")] }, context);
    expect(early.status).toBe("pending");
    expect(early.summary).toContain("an early reading, 2026-12-08");
    // The due day counts even when the window runs to the end of it.
    const running = { ...context, windows: { ...context.windows, plannedEnd: new Date("2026-12-12T00:00:00Z") } };
    const dueDay = await agentSource.execute({ ...CHECK, results: [reading("2026-12-11T12:00:00Z")] }, running);
    expect(dueDay.status).toBeUndefined();
  });

  it("needs a pass rule that names a value", () => {
    const { schema } = agentSource;
    expect(schema.safeParse(agentSource.example).success).toBe(true);
    expect(schema.safeParse({ source: "agent", measure: "x" }).success).toBe(false);
    expect(schema.safeParse({ ...CHECK, pass: "1 < 2" }).success).toBe(false);
    expect(schema.safeParse({ ...CHECK, pass: "after >=" }).success).toBe(false);
    expect(schema.safeParse({ ...CHECK, results: [{ at: "2026-12-12T08:00:00Z", values: { after: 1 } }] }).success).toBe(false);
  });
});
