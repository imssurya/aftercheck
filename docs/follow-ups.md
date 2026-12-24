# Follow-ups: checks with a date

A follow-up is something to look at on a certain day: what should happen, how to measure it, and what to do then. Your agent
writes most of them. You can keep them privately, for yourself, or in a repo, for everyone who works on it.

- **Your agent is the adapter.** If your agent can read a number (a dashboard, a database, an MCP server), aftercheck
  can check it. No key to set up and no integration to wait for.
- **The rule decides, not the agent.** The agent records numbers and evidence; the `pass:` rule, written before the numbers
  were in, turns them into pass or fail.
- **In the repo, if you want.** One YAML file per follow-up in `.aftercheck/`, reviewed in the PR and committed with the
  change. `npx aftercheck init` sets that up.
- **Runs without an agent too.** Web pages, JSON APIs, GitHub, PostHog and Sentry checks run in a daily
  [GitHub Action](github-action.md) that opens an issue with the numbers.

## An example

An app's image service starts resizing photos itself instead of paying for a hosted resizer. The hoped-for win is a
smaller bill; the risk is photos that don't load. The agent that shipped it writes:

```yaml
# .aftercheck/2026-12-06-cheaper-resizer.yml
title: The hosted resizer is hardly used, so its plan can go
due: 2026-12-11
owner: "@octocat"
expect: Hosted resizes drop from about 900 a day to under 50, and people open items as often as before
if_pass: Cancel the hosted resizer's plan before it renews on 4 January
if_fail: Keep the plan, and find which photos still fall back to it
change:
  summary: Resize photos in our own image service, with the hosted resizer as a fallback
  pr: 412
  shipped: 2026-12-04
checks:
  - source: agent
    name: Hosted resizes per day
    measure: "The CDN dashboard → Images → Analytics: average transformations per day since 5 Dec (per_day)"
    pass: per_day < 50
  - source: http
    name: A resized photo still loads
    url: https://example.com/photos/sample.webp
status: open
created: 2026-12-06
```

On 11 December, the next Claude Code session in that repo starts with:

```
aftercheck: 1 follow-up is due: "The hosted resizer is hardly used, so its plan can go" (due today)
```

You say "check it". The agent asks aftercheck what to measure, reads the dashboard and records what it saw:

```
✅ The hosted resizer is hardly used, so its plan can go (pass)  [2026-12-06-cheaper-resizer]
  due 2026-12-11 · expected: Hosted resizes drop from about 900 a day to under 50, …
  ✅ Hosted resizes per day: per_day 12 (measured 2026-12-11)
     pass rule: per_day < 50
     evidence: CDN dashboard, 5–10 Dec: 1, 28, 18, 12, 6, 9
  ✅ A resized photo still loads: 1 of 1 as expected
     pass rule: failed == 0
  → decided beforehand, if it passes: Cancel the hosted resizer's plan before it renews on 4 January
```

The reading and its evidence are saved in the file, so the PR shows what was measured. aftercheck can't verify an
agent's numbers; the evidence is there so a person can.

## Quick start

```sh
npx aftercheck init        # detects your agents; --dry-run shows what it would change
npx aftercheck add "Shorter welcome copy keeps sign-ups" \
  --due 5d --expect "Welcome → account created stays at 18% or better" --pr 214 --shipped 2026-12-06 \
  --if-fail "Bring the old copy back" \
  --check '{source: agent, measure: "Analytics → funnel welcome_viewed → account_created", window: 5d, pass: "after >= baseline - 1%"}' \
  --item "Read the new copy on a small Android phone"
git add .aftercheck && git commit -m "chore: follow up on the welcome copy"
```

Then, any day:

```sh
npx aftercheck due                 # what's due today or overdue
npx aftercheck run                 # run the due checks (or: run <id>)
npx aftercheck record <id> --value after=18.9% --value baseline=18.4% --evidence "Funnel, 6–11 Dec"
npx aftercheck done <id> --note "Held at 18.9%"
npx aftercheck snooze <id> 3d
```

## It remembers what worked

A closed follow-up keeps its result and a line on what was learned, and the next agent reads it:

> You: Make the text on the sign-up page shorter.
>
> Claude: A shorter welcome text was already tried here and failed: sign-ups fell from 18.4% to 16.1%, because people want to
> know why we ask for things. I'd keep the sentence about the phone number and shorten the rest.

- A new session starts with the project's three newest results. Only the agent sees them, one line each.
- Before a change, it looks for similar ones with the `past_results` tool, and `add_followup` names up to two.
- `npx aftercheck results` lists them for you, and `results welcome text` finds the ones about that.
- An agent sees only its own project's results, unless you ask for `--all-projects`.

## The follow-up file

One file per follow-up: `.aftercheck/<created date>-<slug>.yml`. The id is the file name without `.yml`. Commands
accept any unique part of it (`aftercheck run image-resize`).

