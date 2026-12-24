<img src="https://raw.githubusercontent.com/imssurya/aftercheck/main/docs/icon-animated.svg" width="96" height="96" alt="">

# aftercheck

[![npm](https://img.shields.io/npm/v/aftercheck)](https://www.npmjs.com/package/aftercheck)
[![CI](https://github.com/imssurya/aftercheck/actions/workflows/ci.yml/badge.svg)](https://github.com/imssurya/aftercheck/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![aftercheck MCP server](https://glama.ai/mcp/servers/imssurya/aftercheck/badges/score.svg)](https://glama.ai/mcp/servers/imssurya/aftercheck)

**Agent follow-ups for shipped changes, kept in the repo and actually checked.**

An agent ships a change and says "check the sign-up rate in five days" or "watch Sentry for new crashes this week".
Then the session ends and nobody checks. See how often that has happened to you:

```sh
npx aftercheck scan
```

It reads the Claude Code, Codex and Gemini CLI sessions on your machine and lists the checks your agent put off and
never recorded. Nothing is installed, and nothing leaves your machine.

aftercheck turns the next one into a file in the repo, next to the change: what should happen, when to look, how to
measure it, and what to do then. When the day comes, your next agent session tells you, the agent measures it, and the
rule you wrote before the numbers were in decides whether it passed.

> **Status: early (0.x).** The file format and commands may still change. Feedback is very welcome.

- **Your agent is the adapter.** If your agent can read a number (a dashboard, a database, an MCP server), aftercheck
  can check it. No key to set up and no integration to wait for.
- **The rule decides, not the agent.** The agent records numbers and evidence; the `pass:` rule in the repo turns them
  into pass or fail.
- **Your agent can't forget.** The follow-up guard (a hook that runs at the end of a turn) notices when the agent stops at
  "keep an eye on the error rate for a few days" with nothing recorded, and has it record the follow-up first.
- **Nothing left for you gets lost.** What agents leave for you at the end of a chat ("Waiting on you: test it on a phone")
  goes on [one list](#your-turn), for every project, until you deal with it or go on in a newer chat.
- **It remembers what worked.** Before a similar change, your agent already knows that the last one
  [failed, and why](#it-remembers-what-worked).
- **In the repo.** One YAML file per follow-up in `.aftercheck/`, reviewed in the PR and committed with the change.
  Nothing lives in an account or a chat history.
- **Works with your agents.** One `npx aftercheck init` sets up Claude Code, Codex, Gemini CLI and Antigravity with
  instructions, the MCP server and the hooks, and Cursor, Copilot and Devin with the first two.
- **Runs without an agent too.** Web pages, JSON APIs, GitHub, PostHog and Sentry checks run in a daily GitHub Action
  that opens an issue with the numbers.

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

## The follow-up guard

Agents promise to check things later all the time. The guard makes the promise stick. It runs when Claude Code, Codex,
Gemini CLI or Antigravity is about to end a turn. If the agent's last message defers a check ("watch timeout rates over
the next few days", "compare conversion once it's live", "re-measure on Tuesday") and no follow-up was recorded in that
turn, it stops the turn once and asks the agent to record one. The agent then calls `add_followup` and tells you what it
recorded, or says in one line why none is needed.

A replay of a real run (Claude Code with the aftercheck plugin, Haiku, a repo with no instructions about aftercheck):

![Claude says to watch timeout rates over the next few days; the follow-up guard stops it; Claude records a follow-up due 2026-12-11](https://raw.githubusercontent.com/imssurya/aftercheck/main/docs/guard-demo.svg)

- It only acts in repos that have a `.aftercheck/` folder, or everywhere once you set up
  [private follow-ups](#every-project-on-your-machine). It stays quiet when Claude scheduled its own return, and lets the
  agent stop the second time, so it can't loop.
- It reads the agent's last message and the current turn of its session file; nothing leaves your machine. It takes
  about 40 ms.
- `AFTERCHECK_GUARD=off` turns it off. `aftercheck hook stop --verbose` explains a decision.
- The phrases it looks for are a list in [`src/guard/stop-guard.ts`](src/guard/stop-guard.ts) with a test table;
  missed phrasings are easy first contributions.
- In [an eval with 160 headless Claude Code runs](docs/guard-eval.md), when Claude put off a check, a follow-up was recorded in
  37 of 41 runs with the guard and 20 of 39 without it (Haiku and Sonnet), with no blocks in the control runs.
  `scripts/eval-guard.mjs` re-runs it.

`npx aftercheck init` installs it, and so does the full plugin for Claude Code.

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

## Every project on your machine

Not everything belongs in a repo: a folder that isn't one, a client's project, a check only you care about. Set up
private follow-ups once, and they work in every folder:

```sh
npx aftercheck init --private      # creates ~/.aftercheck; nothing in it leaves your machine
npx aftercheck next                # every project in one list: your turn, overdue, today, this week, later, recently closed
npx aftercheck next --by-project   # the same, grouped; --project shop shows one
```

- A repo with its own `.aftercheck/` keeps using it, so teams and the GitHub Action work as before. Everything else goes
  to `~/.aftercheck` (or `AFTERCHECK_HOME`), one folder per project. Git worktrees share their main checkout's.
- `run`, `done`, `snooze` and `record` find a follow-up by its id from any folder.
- To hear about them when a session starts, and to have new ones recorded, set up your agent once for every folder. Claude
  Code: [the full plugin](#agents). Codex, Gemini CLI and Antigravity:

  ```sh
  npx aftercheck init --private --agents codex,gemini,antigravity   # add --dry-run to see the files first
  ```

  It adds the hooks and the MCP server to your own settings (`~/.codex`, `~/.gemini`) and keeps what's there. Each session
  then starts with what's due in that project, and names the others once a day.
- `aftercheck move --private` takes a repo's follow-ups out of it, and `move --repo` puts them back.
- `aftercheck scan --all-projects --pick` goes through the checks your agent forgot, and records the ones you choose.

### Your turn

Agents often end with things only you can do, and then the chat is closed and they're gone. With private follow-ups set
up, the hook at the end of a turn keeps them, and `next`, the board and the next chat in that project show them:

```
Your turn
- Test the photo upload on a phone.  (shop, Claude, today)
  turn-257b3290
  cd '/work/shop' && claude --resume 9486bb19
- Shall I push the branch?  (notes, Codex asked yesterday)
  turn-b22e3ed2
  cd '/work/notes' && codex resume 0199a4c2
```

- It finds a list under words like "Waiting on you", the question a chat ended on (after 30 minutes), and commits and
  changes in your projects that nobody pushed or committed for a day. Collecting it never stops the agent and uses no
  tokens.
- **Answering in the chat is enough.** A chat keeps only its newest list, and once you go on in a newer chat of the same
  project, what the older ones left is folded away: `next --all` and a button on the board still show it. A chat that was
  already open doesn't count, and neither does one that a script ran (`claude -p`, `codex exec`).
- `aftercheck done turn-257b3290` takes one off, `snooze turn-257b3290 3d` makes it a check for that day, and the last line
  of each reopens the chat. Agents take them off too, when you say one is done.
- A thing two chats mention shows once, and everything leaves after 14 days.
- It's kept in `~/.aftercheck` with token shapes redacted, never in a repo. `AFTERCHECK_YOUR_TURN=off` turns it off.
- `npx aftercheck scan` shows the list from your past sessions, with nothing set up.

### The board and the menu bar

```sh
npx aftercheck board               # the same list as a page in your browser, with buttons
npx aftercheck menubar --install   # macOS: a menu bar icon with the count, and one notification on the morning something is due
```

![The board, sorted by day: a check that's due today, three things under "Your turn" with Done, Later and Open chat buttons, what comes later, and a switch to sort by project.](https://raw.githubusercontent.com/imssurya/aftercheck/main/docs/board.png)

- **Ask Claude** copies a command that opens Claude in the right project and runs that check. Without Claude Code the
  button asks Codex, Gemini or Antigravity, whichever you have; `--agent codex` picks one. **Done**, **Later** and **Drop**
  do what the commands do. **Open chat** copies the command that reopens the chat something came from.
- **By day** or **By project**: it remembers which you picked.
- The board only answers on your own machine, needs a random token that changes each time, and never runs a check or a
  command itself.
- The menu bar app is one Swift file ([`menubar/AftercheckBar.swift`](menubar/AftercheckBar.swift)), compiled on your Mac
  with Apple's command line tools. `--uninstall` removes everything it added. Run `--install` again to update it.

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

## Working on aftercheck itself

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

The JSON Schema ([`schema/followup.schema.json`](schema/followup.schema.json)) gives completion and hover docs in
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

## Agents

**`npx aftercheck init`** looks at the repo and sets up each agent it finds. Everything it writes is committed, so the
whole team gets it, and re-running it changes nothing (or refreshes the guard script). The hooks are two: what's due when
a session starts, and the follow-up guard at the end of a turn.

| Agent | Found by | Instructions | MCP server | Hooks |
|---|---|---|---|---|
| Claude Code | `.claude/`, `CLAUDE.md` | `CLAUDE.md` | `.mcp.json` | `.claude/settings.json` |
| Codex | `.codex/` | `AGENTS.md` | `.codex/config.toml` (trusted projects) | `.codex/hooks.json`, after you approve them with `/hooks` |
| Cursor (Grok Build) | `.cursor/`, `.cursorrules` | `AGENTS.md` | `.cursor/mcp.json` | |
| Gemini CLI | `.gemini/`, `GEMINI.md` | `GEMINI.md` | `.gemini/settings.json` (trusted folders) | `.gemini/settings.json` |
| Antigravity CLI | `.agents/` | `AGENTS.md` | `.agents/mcp_config.json` | `.agents/hooks.json` |
| GitHub Copilot | `.github/copilot-instructions.md`, `.github/instructions/` | `AGENTS.md` | `.mcp.json` | |
| Devin Desktop (Windsurf) | `.devin/`, `.windsurf/`, `.windsurfrules` | `AGENTS.md` | `.devin/mcp_config.json` | |

With no agent files it writes `AGENTS.md`, which most of them read. `--agents claude,cursor` picks agents yourself,
`--no-hooks` skips the hooks (use it if you install the full plugin), `--local` puts Claude Code's in
`settings.local.json`, and the [instructions](snippets/agents.md) tell agents to record a follow-up instead of only
saying "check this later". It also adds the daily GitHub workflow when the repo already uses Actions.

A model isn't an agent: Gemini 4 Neon, for example, works through whichever of these you run it in. The ChatGPT chat
can't use aftercheck, because it only reaches online servers and your follow-ups are files on your machine.

**Claude Code plugins**, for just you rather than the team. Pick one:

- **From Anthropic's plugin directory** ([`directory-plugin/`](directory-plugin)), in one step: a skill that has Claude
  record follow-ups, and the `due`, `add` and `run` commands. It runs aftercheck 0.3.2, so it doesn't have agent checks
  or web checks yet.

  ```
  /plugin install aftercheck-follow-ups@anthropic-plugin-directory
  ```

- **The full plugin** ([`claude-plugin/`](claude-plugin)), always the current version: the same two hooks as `init`
  (due follow-ups at session start, and the follow-up guard), the MCP server and a skill.

  ```
  /plugin marketplace add imssurya/aftercheck
  /plugin install aftercheck@aftercheck
  ```

The SessionStart hook prints nothing when there's nothing to say, never fails a session, and gives a one-line
`systemMessage` for you when something is due or waiting for you, plus the details for the agent. `--format` picks the agent's own shape; `aftercheck hook
session-start --format text` prints plain text for agents whose hooks add stdout to the context.

**MCP server:** `aftercheck mcp` (stdio), with `add_followup`, `list_due`, `run_check`, `record_result`,
`close_followup` and `past_results`:
`claude mcp add aftercheck -- npx --yes aftercheck@0 mcp`.

## With Claude Code scheduled tasks

A [scheduled task](https://code.claude.com/docs/en/routines) can wake an agent every morning, and aftercheck tells it
what to do: the schedule is the alarm clock, and the repo holds the rule and the record. Give a daily task this prompt:

> Run `npx aftercheck due`. If nothing is due, stop. For each due follow-up, run `npx aftercheck run <id>`, measure
> what its agent checks ask for with your tools, and save it with `npx aftercheck record`. Never guess a number; say
> which ones you couldn't get. Open a PR with the changed files, with the results and the `if_pass` or `if_fail` step
> in its description. Don't close follow-ups and don't act on the next step.

The task needs access to whatever the checks measure (its connectors). Checks it can't reach stay waiting.

## GitHub Action

A daily run of the due follow-ups that opens or updates one issue per follow-up. Agent checks show as waiting there,
with what to measure. `aftercheck init --workflow` writes
[this workflow](examples/github-workflow.yml):

```yaml
on:
  schedule: [{ cron: "17 6 * * *" }]
  workflow_dispatch:
permissions: { contents: read, issues: write, actions: read }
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
aftercheck scan [--all-projects] [--pick]             checks your agent put off and never recorded; --pick records them
aftercheck add <title> --due <when> --expect <text>   record a follow-up (add --help for all flags)
aftercheck list [--all]                               open follow-ups, soonest first
aftercheck due [--within <days>]                      what is due today or overdue
aftercheck next [--by-project] [--project <name>]     every project in one list, with what's your turn
aftercheck results [words] [--all-projects]           how earlier changes turned out, and what was learned
aftercheck board [--port <n>] [--no-open]             the same list as a page in your browser, with buttons
aftercheck menubar --install | --uninstall            the macOS menu bar app
aftercheck run [id…]                                  run the checks of due (or given) follow-ups
aftercheck report [id…] [--notify]                    Markdown report; --notify sends it (GitHub issue)
aftercheck record <id> --value <name>=<n> --evidence <text>   save an agent check's reading
aftercheck done <id> [--result pass|fail] [--note <text>]   close a follow-up, or save a repeating one's round
aftercheck done <id> --item <n>                       tick a checklist item
aftercheck drop <id> [--note <text>]                  close one nobody needs any more; stops a repeating one
aftercheck snooze <id> <when>                         move the due date (3d, 1w, 2026-12-20)
aftercheck validate                                   check every file against the schema
aftercheck sources                                    sources and notifiers, with examples
aftercheck init [--dry-run] [--agents a,b]           set up this repo for the agents it uses (init --help)
aftercheck init --private                             set up private follow-ups for every folder
aftercheck move --private | --repo                    move a project's follow-ups out of the repo, or into it
aftercheck hook session-start | stop                  agent hooks: due follow-ups; the follow-up guard
aftercheck mcp                                        the MCP server (stdio)
```

Every command takes `--json` and `--dir <path to .aftercheck>`. `run` and `report` never change files. `report
--notify` exits 1 if a notification fails; failing checks don't change the exit code.

## Secrets and privacy

- API keys come only from environment variables (or GitHub Actions secrets). They are never written to files,
  issues or logs, and each source sees only the variables it declares.
- Errors from APIs are redacted: known key values and token shapes (`phx_…`, `sntrys_…`, `ghp_…`, `Bearer …`) are
  replaced with `[redacted]`.
- aftercheck sends nothing anywhere except the APIs and pages your checks and notifiers name. There is no telemetry.
- `scan` reads your agents' session files on your machine, only when you run it, and prints to your terminal. It isn't
  an MCP tool. Token shapes are redacted.
- "Your turn" keeps sentences from the end of your agents' messages in `~/.aftercheck/your-turn`, readable only by your
  account, for 14 days, with when each chat started and ended. The next session in the same project reads them.
- `record` saves evidence in the repo, so keep personal data out of it.

## Contributing

Sources and notifiers are small and self-contained: one file, one fixture test, one line in a registry. Start with
[CONTRIBUTING.md](CONTRIBUTING.md) and the [good first issues](GOOD-FIRST-ISSUES.md).

## License

[MIT](LICENSE)
