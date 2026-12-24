# Every command

`npx aftercheck help` shows the everyday ones, and `<command> --help` explains each.

```
aftercheck [--all] [--yes]                            your list, across every project; the first time, it offers to set itself up
aftercheck scan [--all-projects] [--pick]             what past chats left behind; --pick records the checks that still matter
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
aftercheck remove [--with-list] [--dry-run]           take aftercheck out of this computer's agents
aftercheck move --private | --repo                    move a project's follow-ups out of the repo, or into it
aftercheck hook session-start | stop                  agent hooks: due follow-ups; the follow-up guard
aftercheck mcp                                        the MCP server (stdio)
```

The commands that list or change follow-ups take `--json` and `--dir <path to .aftercheck>`. `run` and `report` never change files. `report
--notify` exits 1 if a notification fails; failing checks don't change the exit code.
