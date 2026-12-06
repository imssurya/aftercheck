import { describe, expect, it } from "vitest";
import { manualSource } from "../../src/sources/manual.js";
import { fixtureFetch } from "../helpers/fixture-fetch.js";
import { sourceContext } from "../helpers/source-context.js";

describe("manual source", () => {
  it("waits for a person until every item is done", async () => {
    const result = await manualSource.execute(
      { source: "manual", items: ["Try it on a small phone", { text: "Read the reviews", done: true }] },
      sourceContext(fixtureFetch([]).fetch),
    );
    expect(result).toEqual({
      values: { done: 1, total: 2 },
      status: "pending",
      summary: "1 of 2 done; needs a person",
      details: ["[ ] Try it on a small phone", "[x] Read the reviews"],
    });
  });

  it("passes when everything is ticked", async () => {
    const result = await manualSource.execute({ source: "manual", items: [{ text: "a", done: true }] }, sourceContext(fixtureFetch([]).fetch));
    expect(result.status).toBe("pass");
    expect(result.summary).toBe("All 1 items done");
  });

  it("validates its config", () => {
    expect(manualSource.schema.safeParse({ source: "manual", items: [] }).success).toBe(false);
    expect(manualSource.schema.safeParse(manualSource.example).success).toBe(true);
    expect(manualSource.label({ source: "manual", name: "Device check", items: ["a"] })).toBe("Device check");
  });
});
