# aftercheck

**Agent follow-ups for shipped changes, kept in the repo and actually checked.**

An agent ships a change and says "check the sign-up rate in five days" or "watch Sentry for new crashes this week".
Then the session ends and nobody checks. aftercheck turns that sentence into a file in the repo, next to the change:
what should happen, when to look, and how to measure it. When the day comes, your next agent session tells you, any
agent can run the check, and a daily GitHub Action opens an issue with the numbers and pass/fail.

> **Status: early (0.1.0).** The file format and commands may still change. Feedback and adapters are very welcome.

- **In the repo.** One YAML file per follow-up in `.aftercheck/`, reviewed in the PR and committed with the change.
  Nothing lives in an account or a chat history.
- **Agent-agnostic.** A CLI, an MCP server, a Claude Code plugin with a SessionStart hook, and an `AGENTS.md` snippet.
- **Checks, not just reminders.** Sources fetch real numbers (PostHog funnels and trends, new or regressed Sentry
  issues) and compare the window after the change with the baseline before it. A checklist covers what only a person
  can check.
- **Small adapters.** A new source or notifier is one file and one fixture test. [Contributions welcome](CONTRIBUTING.md).

## An example

An app's image service starts resizing photos itself instead of paying for a hosted resizer. The risk is broken or
slow photos; the hoped-for win is a smaller bill. The agent that shipped it writes:

```yaml
# .aftercheck/2026-12-06-image-resize.yml
title: Photos still load after the image service started resizing them itself
due: 2026-12-11
owner: "@octocat"
expect: "People still open items: app_opened → item_viewed conversion stays within 2 points of the week before;
  no new or regressed app issues in Sentry; the hosted resizer's bill drops"
change:
  summary: Resize photos in our own image service, with the hosted resizer as a fallback
  shipped: 2026-12-04
checks:
  - source: posthog
    name: Item views per app open
    funnel: [app_opened, item_viewed]
    conversion_window: 1d
    window: 7d          # 7 days after `shipped`
    baseline: 7d        # vs the 7 days before it
    pass: after >= baseline - 0.02
  - source: sentry
    environment: production
    window: 7d          # default pass: new issues come no faster than before, none regressed
  - source: manual
    items:
      - "Image service logs: most photos are resized in-house; fallbacks to the hosted resizer are rare"
      - "Billing: the hosted resizer's charges this cycle are far below last cycle's"
      - "On a low-end Android phone: photos on the home feed and an item page look sharp and the right way up"
notify: [github-issue]
status: open
created: 2026-12-06
```

On 11 December, the SessionStart hook gives a new Claude Code session in that repo this line (and the details,
for Claude):

```
aftercheck: 1 follow-up is due: "Photos still load after the image service started resizing them itself" (due today)
```

and `aftercheck run` (or the `run_check` MCP tool) prints:

```
❌ Photos still load after the image service started resizing them itself (FAIL)  [2026-12-06-image-resize]
  due 2026-12-11 · expected: People still open items: …
  ✅ Item views per app open: conversion 45.0% (540/1200) vs 46.0% (506/1100) before
     pass rule: after >= baseline - 0.02
  ❌ Sentry: new or regressed issues: 4 new (0.8/day vs 0.3/day before), 0 regressed; 31 issues with events in the window
     pass rule: new_issues_per_day <= baseline_new_issues_per_day and regressed_issues == 0
     new MOBILE-APP-1A: TypeError: Cannot read property 'uri' of undefined (14 events, 9 users)
  ⏳ Checklist: 0 of 3 done; needs a person
     [ ] Image service logs: most photos are resized in-house; …
```

(The numbers come from the test fixtures.)

## Quick start

```sh
npx aftercheck init --hook --snippet AGENTS.md   # .aftercheck/, the SessionStart hook, agent instructions
npx aftercheck add "Shorter welcome copy keeps sign-ups" \
  --due 5d --expect "Welcome → account created stays at 18% or better" --pr 214 --shipped 2026-12-06 \
  --check '{source: posthog, funnel: [welcome_viewed, account_created], window: 5d, pass: "after >= baseline - 0.01"}' \
  --item "Read the new copy on a small Android phone"
git add .aftercheck && git commit -m "chore: follow up on the welcome copy"
```

