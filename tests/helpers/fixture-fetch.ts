import { readFileSync } from "node:fs";

export interface RecordedRequest {
  method: string;
  url: URL;
  headers: Record<string, string>;
  body: unknown;
}

export interface FixtureRoute {
  method?: string;
  /** Matches when origin + path equals this string, or when the regex matches the full URL. */
  url: string | RegExp;
  /** Extra condition on the request (query params, body…). */
  when?: (request: RecordedRequest) => boolean;
  status?: number;
  /** A JSON file under tests/fixtures/, e.g. "sentry/issues-page-1.json". */
  fixture?: string;
  /** An inline body, when a file would be overkill. */
  body?: unknown;
  headers?: Record<string, string>;
  /** Answer only once (for pagination or "first empty, then created"). */
  once?: boolean;
}

export interface FixtureFetch {
  fetch: typeof fetch;
  requests: RecordedRequest[];
}

export function readFixture(name: string): unknown {
  return JSON.parse(readFileSync(new URL(`../fixtures/${name}`, import.meta.url), "utf8"));
}

function matches(route: FixtureRoute, request: RecordedRequest): boolean {
  if ((route.method ?? "GET") !== request.method) return false;
  const target = `${request.url.origin}${request.url.pathname}`;
  const urlMatches = typeof route.url === "string" ? route.url === target : route.url.test(request.url.href);
  return urlMatches && (route.when?.(request) ?? true);
}

/**
 * A fake `fetch` that answers from recorded fixtures and records every
 * request. An unexpected request throws, so tests can't reach the network.
 */
export function fixtureFetch(routes: readonly FixtureRoute[]): FixtureFetch {
  const requests: RecordedRequest[] = [];
  const used = new Set<FixtureRoute>();
  const fake = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    const request: RecordedRequest = { method: init?.method ?? "GET", url, headers, body };
    requests.push(request);
    const route = routes.find((candidate) => !(candidate.once && used.has(candidate)) && matches(candidate, request));
    if (!route) throw new Error(`No fixture for ${request.method} ${url.href}`);
    used.add(route);
    const payload = route.fixture ? readFixture(route.fixture) : route.body;
    return new Response(payload === undefined ? "" : JSON.stringify(payload), {
      status: route.status ?? 200,
      headers: { "content-type": "application/json", ...route.headers },
    });
  };
  return { fetch: fake, requests };
}
