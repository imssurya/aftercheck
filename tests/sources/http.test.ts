import { describe, expect, it } from "vitest";
import { runFollowup } from "../../src/core/runner.js";
import { parseFollowup } from "../../src/core/store.js";
import { httpSource, numberAt } from "../../src/sources/http.js";
import { sourceContext } from "../helpers/source-context.js";

const EN = "https://example.com/en/goat";
const TA = "https://example.com/ta/goat";

function pages(answers: Record<string, { status?: number; text: string }>): typeof fetch {
  return async (input) => {
    const url = String(input);
    const answer = answers[url];
    if (!answer) throw new Error("getaddrinfo ENOTFOUND");
    return new Response(answer.text, { status: answer.status ?? 200 });
  };
}

describe("http source", () => {
  it("checks that a text is gone from every page, and says where it isn't", async () => {
    const fetchPages = pages({ [EN]: { text: "<p>Applications closed</p>" }, [`${TA}?token=abc`]: { text: "Open until\n  17 December" } });
    const result = await httpSource.execute(
      { source: "http", urls: [EN, `${TA}?token=abc`], not_contains: "open until 17 December" },
      sourceContext(fetchPages),
    );
    expect(result).toEqual({
      values: { ok: 1, failed: 1, total: 2 },
      summary: "1 of 2 as expected",
      details: [`${TA}: still contains "open until 17 December"`],
    });
  });

  it("never counts an error page as a text being gone", async () => {
    const result = await httpSource.execute(
      { source: "http", url: EN, not_contains: "open" },
      sourceContext(pages({ [EN]: { status: 500, text: "oops" } })),
    );
    expect(result.values.failed).toBe(1);
    expect(result.details).toEqual([`${EN}: answered 500, not 200`]);
    const missing = await httpSource.execute({ source: "http", url: EN, contains: "Closed" }, sourceContext(pages({ [EN]: { text: "open" } })));
    expect(missing.details).toEqual([`${EN}: doesn't contain "Closed"`]);
  });

  it("errors, rather than failing, when a page can't be reached or is too big", async () => {
    await expect(httpSource.execute({ source: "http", url: EN }, sourceContext(pages({})))).rejects.toThrow("example.com could not be read (GET /en/goat)");
    const huge = pages({ [EN]: { text: "x".repeat(5_000_001) } });
    await expect(httpSource.execute({ source: "http", url: EN }, sourceContext(huge))).rejects.toThrow("over 5 MB");
  });

  it("reads a number from JSON", async () => {
    const context = sourceContext(pages({ [EN]: { text: '{"data":[{"count":12}],"name":"x"}' } }));
    const result = await httpSource.execute({ source: "http", url: EN, json: "data.0.count", pass: "value < 50" }, context);
    expect(result).toEqual({ values: { ok: 1, failed: 0, total: 1, value: 12 }, summary: "data.0.count is 12" });
    expect(numberAt('{"a":"4.5"}', "a")).toBe(4.5);
    expect(() => numberAt('{"a":{}}', "a.b")).toThrow('nothing at "a.b" (stopped at "b")');
    expect(() => numberAt('{"a":""}', "a")).toThrow("isn't a number");
    expect(() => numberAt("<html>", "a")).toThrow("isn't JSON");
  });

  it("runs as a snapshot: a default rule, and no before/after window", async () => {
    const file = `title: t\ndue: 2026-12-11\nexpect: e\nchecks:\n  - source: http\n    url: ${EN}\n`;
    const { followup } = parseFollowup(file, "2026-12-04-x.yml");
    if (!followup) throw new Error("invalid");
    const now = new Date("2026-12-05T09:00:00Z");
    const report = await runFollowup({ id: "2026-12-04-x", path: "x", data: followup }, { fetch: pages({ [EN]: { text: "hi" } }), env: {}, now });
    expect(report.checks[0]).toMatchObject({ status: "pass", expression: "failed == 0", summary: "1 of 1 as expected", window: undefined });
  });

  it("validates its config", () => {
    const { schema } = httpSource;
    expect(schema.safeParse(httpSource.example).success).toBe(true);
    for (const bad of [
      {},
      { url: EN, urls: [EN] },
      { url: "file:///etc/passwd" },
      { url: "https://user:pass@example.com/" },
      { url: EN, json: "a" },
      { urls: [EN], json: "a", pass: "value < 1" },
    ]) {
      expect({ bad, ok: schema.safeParse({ source: "http", ...bad }).success }).toEqual({ bad, ok: false });
    }
  });
});
