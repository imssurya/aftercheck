# Fixtures

Responses that `fixtureFetch()` serves in tests. No test touches the network.

| Folder | Where the shape comes from | Values |
|---|---|---|
| `posthog/` | Recorded from PostHog US Cloud's Query API (FunnelsQuery, TrendsQuery) on 2026-12-06: the same fields, in the same structure | Made up |
| `sentry/` | Recorded from Sentry's organization issues endpoint on 2026-12-06. With `start`/`end`, the top-level `firstSeen` and `count` cover only the window; `lifetime` has the real first sighting | Made up |
| `github/` | Recorded from GitHub's REST API (issues, workflow runs, search, commits) on 2026-12-06 | Made up |
| `template/` | The made-up API in `src/sources/template.ts` | Made up |

When you record a fixture from a real response, keep the structure and strip anything personal or internal: ids,
names, emails, private URLs, titles that reveal a product. Replace real numbers with plausible made-up ones.
