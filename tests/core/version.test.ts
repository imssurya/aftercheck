import { describe, expect, it } from "vitest";
import { inThisVersion, isOlder } from "../../src/core/version.js";

describe("versions", () => {
  it.each([
    ["0.4.0", "0.5.0-beta.1", true],
    ["0.5.0-beta.1", "0.5.0", true],
    ["0.5.0-beta.2", "0.5.0-beta.10", true],
    ["0.9.0", "0.10.0", true],
    ["0.5.0", "0.5.0", false],
    ["0.5.0", "0.5.0-beta.1", false],
    ["1.0.0", "0.9.9", false],
  ])("%s is older than %s: %s", (version, than, expected) => {
    expect(isOlder(version, than)).toBe(expected);
  });

  it("a beta's texts name the beta, because a plain name starts the newest release", () => {
    const text = "Run `npx aftercheck due`, npx aftercheck@latest init, npx --yes aftercheck@0 report, aftercheck@0.4.0 or `npx aftercheck`.";
    expect(inThisVersion(text, "0.5.0")).toBe(text);
    expect(inThisVersion(text, "0.5.0-beta.1")).toBe(
      "Run `npx aftercheck@next due`, npx aftercheck@next init, npx --yes aftercheck@0.5.0-beta.1 report, aftercheck@0.4.0 or `npx aftercheck@next`.",
    );
  });
});
