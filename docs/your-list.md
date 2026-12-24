# Your list

`npx aftercheck` shows what's waiting for you in every project. The first time it reads your chats from the last 14 days and
offers to keep the list up to date by itself. After that it's the same as `npx aftercheck next`.

## What's on it

Agents often end with things only you can do, and then the chat is closed and they're gone. The hook at the end of a turn
keeps them, and `next`, the board and the next chat in that project show them:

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

Below that come your checks with a date: overdue, today, this week and later.

## What past chats left behind

`npx aftercheck scan` reads your past chats again, for this project or with `--all-projects`. It also finds the checks an agent
put off and never recorded ("keep an eye on the error rate").

- It leaves out what's recorded, open or closed, and folds what's probably settled because you've had a newer chat in that
  project since. `--all` shows those too.
- `--pick` goes through the checks one by one, and records the ones that still matter.
- `--days 60` looks further back. The default is 14 days.

## Where it's kept

```sh
npx aftercheck --yes               # sets up your list and your agents without asking
npx aftercheck init --private      # only your list, no agents
npx aftercheck next --by-project   # the list, grouped; --project shop shows one
```

- A repo with its own `.aftercheck/` keeps using it, so teams and the GitHub Action work as before. Everything else goes
  to `~/.aftercheck` (or `AFTERCHECK_HOME`), one folder per project. Git worktrees share their main checkout's.
- `run`, `done`, `snooze` and `record` find a follow-up by its id from any folder.
- Each new chat starts with what's due in that project, and names the others once a day.
- `aftercheck move --private` takes a repo's follow-ups out of it, and `move --repo` puts them back.
- `aftercheck scan --all-projects --pick` goes through the checks your agent forgot, and records the ones you choose.

## The board and the menu bar

```sh
npx aftercheck board               # the same list as a page in your browser, with buttons
npx aftercheck menubar --install   # macOS: a menu bar icon with the count, and one notification on the morning something is due
```

![The board, sorted by day: a check that's due today, three things under "Your turn" with Done, Later and Open chat buttons, what comes later, and a switch to sort by project.](board.png)

- **Ask Claude** copies a command that opens Claude in the right project and runs that check. Without Claude Code the
  button asks Codex, Gemini or Antigravity, whichever you have; `--agent codex` picks one. **Done**, **Later** and **Drop**
  do what the commands do. **Open chat** copies the command that reopens the chat something came from.
- **By day** or **By project**: it remembers which you picked.
- The board only answers on your own machine, needs a random token that changes each time, and never runs a check or a
  command itself.
- The menu bar app is one Swift file ([`menubar/AftercheckBar.swift`](../menubar/AftercheckBar.swift)), compiled on your Mac
  with Apple's command line tools. `--uninstall` removes everything it added. Run `--install` again to update it.
