import { existsSync } from "node:fs";
import path from "node:path";
import { daysAgo, scan } from "../../scan/scan.js";
import type { DeferredCheck } from "../../scan/scan.js";
import { privateProjects } from "../../guard/stop-guard.js";
import { parseCommandArgs } from "../args.js";
import { createContext, UsageError } from "../context.js";
import type { CliIo, CommandContext } from "../context.js";
import { plural, printWaiting, readText } from "../waiting.js";
import { pick, withoutAnswered } from "./pick.js";

const DAYS = 14;

const USAGE = `aftercheck scan [--all-projects] [--days ${DAYS}] [--all] [--json]

  What your past chats left behind: things agents left for you ("Waiting on you: test it on a phone"), checks they put
  off and never recorded ("keep an eye on the error rate"), and work that was never pushed or committed.
  Reads the Claude Code, Codex and Gemini CLI sessions on this machine; nothing is sent anywhere.

  --all-projects    Every project, not only this one
  --days <n>        How far back to look (default ${DAYS})
  --all             Also what's probably settled, because you've had a newer chat in that project since
  --pick            Go through the checks one by one, and record the ones that still matter
  --review <n>      Judge n random checks (y/n) to see how often the scan is right`;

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
  const days = wholeNumber(values.days, DAYS, "--days");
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
  const forgotten = await withoutAnswered(result.forgotten, io.env);
  if (values.pick) {
    const open = forgotten.filter((item) => item.confidence === "likely" && !item.isEarlier);
    return pick(context, values.all ? forgotten : open, allProjects);
  }
  if (context.json) {
    context.printJson({ days, ...result, forgotten });
    return 0;
  }
  if (result.sessions === 0) {
    context.out(`No Claude Code, Codex or Gemini CLI chats ${allProjects ? "" : "in this project "}in the last ${plural(days, "day")}. Try --days 60${allProjects ? "" : " or --all-projects"}.`);
    return 0;
  }
  context.out(`${readText(result, days)} Nothing left this computer.\n`);
  const everywhere = allProjects ? " --all-projects" : "";
  printWaiting(context, result, { withProject: allProjects, all: values.all ?? false, allCommand: `${context.cli} scan${everywhere} --all` });
  if (result.waiting.some(({ kind }) => kind === "check")) context.out(`Record the checks that still matter: ${context.cli} scan${everywhere} --pick`);
  if (!privateProjects(io.env)) context.out(`\nTo keep this list up to date for every project: ${context.cli} init --private`);
  return 0;
}
