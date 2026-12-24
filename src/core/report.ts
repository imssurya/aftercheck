import type { CheckReport, CheckStatus, EarlierResult, FollowupReport } from "./types.js";
import { inThisVersion } from "./version.js";

const CHECK_STATUSES: readonly CheckStatus[] = ["pass", "fail", "pending", "error"];

export const STATUS_LABEL: Readonly<Record<CheckStatus, string>> = {
  pass: "pass",
  fail: "FAIL",
  pending: "waiting",
  error: "error",
};

export const STATUS_ICON: Readonly<Record<CheckStatus, string>> = {
  pass: "✅",
  fail: "❌",
  pending: "⏳",
  error: "⚠️",
};

/** Hidden markers let a notifier find its own issue again. Each round of a repeating follow-up has its own. */
export function idMarker(id: string, round = 1): string {
  return `<!-- aftercheck:id=${id}${round > 1 ? `#${round}` : ""} -->`;
}

/** "2026-12-18 pass: conversion held at 45%" */
function earlierLine({ due, result, note }: EarlierResult): string {
  return `${due} ${result ?? "no result"}${note ? `: ${note}` : ""}`;
}

export function statusMarker(status: CheckStatus): string {
  return `<!-- aftercheck:status=${status} -->`;
}

export function readStatusMarker(body: string): CheckStatus | undefined {
  const found = /<!-- aftercheck:status=(\w+) -->/.exec(body)?.[1];
  return CHECK_STATUSES.find((status) => status === found);
}

function escapeCell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\n/g, " ");
}

function changeLine(report: FollowupReport): string | undefined {
  const change = report.change;
  if (!change) return undefined;
  const parts = [
    change.summary,
    change.pr === undefined ? undefined : typeof change.pr === "number" ? `#${change.pr}` : change.pr,
    change.commit ? `commit ${change.commit.slice(0, 12)}` : undefined,
    change.release ? `release ${change.release}` : undefined,
    change.shipped ? `shipped ${change.shipped}` : undefined,
  ].filter((part): part is string => Boolean(part));
  return parts.length > 0 ? parts.join(" · ") : undefined;
}

function checkRow(check: CheckReport): string {
  const result = `${STATUS_ICON[check.status]} ${STATUS_LABEL[check.status]}`;
  const rule = check.expression ? `\`${check.expression}\`` : "";
  return `| ${escapeCell(check.label)} | ${result} | ${escapeCell(check.summary)} | ${escapeCell(rule)} |`;
}

function checkDetails(check: CheckReport): string[] {
  const lines = [...check.details.map((line) => `- ${line}`), ...check.links.map((link) => `- [${link.title}](${link.url})`)];
  if (lines.length === 0) return [];
  return ["", `<details><summary>${escapeCell(check.label)}</summary>`, "", ...lines, "", "</details>"];
}

export function headline(report: FollowupReport): string {
  return `${STATUS_ICON[report.status]} ${report.title} (${STATUS_LABEL[report.status]})`;
}

/** The Markdown report: printed by `aftercheck report` and used as the GitHub issue body. */
export function renderMarkdown(report: FollowupReport, options: { cli?: string } = {}): string {
  const cli = options.cli ?? inThisVersion("npx aftercheck");
  const lines: string[] = [idMarker(report.id, report.round?.number), statusMarker(report.status), `## ${headline(report)}`, ""];
  const who = report.owner ? `${report.owner}, this` : "This";
  const round = report.round ? ` It repeats (${report.round.text}).` : "";
  lines.push(`${who} follow-up was due on **${report.due}**.${round}`, "");
  const change = changeLine(report);
  if (change) lines.push(`**Change:** ${change}  `);
  lines.push(`**Expected:** ${report.expect}`, "");
  if (report.next) lines.push(`**Decided beforehand, if it ${report.status === "pass" ? "passes" : "fails"}:** ${report.next}`, "");
  if (report.checks.length === 0) {
    lines.push("No checks to run: this is a reminder for a person.");
  } else {
    lines.push("| Check | Result | Numbers | Pass rule |", "|---|---|---|---|", ...report.checks.map(checkRow));
    lines.push(...report.checks.flatMap(checkDetails));
  }
  if (report.earlier) lines.push("", "**Earlier:**", ...report.earlier.map((item) => `- ${earlierLine(item)}`));
  lines.push(
    "",
    `_Checked ${report.ranAt.slice(0, 16).replace("T", " ")} UTC from \`${report.path.split(/[\\/]/).slice(-2).join("/")}\`._`,
    "",
    "**Next:**",
    `- Close it: \`${cli} done ${report.id} --note "what happened"\``,
    `- Not ready yet: \`${cli} snooze ${report.id} 3d\``,
    `- Run it again: \`${cli} run ${report.id}\``,
  );
  return `${lines.join("\n")}\n`;
}

/** A compact plain-text report for terminals and MCP replies. */
export function renderText(report: FollowupReport): string {
  const lines = [`${headline(report)}  [${report.id}]`, `  due ${report.due}${report.round ? ` (${report.round.text})` : ""} · expected: ${report.expect}`];
  for (const item of report.earlier ?? []) lines.push(`  earlier: ${earlierLine(item)}`);
  for (const check of report.checks) {
    lines.push(`  ${STATUS_ICON[check.status]} ${check.label}: ${check.summary}`);
    if (check.expression) lines.push(`     pass rule: ${check.expression}`);
    for (const detail of check.details) lines.push(`     ${detail}`);
    for (const link of check.links) lines.push(`     ${link.title}: ${link.url}`);
  }
  if (report.next) lines.push(`  → decided beforehand, if it ${report.status === "pass" ? "passes" : "fails"}: ${report.next}`);
  if (report.checks.length === 0) lines.push("  (no checks: a reminder for a person)");
  return lines.join("\n");
}
