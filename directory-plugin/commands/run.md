---
description: Run the checks of a follow-up now and report the numbers.
argument-hint: "[follow-up id, or empty for every due one]"
---

Run the checks of the follow-up "$ARGUMENTS" (or of every due follow-up when no id is given):

```sh
npx aftercheck@0.3.2 run $ARGUMENTS
```

Report each check's result and numbers in a sentence or two, and what they mean for the change. Suggest closing the
follow-up only if the user agrees it is settled.
