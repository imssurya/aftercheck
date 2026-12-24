# Good first issues

These are open on GitHub: [good first issues](https://github.com/imssurya/aftercheck/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22)
and [everything that needs help](https://github.com/imssurya/aftercheck/issues?q=is%3Aissue+is%3Aopen+label%3A%22help+wanted%22).
Each is one source, notifier or agent integration, sized for one PR by someone new to the code. Comment on the issue
to take it. [CONTRIBUTING.md](CONTRIBUTING.md) has the step-by-step guide and the templates
(`src/sources/template.ts`, `src/notifiers/template.ts`) that each one starts from.

| # | Issue | Difficulty |
|---|---|---|
| [#1](https://github.com/imssurya/aftercheck/issues/1) | Source: npm downloads | ★ |
| [#2](https://github.com/imssurya/aftercheck/issues/2) | Notifier: Slack | ★ |
| [#3](https://github.com/imssurya/aftercheck/issues/3) | Notifier: Discord | ★ |
| [#4](https://github.com/imssurya/aftercheck/issues/4) | Notifier: ntfy | ★ |
| [#5](https://github.com/imssurya/aftercheck/issues/5) | Notifier: Telegram (done in [#16](https://github.com/imssurya/aftercheck/pull/16)) | ★★ |
| [#6](https://github.com/imssurya/aftercheck/issues/6) | Notifier: email | ★★ |
| [#7](https://github.com/imssurya/aftercheck/issues/7) | Source: Google Analytics 4 / Firebase Analytics | ★★★ |
| [#8](https://github.com/imssurya/aftercheck/issues/8) | Source: Google Play vitals | ★★★ |
| [#9](https://github.com/imssurya/aftercheck/issues/9) | Source: Firebase Crashlytics | ★★★ |
| [#10](https://github.com/imssurya/aftercheck/issues/10) | Source: Supabase / Postgres SQL | ★★ |
| [#11](https://github.com/imssurya/aftercheck/issues/11) | Source: Cloudflare analytics | ★★ |
| [#12](https://github.com/imssurya/aftercheck/issues/12) | Source: EAS Update insights | ★★★ |
| [#13](https://github.com/imssurya/aftercheck/issues/13) | Source: Datadog | ★★ |
| [#14](https://github.com/imssurya/aftercheck/issues/14) | Source: Stripe | ★★ |
| [#15](https://github.com/imssurya/aftercheck/issues/15) | Agent hooks: Codex, Gemini CLI and Antigravity (done in 0.5.0) | ★★★ |

Every issue shares the same "done when":

- One new file in `src/sources/` or `src/notifiers/`, registered in its `index.ts`.
- A fixture test in `tests/`, with responses in `tests/fixtures/<name>/` (recorded and anonymised, or from the docs:
  say which). No network in tests.
- Secrets only from declared environment variables (`secret: true`). An error never shows them.
- `npm run check` passes and `schema/followup.schema.json` is regenerated.
- A row in the README's sources or notifiers table.

Difficulty: ★ a good first issue, ★★ needs some API reading, ★★★ auth or pagination work.

---

## 1. Source: npm downloads ★ · [#1](https://github.com/imssurya/aftercheck/issues/1)

**Why:** "Did the new README / release bump downloads?" is the simplest metric there is, with no API key.

```yaml
- source: npm-downloads
  package: aftercheck        # or "@scope/name"
  window: 7d
  baseline: 7d
  pass: after >= baseline
```

- **API:** `GET https://api.npmjs.org/downloads/point/<from>:<to>/<package>` → `{ "downloads": 1234, … }`. Dates are
  `YYYY-MM-DD` (whole days). Scoped names need the `/` URL-encoded. See the npm "download counts" docs.
- **Values:** `after` and `baseline` (downloads per day, since the windows may differ in length), `after_total`,
  `baseline_total`.
- **Variables:** none.
- **Watch out:** the API counts whole UTC days, and today is incomplete; say so in the summary when the window
  ends today.

## 2. Notifier: Slack ★ · [#2](https://github.com/imssurya/aftercheck/issues/2)

**Why:** most teams live in Slack; a due follow-up should show up where they talk.

- **API:** an incoming webhook: `POST <SLACK_WEBHOOK_URL>` with `{ "text": "…" }` (optionally Block Kit `blocks`).
- **Variables:** `SLACK_WEBHOOK_URL` (secret: the URL is the credential).
- **Message:** `headline(report)`, the due date, one line per check (label: summary), the owner, and the id with the
  `aftercheck done` command. Keep it under ~3,000 characters.
- **Note:** webhooks can't edit earlier messages, so post on each run (`action: "sent"`).

## 3. Notifier: Discord ★ · [#3](https://github.com/imssurya/aftercheck/issues/3)

- **API:** `POST <DISCORD_WEBHOOK_URL>` with `{ "content": "…" }` (2,000 characters at most) or an `embeds` array.
- **Variables:** `DISCORD_WEBHOOK_URL` (secret).
- **Note:** truncate long reports and end with the `aftercheck run <id>` hint rather than the details.

## 4. Notifier: ntfy ★ · [#4](https://github.com/imssurya/aftercheck/issues/4)

**Why:** a push notification on your phone with no account needed.

- **API:** JSON publishing: `POST https://ntfy.sh/` with `{ "topic": "…", "title": "…", "message": "…", "tags":
  ["warning"], "priority": 4 }`. Self-hosted servers use the same shape.
- **Variables:** `NTFY_TOPIC` (treat as secret: anyone with the topic can read it), `NTFY_URL` (default
  `https://ntfy.sh`), optional `NTFY_TOKEN` (secret, sent as `Authorization: Bearer`).
- **Nice touch:** map the status to `priority` (fail → 4, error → 3, pending → 3, pass → 2) and a tag emoji.

## 5. Notifier: Telegram ★★ · [#5](https://github.com/imssurya/aftercheck/issues/5)

Done in [#16](https://github.com/imssurya/aftercheck/pull/16).

- **API:** `POST https://api.telegram.org/bot<TOKEN>/sendMessage` with `{ "chat_id": …, "text": "…", "parse_mode":
  "HTML" }`.
- **Variables:** `TELEGRAM_BOT_TOKEN` (secret), `TELEGRAM_CHAT_ID`.
- **Watch out:** the token is part of the URL path, and `requestJson` errors include the path. Declaring the token
  `secret: true` makes redaction cover it; add a test that a 401 error doesn't contain the token. Escape `<`, `>`
  and `&` for HTML mode.

## 6. Notifier: email ★★ · [#6](https://github.com/imssurya/aftercheck/issues/6)

**Why:** owners who aren't on GitHub or chat still read email.

- **API:** an HTTP email API rather than SMTP (no new dependency). Start with Resend: `POST
  https://api.resend.com/emails` with `{ "from", "to", "subject", "text" }` and `Authorization: Bearer
  <RESEND_API_KEY>`. Structure the code so Postmark or SES can follow as separate notifiers.
- **Variables:** `RESEND_API_KEY` (secret), `AFTERCHECK_EMAIL_FROM`, `AFTERCHECK_EMAIL_TO` (comma-separated).
- **Subject:** `aftercheck: <title> (<status>)`. The body can be `renderMarkdown(report)` as plain text.

## 7. Source: Google Analytics 4 / Firebase Analytics ★★★ · [#7](https://github.com/imssurya/aftercheck/issues/7)

**Why:** many mobile apps (Firebase) and websites report to GA4; "did this change move event X?" is the core question.

```yaml
- source: ga4
  property: "123456789"
  event: purchase            # or: metric: activeUsers
  window: 7d
  pass: after >= baseline * 0.95
```

- **API:** Google Analytics Data API `POST https://analyticsdata.googleapis.com/v1beta/properties/<id>:runReport`
  with two `dateRanges` (after and baseline), `metrics: [{ name: "eventCount" }]` and a `dimensionFilter` on
  `eventName`. GA4 dates are whole days in the property's time zone; document that.
- **Auth:** a service account. Read the key JSON from `GOOGLE_SERVICE_ACCOUNT_JSON` (secret), sign a JWT with
  `node:crypto` (RS256) and exchange it at `https://oauth2.googleapis.com/token` for an access token with the
  `analytics.readonly` scope. Put the JWT helper in `src/core/google-auth.ts`, since issues 8 and 9 reuse it.
- **Values:** `after`, `baseline` (per day), `after_total`, `baseline_total`, `change`, `ratio`.

## 8. Source: Google Play vitals ★★★ · [#8](https://github.com/imssurya/aftercheck/issues/8)

**Why:** "no crash or ANR regression after the release" is the check every Android release needs.

```yaml
- source: play-vitals
  package: com.example.app
  metric: crashRate          # or anrRate, userPerceivedCrashRate
  window: 7d
  pass: after <= baseline * 1.1
```

- **API:** Play Developer Reporting API, e.g. `POST
  https://playdeveloperreporting.googleapis.com/v1beta1/apps/<package>/crashRateMetricSet:query` with a
  `timelineSpec` (daily aggregation) and `metrics`. Optionally filter by `versionCode` dimension when the follow-up
  has `change.release`.
- **Auth:** the service-account helper from issue 7, scope `playdeveloperreporting`.
- **Watch out:** vitals lag by a day or two; say "data until <date>" in the summary. App Store Connect metrics can
  be a follow-up issue (ES256 JWT with a `.p8` key).

## 9. Source: Firebase Crashlytics ★★★ · [#9](https://github.com/imssurya/aftercheck/issues/9)

- **Why:** crash-free users per release is the number mobile teams watch after shipping.
- **API:** Crashlytics has no public REST API for crash stats. The supported route is the **BigQuery export**:
  query the `firebase_crashlytics` dataset with BigQuery's `jobs.query` REST endpoint (service-account auth from
  issue 7). Count crash events and distinct users in each window, optionally for one `application.display_version`.
- **Values:** `crashes`, `users_affected`, `after`, `baseline` (crashes per day).
- **Note:** requires the export to be switched on in Firebase. The README row should say so.

## 10. Source: Supabase / Postgres SQL ★★ · [#10](https://github.com/imssurya/aftercheck/issues/10)

**Why:** many apps' real outcomes (orders, sign-ups, sellers) live in their own database.

```yaml
- source: supabase
  project: abcdefghijklmnop
  sql: select count(*) from orders where created_at >= {from} and created_at < {to}
  window: 7d
  pass: after >= baseline
```

- **API:** Supabase Management API `POST https://api.supabase.com/v1/projects/<ref>/database/query` with `{
  "query": "…" }` and a personal access token. Run the query once per window, replacing `{from}` and `{to}` with
  quoted ISO timestamps. The first column of the first row is the value.
- **Variables:** `SUPABASE_ACCESS_TOKEN` (secret).
- **Safety (important):** the token is powerful. Wrap the query in a read-only transaction (`begin read only; …;
  rollback`) or reject anything but a single `select`, and say so in the docs. Discuss the approach in the issue
  before coding.

## 11. Source: Cloudflare analytics ★★ · [#11](https://github.com/imssurya/aftercheck/issues/11)

**Why:** Worker errors and request counts after a deploy, or a cost line like Images transformations.

```yaml
- source: cloudflare
  account: "<account id>"
  dataset: workers           # requests and errors of one Worker
  script: api-worker
  window: 7d
  pass: errors_after <= errors_baseline
```

- **API:** the GraphQL Analytics API `POST https://api.cloudflare.com/client/v4/graphql`, e.g. `viewer { accounts(filter:
  { accountTag: $account }) { workersInvocationsAdaptive(filter: { scriptName: $script, datetime_geq: $from,
  datetime_lt: $to }, limit: 1000) { sum { requests errors } } } }`. Check the schema explorer for the Images
  dataset if you add `dataset: images`.
- **Variables:** `CLOUDFLARE_API_TOKEN` (secret, Analytics read), `CLOUDFLARE_ACCOUNT_ID`.
- **Values:** `requests_after`, `requests_baseline`, `errors_after`, `errors_baseline`, `error_rate_after`,
  `error_rate_baseline`.

## 12. Source: EAS Update insights ★★★ · [#12](https://github.com/imssurya/aftercheck/issues/12)

**Why:** for Expo apps, an over-the-air update is the change; its launches, crashes and adoption are the check.

- **What to measure:** for one update group (or the latest on a channel): launches, failed launches / crash rate,
  and unique users, in the window after it was published.
- **API:** research first. `eas update:insights` exposes this data, and the Expo GraphQL API at
  `https://api.expo.dev/graphql` (auth: `EXPO_TOKEN`, secret) is what the CLI uses. Post what you find in the issue
  before coding.
- **Values:** `launches`, `failed_launches`, `crash_rate`, `users`.

## 13. Source: Datadog ★★ · [#13](https://github.com/imssurya/aftercheck/issues/13)

```yaml
- source: datadog
  query: sum:trace.http.request.errors{service:api}.as_count()
  window: 2d
  pass: after <= baseline * 1.2
```

- **API:** `GET https://api.<site>/api/v1/query?from=<unix>&to=<unix>&query=<metric query>` with `DD-API-KEY` and
  `DD-APPLICATION-KEY` headers. Sum or average the returned `series[].pointlist` (say which, with an `aggregate:
  sum | avg | max` field).
- **Variables:** `DD_API_KEY`, `DD_APP_KEY` (both secret), `DD_SITE` (default `datadoghq.com`).

## 14. Source: Stripe ★★ · [#14](https://github.com/imssurya/aftercheck/issues/14)

**Why:** "did the pricing change hold revenue?" is the follow-up founders care about most.

```yaml
- source: stripe
  measure: revenue           # or: charges, new_subscriptions
  window: 14d
  pass: after >= baseline * 0.95
```

- **API:** `GET https://api.stripe.com/v1/charges?created[gte]=<unix>&created[lt]=<unix>&limit=100`, following
  `has_more` / `starting_after`. Count succeeded charges and sum `amount` (minor units; report major units and the
  currency). `GET /v1/subscriptions` with `created` filters for new subscriptions.
- **Variables:** `STRIPE_API_KEY` (secret; recommend a restricted read-only key in the docs).
- **Values:** `after`, `baseline` (per day), `after_total`, `baseline_total`, `count_after`, `count_baseline`.

## 15. Agent hooks: Codex, Gemini CLI and Antigravity ★★★ · [#15](https://github.com/imssurya/aftercheck/issues/15)

**Why:** `aftercheck init` already gives these agents the instructions and the MCP server (0.2.0). What only Claude
Code has so far is the two hooks: due follow-ups at session start, and the follow-up guard at stop. Codex, Gemini CLI
and Antigravity all have hooks now, so each can get them too.

- **Where:** add a `hooks` writer for the agent in `src/setup/agents.ts` / `src/setup/setup.ts`, next to Claude Code's
  (see `mergeHooks` in `src/setup/writers.ts`).
- **Codex:** `.codex/hooks.json` (trusted projects; each hook is approved by hash). Stop continues with
  `{"decision":"block","reason":"…"}`, the same as Claude Code. Check what its Stop input contains: the guard needs
  the last assistant message (`last_assistant_message`, or a transcript it can read).
- **Gemini CLI:** hooks in `.gemini/settings.json` (timeouts in ms). SessionStart takes
  `hookSpecificOutput.additionalContext`; the closest to Stop is AfterAgent, which retries with `decision: "deny"`.
- **Antigravity CLI:** `.agents/hooks.json`; its Stop continues with `{"decision":"continue","reason":"…"}`.
- **Done when:** one agent per PR is fine; the writer is idempotent and tested like Claude Code's; the guard's
  input/output differences are handled in `src/guard/stop-guard.ts` with a test; the README's Agents table has a ✓.
