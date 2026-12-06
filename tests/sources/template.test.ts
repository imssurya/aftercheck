/**
 * TEMPLATE for a source's test. Copy to `tests/sources/<name>.test.ts`, and
 * put recorded responses in `tests/fixtures/<name>/` (strip ids, names and
 * anything personal). Tests never touch the network: fixtureFetch answers
 * from the files and fails on any request it doesn't expect.
 */
import { describe, expect, it } from "vitest";
import { templateSource } from "../../src/sources/template.js";
import { fixtureFetch } from "../helpers/fixture-fetch.js";
import { sourceContext } from "../helpers/source-context.js";

const TOKEN = "example_fixture_token";

describe("template source", () => {
  it("returns the numbers for the window and the baseline", async () => {
    const fake = fixtureFetch([
      {
        url: "https://api.example.com/v1/count",
        when: (request) => request.url.searchParams.get("from") === "2026-12-04T00:00:00.000Z",
        fixture: "template/count-after.json",
      },
      {
        url: "https://api.example.com/v1/count",
        when: (request) => request.url.searchParams.get("from") === "2026-11-27T00:00:00.000Z",
        fixture: "template/count-baseline.json",
      },
    ]);
    const result = await templateSource.execute({ source: "template", event: "signup" }, sourceContext(fake.fetch, { EXAMPLE_TOKEN: TOKEN }));
    expect(result.values).toEqual({ after: 42, baseline: 40 });
    // Check the request too: auth header, parameters.
    expect(fake.requests[0]?.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(fake.requests[0]?.url.searchParams.get("event")).toBe("signup");
  });

  it("explains a missing token", async () => {
    await expect(templateSource.execute({ source: "template", event: "signup" }, sourceContext(fixtureFetch([]).fetch))).rejects.toThrow(
      "Set EXAMPLE_TOKEN",
    );
  });

  it("keeps API errors free of secrets", async () => {
    const fake = fixtureFetch([{ url: "https://api.example.com/v1/count", status: 401, body: { error: `bad token ${TOKEN}` } }]);
    const error = await templateSource
      .execute({ source: "template", event: "signup" }, sourceContext(fake.fetch, { EXAMPLE_TOKEN: TOKEN }))
      .catch((caught: unknown) => caught);
    expect(String(error)).toContain("Example answered 401");
    expect(String(error)).not.toContain(TOKEN);
  });

  it("has a valid example", () => {
    expect(templateSource.schema.safeParse(templateSource.example).success).toBe(true);
  });
});
