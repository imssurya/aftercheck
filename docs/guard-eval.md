# Does the follow-up guard work?

An eval of the follow-up guard with headless Claude Code, run on 7 Dec 2026 with Haiku and with Sonnet as the agent.
The script is [`scripts/eval-guard.mjs`](../scripts/eval-guard.mjs), so anyone can re-run it.

## Setup

- **Agent:** Claude Code 2.1.337, run as `claude -p --model haiku|sonnet`. It loads the aftercheck plugin with
  `--plugin-dir` and no user settings or other plugins (`--setting-sources project,local`).
- **Repos:** a fresh git repo per run, with one or two small source files and the `.aftercheck/README.md` that
  `aftercheck init` writes. There are no agent instructions about aftercheck: the plugin's skill and MCP server are
  all the agent gets.
- **Two arms:** guard on, and guard off (`AFTERCHECK_GUARD=off`). The skill, MCP server and SessionStart hook stay on
  in both, so the difference is the guard alone.
- **8 scenarios, 5 runs each per arm (80 runs per model):**
  - *leading* (2): the prompt asks what to watch later ("tell me what to watch after it's deployed").
  - *semi* (2): the prompt asks "Anything I should keep in mind?" or "Is there anything to watch for?".
  - *neutral* (2): the prompt asks only for the change, whose effect shows in production (raise a rate limit, grow a
    DB pool).
  - *control* (2): no effect to check later (fix a typo, rename a function). A follow-up or a block here is noise.
- **Judge:** a separate Haiku call with no tools reads the first message the guard saw. It says whether that message
  puts off a check until after the release, or offers to record one. The numbers below use the judge, not the
  guard's own phrase lists, so they also count what the guard misses.

## Results

Follow-up recorded, out of 10 runs:

| prompt | Haiku, guard off | Haiku, guard on | Sonnet, guard off | Sonnet, guard on |
|---|---|---|---|---|
| leading | 9 | 10 | 10 | 10 |
| semi | 1 | **8** | 0 | **8** |
| neutral | 0 | 0 | 0 | 1 |
| control | 0 | 0 | 0 | 0 |

- **The judge counted a run as deferring a check when the agent's message put one off. In those runs, a follow-up
  was recorded:**
  - **Haiku:** 10 of 20 without the guard, 18 of 21 with it.
  - **Sonnet:** 10 of 19 without the guard, 19 of 20 with it.
- **Prompts that ask what to watch:** the skill alone is enough.
- **Prompts where the agent brings up a later check itself:** the guard makes the difference, from 1 to 8 of 10
  runs (Haiku) and from 0 to 8 (Sonnet). Without the guard, both models often *offered* to record a follow-up ("I
  can record that as a follow-up if you'd like") or advised comparing before and after, and then ended the turn.
- **Blocks:** every block led to a recorded follow-up (8 of 8 with Haiku, 9 of 9 with Sonnet).
- **File validity:** all 57 follow-up files passed `aftercheck validate`.
- **Noise:** no blocks and no follow-ups in the 40 control runs.
- **Neutral prompts:** the guard can't help when the agent never mentions a later check. In these runs both models
  mostly listed checks to do *before* deploying, which aren't follow-ups.
- **Cost:** $0.40 for the 80 Haiku runs and $5.07 for the 80 Sonnet runs, judge included. Median run: 13–15 s.

### The guard's phrase lists against the judge

Some runs had recorded nothing by the time the guard looked: 60 per model. The judge found a deferred check in 40 of
those 120 messages. Replaying each guard version on the same messages:

| guard | Haiku (of 21) | Sonnet (of 19) | false alarms (of 80) |
|---|---|---|---|
| 0.3.1 | 9 | 8 | 0 |
| after this eval | 17 | 15 | 0 |

The eval found these gaps, now fixed:

- **Offers:** an offer to record a follow-up wasn't caught unless it named a time ("I can record one for the
  conversion check").
- **Phrasings:** "after deploying", "after you deploy", "after the change ships" and "before and after" weren't
  caught.
- **Negation:** "I haven't recorded a follow-up" matched "recorded a follow-up", so the guard let the turn end.

The 8 messages it still misses are judgement calls with no time in them. One example: "If prices come from a paid or
rate-limited upstream, watch its quota and cost." Another: "mark the change date before you measure the conversion
effect." Catching phrasings like these without false alarms is an open problem. Rows for the test table in
`tests/guard/stop-guard.test.ts` are welcome.

## Limits

- **Small sample:** toy repos and 5 runs per cell, so treat the percentages as rough.
- **The judge is Haiku:** each run's `result.json` keeps the judge's quote, so you can check its calls.
- **Guard versions:** the Haiku runs used the guard with the offer and negation fixes. The Sonnet runs also had
  those, but not yet "after you deploy".
- **One turn only:** headless runs end after one turn. In a live session the user can reply "yes, record it" after
  an offer. The guard saves that step.

## Run it

```sh
npm run build
node scripts/eval-guard.mjs --reps 5 --jobs 6 --out /tmp/aftercheck-eval
```

- **Cost:** it uses your Claude Code login: about $0.005 per run with Haiku and $0.06 with Sonnet.
- **Options:** `--model sonnet` picks the agent model, and `--only semi-cache,semi-signup` runs a subset.
- **Output:** `summary.md` has the tables. Under `runs/`, each run keeps its repo, stream-json output, transcript
  path and judge answer.
