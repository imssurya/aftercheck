import { describe, expect, it } from "vitest";
import { telegramNotifier } from "../../src/notifiers/telegram.js";
import { fixtureFetch } from "../helpers/fixture-fetch.js";
import { sampleReport } from "../helpers/report.js";

const TOKEN = "123456:dummy-secret";
const SEND_URL = `https://api.telegram.org/bot${TOKEN}/sendMessage`;
const env = { TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_CHAT_ID: "-100123456" };

describe("telegram notifier", () => {
  it("posts an HTML-escaped summary to the configured chat", async () => {
    const fake = fixtureFetch([{ method: "POST", url: SEND_URL, body: { ok: true, result: { message_id: 1 } } }]);
    const report = { ...sampleReport(), expect: "A < B & C > D" };
    const result = await telegramNotifier.notify(report, { fetch: fake.fetch, env, secrets: [TOKEN], now: new Date() });
    expect(result.action).toBe("sent");
    expect(fake.requests).toHaveLength(1);
    expect(fake.requests[0]?.body).toEqual({
      chat_id: env.TELEGRAM_CHAT_ID,
      parse_mode: "HTML",
      text: expect.stringContaining("A &lt; B &amp; C &gt; D"),
    });
  });

  it("redacts the bot token from authentication errors", async () => {
    const fake = fixtureFetch([{ method: "POST", url: SEND_URL, status: 401, body: { ok: false, description: TOKEN } }]);
    const result = telegramNotifier.notify(sampleReport(), { fetch: fake.fetch, env, secrets: [TOKEN], now: new Date() });
    await expect(result).rejects.toThrow("401");
    await expect(result).rejects.not.toThrow(TOKEN);
  });

  it("does not report success when Telegram rejects a request in a JSON response", async () => {
    const fake = fixtureFetch([{ method: "POST", url: SEND_URL, body: { ok: false, description: TOKEN } }]);
    await expect(telegramNotifier.notify(sampleReport(), {
      fetch: fake.fetch, env, secrets: [TOKEN], now: new Date(),
    })).rejects.toThrow("Telegram did not confirm delivery");
  });

  it("truncates long messages without splitting an emoji", async () => {
    const fake = fixtureFetch([{ method: "POST", url: SEND_URL, body: { ok: true, result: { message_id: 1 } } }]);
    await telegramNotifier.notify({ ...sampleReport(), expect: "😀".repeat(3000) }, {
      fetch: fake.fetch, env, secrets: [TOKEN], now: new Date(),
    });
    expect(fake.requests[0]?.body).toEqual(expect.objectContaining({
      text: expect.stringMatching(/…$/u),
    }));
    const body = fake.requests[0]?.body;
    if (typeof body !== "object" || body === null || !("text" in body) || typeof body.text !== "string") {
      throw new Error("Expected a text payload");
    }
    expect(body.text.length).toBeLessThanOrEqual(4096);
    expect(new TextDecoder().decode(new TextEncoder().encode(body.text))).toBe(body.text);
  });

  it("requires credentials before sending", async () => {
    const fake = fixtureFetch([]);
    await expect(telegramNotifier.notify(sampleReport(), { fetch: fake.fetch, env: {}, secrets: [], now: new Date() }))
      .rejects.toThrow("Set TELEGRAM_BOT_TOKEN");
    await expect(telegramNotifier.notify(sampleReport(), {
      fetch: fake.fetch, env: { TELEGRAM_BOT_TOKEN: TOKEN }, secrets: [], now: new Date(),
    })).rejects.toThrow("Set TELEGRAM_CHAT_ID");
    expect(fake.requests).toHaveLength(0);
  });
});
