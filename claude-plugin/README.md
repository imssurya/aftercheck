# aftercheck plugin for Claude Code

See everything your agents left for you, across every project. Claude ends a chat with "test it on your phone" or "check the
error rate in a few days", and the chat is closed. aftercheck keeps those lines, tells your next chat in that project, and
brings checks back on their day.

```
/plugin install aftercheck --marketplace imssurya/aftercheck
```

Then run `npx aftercheck@next` once: it makes your private list, which the plugin fills. (Running only that command installs the
plugin too.)

## What the plugin adds

- **SessionStart hook:** in a project with follow-ups, lists the ones that are due (a one-line message for you, the details
  for Claude), what earlier sessions left for you, and for Claude the project's newest results. In
  other projects it says nothing, except once a day when something on your list is due elsewhere.
- **The follow-up guard (Stop hook):** when Claude ends a turn by deferring a check and nothing was recorded, it asks
  Claude once to record a follow-up. About 40 ms, no network. `AFTERCHECK_GUARD=off` turns it off.
- **Your list:** once `npx aftercheck@next` has made it, the same hook keeps what Claude's message leaves for you ("Waiting on
  you: ...") in `~/.aftercheck`, never in a repo. `AFTERCHECK_YOUR_TURN=off` turns it off.
- **MCP server:** `add_followup`, `list_due`, `run_check`, `record_result`, `close_followup`, `past_results`.
- **Skill:** how to write a good follow-up.

For a whole team, `npx aftercheck@next init` sets up a repo. Full documentation:
https://github.com/imssurya/aftercheck

## Privacy

aftercheck has no telemetry and no server of its own. Your list and your follow-ups are files on your computer, or in your repo if you chose that. The SessionStart hook and the
MCP server run the `aftercheck` npm package (downloaded from registry.npmjs.org). Checks call only the APIs a
follow-up names (api.github.com, PostHog, Sentry, or the web addresses in it), with keys from your environment variables, which are never written
to files or printed. The Stop hook reads Claude's last message and the current turn of the local transcript and sends
nothing anywhere.

## License

MIT
