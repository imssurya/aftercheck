import { describe, expect, it } from "vitest";
import { evaluatePass } from "../../src/core/expression.js";
import { nextPageUrl, sentrySource } from "../../src/sources/sentry.js";
import { fixtureFetch } from "../helpers/fixture-fetch.js";
import { sourceContext } from "../helpers/source-context.js";

const TOKEN = "sntrys_fixture_token_0123456789";
const ISSUES = "https://sentry.io/api/0/organizations/acme/issues/";
const PAGE_2 = `${ISSUES}?project=mobile-app&cursor=0:100:0`;

const isAfter = (start: string | null): boolean => start === "2026-12-04T00:00:00";

function pagedFetch(): ReturnType<typeof fixtureFetch> {
  return fixtureFetch([
    {
      url: ISSUES,
      when: (request) => isAfter(request.url.searchParams.get("start")) && !request.url.searchParams.has("cursor"),
      fixture: "sentry/issues-page-1.json",
      headers: {
        link: `<${ISSUES}?cursor=0:0:1>; rel="previous"; results="false"; cursor="0:0:1", <${PAGE_2}>; rel="next"; results="true"; cursor="0:100:0"`,
      },
    },
    {
      url: ISSUES,
      when: (request) => request.url.searchParams.get("cursor") === "0:100:0",
      fixture: "sentry/issues-page-2.json",
      headers: { link: `<${ISSUES}?cursor=0:200:0>; rel="next"; results="false"; cursor="0:200:0"` },
    },
    {
      url: ISSUES,
      when: (request) => request.url.searchParams.get("start") === "2026-11-27T00:00:00",
      fixture: "sentry/issues-baseline.json",
    },
  ]);
}

