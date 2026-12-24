# GitHub Action

A daily run of the due follow-ups that opens or updates one issue per follow-up. Agent checks show as waiting there,
with what to measure. `aftercheck init --workflow` writes
[this workflow](../examples/github-workflow.yml):

```yaml
on:
  schedule: [{ cron: "17 6 * * *" }]
  workflow_dispatch:
permissions: { contents: read, issues: write, actions: read }
jobs:
  aftercheck:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v6
      - uses: actions/setup-node@v6
        with: { node-version: 22 }
      - run: npx --yes aftercheck@0 report --notify
        env:
          GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}
          SENTRY_AUTH_TOKEN: ${{ secrets.SENTRY_AUTH_TOKEN }}
          POSTHOG_API_KEY: ${{ secrets.POSTHOG_API_KEY }}
          # …and the non-secret settings as repository variables
```

There is also a composite action ([`action.yml`](../action.yml)) that runs the same command.
