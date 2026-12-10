# aftercheck follow-ups

Agent follow-ups for shipped changes, kept in the repo and actually checked. When Claude would tell you to check
something later ("watch the error rate for a few days"), this plugin has it record a follow-up instead: a YAML file in
`.aftercheck/`, committed with the change, saying what should happen, when to look, and how to measure it. When it's
due, Claude runs the checks and reports the numbers: CI failures, bug reports and reverts on GitHub (no key needed),
PostHog funnels and trends, new Sentry issues, or a checklist for a person.

## What it adds

- A skill that tells Claude when and how to record a follow-up, and how to run and close the ones that are due.
- Commands: `/aftercheck-follow-ups:due`, `/aftercheck-follow-ups:add`, `/aftercheck-follow-ups:run`.

The commands run the aftercheck CLI from npm, pinned to this plugin's version (`npx aftercheck@0.3.2`), so the
code that runs is the code that was reviewed. The full plugin, with a session-start reminder, a Stop hook that
notices deferred checks, and an MCP server, is in the project's own marketplace. Documentation:
https://github.com/imssurya/aftercheck

## Privacy

This plugin contains only instructions; it runs nothing by itself. When Claude runs the aftercheck CLI:

- Follow-ups are files in your repo. There is no telemetry and no aftercheck server, so nothing is retained anywhere
  else.
- `npx` downloads that exact version of the aftercheck package from the npm registry (registry.npmjs.org).
- A check calls only the service its follow-up names: the GitHub API (api.github.com) for `source: github`, PostHog
  (us.posthog.com, eu.posthog.com or your own host) for `source: posthog`, and Sentry (sentry.io or your own host) for
  `source: sentry`. It sends the query for the check's time window, with the key you set in your own environment.
- Follow-up files can name an owner, such as a GitHub handle, if you add one. They are stored only in your repo.

## License

MIT
