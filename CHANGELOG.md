# Changelog

## 0.1.0 (2026-12-06)

First version.

- The follow-up file format (`.aftercheck/<date>-<slug>.yml`) with a JSON Schema for editors.
- CLI: `add`, `list`, `due`, `run`, `report`, `done`, `snooze`, `validate`, `sources`, `init`, `hook`, `mcp`.
- Sources: PostHog (funnel and trend), Sentry (new and regressed issues), manual checklist.
- Notifier: GitHub issue (one per follow-up, updated in place, closed when done).
- MCP server with `add_followup`, `list_due`, `run_check`, `close_followup`.
- Claude Code plugin (SessionStart hook, MCP server, skill), an `AGENTS.md` snippet, a daily GitHub workflow and a
  composite action.
