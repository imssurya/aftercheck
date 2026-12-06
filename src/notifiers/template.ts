/**
 * TEMPLATE for a new notifier. Copy this file to `src/notifiers/<name>.ts`,
 * rename everything that says "template", then register it in
 * `src/notifiers/index.ts`. Its test template is `tests/notifiers/template.test.ts`.
 *
 * Compiled and tested like the real notifiers, but not registered.
 *
 * The example posts a message to a made-up webhook, which is the shape of
 * most chat notifiers (Slack, Discord, ntfy, Telegram…):
 *   POST <TEMPLATE_WEBHOOK_URL>  { "text": "…" }
 */
import { requestJson } from "../core/http.js";
import { headline } from "../core/report.js";
import { defineNotifier } from "./notifier.js";

export const templateNotifier = defineNotifier({
  name: "template",
  description: "Posts a one-line summary to a webhook (template). Copy me.",
  // A webhook URL often contains its own secret, so mark it secret: true.
  env: [{ name: "TEMPLATE_WEBHOOK_URL", description: "Webhook URL", secret: true, required: true }],
  notify: async (report, context) => {
    const url = context.env.TEMPLATE_WEBHOOK_URL;
    if (!url) throw new Error("Set TEMPLATE_WEBHOOK_URL.");
    // Keep messages short; link to the full report instead of pasting it.
    const lines = [headline(report), `Due ${report.due}. Expected: ${report.expect}`];
    for (const check of report.checks) lines.push(`- ${check.label}: ${check.summary}`);
    if (report.owner) lines.push(`Owner: ${report.owner}`);
    await requestJson(
      url,
      { method: "POST", body: { text: lines.join("\n") } },
      { service: "Example webhook", fetch: context.fetch, secrets: context.secrets },
    );
    // Chat notifiers can't edit yesterday's message, so they send each run.
    return { action: "sent", message: "posted to the webhook" };
  },
});
