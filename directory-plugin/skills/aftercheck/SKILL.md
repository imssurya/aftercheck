---
name: aftercheck
description: Record a follow-up when a change's effect can only be checked later (a metric that should move, errors to watch, a manual test on a device), and run or close follow-ups that are due. Use instead of only telling the user to "check this in a few days", and when the user asks what is due.
---

# Follow-ups with aftercheck

A follow-up is a YAML file in `.aftercheck/`, committed with the change. It says what should happen, when to look, and
how to check: a GitHub check (CI failures, bug reports, reverts), a PostHog funnel or trend, new Sentry issues, or a
checklist for a person. The aftercheck CLI (an npm package) reads and writes these files.

## When you defer a check, record it

If you are about to tell the user to check something later ("watch the error rate over the next few days", "compare
conversion once it's live"), record it first. Ask the user before running the command the first time in a project.

```sh
npx aftercheck@0.3.2 add "Timeouts drop after raising RETRIES to 5" \
  --due 5d \
  --expect "Timeout errors fall and p95 latency stays under 2 s" \
  --pr 412 --shipped 2026-12-06 \
  --check '{source: github, window: 5d}' \
  --item "Try a slow network on a real phone"
```

- `due`: when the data will mean something, usually 3 to 7 days after the release.
- `expect`: a direction and, when there is one, a number.
- `--check` takes a check as YAML; `npx aftercheck@0.3.2 sources` lists the sources with an example each.
- `--item` adds a step only a person can do.

Then tell the user what you recorded and that the new file should be committed with the change.

## When follow-ups are due

```sh
npx aftercheck@0.3.2 due
npx aftercheck@0.3.2 run <id>
```

Report each check's numbers and pass or fail in a sentence or two. Close a follow-up only when the user agrees it is
settled, with a note of what happened:

```sh
npx aftercheck@0.3.2 done <id> --note "Timeouts fell from 3.1% to 0.4%"
npx aftercheck@0.3.2 snooze <id> 3d
```

For automatic reminders at session start and a guard that notices deferred checks, the full aftercheck plugin is in
the project's own marketplace: https://github.com/imssurya/aftercheck
