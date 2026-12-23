import type { SourceContext } from "../../src/sources/source.js";

/**
 * A SourceContext for adapter tests: the change shipped at 2026-12-04T00:00Z,
 * a 7-day window after it, a 7-day baseline before it, and "now" is 2026-12-11 09:00Z.
 */
export function sourceContext(fetchImpl: typeof fetch, env: Record<string, string | undefined> = {}): SourceContext {
  const anchor = new Date("2026-12-04T00:00:00Z");
  return {
    fetch: fetchImpl,
    env,
    now: new Date("2026-12-11T09:00:00Z"),
    windows: {
      anchor,
      after: { from: anchor, to: new Date("2026-12-11T00:00:00Z") },
      baseline: { from: new Date("2026-11-27T00:00:00Z"), to: anchor },
      plannedEnd: new Date("2026-12-11T00:00:00Z"),
      isComplete: true,
    },
    followup: { id: "2026-12-04-photos-still-load", title: "Photos still load", due: "2026-12-11" },
    checkNumber: 1,
    secrets: Object.values(env).filter((value): value is string => Boolean(value)),
  };
}
