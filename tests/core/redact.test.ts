import { describe, expect, it } from "vitest";
import { errorMessage, redact } from "../../src/core/redact.js";

describe("redact", () => {
  it("removes known secret values", () => {
    expect(redact("token abc123secret failed", ["abc123secret"])).toBe("token [redacted] failed");
  });

  it("ignores very short secrets so it doesn't mangle text", () => {
    expect(redact("a b c", ["a"])).toBe("a b c");
  });

  it.each([
    ["key phx_1234567890abcdefGHIJ rejected", "key [redacted] rejected"],
    ["sntrys_FAKE_TEST_TOKEN_123 is bad", "[redacted] is bad"],
    ["ghp_abcdefghijklmnopqrstuvwxyz0123", "[redacted]"],
    ["github_pat_11ABCDEFG0123456789_abcdef", "[redacted]"],
    ["Authorization: Bearer abc.def.ghi-123", "Authorization: Bearer [redacted]"],
    ["Rotate postgres://admin:hunter2secret@db.example.com/app", "Rotate postgres://admin:[redacted]@db.example.com/app"],
    ["AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI set?", "AWS_SECRET_ACCESS_KEY=[redacted] set?"],
    ["Open /x?token=abcdef&page=2", "Open /x?token=[redacted]&page=2"],
    ["use password='two words' there", "use password=[redacted] there"],
    ["whsec_abcdefghijkl1234 and hf_abcdefghijkl1234", "[redacted] and [redacted]"],
    ["post to https://hooks.slack.com/services/T0/B0/xyz now", "post to [redacted] now"],
    ["Check that ENCRYPTION_KEY=0f9e8d7c6b5a works", "Check that ENCRYPTION_KEY=[redacted] works"],
    ['STRIPE_KEY="abc123def456" and /x?key=abc123def456&page=2', 'STRIPE_KEY="[redacted]" and /x?key=[redacted]&page=2'],
    ["PGPASSWORD=hunter2secret and accessToken=abcd1234efgh", "PGPASSWORD=[redacted] and accessToken=[redacted]"],
    ["Open /x?password=hunter2secret&page=2", "Open /x?password=[redacted]&page=2"],
    ["DB_PASSWORD=Tr0ub4dor&3xyz is old", "DB_PASSWORD=[redacted] is old"],
    ["-----BEGIN RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY----- end", "[redacted] end"],
  ])("removes token shapes: %s", (input, output) => {
    expect(redact(input)).toBe(output);
  });

  it.each([
    "Test the token verification on staging",
    "Review the bearer authentication change",
    "Decide whether the npm-publish-workflow file goes in",
    "Open http://localhost:3000/a@b and set max_tokens=128000",
    "Pick a password for the new account",
    "Try hf_hub_download and hf-transformers-cache on a phone",
    "Set require_password=true and use_auth_token=False, or token = required",
    "Test that token == expected and sort_key=created",
  ])("leaves ordinary words alone: %s", (text) => {
    expect(redact(text)).toBe(text);
  });

  it("stays fast on a very long line", () => {
    const start = performance.now();
    for (const part of ["key=", "a-", "a.", "x://", "token ", "password=", "?a", "secret = ", "-----BEGIN PRIVATE KEY-----"]) redact(part.repeat(200_000 / part.length));
    expect(performance.now() - start).toBeLessThan(3000);
  });

  it("formats unknown errors", () => {
    expect(errorMessage(new Error("boom s3cr3t-value"), ["s3cr3t-value"])).toBe("boom [redacted]");
    expect(errorMessage("plain")).toBe("plain");
  });
});
