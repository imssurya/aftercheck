/**
 * Finds checks an agent put off in past sessions ("watch the error rate for a few days") that were never recorded.
 * Reads the sessions Claude Code, Codex and Gemini CLI keep on this machine; nothing is sent anywhere.
 */
import path from "node:path";
import { MS } from "../core/dates.js";
import { redact } from "../core/redact.js";
import { mergeTurns, turnsOf, withoutClosed } from "../core/your-turn.js";
import type { YourTurnItem } from "../core/your-turn.js";
import { dayDeferredTo, findDeferredCheck, isStrongDeferral, isTemporary, keywords, placeOf } from "../guard/stop-guard.js";
import type { Env } from "../guard/stop-guard.js";
import { readSessions } from "./sessions.js";
import type { ScanAgent, Session } from "./sessions.js";

export interface DeferredCheck {
  /** ISO time of the prompt that started the turn. */
  at: string;
  sentence: string;
  /** The day it was for, YYYY-MM-DD, when the sentence says. */
  due?: string;
  /** How often it was said: the same check often comes up in several sessions. */
  times: number;
  /** likely: it names a day, a phrase that always defers ("keep an eye on"), or a turn that also committed, merged or deployed. */
  confidence: "likely" | "maybe";
  agent: ScanAgent;
  session: string;
  project: string;
  /** The folder the session ran in. */
  cwd: string;
}

export interface ScanResult {
  sessions: number;
  /** How many of them each agent had. Agents without any are left out. */
  agents: Partial<Record<ScanAgent, number>>;
  turns: number;
  /** Turns that recorded a follow-up. */
  recorded: number;
  /** Deferred checks with no follow-up recorded then or later in the session, newest first, each listed once. */
  forgotten: DeferredCheck[];
  /** What the sessions of the last 14 days left for the user when they ended, newest first. */
  yourTurn: YourTurnItem[];
  /** The same, from before the last chat in that project: probably settled there. */
  earlier: YourTurnItem[];
}

export interface ScanOptions {
  /** Says where the agents keep their sessions: HOME, or CLAUDE_CONFIG_DIR, CODEX_HOME and GEMINI_CLI_HOME. */
  env: Env;
  /** Only sessions started in this folder or below it. Leave out for every project. */
  root?: string;
  since: Date;
  now?: Date;
}

/** The git repo a folder is in, or the folder itself. A worktree belongs to its main checkout. */
function projectOf(cwd: string): string {
  const place = placeOf(cwd);
  return place.mainCheckout ?? place.root;
}

function isInside(folder: string, root: string): boolean {
  const relative = path.relative(root, folder);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}


/** The same check said twice: for the same day with a word in common, or in nearly the same words. */
function isRepeat(a: DeferredCheck, b: DeferredCheck): boolean {
  if (a.project !== b.project) return false;
  const [wordsA, wordsB] = [keywords(a.sentence), keywords(b.sentence)];
  const shared = [...wordsA].filter((word) => wordsB.has(word)).length;
  if (a.due !== undefined && a.due === b.due) return shared > 0 || wordsA.size === 0 || wordsB.size === 0;
  return shared > 0 && shared / (wordsA.size + wordsB.size - shared) >= 0.6;
}

/** Keeps the newest mention of each check, with a count. */
function withoutRepeats(found: readonly DeferredCheck[]): DeferredCheck[] {
  const kept: DeferredCheck[] = [];
  for (const item of found) {
    const same = kept.find((other) => isRepeat(other, item));
    if (!same) {
      kept.push({ ...item });
      continue;
    }
    same.times += 1;
    if (item.confidence === "likely") same.confidence = "likely";
  }
  return kept;
}

export async function scan(options: ScanOptions): Promise<ScanResult> {
  const result: ScanResult = { sessions: 0, agents: {}, turns: 0, recorded: 0, forgotten: [], yourTurn: [], earlier: [] };
  const looked: Session[] = [];
  for (const session of await readSessions(options)) {
    const { agent, id, turns } = session;
    const cwd = turns[0]?.cwd ?? "";
    // Folder names are ambiguous ("a-b" or "a/b"), so the session's own folder decides.
    if (options.root === undefined ? isTemporary(cwd) : !isInside(cwd, options.root)) continue;
    const recent = turns.filter((turn) => Date.parse(turn.at) >= options.since.getTime());
    if (recent.length === 0) continue;
    looked.push(session);
    result.sessions += 1;
    result.agents[agent] = (result.agents[agent] ?? 0) + 1;
    result.turns += recent.length;
    result.recorded += recent.filter((turn) => turn.recorded).length;
    const lastRecorded = turns.findLastIndex((turn) => turn.recorded);
    for (const turn of recent) {
      if (turn.scheduled || turns.indexOf(turn) <= lastRecorded) continue;
      const sentence = findDeferredCheck(turn.text, new Date(turn.at));
      if (sentence === undefined) continue;
      const due = dayDeferredTo(sentence, new Date(turn.at));
      result.forgotten.push({
        at: turn.at,
        sentence: redact(sentence),
        ...(due === undefined ? {} : { due }),
        times: 1,
        confidence: due !== undefined || turn.shipped || isStrongDeferral(sentence) ? "likely" : "maybe",
        agent,
        session: id,
        project: path.basename(cwd),
        cwd,
      });
    }
  }
  result.forgotten = withoutRepeats(result.forgotten.toSorted((a, b) => b.at.localeCompare(a.at)));
  const turns = turnsOf(looked, projectOf).map((turn) => ({ ...turn, items: turn.items.map((item) => ({ ...item, text: redact(item.text) })) }));
  const waiting = (await withoutClosed(mergeTurns(turns, options.now ?? new Date()), options.env)).map((item) => ({ ...item, project: path.basename(item.root) }));
  result.yourTurn = waiting.filter((item) => !item.isEarlier);
  result.earlier = waiting.filter((item) => item.isEarlier);
  return result;
}

export function daysAgo(now: Date, days: number): Date {
  return new Date(now.getTime() - days * MS.day);
}
