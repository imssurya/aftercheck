/** Which release this is, and how texts and settings name it. */
import { readFileSync } from "node:fs";

export function packageVersion(): string {
  const raw: unknown = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
  return typeof raw === "object" && raw !== null && "version" in raw ? String(raw.version) : "0.0.0";
}

export function isPrerelease(version: string): boolean {
  return version.includes("-");
}

/** 0.4.0 is older than 0.5.0-beta.1, and that is older than 0.5.0. */
export function isOlder(version: string, than: string): boolean {
  const [a, b] = [version, than].map((text) => {
    const [release = "", ...beta] = text.split("-");
    return { numbers: release.split(".").map(Number), beta: beta.join("-") };
  });
  if (!a || !b) return false;
  for (const [index, number] of a.numbers.entries()) {
    const other = b.numbers[index] ?? 0;
    if (number !== other) return number < other;
  }
  if (!a.beta || !b.beta) return a.beta !== "" && b.beta === "";
  return a.beta.localeCompare(b.beta, "en", { numeric: true }) < 0;
}

/** Our texts name the newest release. In a beta they have to name that beta, or people and agents would start an older version. */
export function inThisVersion(text: string, version = packageVersion()): string {
  if (!isPrerelease(version)) return text;
  return text.replace(/\bnpx aftercheck(?:@latest)?(?![@\w-])/g, "npx aftercheck@next").replace(/\baftercheck@0(?![\w.])/g, `aftercheck@${version}`);
}
