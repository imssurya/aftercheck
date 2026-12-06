// Loaded before every test file: a real network call fails the test.
// Sources and notifiers get a fixture fetch (tests/helpers/fixture-fetch.ts) instead.
import { beforeEach } from "vitest";

function blockedFetch(input: string | URL | Request): Promise<Response> {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  return Promise.reject(new Error(`Real network call in a test: ${url}. Use fixtureFetch().`));
}

beforeEach(() => {
  globalThis.fetch = blockedFetch;
});
