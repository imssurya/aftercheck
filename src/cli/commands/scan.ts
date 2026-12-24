import { existsSync } from "node:fs";
import path from "node:path";
import { daysAgo, scan } from "../../scan/scan.js";
import type { DeferredCheck, ScanResult } from "../../scan/scan.js";
import type { ScanAgent } from "../../scan/sessions.js";
import { privateProjects } from "../../guard/stop-guard.js";
import { parseCommandArgs } from "../args.js";
import { createContext, UsageError } from "../context.js";
import type { CliIo, CommandContext } from "../context.js";
import { pick, withoutAnswered } from "./pick.js";

const USAGE = `aftercheck scan [--days 30] [--all-projects] [--all] [--json]

  Finds checks your agent put off in past sessions ("keep an eye on the error rate") and never recorded, and what
  the chats of the last 14 days left for you ("Waiting on you: test it on a phone").
  Reads the Claude Code, Codex and Gemini CLI sessions on this machine; nothing is sent anywhere.

  --days <n>        How far back to look (default 30)
  --all-projects    Every project, not only this repo
  --all             List the less certain matches too
  --pick            Go through them one by one, and record the ones that still matter
  --review <n>      Judge n random likely matches (y/n) to see how often the scan is right`;

const SHOWN = 20;

const AGENTS: Record<ScanAgent, { name: string; resume: string }> = {
  claude: { name: "Claude Code", resume: "claude --resume" },
  codex: { name: "Codex", resume: "codex resume" },
  gemini: { name: "Gemini CLI", resume: "gemini --resume" },
};

/** "3 Claude Code sessions", "3 Claude Code and 1 Codex sessions". */
function sessionsText({ agents, sessions }: ScanResult): string {
  const counts = Object.entries(AGENTS).flatMap(([id, { name }]) => {
    const count = agents[id as ScanAgent];
    return count === undefined ? [] : [`${count} ${name}`];
  });
  return `${counts.length > 2 ? `${counts.slice(0, -1).join(", ")} and ${counts.at(-1)}` : counts.join(" and ")} session${sessions === 1 ? "" : "s"}`;
}

function wholeNumber(text: string | undefined, fallback: number, flag: string): number {
  const value = text === undefined ? fallback : Number(text);
  if (!Number.isInteger(value) || value < 1) throw new UsageError(`${flag} takes a whole number, e.g. ${flag} ${fallback}`);
  return value;
}

