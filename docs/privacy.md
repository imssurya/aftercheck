# Secrets and privacy

- API keys come only from environment variables (or GitHub Actions secrets). They are never written to files,
  issues or logs, and each source sees only the variables it declares.
- Errors from APIs are redacted: known key values and token shapes (`phx_…`, `sntrys_…`, `ghp_…`, `Bearer …`) are
  replaced with `[redacted]`.
- aftercheck sends nothing anywhere except the APIs and pages your checks and notifiers name. There is no telemetry.
- `npx aftercheck` and `scan` read your agents' session files on your machine, only when you run them, and print to your
  terminal. Neither is an MCP tool. Token shapes are redacted.
- "Your turn" keeps sentences from the end of your agents' messages in `~/.aftercheck/your-turn`, readable only by your
  account, for 14 days, with when each chat started and ended. What you take off the list is remembered for 60 days, so it
  doesn't come back. The next session in the same project reads them.
- `record` saves evidence in the repo, so keep personal data out of it.
