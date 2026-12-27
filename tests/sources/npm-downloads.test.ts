import { describe, expect, it } from "vitest";
import { npmDownloadsSource } from "../../src/sources/npm-downloads.js";
import { fixtureFetch } from "../helpers/fixture-fetch.js";
import { sourceContext } from "../helpers/source-context.js";

const point = "https://api.npmjs.org/downloads/point";
const config = { source: "npm-downloads", package: "example" };

describe("npm downloads", () => {
  it("compares unequal windows using inclusive UTC days and encodes scoped packages", async () => {
    const fake = fixtureFetch([
      { url: `${point}/2026-12-04:2026-12-10/@example%2Ftools`, fixture: "npm-downloads/after.json" },
      { url: `${point}/2026-11-20:2026-12-03/@example%2Ftools`, fixture: "npm-downloads/baseline.json" },
    ]);
    const context = sourceContext(fake.fetch);
    context.windows.baseline.from = new Date("2026-11-20T00:00:00Z");
    const result = await npmDownloadsSource.execute({ ...config, package: "@example/tools" }, context);
    expect(result.values).toEqual({ after: 12, baseline: 10, after_total: 84, baseline_total: 140 });
    expect(result.summary).not.toContain("incomplete");
  });

  it("counts a midday release only once and flags an unfinished UTC day", async () => {
    const fake = fixtureFetch([
      { url: `${point}/2026-12-04:2026-12-11/example`, body: { downloads: 0 } },
      { url: `${point}/2026-11-27:2026-12-03/example`, body: { downloads: 7 } },
    ]);
    const context = sourceContext(fake.fetch);
    const anchor = new Date("2026-12-04T12:00:00Z");
    context.windows.after = { from: anchor, to: context.now };
    context.windows.baseline.to = anchor;
    const result = await npmDownloadsSource.execute(config, context);
    expect(result.values).toEqual({ after: 0, baseline: 1, after_total: 0, baseline_total: 7 });
    expect(result.summary).toContain("incomplete");
  });

  it("rejects malformed counts instead of treating them as zero", async () => {
    const fake = fixtureFetch([{ url: `${point}/2026-12-04:2026-12-10/example`, body: { downloads: -1 } }]);
    await expect(npmDownloadsSource.execute(config, sourceContext(fake.fetch))).rejects.toThrow("unexpected download count");
  });

  it("requires a single package and a baseline on an earlier UTC day", async () => {
    expect(npmDownloadsSource.schema.safeParse(npmDownloadsSource.example).success).toBe(true);
    expect(npmDownloadsSource.schema.safeParse({ ...config, package: "one,two" }).success).toBe(false);
    const context = sourceContext(fixtureFetch([]).fetch);
    context.windows.baseline.from = context.windows.anchor;
    await expect(npmDownloadsSource.execute(config, context)).rejects.toThrow("separate UTC days");
  });
});
