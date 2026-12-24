# Contributing to aftercheck

Thanks for helping. The most useful contributions are **sources** (where numbers come from) and **notifiers** (who
hears about a due follow-up). Each one is a single file plus a fixture test, and you don't need to understand the
rest of the code to write one. [GOOD-FIRST-ISSUES.md](GOOD-FIRST-ISSUES.md) lists the ones we'd like most; each is an open issue you can
comment on to take.

## Setup

Node 22 or newer for development (the package itself runs on Node 20.12+).

```sh
npm install
npm run check     # lint + typecheck + tests + build: must pass before a PR
npm test          # just the tests (vitest)
npm run smoke     # optional: packs the package and runs it through npx (needs the npm registry)
```

Try your build on a repo: `node dist/cli.js due --dir path/to/repo/.aftercheck`. `AFTERCHECK_NOW=2026-12-11T09:00:00Z`
pins the clock.

## How the code is laid out

```
src/
  sources/        one file per source + index.ts (the registry) + source.ts (the interface)
  notifiers/      one file per notifier + index.ts (the registry) + notifier.ts (the interface)
  core/           the file format (schema.ts), store, runner, pass expressions, reports, HTTP, redaction
  cli/            the commands (thin: they call core/actions.ts)
  guard/          the follow-up guard (the phrases that mean "check this later")
  scan/           `aftercheck scan`: the guard's phrases over past sessions
  mcp/            the MCP server (protocol.ts) and its five tools (tools.ts)
tests/            mirrors src/; fixtures/ holds recorded API responses
schema/           the generated JSON Schema (npm run build writes it; a test checks it's current)
claude-plugin/    the Claude Code plugin (hook, MCP server, skill)
```

## Add a source

A source fetches numbers for a time window. The runner works out the windows (after the change and the baseline
before it), passes the source only the environment variables it declared, evaluates the `pass:` rule against the
numbers it returns, and turns any error into a redacted "error" result.

1. **Copy the template:** `src/sources/template.ts` → `src/sources/<name>.ts`. It is a complete, tested source
   against a made-up API; rename "template" and replace the request.
2. **Describe the config** with zod. Keep `source: z.literal("<name>")` and `...metricFields` (`name`, `window`,
   `baseline`, `pass`). Every field gets a `.describe()`: the descriptions become editor hints.
3. **Declare the variables** in `env`. Keys and tokens are `secret: true`. Never read `process.env` yourself.
4. **Fetch with `requestJson`** (`src/core/http.ts`). It adds a timeout, redacts secrets from errors, and never puts
   headers in error text. Validate the response with a `z.looseObject` schema instead of trusting its shape.
5. **Return numbers** in `values` (they are what `pass:` can use), a one-line `summary`, and optional `details` and
   `links`. List the values with a description each in `values:`, and set a sensible `defaultPass`.
6. **Register it** in `src/sources/index.ts`: add it to `SOURCES` and to `checkSchema`.
7. **Test it:** copy `tests/sources/template.test.ts`, and put recorded responses in `tests/fixtures/<name>/`.
8. Run `npm run check`. The build regenerates `schema/followup.schema.json`; commit it.
9. Add a row to the sources table in `docs/follow-ups.md`.

### Fixtures

Tests never touch the network: `tests/helpers/no-network.ts` makes any real `fetch` fail. `fixtureFetch()` answers
from your fixture files, records every request (so you can check the URL, headers and body), and throws on a
request it doesn't expect.

Record a fixture from a real response when you can, then **strip anything personal or internal**: ids, names,
emails, URLs of private projects, titles that reveal a product. Keep only the fields the source reads, plus a few
neighbours so the shape stays realistic. If you write a fixture from the API docs instead, say so in the PR.

## Add a notifier

1. Copy `src/notifiers/template.ts` → `src/notifiers/<name>.ts` (it posts to a webhook, like most chat services).
2. `notify(report, context)` gets a `FollowupReport` (`src/core/types.ts`): title, status, owner, and each check's
   label, status, summary, details and links. `renderMarkdown(report)` and `headline(report)` in
   `src/core/report.ts` give you ready-made text.
3. It must be safe to run every day: the GitHub Action calls it daily while a follow-up is due. If the service can
   edit or find an earlier message (like GitHub issues), update it instead of posting again. If it can't, post.
4. Optional: `close(followup, context)` tidies up once the follow-up is done.
5. Register it in `src/notifiers/index.ts`, copy `tests/notifiers/template.test.ts`, and add a row in `docs/follow-ups.md`.

## Code style

These follow the project's coding standards:

- Files are kebab-case. Exported functions have explicit return types. `interface` for object shapes, `type` for
  unions. No `any` (use `unknown` and narrow it), no `as` unless there's no other way (then a comment says why),
  `import type` for type-only imports. Data from outside is `unknown` until zod has parsed it.
- `npm run lint` (oxlint) enforces most of this.
- Messages for people are short and say what to do: `Set SENTRY_AUTH_TOKEN (a Sentry auth token with event:read).`
- Keep dependencies few. The package has two (`yaml`, `zod`); a new one needs a good reason.

## Secrets

- Keys only ever come from environment variables. Never write one to a file, an issue, a log or a fixture.
- Put request secrets in headers, not URLs, when the API allows it. If a URL must carry one (Telegram's bot token),
  declare it `secret: true` so redaction covers it, and test that an error doesn't show it.

## Pull requests

- One source or notifier per PR. Conventional Commit titles: `feat(sources): add npm downloads`.
- `npm run check` passes. The PR says how you tested it (fixture from a real response, or from the docs).
- Be kind in reviews. We'd rather help you finish a PR than close it.