Then, any day:

```sh
npx aftercheck due                 # what's due today or overdue
npx aftercheck run                 # run the due checks (or: run <id>)
npx aftercheck done <id> --note "Held at 18.9%"
npx aftercheck snooze <id> 3d
```

To use a local checkout instead of npm:

```sh
git clone https://github.com/imssurya/aftercheck && cd aftercheck && npm install && npm run build
alias aftercheck="node $PWD/dist/cli.js"
```

## The follow-up file

One file per follow-up: `.aftercheck/<created date>-<slug>.yml`. The id is the file name without `.yml`. Commands
accept any unique part of it (`aftercheck run image-resize`).

| Field | Required | What it is |
|---|---|---|
| `title` | yes | What to check, as a short sentence. |
| `due` | yes | The day it falls due, `YYYY-MM-DD`. `add` also takes `5d`, `2w`, `tomorrow`. |
| `expect` | yes | What should be true if the change worked, with numbers when there are any. |
| `owner` | | Who to tell, e.g. `"@octocat"`. Mentioned in the GitHub issue. |
| `change` | | `summary`, `pr`, `commit`, `release`, and `shipped` (a date or ISO datetime: when it went live). |
| `checks` | | Metric checks and checklists, each with a `source`. |
| `notify` | | Where to report when it's due: `[github-issue]`. |
| `status` | | `open` (default) or `done`. `done`, `closed` and `note` are set by `aftercheck done`. |

The JSON Schema ([`schema/followup.schema.json`](schema/followup.schema.json)) gives completion and hover docs in
editors with the YAML language server: new files start with a `# yaml-language-server: $schema=…` line.

