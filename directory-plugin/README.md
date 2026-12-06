# aftercheck follow-ups

Agent follow-ups for shipped changes, kept in the repo and actually checked. When Claude would tell you to check
something later ("watch the error rate for a few days"), this plugin has it record a follow-up instead: a YAML file in
`.aftercheck/`, committed with the change, saying what should happen, when to look, and how to measure it. When it's
due, Claude runs the checks and reports the numbers: CI failures, bug reports and reverts on GitHub (no key needed),
PostHog funnels and trends, new Sentry issues, or a checklist for a person.

## What it adds

- A skill that tells Claude when and how to record a follow-up, and how to run and close the ones that are due.
- Commands: `/aftercheck-follow-ups:due`, `/aftercheck-follow-ups:add`, `/aftercheck-follow-ups:run`.

The commands use the aftercheck CLI from npm. The full plugin, with a session-start reminder, a Stop hook that
notices deferred checks, and an MCP server, is in the project's own marketplace. Documentation:
https://github.com/imssurya/aftercheck

## Privacy

This plugin contains only instructions; it runs nothing by itself. When Claude runs the aftercheck CLI, follow-ups
stay in your repo, there is no telemetry and no aftercheck server, and checks call only the services a follow-up
names, with keys you provide in your own environment.

## License

MIT