| Field | Required | What it is |
|---|---|---|
| `title` | yes | What to check, as a short sentence. |
| `due` | yes | The day it falls due, `YYYY-MM-DD`. `add` also takes `5d`, `2w`, `1mo`, `tomorrow`. |
| `repeat`, `times` | | Do it again every `7d`, `2w` or `1mo`, and how many rounds in all. Without `times` it goes on until it's dropped. |
| `expect` | yes | What should be true if the change worked, with numbers when there are any. |
| `if_pass`, `if_fail` | | What to do next, decided before the numbers are in. Shown with the result; aftercheck never runs it. |
| `owner` | | Who to tell, e.g. `"@octocat"`. Mentioned in the GitHub issue. |
| `change` | | `summary`, `pr`, `commit`, `release`, and `shipped` (a date or ISO datetime: when it went live). |
| `follows` | | The id of the follow-up before this one, e.g. week 1 when this is week 2. `run` shows how it turned out. |
| `checks` | | Metric checks and checklists, each with a `source`. |
| `notify` | | Where to report when it's due: `[github-issue]`. |
| `status` | | `open` (default) or `done`. `done`, `closed`, `result` and `note` are set by `aftercheck done` and `drop`. |
| `result` | | `pass`, `fail` or `dropped`. The pass rule sets it when an agent check was recorded; otherwise `done --result` does. |
| `history` | | Finished rounds of a repeating follow-up, with their results and readings. Written by aftercheck. |

The JSON Schema ([`schema/followup.schema.json`](../schema/followup.schema.json)) gives completion and hover docs in
editors with the YAML language server: new files start with a `# yaml-language-server: $schema=…` line.

**Windows.** A metric check compares an *after* window with a *baseline* window. Both are measured from
`change.shipped` (or the follow-up's `created` date): `window: 7d` is the 7 days after, `baseline: 7d` the 7 days
before. Without `window`, the after-window runs to the end of the due day. Without `baseline`, it is as long as the
window. If you run a check early, it says how much of the window has passed. In a repeating follow-up each round is
measured from the one before it, and the baseline stays the time before the change.

**Pass rules.** `pass:` is a small, safe expression over the source's values (no `eval`): numbers and percentages
(`18%`), `+ - * /`, `< <= > >= == !=`, `and`/`or`/`not`, parentheses, and `abs`, `min`, `max`. For example
`after >= baseline - 0.01`, `ratio >= 0.95`, `new_issues == 0 and regressed_issues <= 1`. Each source has a default.

**Commands.** An agent check can name the script that prints its numbers: `run: ./measure.sh`. aftercheck shows it and
never runs it. The agent does, under your normal permissions.

**Statuses.** A check is `pass` or `fail` (from its pass rule), `pending` (waiting for time or a person) or `error`
(it couldn't run, e.g. a missing key or a page that can't be reached). A follow-up's status is the worst of its checks: fail, then error, then
pending, then pass.

## Sources and notifiers

| Source | Kind | Values for `pass:` | Variables |
|---|---|---|---|
| `agent` | Any number an agent can get with its own tools. `measure:` says where to look; the agent records the reading with its evidence (`record_result`, or `aftercheck record`) | The names you use in `pass:` | |
| `http` | Public pages and JSON APIs as they are now: `status`, `contains`, `not_contains`, or a number at `json: path.to.number`. Reads what the server sends, not what JavaScript adds | `failed`, `ok`, `total`, `value` | |
| `posthog` | Funnel (`funnel: [a, b, …]`) or trend (`event: x`, `math: total \| dau`) | `after`, `baseline`, `change`, `ratio`, and totals | `POSTHOG_API_KEY` (personal key, `query:read`), `POSTHOG_PROJECT_ID`, `POSTHOG_HOST` |
| `sentry` | Issues first seen after `shipped` (and their rate vs the baseline window), and regressed ones | `new_issues`, `new_issues_per_day`, `baseline_new_issues`, `baseline_new_issues_per_day`, `regressed_issues`, `issues`, `events`, `users` | `SENTRY_AUTH_TOKEN` (`event:read`), `SENTRY_ORG`, `SENTRY_PROJECT`, `SENTRY_URL` |
| `github` | CI failure rate, new bug reports and revert commits since the change, vs the baseline. **No key** for public repos; in Actions it uses `GITHUB_TOKEN` | `ci_failure_rate`, `baseline_ci_failure_rate`, `new_issues_per_day`, `baseline_new_issues_per_day`, `reverts`, … | `GITHUB_TOKEN` (optional), `GITHUB_REPOSITORY` |
| `manual` | A checklist (`items:`) a person ticks with `aftercheck done <id> --item <n>` | `done`, `total` | |

| Notifier | What it does | Variables |
|---|---|---|
| `github-issue` | One issue per follow-up (label `aftercheck`), mentioning the owner, with the numbers. Later runs update it; a change of result adds a comment; `aftercheck done` closes it. | `GITHUB_TOKEN`, `GITHUB_REPOSITORY`, `GITHUB_API_URL` |
| `telegram` | Posts a due follow-up summary to a Telegram chat each run. | `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` |

`aftercheck sources` prints each source's fields, values and an example. For a check that should
run without an agent, a dedicated source is better, and you can help: [good first issues](https://github.com/imssurya/aftercheck/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22)
for GA4, Play vitals, Cloudflare, Datadog, Stripe, npm downloads, Slack, Discord, ntfy and more.
