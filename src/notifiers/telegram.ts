import { requestJson } from "../core/http.js";
import { headline } from "../core/report.js";
import { defineNotifier } from "./notifier.js";

function escapeHtml(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

export const telegramNotifier = defineNotifier({
  name: "telegram",
  description: "Posts a due follow-up summary to a Telegram chat.",
  env: [
    { name: "TELEGRAM_BOT_TOKEN", description: "Telegram bot token", secret: true, required: true },
    { name: "TELEGRAM_CHAT_ID", description: "Telegram chat ID", secret: false, required: true },
  ],
  notify: async (report, context) => {
    const token = context.env.TELEGRAM_BOT_TOKEN;
    const chatId = context.env.TELEGRAM_CHAT_ID;
    if (!token) throw new Error("Set TELEGRAM_BOT_TOKEN.");
    if (!chatId) throw new Error("Set TELEGRAM_CHAT_ID.");
    const lines = [headline(report), `Due ${report.due}. Expected: ${report.expect}`];
    for (const check of report.checks) lines.push(`- ${check.label}: ${check.summary}`);
    if (report.owner) lines.push(`Owner: ${report.owner}`);
    // Telegram limits text to 4096 characters after entity parsing.
    const text = lines.join("\n");
    let short = text;
    if (text.length > 4096) {
      short = "";
      for (const character of text) {
        if (short.length + character.length > 4095) break;
        short += character;
      }
      short += "…";
    }
    const { body } = await requestJson(
      `https://api.telegram.org/bot${token}/sendMessage`,
      { method: "POST", body: { chat_id: chatId, text: escapeHtml(short), parse_mode: "HTML" } },
      { service: "Telegram", fetch: context.fetch, secrets: [...context.secrets, token] },
    );
    if (typeof body !== "object" || body === null || !("ok" in body) || body.ok !== true) {
      throw new Error("Telegram did not confirm delivery.");
    }
    return { action: "sent", message: "posted to Telegram" };
  },
});
