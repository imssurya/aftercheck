---
name: aftercheck
description: Record a follow-up when a change's effect can only be checked later (a metric that should move, crashes to watch, a manual test on a device), and run or close follow-ups that are due. Use instead of telling the user to "check this in a few days".
---

# Follow-ups with aftercheck

A follow-up is a YAML file in `.aftercheck/`, committed with the change. It says what should happen, when to look,
and how to check (a PostHog funnel or trend, new Sentry issues, a checklist for a person).

## Record one

When you ship something whose effect shows later, call the `add_followup` tool (or run
`npx aftercheck add --help` for the CLI). Fill in:

- `title`: what to check, as a short sentence.
- `due`: when the data will mean something, usually 3 to 7 days after the release (`5d`, or a date).
- `expect`: what should be true if the change worked, with a direction and a number when there is one.
- `change`: `pr`, `commit`, `release`, and `shipped` (when it went live; the before/after windows start there).
- `checks`: one per number to fetch. `npx aftercheck sources` lists the sources with an example each.
- `checklist`: steps only a person can do.

Then tell the user what you recorded, and commit the file with the change.

If the follow-up guard stops your turn ("You told the user to check something later…"), record that follow-up with
`add_followup` and tell the user in one line, or say briefly why it isn't needed.

## When follow-ups are due

The session start lists them. Mention them briefly. If the user wants, call `run_check` with the id and report the
numbers and pass/fail. Close one with `close_followup` and a note only when the user agrees it is settled, then
commit the file. To push one back: `npx aftercheck snooze <id> 3d`.