/** The git root above `start`, or `start` itself. */
function repoRoot(start: string): string {
  for (let current = path.resolve(start); ; current = path.dirname(current)) {
    if (existsSync(path.join(current, ".git"))) return current;
    if (path.dirname(current) === current) return path.resolve(start);
  }
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function printFound(context: CommandContext, found: readonly DeferredCheck[], withProject: boolean): void {
  for (const item of found) {
    context.out(`- ${item.at.slice(0, 10)}  ${item.sentence}`);
    const facts = [
      withProject ? item.project : undefined,
      item.due ? `for ${item.due}` : undefined,
      item.times > 1 ? `said ${item.times} times` : undefined,
      `${AGENTS[item.agent].resume} ${item.session}`,
    ].filter(Boolean);
    context.out(context.style(`              ${facts.join(", ")}`, "dim"));
  }
}

function printWaiting(context: CommandContext, { yourTurn, earlier }: ScanResult, withProject: boolean, all: boolean): void {
  if (yourTurn.length + earlier.length === 0) return;
  const shown = all ? [...yourTurn, ...earlier] : yourTurn.slice(0, SHOWN);
  context.out("");
  const count = yourTurn.length > 0 ? `${plural(yourTurn.length, "thing")} your agents left for you` : "Nothing new that your agents left for you";
  context.out(context.style(`${count}${all && earlier.length > 0 ? `, and ${earlier.length} older, probably settled` : ""}.`, "bold"));
  for (const item of shown) {
    context.out(`- ${item.at.slice(0, 10)}  ${item.text}`);
    const reopen = item.from && item.from.agent !== "antigravity" ? `${AGENTS[item.from.agent].resume} ${item.from.session}` : undefined;
    context.out(context.style(`              ${[withProject ? item.project : undefined, reopen].filter(Boolean).join(", ")}`, "dim"));
  }
  const rest = [
    shown.length < yourTurn.length ? `${yourTurn.length - shown.length} more` : undefined,
    !all && earlier.length > 0 ? `${earlier.length} older, probably settled` : undefined,
  ].filter(Boolean);
  if (rest.length > 0) context.out(`\n${rest.join(", and ")}: add --all to see them.`);
  if (!privateProjects(context.io.env)) context.out(`\nTo keep this list up to date for every project: ${context.cli} init --private`);
}

async function review(context: CommandContext, likely: readonly DeferredCheck[], count: number): Promise<number> {
  const ask = context.io.ask;
  if (!ask) throw new UsageError("--review needs a terminal to ask you in");
  const sample = likely
    .map((item) => ({ item, order: Math.random() }))
    .toSorted((a, b) => a.order - b.order)
    .slice(0, count);
  context.out("For each one: did someone still have to check this later? y = yes, n = no, q = stop. Nothing is saved.");
  context.out("A promise to do something else (\"I'll open the PR tomorrow\") is a no.\n");
  let right = 0;
  let judged = 0;
  for (const [index, { item }] of sample.entries()) {
    const answer = (await ask(`${index + 1}/${sample.length}  ${item.sentence}\n  y/n/q: `)).trim().toLowerCase();
    if (answer.startsWith("q")) break;
    if (!/^[yn]/.test(answer)) continue;
    judged += 1;
    if (answer.startsWith("y")) right += 1;
  }
  context.out(judged === 0 ? "\nNothing judged." : `\nRight: ${right} of ${judged} (${Math.round((right / judged) * 100)}%).`);
  return 0;
}

function printSummary(context: CommandContext, result: ScanResult, days: number, options: { all: boolean; allProjects: boolean }): void {
  const likely = result.forgotten.filter((item) => item.confidence === "likely");
  const maybe = result.forgotten.length - likely.length;
  const where = options.allProjects ? "across your projects" : "in this repo";
  const looked = `${sessionsText(result)}, last ${plural(days, "day")}`;
  if (result.sessions === 0) {
    context.out(`No Claude Code, Codex or Gemini CLI sessions ${where} in the last ${plural(days, "day")}. Try --days 90${options.allProjects ? "" : " or --all-projects"}.`);
    return;
  }
  const shown = options.all ? result.forgotten : likely.slice(0, SHOWN);
  context.out(context.style(`Your agent put off ${plural(likely.length, "check")} ${where} and never recorded ${likely.length === 1 ? "it" : "them"}.`, "bold"));
  context.out(context.style(`(${looked}; ${plural(result.recorded, "turn")} recorded a follow-up)`, "dim"));
  if (shown.length > 0) context.out("");
  printFound(context, shown, options.allProjects);
  if (!options.all) {
    const hidden = [
      likely.length > SHOWN ? `${likely.length - SHOWN} more` : undefined,
      maybe > 0 ? `${maybe} less certain` : undefined,
    ].filter(Boolean);
    if (hidden.length > 0) context.out(`\n${hidden.join(" and ")}: add --all to see them.`);
  }
  if (shown.length === 0) return;
  context.out("");
  if (!context.store.exists) context.out(`So the next one isn't forgotten: ${context.cli} init`);
  context.out(`Record the ones that still matter: ${context.cli} scan --pick${options.allProjects ? " --all-projects" : ""}`);
}

export async function scanCommand(args: string[], io: CliIo): Promise<number> {
  const { values } = parseCommandArgs(args, {
    days: { type: "string" },
    all: { type: "boolean" },
    "all-projects": { type: "boolean" },
    review: { type: "string" },
    pick: { type: "boolean" },
  });
  if (values.help) {
    io.stdout(`${USAGE}\n`);
    return 0;
  }
  const days = wholeNumber(values.days, 30, "--days");
  const context = await createContext(io, values);
  const allProjects = values["all-projects"] ?? false;
  const result = await scan({
    env: io.env,
    root: allProjects ? undefined : repoRoot(io.cwd),
    since: daysAgo(io.now, days),
    now: io.now,
  });
  if (values.review !== undefined) {
    const likely = result.forgotten.filter((item) => item.confidence === "likely");
    return review(context, likely, wholeNumber(values.review, 50, "--review"));
  }
  result.forgotten = await withoutAnswered(result.forgotten, io.env);
  if (values.pick) {
    const picked = values.all ? result.forgotten : result.forgotten.filter((item) => item.confidence === "likely");
    return pick(context, picked, allProjects);
  }
  if (context.json) context.printJson({ days, ...result });
  else {
    printSummary(context, result, days, { all: values.all ?? false, allProjects });
    printWaiting(context, result, allProjects, values.all ?? false);
  }
  return 0;
}
