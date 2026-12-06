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
  ])("removes token shapes: %s", (input, output) => {
    expect(redact(input)).toBe(output);
  });

  it("formats unknown errors", () => {
    expect(errorMessage(new Error("boom s3cr3t-value"), ["s3cr3t-value"])).toBe("boom [redacted]");
    expect(errorMessage("plain")).toBe("plain");
  });
});
