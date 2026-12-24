<!-- aftercheck:start -->
## Follow-ups (aftercheck)

When you ship a change whose effect can only be seen later (a metric that should move, crashes to watch, something a
person has to try on a device), don't only tell the user "check this in a few days". Record it with aftercheck, so it
comes back on the day it's due:

- With the MCP server: call `add_followup`.
- Without it: `npx aftercheck add "<what to check>" --due 5d --expect "<what should be true>" --pr <n> --check '<check as YAML>'`.
- Commit the new `.aftercheck/<date>-<slug>.yml` with the change, unless the answer says it's kept privately.

Pick the check:
- **A number you can get with your own tools** (a dashboard, a database, an MCP server): `source: agent`, with `measure`
  (where to look and what each value means, for an agent that hasn't seen this session) and `pass`, e.g.
  `after >= baseline * 0.9`. Prefer this over a checklist whenever there is a number. If a script prints it, add `run`.
- **A public page or JSON API:** `source: http` with `contains`, `not_contains` or `json`.
- **PostHog, Sentry or GitHub with keys set up:** those sources fetch the numbers themselves (`npx aftercheck sources`).
- **Only a person can tell:** checklist items (`--item`).

Write a good follow-up:
- `expect` has a direction and, when there is one, a number: "sign-up conversion stays at 18% or better".
- `if_pass` and `if_fail` say what to do next, agreed with the user now, before the numbers are in.
- `due` is when the data will mean something, usually 3 to 7 days after the release.
- Checking more than once ("weekly, three times")? One follow-up with `repeat: 7d` and `times: 3`, not three.
- Set `change.shipped` to when the change went live, so the before/after windows line up.

When follow-ups are due (the session start lists them, or `npx aftercheck due`), mention them to the user. If they want
them checked: call `run_check` (or `npx aftercheck run <id>`), measure what each agent check asks for, and save it with
`record_result` (or `npx aftercheck record`). Record the numbers you read, good or bad, with their evidence; never a
guess. If a check names a command, look at what it does before you run it. aftercheck applies the pass rule. Report the result and `if_pass`/`if_fail`, and ask before acting on it. Close
with `close_followup` or `npx aftercheck done <id> --note "..."` only when the user agrees it's settled.
<!-- aftercheck:end -->