describe("sentry source", () => {
  it("counts new and regressed issues across pages", async () => {
    const fake = pagedFetch();
    const result = await sentrySource.execute(
      { source: "sentry", project: "mobile-app", environment: "production" },
      sourceContext(fake.fetch, { SENTRY_AUTH_TOKEN: TOKEN, SENTRY_ORG: "acme" }),
    );
    expect(result.values).toEqual({
      new_issues: 2,
      new_issues_per_day: 2 / 7,
      baseline_new_issues: 2,
      baseline_new_issues_per_day: 2 / 7,
      regressed_issues: 1,
      issues: 4,
      events: 19,
      users: 12,
    });
    expect(result.summary).toBe("2 new (0.3/day vs 0.3/day before), 1 regressed; 4 issues with events in the window");
    expect(result.details).toEqual([
      "new MOBILE-APP-1A: TypeError: Cannot read property 'uri' of undefined (14 events, 9 users)",
      "new MOBILE-APP-1C: RangeError: Maximum call stack size exceeded (2 events, 1 users)",
      "regressed MOBILE-APP-0F: Error: Image decode failed (3 events, 2 users)",
    ]);
    expect(result.links?.[0]).toEqual({ title: "MOBILE-APP-1A", url: "https://example-org.sentry.io/issues/6100000001/" });
    expect(fake.requests).toHaveLength(3);
    // Only issues first seen inside the baseline count: MOBILE-APP-07 is years older.
    expect(fake.requests[2]?.url.searchParams.get("end")).toBe("2026-12-04T00:00:00");
  });

  it("by default fails on regressions or a faster stream of new issues than before", async () => {
    const rule = sentrySource.defaultPass ?? "";
    const result = await sentrySource.execute(
      { source: "sentry", org: "acme" },
      sourceContext(pagedFetch().fetch, { SENTRY_AUTH_TOKEN: TOKEN }),
    );
    expect(evaluatePass(rule, result.values)).toBe(false); // 1 regressed
    expect(evaluatePass(rule, { ...result.values, regressed_issues: 0 })).toBe(true); // same rate as before
    expect(evaluatePass(rule, { ...result.values, regressed_issues: 0, new_issues_per_day: 0.5 })).toBe(false);
  });

  it("asks Sentry for the window, project, environment and query", async () => {
    const fake = pagedFetch();
    await sentrySource.execute(
      { source: "sentry", org: "acme", project: ["mobile-app", "web"], environment: "production", release: "1.5.0" },
      sourceContext(fake.fetch, { SENTRY_AUTH_TOKEN: TOKEN }),
    );
    const first = fake.requests[0];
    expect(first?.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(first?.url.searchParams.getAll("project")).toEqual(["mobile-app", "web"]);
    expect(Object.fromEntries([...(first?.url.searchParams ?? [])].filter(([key]) => key !== "project"))).toEqual({
      environment: "production",
      start: "2026-12-04T00:00:00",
      end: "2026-12-11T00:00:00",
      query: 'is:unresolved release:"1.5.0"',
      sort: "new",
      limit: "100",
    });
  });

  it("supports a custom query and a self-hosted URL", async () => {
    const fake = fixtureFetch([{ url: "https://sentry.example.com/api/0/organizations/acme/issues/", fixture: "sentry/issues-empty.json" }]);
    const result = await sentrySource.execute(
      { source: "sentry", org: "acme", query: "is:unresolved level:fatal" },
      sourceContext(fake.fetch, { SENTRY_AUTH_TOKEN: TOKEN, SENTRY_URL: "https://sentry.example.com/" }),
    );
    expect(fake.requests[0]?.url.searchParams.get("query")).toBe("is:unresolved level:fatal");
    expect(result.values).toEqual({
      new_issues: 0,
      new_issues_per_day: 0,
      baseline_new_issues: 0,
      baseline_new_issues_per_day: 0,
      regressed_issues: 0,
      issues: 0,
      events: 0,
      users: 0,
    });
    expect(fake.requests).toHaveLength(2);
  });

  it("needs a token and an organisation", async () => {
    const fake = fixtureFetch([]);
    await expect(sentrySource.execute({ source: "sentry", org: "acme" }, sourceContext(fake.fetch))).rejects.toThrow(
      "Set SENTRY_AUTH_TOKEN",
    );
    await expect(sentrySource.execute({ source: "sentry" }, sourceContext(fake.fetch, { SENTRY_AUTH_TOKEN: TOKEN }))).rejects.toThrow(
      "Set org: in the check, or the SENTRY_ORG variable.",
    );
  });

  it("rejects an unexpected response shape", async () => {
    const fake = fixtureFetch([{ url: ISSUES, body: { detail: "weird" } }]);
    await expect(
      sentrySource.execute({ source: "sentry", org: "acme" }, sourceContext(fake.fetch, { SENTRY_AUTH_TOKEN: TOKEN })),
    ).rejects.toThrow("unexpected shape");
  });

  it("reads Link headers", () => {
    expect(nextPageUrl(null)).toBeUndefined();
    expect(nextPageUrl('<https://x/?cursor=1>; rel="next"; results="false"; cursor="1"')).toBeUndefined();
    expect(nextPageUrl('<https://x/?cursor=0>; rel="previous"; results="true", <https://x/?cursor=2>; rel="next"; results="true"')).toBe(
      "https://x/?cursor=2",
    );
  });

  it("rejects incomplete counts when the page cap is reached", async () => {
    let requests = 0;
    const fake: typeof fetch = async () => {
      requests += 1;
      return new Response("[]", { headers: { link: `<${ISSUES}?cursor=${requests}>; rel="next"; results="true"` } });
    };
    await expect(sentrySource.execute(
      { source: "sentry", org: "acme" }, sourceContext(fake, { SENTRY_AUTH_TOKEN: TOKEN }),
    )).rejects.toThrow("pagination limit");
    expect(requests).toBe(10);
  });

  it("accepts exactly ten pages when the final page has no more results", async () => {
    let requests = 0;
    const fake: typeof fetch = async () => {
      requests += 1;
      const more = requests < 10;
      return new Response("[]", { headers: { link: `<${ISSUES}?cursor=${requests}>; rel="next"; results="${more}"` } });
    };
    const result = await sentrySource.execute(
      { source: "sentry", org: "acme" }, sourceContext(fake, { SENTRY_AUTH_TOKEN: TOKEN }),
    );
    expect(result.values.issues).toBe(0);
    expect(requests).toBe(11);
  });

  it("has a working example and a label", () => {
    expect(sentrySource.label(sentrySource.example)).toBe("Sentry: new or regressed issues");
    expect(sentrySource.schema.safeParse(sentrySource.example).success).toBe(true);
  });
});
