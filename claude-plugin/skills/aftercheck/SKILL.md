---
name: aftercheck
description: Record a follow-up when a change's effect can only be checked later (a metric that should move, crashes to watch, a manual test on a device), and measure or close follow-ups that are due. Use instead of telling the user to "check this in a few days".
---

# Follow-ups with aftercheck

A follow-up is a YAML file in the repo's `.aftercheck/`, committed with the change, or in the user's private store
(`~/.aftercheck`, nothing to commit). The tools pick the right place and say which it was. It says what should happen, when to look, how
to measure it, and what to do next.

## Record one

When you ship something whose effect shows later, call the `add_followup` tool (or run
`npx aftercheck@next add --help` for the CLI). Fill in:

- `title`: what to check, as a short sentence.
- `due`: when the data will mean something, usually 3 to 7 days after the release (`5d`, or a date).
- `expect`: what should be true if the change worked, with a direction and a number when there is one.
- `if_pass`, `if_fail`: what to do next, agreed with the user before the numbers are in.
- `change`: `pr`, `commit`, `release`, and `shipped` (when it went live; the before/after windows start there).
- `checks`, the first that fits:
  1. `source: agent` for a number you or a later agent can get with your tools (a dashboard, a database, an MCP
     server). Write `measure` for an agent that hasn't seen this session: where to look, the filters, and what each
     value means. `pass` names the values: `after >= baseline * 0.9`, `resizes_per_day < 50`.
  2. `source: http` for a public page or JSON API: `contains`, `not_contains`, or `json` with `pass: value < 5000`.
  3. `posthog`, `sentry` or `github` when their keys are set up. `npx aftercheck@next sources` shows an example of each.
     When a script prints the numbers, put it in `run` (`./measure.sh`).
- `repeat` (`7d`, `1mo`) and `times`: for "three weekly readings" or "every month". One repeating follow-up, not three.
- `follows`: the id of the one before it, when this is the next look at the same change.
- `checklist`: only for what a person has to judge.

Then tell the user what you recorded. If the answer says there's a file to commit, commit it with the change.

If the follow-up guard stops your turn ("You told the user to check something later…"), record that follow-up with
`add_followup` and tell the user in one line, or say briefly why it isn't needed.

## When follow-ups are due

The session start lists them. Mention them briefly. If the user wants them checked:

1. Call `run_check` with the id. Agent checks answer with what to measure, the dates and the values needed.
2. Measure each one with your tools. If it names a command, read what it does, then run it under the user's normal
   permissions; aftercheck never runs it. Ask first if it touches production or needs the user's accounts.
3. Save it with `record_result`: the numbers you read, good or bad, and the evidence. If you can't get a number, say
   so; never record a guess. aftercheck applies the pass rule.
4. Report the numbers, pass or fail, and the `if_pass` or `if_fail` step. Ask before acting on it.

Close one with `close_followup` only when the user agrees it is settled. The pass rule gives the result; when there was
nothing to measure, ask the user whether it passed or failed and set `result`. `dropped` is for a check nobody needs any
more. In `note`, say what happened with the numbers, and what you learned, in a line or two: later sessions read it. A
repeating one saves this round and moves to its next date. To push one back: `npx aftercheck@next snooze <id> 3d`.

"What's due in all my projects?": call `list_due` with `all_projects`.

## What's waiting for the user

The session start and `list_due` also show what earlier sessions left for the user ("Waiting on you: ..."), with ids that
start with `turn-`. Mention them in one sentence and don't start on them unasked. When the user says one is done, or you can
see that it is, take it off with `close_followup`. End your own messages the same way: put what only the user can do in
a list under "Waiting on you:", and it stays on their list after the chat is closed.

## Before you plan a change

Call `past_results` with a few words about it when something like it may have been tried before: copy, prices, ads,
speed. Say what happened last time and what you'd do differently. Results marked private stay out of the repo: not in
files, commits or pull requests.
