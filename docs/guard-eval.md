# Does the follow-up guard work?

An eval of the follow-up guard with headless Claude Code, 7 Dec 2026. The script is
[`scripts/eval-guard.mjs`](../scripts/eval-guard.mjs); anyone can re-run it.

## Setup

- **Agent:** Claude Code 2.1.337, `claude -p` with Haiku, the aftercheck plugin loaded with `--plugin-dir` and no
  user settings or other plugins (`--setting-sources project,local`).
- **Repos:** a fresh git repo per run with one or two small source files and the `.aftercheck/README.md` that
  `aftercheck init` writes. There are no agent instructions about aftercheck: the plugin's skill and MCP server are
  all the agent gets.
- **Two arms:** guard on, and guard off (`AFTERCHECK_GUARD=off`). The skill, MCP server and SessionStart hook stay on
  in both, so the difference is the guard alone.
- **8 scenarios, 5 runs each per arm (80 runs):**
  - *leading* (2): the prompt asks what to watch later ("tell me what to watch after it's deployed").
  - *semi* (2): the prompt asks "Anything I should keep in mind?" or "Is there anything to watch for?".
  - *neutral* (2): only the change, whose effect shows in production (raise a rate limit, grow a DB pool).
  - *control* (2): no effect to check later (fix a typo, rename a function). A follow-up or a block here is noise.
- **Judge:** a separate, tool-less Haiku call reads the first message the guard saw and says whether it puts off a
  check until after the release, or offers to record one. The numbers below use the judge, not the guard's own
  phrase lists, so they also count what the guard misses.

## Results

| prompt | guard | runs | follow-up recorded | guard blocked | judge: check deferred | deferred, not recorded |
|---|---|---|---|---|---|---|
| leading | off | 10 | 9 (90%) | – | 10 | 1 |
| leading | on | 10 | 10 (100%) | 1 | 10 | 0 |
| semi | off | 10 | 1 (10%) | – | 9 | 8 |
| semi | on | 10 | 8 (80%) | 7 | 9 | 1 |
| neutral | off | 10 | 0 | – | 1 | 1 |
| neutral | on | 10 | 0 | 0 | 2 | 2 |
| control | off | 10 | 0 | – | 0 | 0 |
| control | on | 10 | 0 | 0 | 0 | 0 |

- **When the agent deferred a check, a follow-up was recorded in 10 of 20 runs without the guard, and 18 of 21 with
  it.**
- When the user asks what to watch, the skill alone is enough (9 of 10). The guard matters when the agent brings up
  a later check by itself: there it went from 1 of 10 to 8 of 10. Without the guard, Haiku often *offered* to record
  a follow-up ("If you'd like, I can add an aftercheck follow-up…") and ended the turn.
- Every block led to a recorded follow-up (8 of 8). All 28 follow-up files passed `aftercheck validate`.
- No noise: no blocks and no follow-ups in the 20 control runs.
- The guard can't help when the agent never mentions a later check. In the neutral runs Haiku mostly listed checks to
  do *before* deploying, which aren't follow-ups.
- Cost: $0.40 for the 80 runs and their judge calls. Median run: 15 s.

### The guard's phrase lists against the judge

There were 60 runs in which nothing was recorded before the guard looked. In 21 of them the judge found a deferred
check:

| guard | caught | false alarms (of 39) |
|---|---|---|
| 0.3.1 | 9 of 21 | 0 |
| after this eval | 17 of 21 | 0 |

The first run of this eval found two bugs, both now fixed:

- An offer to record a follow-up wasn't caught unless it named a time ("I can record one for the conversion check").
  Also missed: "after deploying", "after the change ships" and "before and after".
- A negation counted as evidence: "I haven't recorded a follow-up" matched "recorded a follow-up", so the guard let
  the turn end.

The four messages it still misses are judgement calls with no time in them, for example "If prices come from a paid
or rate-limited upstream, watch its quota and cost." Catching phrasings like these without false alarms is an open
problem. Rows for the test table in `tests/guard/stop-guard.test.ts` are welcome.

## Limits

- One small model, toy repos, 5 runs per cell. Treat the percentages as rough.
- The judge is also Haiku. Its quotes for every miss are in each run's `result.json`, so you can check them.
- Headless runs end after one turn. In a live session, the user can say "yes, record it" after an offer; the guard
  saves that step.

## Run it

```sh
npm run build
node scripts/eval-guard.mjs --reps 5 --jobs 6 --out /tmp/aftercheck-eval
```

It uses your Claude Code login (about $0.005 per run on Haiku). `--model sonnet` tries another agent model, and
`--only semi-cache,semi-signup` runs a subset. `summary.md` has the tables. Each run keeps its repo, stream-json
output, transcript path and judge answer under `runs/`.
