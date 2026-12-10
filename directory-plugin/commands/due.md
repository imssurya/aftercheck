---
description: Show the follow-ups that are due in this repo, and offer to run their checks.
---

Run the aftercheck CLI to list the follow-ups that are due in this repository:

```sh
npx aftercheck@0.3.2 due
```

Summarize each one in a line: its title, how overdue it is, and what it expects. If there are any, offer to run their
checks (`npx aftercheck@0.3.2 run <id>`) and report the numbers. If nothing is due, say so in one line.
