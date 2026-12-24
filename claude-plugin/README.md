# aftercheck plugin for Claude Code

Agent follow-ups for shipped changes, kept in the repo and actually checked. When Claude tells you to check something
later ("watch the error rate for a few days"), aftercheck records it as a YAML file in `.aftercheck/`, brings it back
when it's due, has Claude measure it with the tools it has, and applies the pass rule you wrote beforehand. Web pages,
GitHub, PostHog and Sentry checks can also run without an agent.

## What the plugin adds

- **SessionStart hook:** in a project with a `.aftercheck/` folder, lists the follow-ups that are due (a one-line
  message for you, the details for Claude). It does nothing in other projects.
- **The follow-up guard (Stop hook):** when Claude ends a turn by deferring a check and nothing was recorded, it asks
  Claude once to record a follow-up. About 40 ms, no network. `AFTERCHECK_GUARD=off` turns it off.
- **MCP server:** `add_followup`, `list_due`, `run_check`, `record_result`, `close_followup`, `past_results`.
- **Skill:** how to write a good follow-up.

Start in a repo with `npx aftercheck init`, or just ask Claude to record a follow-up. Full documentation:
https://github.com/imssurya/aftercheck

## Privacy

aftercheck has no telemetry and no server of its own. Follow-ups are files in your repo. The SessionStart hook and the
MCP server run the `aftercheck` npm package (downloaded from registry.npmjs.org). Checks call only the APIs a
follow-up names (api.github.com, PostHog, Sentry, or the web addresses in it), with keys from your environment variables, which are never written
to files or printed. The Stop hook reads Claude's last message and the current turn of the local transcript and sends
nothing anywhere.

## License

MIT
