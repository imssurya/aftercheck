---
description: Record a follow-up for the change you just made, so it comes back when the data will mean something.
argument-hint: "[what to check]"
---

Record an aftercheck follow-up for the change in this conversation. What to check: $ARGUMENTS

Work out a short title, a due date (usually 3 to 7 days out), what should be true if the change worked (with a
number when there is one), the change itself (PR, commit, when it shipped), and a check or a checklist item. Then
record it, for example:

```sh
npx aftercheck@0.3.2 add "<title>" --due 5d --expect "<what should be true>" --check '{source: github, window: 5d}'
```

`npx aftercheck@0.3.2 sources` lists the check sources. Tell the user what you recorded and that the new `.aftercheck/`
file should be committed with the change.
