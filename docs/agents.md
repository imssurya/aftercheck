# Agents

There are two ways to add aftercheck to your agents, and you can use both.

| | For you, in every project | For everyone in one repo |
|---|---|---|
| Command | `npx aftercheck` | `npx aftercheck init` |
| Writes to | your own settings and `~/.aftercheck` | the repo, to commit |
| Agents | Claude Code, Codex, Antigravity (Gemini CLI: see below) | the seven in the table below |
| Take it out | `npx aftercheck remove` | delete the files `init` wrote |

If a repo has its own hooks and you have yours, both run: you see the reminder twice, and nothing else changes.

## For you, in every project

`npx aftercheck` adds the agents that have run on this computer. `npx aftercheck --yes` does it without asking.

- **Claude Code** gets the full plugin: the two hooks, the MCP server and a skill.
- **Codex and Antigravity** get the hooks and the MCP server in their own settings (`~/.codex`, `~/.gemini/config`), next to
  what's there. Codex runs a new hook only after you approve it: type `/hooks`.
- **Gemini CLI**: `npx aftercheck init --private --agents gemini`.

## For everyone in one repo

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

With no agent files it sets up the agents on your own computer, and without any of those it writes `AGENTS.md`, which most of
them read. `--agents claude,cursor` picks agents yourself,
`--no-hooks` skips the hooks (use it if you install the full plugin), `--local` puts Claude Code's in
`settings.local.json`, and the [instructions](../snippets/agents.md) tell agents to record a follow-up instead of only
saying "check this later". It also adds the daily GitHub workflow when the repo already uses Actions.

A model isn't an agent: Gemini 4 Neon, for example, works through whichever of these you run it in. The ChatGPT chat
can't use aftercheck, because it only reaches online servers and your follow-ups are files on your machine.

**Claude Code plugins**, for just you rather than the team. `npx aftercheck` installs the full one. By hand, pick one:

- **From Anthropic's plugin directory** ([`directory-plugin/`](../directory-plugin)), in one step: a skill that has Claude
  record follow-ups, and the `due`, `add` and `run` commands. It runs aftercheck 0.3.2, so it doesn't have agent checks
  or web checks yet.

  ```
  /plugin install aftercheck-follow-ups@anthropic-plugin-directory
  ```

- **The full plugin** ([`claude-plugin/`](../claude-plugin)), always the current version: the same two hooks as `init`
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

## Windows

`npx aftercheck` sets up Claude Code, Codex and Antigravity on Windows too. In a repo, `init` writes hooks for Claude Code and
Codex that work on Windows; the ones for Gemini CLI and Antigravity need a Mac or Linux shell. The commands that reopen a chat
are for PowerShell. The menu bar app is for macOS: use `npx aftercheck board`.

## The follow-up guard

Agents promise to check things later all the time. The guard makes the promise stick. It runs when Claude Code, Codex,
Gemini CLI or Antigravity is about to end a turn. If the agent's last message defers a check ("watch timeout rates over
the next few days", "compare conversion once it's live", "re-measure on Tuesday") and no follow-up was recorded in that
turn, it stops the turn once and asks the agent to record one. The agent then calls `add_followup` and tells you what it
recorded, or says in one line why none is needed.

A replay of a real run (Claude Code with the aftercheck plugin, Haiku, a repo with no instructions about aftercheck):

![Claude says to watch timeout rates over the next few days; the follow-up guard stops it; Claude records a follow-up due 2026-12-11](guard-demo.svg)

- It only acts in repos that have a `.aftercheck/` folder, or everywhere once you set up
  [private follow-ups](your-list.md). It stays quiet when Claude scheduled its own return, and lets the
  agent stop the second time, so it can't loop.
- It reads the agent's last message and the current turn of its session file; nothing leaves your machine. It takes
  about 40 ms.
- With only your private list, it leaves chats alone that a script runs (`claude -p`, `codex exec`), because the script prints
  the last answer. In a repo with its own `.aftercheck/` it acts there too.
- `AFTERCHECK_GUARD=off` turns it off. `aftercheck hook stop --verbose` explains a decision.
- The phrases it looks for are a list in [`src/guard/stop-guard.ts`](../src/guard/stop-guard.ts) with a test table;
  missed phrasings are easy first contributions.
- In [an eval with 160 headless Claude Code runs](guard-eval.md), when Claude put off a check, a follow-up was recorded in
  37 of 41 runs with the guard and 20 of 39 without it (Haiku and Sonnet), with no blocks in the control runs.
  `scripts/eval-guard.mjs` re-runs it.

`npx aftercheck init` installs it, and so does the full plugin for Claude Code.

## With Claude Code scheduled tasks

A [scheduled task](https://code.claude.com/docs/en/routines) can wake an agent every morning, and aftercheck tells it
what to do: the schedule is the alarm clock, and the repo holds the rule and the record. Give a daily task this prompt:

> Run `npx aftercheck due`. If nothing is due, stop. For each due follow-up, run `npx aftercheck run <id>`, measure
> what its agent checks ask for with your tools, and save it with `npx aftercheck record`. Never guess a number; say
> which ones you couldn't get. Open a PR with the changed files, with the results and the `if_pass` or `if_fail` step
> in its description. Don't close follow-ups and don't act on the next step.

The task needs access to whatever the checks measure (its connectors). Checks it can't reach stay waiting.
