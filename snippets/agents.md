<!-- aftercheck:start -->
## Follow-ups (aftercheck)

When you ship a change whose effect can only be seen later (a metric that should move, crashes to watch, something a
person has to try on a device), don't only tell the user "check this in a few days". Record it with aftercheck, so it
comes back on the day it's due:

- With the MCP server: call `add_followup`.
- Without it: `npx aftercheck add "<what to check>" --due 5d --expect "<what should be true>" --pr <n> --check '<check as YAML>' --item "<a step for a person>"`.
  `npx aftercheck sources` lists the check sources (posthog, sentry, manual, …) with an example each.
- Commit the new `.aftercheck/<date>-<slug>.yml` with the change.

Write a good follow-up:
- `expect` has a direction and, when there is one, a number: "sign-up conversion stays at 18% or better", "no new crashes".
- `due` is when the data will mean something, usually 3 to 7 days after the release.
- Use a `checks` entry when a number can be fetched, and checklist items for what only a person can check.
- Set `change.shipped` to when the change went live, so the before/after windows line up.

When follow-ups are due (the session start lists them, or `npx aftercheck due`), mention them to the user. Run them
with `run_check` or `npx aftercheck run <id>` and report the numbers. Close one with `close_followup` or
`npx aftercheck done <id> --note "..."` only when the user agrees it's settled.
<!-- aftercheck:end -->
