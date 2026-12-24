# Changelog

## Unreleased

- **Private follow-ups, for every folder.** `aftercheck init --private` sets up `~/.aftercheck`: follow-ups for folders that
  aren't git repos, or whose repo shouldn't have them, kept only on your machine. A repo with its own `.aftercheck/` works
  as before. `aftercheck move --private` and `--repo` move a project's follow-ups in and out.
- **`aftercheck next`: every project in one list**, by when it's due, with what was closed lately. `--by-project` groups it,
  and `--project <name>` shows one. In MCP: `list_due` with `all_projects`.
- **Your turn: what agents left for you.** With private follow-ups, the end-of-turn hook keeps the list under "Waiting on
  you" and the question a chat ended on. `next`, the board and the next session in that project show them, with work
  that nobody pushed or committed for a day. Once you go on in a newer chat of that project, they're folded away by
  themselves. `done`, `drop` and `snooze` take their ids, and each comes with the command that reopens its chat. `AFTERCHECK_YOUR_TURN=off` turns it off.
- **It remembers what worked.** A new session's agent gets the project's three newest results. `past_results` (MCP) and
  `aftercheck results [words]` look up others, `add_followup` names similar ones, and closing a follow-up asks for pass or
  fail and what was learned.
- **`aftercheck board`**: that list as a local page, with buttons to close, move or drop a check, or to copy the command that
  has Claude run it. It sorts by day or by project. It answers only on your machine, needs a random token, and never runs
  a check itself.
- **`aftercheck menubar --install`** (macOS): how many checks are due in the menu bar, the board in a panel, and one
  notification on the morning something is due. Compiled on your Mac from one Swift file.
