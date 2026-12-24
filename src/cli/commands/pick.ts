/** `aftercheck scan --pick`: go through the checks an agent put off, and record the ones that still matter. */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { addFollowup } from "../../core/actions.js";
import { resolveDate } from "../../core/dates.js";
import { rememberRepo } from "../../core/projects.js";
import { errorMessage } from "../../core/redact.js";
import { resolveStore } from "../../core/store.js";
import type { Store } from "../../core/store.js";
import { shortTitle } from "../../core/your-turn.js";
import { privateHome, privateProjects } from "../../guard/stop-guard.js";
import type { Env } from "../../guard/stop-guard.js";
import type { DeferredCheck, LeftItem, ScanResult } from "../../scan/scan.js";
import { relativePath, UsageError } from "../context.js";
import type { CommandContext } from "../context.js";

/** A fingerprint, so the sentences themselves aren't written down again. */
function fingerprint(project: string, sentence: string): string {
  return createHash("sha256").update(`${project}\n${sentence}`).digest("hex").slice(0, 16);
}

function answersFile(env: Env): string | undefined {
  const home = privateHome(env);
  return home && privateProjects(env) ? path.join(home, "picked.json") : undefined;
}

async function readAnswers(env: Env): Promise<Set<string>> {
  const file = answersFile(env);
  if (!file) return new Set();
  try {
    const parsed: unknown = JSON.parse(await readFile(file, "utf8"));
    return new Set(Array.isArray(parsed) ? parsed.map(String) : []);
  } catch {
    return new Set();
  }
}

/** Leaves out the checks already answered with --pick. */
export async function withoutAnswered(result: ScanResult, env: Env): Promise<ScanResult> {
  const answered = await readAnswers(env);
  const isOpen = ({ kind, project, text }: LeftItem): boolean => kind !== "check" || !answered.has(fingerprint(project, text));
  return {
    ...result,
    forgotten: result.forgotten.filter(({ project, sentence }) => !answered.has(fingerprint(project, sentence))),
    waiting: result.waiting.filter(isOpen),
    earlier: result.earlier.filter(isOpen),
  };
}

/** The project the check came from. A folder that's gone (an old worktree) falls back to the current one. */
async function storeFor(context: CommandContext, item: DeferredCheck): Promise<Store> {
  return item.cwd && existsSync(item.cwd) ? resolveStore({ cwd: item.cwd, env: context.io.env, forNew: true }) : context.storeForNew();
}

type Ask = (question: string) => Promise<string>;

async function askDate(context: CommandContext, ask: Ask, suggested: string): Promise<string> {
  for (;;) {
    const answer = (await ask(`  When [${suggested}]: `)).trim() || suggested;
    try {
      return resolveDate(answer, context.today);
    } catch (error) {
      context.out(`  ${errorMessage(error)}`);
    }
  }
}

export async function pick(context: CommandContext, found: readonly DeferredCheck[], allProjects: boolean): Promise<number> {
  const { env, ask } = context.io;
  if (!ask) throw new UsageError("--pick needs a terminal to ask you in");
  if (allProjects && !privateProjects(env)) {
    throw new UsageError(`Set up private follow-ups first, so other repos aren't changed: ${context.cli} init --private`);
  }
  if (found.length === 0) {
    context.out("Nothing left to go through.");
    return 0;
  }
  const answered = await readAnswers(env);
  const file = answersFile(env);
  context.out("For each one: is it still worth checking? y = record it, n = no, q = stop. Enter accepts what's in [brackets].\n");
  let recorded = 0;
  for (const [index, item] of found.entries()) {
    const facts = [item.project, item.at.slice(0, 10), item.due ? `for ${item.due}` : undefined, item.times > 1 ? `said ${item.times} times` : undefined];
    context.out(context.style(`${index + 1}/${found.length}  ${facts.filter(Boolean).join(", ")}`, "dim"));
    const answer = (await ask(`  ${item.sentence}\n  y/n/q: `)).trim().toLowerCase();
    if (answer.startsWith("q")) break;
    if (!/^[yn]/.test(answer)) continue;
    if (answer.startsWith("y")) {
      const title = (await ask("  What to check [the sentence above]: ")).trim() || shortTitle(item.sentence);
      const due = await askDate(context, ask, item.due && item.due > context.today ? item.due : "today");
      const expect = (await ask("  What should be true [nothing needs fixing]: ")).trim() || "Nothing needs fixing";
      const store = await storeFor(context, item);
      const created = await addFollowup(store, { title, due, expect }, context.today);
      await rememberRepo({ ...store, exists: true }, env).catch(() => undefined);
      context.out(`  ${context.style("Recorded", "green")} ${relativePath(context, created.path)} (due ${created.data.due})`);
      recorded += 1;
    }
    answered.add(fingerprint(item.project, item.sentence));
    if (file) await writeFile(file, `${JSON.stringify([...answered], null, 2)}\n`);
    context.out("");
  }
  context.out(`Recorded ${recorded}.${recorded > 0 ? ` See them all: ${context.cli} next` : ""}`);
  return 0;
}
