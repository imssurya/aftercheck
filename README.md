<img src="https://raw.githubusercontent.com/imssurya/aftercheck/main/docs/icon-animated.svg" width="96" height="96" alt="">

# aftercheck

[![npm](https://img.shields.io/npm/v/aftercheck)](https://www.npmjs.com/package/aftercheck)
[![CI](https://github.com/imssurya/aftercheck/actions/workflows/ci.yml/badge.svg)](https://github.com/imssurya/aftercheck/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![aftercheck MCP server](https://glama.ai/mcp/servers/imssurya/aftercheck/badges/score.svg)](https://glama.ai/mcp/servers/imssurya/aftercheck)

**See everything your agents left for you, across every project.**

Agents end a chat with "test it on your phone", "shall I push the branch?" or "check the error rate in a few days". Then you
close the chat, and it's gone. This finds them again:

```sh
npx aftercheck
```

```
Read 41 chats (36 Claude Code, 5 Codex) from the last 14 days. Nothing left this computer.

4 things are waiting for you.
- Compare the sign-up rate a week after the new form.  (a check for 2027-01-02, not recorded)
  shop, Claude, today
  cd '/work/shop' && claude --resume 9486bb19
- Shall I push the branch?
  notes, Codex asked yesterday
  cd '/work/notes' && codex resume 0199a4c2
- Test the photo upload on a phone.
  shop, Claude, 2 days ago
  cd '/work/shop' && claude --resume 51c0de7a
- feat/upload: 3 commits not pushed
  shop, since 2026-12-21

12 older, probably settled: npx aftercheck --all

Keep this list up to date by itself? It adds aftercheck to Claude Code and Codex.
See what changes first (s), yes (y), no (n):
```

The last line of each reopens the chat it came from. Answer "no" and nothing on your computer changes. It needs
[Node](https://nodejs.org) 20.12 or later, on Mac, Windows or Linux.

> **Status: early (0.x).** Commands may still change. [Tell me](https://github.com/imssurya/aftercheck/issues) what's wrong
> or missing.

## What you get after a "yes"

- **One list for all your agents.** Claude Code, Codex and Antigravity add to it by themselves, from every project.
- **Your next chat knows.** It starts by telling you what the last one left for you in that project, and what's due.
- **Checks come back on their day.** "Check the error rate in three days" gets a date. On that day your agent measures it, and
  the rule written beforehand says whether it passed.
- **Agents can't forget.** When one ends with "keep an eye on it" and records nothing, it's
  [asked once to record it](docs/agents.md#the-follow-up-guard).
- **It clears itself.** Answer in a chat, or go on in a newer one, and the old line folds away. You don't have to tick anything
  off.

![The board: a check that's due today, three things waiting for you with Done, Later and Open chat buttons, and what comes later.](https://raw.githubusercontent.com/imssurya/aftercheck/main/docs/board.png)

## Everyday commands

| Command | What it does |
|---|---|
| `npx aftercheck` | your list, across every project |
| `npx aftercheck board` | the same list in your browser, with buttons |
| `npx aftercheck done <id>` | takes something off the list, or closes a check |
| `npx aftercheck snooze <id> 3d` | brings it back later |
| `npx aftercheck add "Error rate is normal" --due 3d --expect "Under 1%"` | a check of your own |
| `npx aftercheck init` | sets up a repo, for everyone who works in it |
| `npx aftercheck remove` | takes aftercheck out again |

`npx aftercheck help --all` lists [every command](docs/cli.md). On a Mac, `npx aftercheck menubar --install` puts the count in
your menu bar.

## What it changes on your computer

Only this, and only after you say yes. Press `s` to see it first.

| Where | What |
|---|---|
| `~/.aftercheck` | your list, one folder for each project |
| Claude Code | the aftercheck plugin, installed with `claude plugin install` |
| `~/.codex` | two hooks, a small script and an MCP server. Codex asks you to approve the hooks: type `/hooks` |
| `~/.gemini/config` (Antigravity) | the same |

Nothing is written in your repos. `npx aftercheck remove` takes it all out and leaves your other settings as they were. Your
list stays, unless you add `--with-list`.

**Private:** there's no account, no server and no tracking. Your chats are read on your computer, and aftercheck sends them
nowhere. Your agent sees the lines for the project it's in. Common kinds of keys and passwords are blanked out.
[More on privacy](docs/privacy.md).

## For a team, in the repo

`npx aftercheck init` keeps checks in the repo instead, one file each, next to the change they're about:

```yaml
# .aftercheck/2026-12-06-cheaper-resizer.yml
title: The hosted resizer is hardly used, so its plan can go
due: 2026-12-11
expect: Hosted resizes drop from about 900 a day to under 50
if_pass: Cancel the plan before it renews on 4 January
checks:
  - source: agent
    measure: "The CDN dashboard: average resizes per day since 5 Dec (per_day)"
    pass: per_day < 50
```

On the day, whoever opens an agent there hears about it, the agent reads the number, and the result goes into the file. A
[GitHub Action](docs/github-action.md) can do it without an agent for web pages, GitHub, PostHog and Sentry. Before a similar
change, your agent already knows [how the last one turned out](docs/follow-ups.md#it-remembers-what-worked).

## Documentation

- [Your list](docs/your-list.md): what's on it, when things leave it, the board and the menu bar
- [Follow-ups](docs/follow-ups.md): the file format, pass rules, and where numbers can come from
- [Agents](docs/agents.md): Claude Code, Codex, Antigravity, Gemini CLI, Cursor, Copilot, Devin, and Windows
- [Every command](docs/cli.md), the [GitHub Action](docs/github-action.md), and [privacy](docs/privacy.md)

## Contributing

New places to read numbers from are small: one file, one test, one line in a list. Start with [CONTRIBUTING.md](CONTRIBUTING.md)
and the [good first issues](GOOD-FIRST-ISSUES.md). To run it from source:

```sh
git clone https://github.com/imssurya/aftercheck && cd aftercheck && npm install && npm run build && node dist/cli.js
```

## License

[MIT](LICENSE)