**Windows.** A metric check compares an *after* window with a *baseline* window. Both are measured from
`change.shipped` (or the follow-up's `created` date): `window: 7d` is the 7 days after, `baseline: 7d` the 7 days
before. Without `window`, the after-window runs to the end of the due day. Without `baseline`, it is as long as the
window. If you run a check early, it says how much of the window has passed.

**Pass rules.** `pass:` is a small, safe expression over the source's values (no `eval`): numbers and percentages
(`18%`), `+ - * /`, `< <= > >= == !=`, `and`/`or`/`not`, parentheses, and `abs`, `min`, `max`. For example
`after >= baseline - 0.01`, `ratio >= 0.95`, `new_issues == 0 and regressed_issues <= 1`. Each source has a default.

**Statuses.** A check is `pass` or `fail` (from its pass rule), `pending` (waiting for time or a person) or `error`
(it couldn't run, e.g. a missing key). A follow-up's status is the worst of its checks: fail, then error, then
pending, then pass.

## Sources and notifiers

| Source | Kind | Values for `pass:` | Variables |
|---|---|---|---|
| `posthog` | Funnel (`funnel: [a, b, …]`) or trend (`event: x`, `math: total \| dau`) | `after`, `baseline`, `change`, `ratio`, and totals | `POSTHOG_API_KEY` (personal key, `query:read`), `POSTHOG_PROJECT_ID`, `POSTHOG_HOST` |
| `sentry` | Issues first seen after `shipped` (and their rate vs the baseline window), and regressed ones | `new_issues`, `new_issues_per_day`, `baseline_new_issues`, `baseline_new_issues_per_day`, `regressed_issues`, `issues`, `events`, `users` | `SENTRY_AUTH_TOKEN` (`event:read`), `SENTRY_ORG`, `SENTRY_PROJECT`, `SENTRY_URL` |
| `manual` | A checklist (`items:`) a person ticks with `aftercheck done <id> --item <n>` | `done`, `total` | |

| Notifier | What it does | Variables |
|---|---|---|
| `github-issue` | One issue per follow-up (label `aftercheck`), mentioning the owner, with the numbers. Later runs update it; a change of result adds a comment; `aftercheck done` closes it. | `GITHUB_TOKEN`, `GITHUB_REPOSITORY`, `GITHUB_API_URL` |

`aftercheck sources` prints each source's fields, values and an example. More are on the way, and you
can help: [good first issues](https://github.com/imssurya/aftercheck/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22)
for GA4, Play vitals, Cloudflare, Datadog, Stripe, npm downloads, Slack, Discord, ntfy and more.

## Agents

**Claude Code plugin** ([`claude-plugin/`](claude-plugin)): a SessionStart hook that lists due follow-ups (a one-line
`systemMessage` for the person; the details and what to do as context for Claude), the MCP server, and a skill:

```
/plugin marketplace add imssurya/aftercheck
/plugin install aftercheck@aftercheck
```

**Just the hook:** `aftercheck init --hook` adds this to `.claude/settings.json` (`--local` for
`settings.local.json`):

```json
{ "hooks": { "SessionStart": [{ "hooks": [{ "type": "command", "command": "npx --yes aftercheck hook session-start", "timeout": 30 }] }] } }
```

It prints nothing when nothing is due and never fails a session. `--format text` gives plain text for agents whose
hooks add stdout to the context.

**MCP server:** `aftercheck mcp` (stdio), with `add_followup`, `list_due`, `run_check` and `close_followup`.

```sh
claude mcp add aftercheck -- npx --yes aftercheck mcp
```

**Any agent:** `aftercheck init --snippet AGENTS.md` (or `CLAUDE.md`) adds [instructions](snippets/agents.md) telling
agents to record a follow-up instead of only saying "check this later".

## GitHub Action

A daily run of the due follow-ups that opens or updates one issue per follow-up. `aftercheck init --workflow` writes
[this workflow](examples/github-workflow.yml):

```yaml
on:
  schedule: [{ cron: "17 6 * * *" }]
  workflow_dispatch:
permissions: { contents: read, issues: write }
jobs:
  aftercheck:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v6
      - uses: actions/setup-node@v6
        with: { node-version: 22 }
      - run: npx --yes aftercheck@0 report --notify
        env:
          GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}
          SENTRY_AUTH_TOKEN: ${{ secrets.SENTRY_AUTH_TOKEN }}
          POSTHOG_API_KEY: ${{ secrets.POSTHOG_API_KEY }}
          # …and the non-secret settings as repository variables
```

There is also a composite action ([`action.yml`](action.yml)) that runs the same command.

## CLI

```
aftercheck add <title> --due <when> --expect <text>   record a follow-up (add --help for all flags)
aftercheck list [--all]                               open follow-ups, soonest first
aftercheck due [--within <days>]                      what is due today or overdue
aftercheck run [id…]                                  run the checks of due (or given) follow-ups
aftercheck report [id…] [--notify]                    Markdown report; --notify sends it (GitHub issue)
aftercheck done <id> [--note <text>] [--item <n>]     close a follow-up, or tick checklist items
aftercheck snooze <id> <when>                         move the due date (3d, 1w, 2026-12-20)
aftercheck validate                                   check every file against the schema
aftercheck sources                                    sources and notifiers, with examples
aftercheck init [--hook] [--workflow] [--snippet F]   set up the folder, hook, Action, AGENTS.md
aftercheck hook session-start                         for an agent's SessionStart hook
aftercheck mcp                                        the MCP server (stdio)
```

Every command takes `--json` and `--dir <path to .aftercheck>`. `run` and `report` never change files. `report
--notify` exits 1 if a notification fails; failing checks don't change the exit code.

## Secrets and privacy

- API keys come only from environment variables (or GitHub Actions secrets). They are never written to files,
  issues or logs, and each source sees only the variables it declares.
- Errors from APIs are redacted: known key values and token shapes (`phx_…`, `sntrys_…`, `ghp_…`, `Bearer …`) are
  replaced with `[redacted]`.
- aftercheck sends nothing anywhere except the APIs your checks and notifiers name. There is no telemetry.

## Contributing

Sources and notifiers are small and self-contained: one file, one fixture test, one line in a registry. Start with
[CONTRIBUTING.md](CONTRIBUTING.md) and the [good first issues](GOOD-FIRST-ISSUES.md).

## License

[MIT](LICENSE)