- **Codex, Gemini CLI and Antigravity get the hooks too** ([#15](https://github.com/imssurya/aftercheck/issues/15)): what's
  due when a session starts, and the follow-up guard at the end of a turn. `aftercheck init` adds them to a repo.
  `aftercheck init --private --agents codex,gemini,antigravity` adds them, and the MCP server, to your own settings, so
  they work in every folder. `aftercheck hook` takes `--format codex`, `gemini` or `antigravity`.
- **One command to start: `npx aftercheck`.** It reads your last 14 days of chats, shows what they left for you across every
  project, and offers to keep that list up to date: your own list in `~/.aftercheck`, the plugin in Claude Code, and hooks and
  tools in Codex and Antigravity. It shows every change first if you want, and never asks anything without a terminal
  (`--yes` sets it up without asking). After that, `npx aftercheck` is your list.
- **One command to leave: `npx aftercheck remove`.** It takes all of that out again. Your other settings stay the same.
  Your list stays unless you say `--with-list`.
- **A README you can finish**, with the rest in [`docs/`](docs).
- **`help` shows the 7 everyday commands**, `help --all` every command. `init` in a repo without agent files sets up the agents
  on your computer.
- **`scan` is one list of what your past chats left behind**: things agents left for you, checks they put off, and work that was
  never pushed or committed. It leaves out checks that are recorded, open or closed, and folds what's probably settled because
  you've had a newer chat in that project since. It looks back 14 days, and reads two weeks of chats in about 2 seconds instead of 8.
- **`scan` reads Codex and Gemini CLI sessions**, and says which agent each thing came from.
- **The board asks the agent you have.** Without Claude Code its button opens Codex, Gemini or Antigravity; `--agent` on
  `board` and `menubar --install` picks one.
- **A new logo:** a face whose wink is a check mark. It's in the README, the plugin, the board, the menu bar and
  the Mac app. It winks when you finish a check on the board.
- **Repeating follow-ups.** `repeat: 7d` (or `2w`, `1mo`) with an optional `times: 3`. Closing a round saves its result and
  readings to `history` and moves the date on. Each round gets its own GitHub issue.
- **Results.** Closed follow-ups keep `pass`, `fail` or `dropped`. The pass rule sets it when an agent check was recorded.
  `aftercheck drop <id>` closes one nobody needs any more.
- **`follows: <id>`** links a follow-up to the one before it, and `run` shows how that one turned out.
- **`run:` on agent checks** names the script that prints the numbers. aftercheck shows it to the agent and never runs it.
- **Ready for Windows.** The hooks `init` writes for Claude Code no longer need a shell, Codex gets its own Windows command, and
  the commands that reopen a chat work in PowerShell. The tests now run on Windows and Mac as well as Linux.
- **More kinds of keys are blanked out** in what's shown and kept: passwords in web and database addresses, `NAME_SECRET=…`, and
  keys from Slack, Stripe, Hugging Face, SendGrid and DigitalOcean. "token verification" isn't taken for one any more.
- **18.9% is 0.189**, not 0.18899999999999997, so a reading that's exactly on the line passes.
- **`scan --pick`** goes through the forgotten checks one by one and records the ones you choose.
- Files that use the new fields need 0.5.0 or later: older versions report them as invalid.
- **Worktrees see their main checkout's follow-ups.**
- **Due in another project?** With the private store, session start also names the other projects with something due, once a
  day. `run`, `done`, `snooze` and `record` find a follow-up by its id from any folder.
- **The guard stays quiet when the agent scheduled its own return** (a wake-up, a cron job or a monitor), and when a check
  about the same thing is already recorded for the day the message names.
- **`scan` and the guard match far more accurately.** A date must still be to come ("live since 18 December" no longer
  counts), "check" and "review" as nouns count only when they're scheduled, and "I'll record it" has to be about a check.
  A sentence that names a day now counts as certain. In the author's own sessions, about 8 in 10 results are now real
  checks, up from fewer than half.
- **`scan` lists each check once**, with the day it was for and how often it was said.

## 0.4.0 (2026-12-23)

- **Agent checks (`source: agent`).** For any number an agent can get with its own tools: `measure` says where to look,
  the agent records the reading with its evidence (`record_result` in MCP, `aftercheck record` in the CLI), and the
  `pass:` rule decides. Readings are kept in the follow-up file. An early reading keeps the check waiting.
- **`aftercheck scan`.** Lists the checks your agent put off in past Claude Code sessions and never recorded. Local
  only, and it works before any setup. `--review` lets you judge a sample to see how often it's right.
- **Web checks (`source: http`), no key.** Public pages and JSON APIs: the status, a text that must or must not be
  there, or a number.
- **`if_pass` and `if_fail`.** What to do next, decided before the numbers are in. Shown with the result, never run.
- The agent instructions, the skill and the guard now prefer an agent check over a checklist when there is a number.
  Re-run `npx aftercheck init` to refresh them.
- `directory-plugin/` has its own version and no longer changes with CLI releases.
- **A Sentry check no longer passes on a partial list** ([#17](https://github.com/imssurya/aftercheck/pull/17), thanks
  @krahul70248). Sentry's issue list is read up to 10 pages; when there are more, the check now reports an error and
  suggests a narrower query or time window. Before, it counted only the pages it had read and could miss regressions.

## 0.3.2 (2026-12-10)

- **`telegram` notifier** ([#16](https://github.com/imssurya/aftercheck/pull/16), thanks @krahul70248): posts a due
  follow-up's summary to a Telegram chat. Set `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID`.
- **The follow-up guard catches more.** An eval with 160 headless Claude Code runs on Haiku and Sonnet
  ([docs/guard-eval.md](docs/guard-eval.md), `scripts/eval-guard.mjs`) found these gaps, now fixed:
  - An offer to record a follow-up instead of recording it ("I can record one for the conversion check"), and
    "after deploying", "after you deploy", "after the change ships" and "before and after". Caught: 32 of 40
    deferred checks in the eval, up from 17, with no false alarms.
  - "I haven't recorded a follow-up" no longer counts as a recorded follow-up.
- **Directory plugin pins the CLI.** Its commands and skill run `npx aftercheck@<this version>`, so the version that
  was reviewed is the one that runs. `npm run build` keeps the pin in step with `package.json`.

## 0.3.1 (2026-12-06)

- Plugin, ready for the Claude Code plugin directory: the SessionStart hook is a small `node` script (no shell) that
  runs aftercheck only in projects with `.aftercheck/`; the hook and MCP server pin the exact aftercheck version; the
  plugin folder has its own README with a privacy section; `plugin.json` links documentation, support and privacy.
  `npm run build` keeps the pinned versions, `plugin.json` and `server.json` in step with `package.json`.

## 0.3.0 (2026-12-06)

- **`github` source, no key needed.** CI failure rate on the branch, new bug reports (`labels: [bug]` by default) and
  revert commits after the change, against the baseline. Public repos need no token; in GitHub Actions it uses
  `GITHUB_TOKEN` and `GITHUB_REPOSITORY`. The workflow template now grants `actions: read`.

## 0.2.0 (2026-12-06)

- **The follow-up guard.** A Claude Code Stop hook: when Claude ends a turn by deferring a check ("watch the error
  rate over the next few days") and no follow-up was recorded in that turn, it stops the turn once and asks Claude to
  record one. Only in repos with `.aftercheck/`; it never loops (it lets the second stop through); about 40 ms;
  `AFTERCHECK_GUARD=off` turns it off. In the plugin, and as `aftercheck hook stop`.
- **One-command setup.** `npx aftercheck init` detects the agents a repo uses (Claude Code, Codex, Cursor, Gemini CLI,
  Antigravity, Copilot, Devin) and writes their instructions and MCP config, plus Claude Code's hooks and the daily
  workflow when the repo uses Actions. `--dry-run`, `--agents`, `--no-hooks`, `--no-mcp`, `--local`, `--cli`.
  Re-running is safe. The old `--hook` flag is now the default; `--hook-command` still works. For Claude Code it
  copies the guard to `.claude/hooks/aftercheck-guard.mjs` and runs it with `node` (~40 ms; through npx it was ~1 s
  per turn).
- `null` means "not set" for optional fields, in agent input (`"pr": null`) and YAML (`pr: ~`). Agents send it often;
  before, the first `add_followup` failed. Union errors now say what's expected ("Expected number or string").
- `npm run check` builds before testing, so tests run the freshly built plugin guard.

## 0.1.2 (2026-12-06)

- Sentry compares with the baseline. It also counts issues first seen in the baseline window before the change
  (same query), and adds `new_issues_per_day`, `baseline_new_issues` and `baseline_new_issues_per_day`. The default
  pass rule is now `new_issues_per_day <= baseline_new_issues_per_day and regressed_issues == 0`: on a real app, a
  few new low-volume issues (ANRs, hangs) appear every day, so "zero new issues" failed whatever the change did.
  Per-day rates keep the comparison fair while the window is still running. To keep the old, strict rule, write
  `pass: new_issues == 0 and regressed_issues == 0`.

## 0.1.1 (2026-12-06)

Fixes from the first run against real PostHog and Sentry data:

- Sentry: an issue counts as new only when it was first seen after the change. With a date range, Sentry's
  top-level `firstSeen` is the first event inside the window, so before this fix every issue with events in the
  window counted as new. aftercheck now reads `lifetime.firstSeen`.
- PostHog trends: per-day averages divide by the window's real length. PostHog buckets days in the project's time
  zone, so a 7-day window can come back as 8 buckets with partial days at the edges, which made `math: dau` averages
  too low.
- The PostHog and Sentry fixtures now mirror the structure of real responses (values are made up).

## 0.1.0 (2026-12-06)

First version.

- The follow-up file format (`.aftercheck/<date>-<slug>.yml`) with a JSON Schema for editors.
- CLI: `add`, `list`, `due`, `run`, `report`, `done`, `snooze`, `validate`, `sources`, `init`, `hook`, `mcp`.
- Sources: PostHog (funnel and trend), Sentry (new and regressed issues), manual checklist.
- Notifier: GitHub issue (one per follow-up, updated in place, closed when done).
- MCP server with `add_followup`, `list_due`, `run_check`, `close_followup`.
- Claude Code plugin (SessionStart hook, MCP server, skill), an `AGENTS.md` snippet, a daily GitHub workflow and a
  composite action.
