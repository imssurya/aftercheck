# Changelog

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
