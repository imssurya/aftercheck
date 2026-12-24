/**
 * What past chats left behind, in one list: things for the user to do or answer, checks nobody recorded ("watch the
 * error rate for a few days"), and work that was never pushed or committed.
 * Reads the sessions Claude Code, Codex and Gemini CLI keep on this machine; nothing is sent anywhere.
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { localDate, MS } from "../core/dates.js";
import { gitState } from "../core/git-state.js";
import { redact } from "../core/redact.js";
import { describeGit, isSameThing, mergeTurns, turnId, turnsOf, withoutClosed } from "../core/your-turn.js";
import type { YourTurnItem } from "../core/your-turn.js";
import { dayDeferredTo, daysNamed, findDeferredCheck, followupPlace, isLeftBehind, isStrongDeferral, isTemporary, keywords, knownFollowups, placeOf, readable } from "../guard/stop-guard.js";
import type { Env, KnownFollowup } from "../guard/stop-guard.js";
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
  /** Its day has passed, or it had none, and the user went on in the project since. So it's probably settled. */
  isEarlier: boolean;
  agent: ScanAgent;
  session: string;
  project: string;
  /** The folder the session ran in. */
  cwd: string;
}

/** Something a chat left behind. A `check` is one an agent put off and nobody recorded. */
export interface LeftItem extends Omit<YourTurnItem, "kind"> {
  kind: YourTurnItem["kind"] | "check";
  /** The day a check is for, when the agent said. */
  due?: string;
}

export interface ScanResult {
  sessions: number;
  /** How many of them each agent had. Agents without any are left out. */
  agents: Partial<Record<ScanAgent, number>>;
  turns: number;
  /** Turns that recorded a follow-up. */
  recorded: number;
  /** Deferred checks that aren't recorded anywhere, newest first, each listed once. */
  forgotten: DeferredCheck[];
  /** Everything that's still waiting for the user, newest first. */
  waiting: LeftItem[];
  /** The same, from before the last chat in that project: probably settled there. */
  earlier: LeftItem[];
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

function sharedWords(a: string, b: string): number {
  const words = keywords(b);
  return [...keywords(a)].filter((word) => words.has(word)).length;
}

/** The same check said twice: for the same day with a word in common, or in nearly the same words. */
function isRepeat(a: DeferredCheck, b: DeferredCheck): boolean {
  if (a.project !== b.project) return false;
  const [wordsA, wordsB] = [keywords(a.sentence), keywords(b.sentence)];
  const shared = sharedWords(a.sentence, b.sentence);
  if (a.due !== undefined && a.due === b.due) return shared > 0 || wordsA.size === 0 || wordsB.size === 0;
  return shared > 0 && shared / (wordsA.size + wordsB.size - shared) >= 0.6;
}

interface Mention {
  check: DeferredCheck;
  isRecorded: boolean;
}

/** Keeps the newest mention of each check, with a count. When one mention is recorded, the check is. */
function unrecorded(found: readonly Mention[]): DeferredCheck[] {
  const kept: Mention[] = [];
  for (const mention of found) {
    const { check } = mention;
    const same = kept.find((other) => isRepeat(other.check, check));
    if (!same) {
      kept.push({ ...mention, check: { ...check } });
      continue;
    }
    same.check.times += 1;
    same.isRecorded ||= mention.isRecorded;
    if (check.confidence === "likely") same.check.confidence = "likely";
  }
  return kept.filter((item) => !item.isRecorded).map(({ check }) => check);
}

/**
 * Is there a follow-up for it, open or closed? One for the same project and day is enough, because agents name a check
 * loosely ("the 28 Dec one"). Without a day, or in another project, it has to share two words as well.
 */
function isRecorded(sentence: string, saidAt: Date, dir: string | undefined, known: readonly KnownFollowup[]): boolean {
  const days = daysNamed(sentence, saidAt);
  return known.some((followup) => {
    const isSameDay = followup.due !== undefined && days.includes(followup.due);
    if (followup.dir === dir && isSameDay) return true;
    return (isSameDay || (followup.dir === dir && days.length === 0)) && sharedWords(sentence, followup.text) >= 2;
  });
}

/** The checks one session put off after it last recorded one. */
function putOffIn({ agent, id, turns }: Session, since: Date, now: Date, wasBack: (at: string) => boolean): DeferredCheck[] {
  const lastRecorded = turns.findLastIndex((turn) => turn.recorded);
  return turns.flatMap((turn, index) => {
    const saidAt = new Date(turn.at);
    if (turn.scheduled || index <= lastRecorded || !(saidAt >= since)) return [];
    const sentence = findDeferredCheck(turn.text, saidAt);
    if (sentence === undefined) return [];
    const due = dayDeferredTo(sentence, saidAt);
    const isPast = due === undefined || due < localDate(now);
    const isSure = due !== undefined || turn.shipped || isStrongDeferral(sentence);
    const cwd = turns[0]?.cwd ?? "";
    return [
      {
        at: turn.at,
        sentence: redact(readable(sentence)),
        ...(due === undefined ? {} : { due }),
        times: 1,
        // "Check them again on Friday" doesn't say what.
        confidence: isSure && keywords(sentence).size > 0 ? "likely" : "maybe",
        isEarlier: isPast && (index < turns.length - 1 || wasBack(turn.at)),
        agent,
        session: id,
        project: path.basename(projectOf(cwd)),
        cwd,
      },
    ];
  });
}

function asLeftItem({ sentence, at, due, isEarlier, agent, session, project, cwd }: DeferredCheck): LeftItem {
  const root = projectOf(cwd);
  return { id: turnId(root, sentence), kind: "check", text: sentence, project, root, at, ...(due === undefined ? {} : { due }), isEarlier, from: { agent, session, cwd } };
}

/** Work that's only on this machine, in the projects these sessions were about. */
async function unpushedIn(roots: Iterable<string>, now: Date): Promise<Omit<YourTurnItem, "project">[]> {
  const repos = [...new Set(roots)].filter((root) => existsSync(path.join(root, ".git")));
  const found = await Promise.all(repos.map(async (root) => describeGit(root, await gitState(root), now)));
  return found.filter((item) => item !== undefined);
}

export async function scan(options: ScanOptions): Promise<ScanResult> {
  const { env, root: only, since, now = new Date() } = options;
  const sessions = (await readSessions(options)).filter(({ turns }) => {
    const cwd = turns[0]?.cwd ?? "";
    // Folder names are ambiguous ("a-b" or "a/b"), so the session's own folder decides.
    return (only === undefined ? !isTemporary(cwd) : isInside(cwd, only)) && turns.some((turn) => Date.parse(turn.at) >= since.getTime());
  });
  const agents: ScanResult["agents"] = {};
  for (const { agent } of sessions) agents[agent] = (agents[agent] ?? 0) + 1;
  const recent = sessions.flatMap(({ turns }) => turns.filter((turn) => Date.parse(turn.at) >= since.getTime()));

  const ends = turnsOf(sessions, projectOf);
  const known = knownFollowups(only === undefined ? undefined : followupPlace(only, env)?.dir, env);
  const putOff = sessions.flatMap((session) => {
    const cwd = session.turns[0]?.cwd ?? "";
    const root = projectOf(cwd);
    const dir = followupPlace(cwd, env)?.dir;
    const wasBack = (at: string): boolean => isLeftBehind({ agent: session.agent, session: session.id, root, cwd, at, items: [] }, ends);
    return putOffIn(session, since, now, wasBack).map((check) => ({ check, isRecorded: isRecorded(check.sentence, new Date(check.at), dir, known) }));
  });
  const forgotten = unrecorded(putOff.toSorted((a, b) => b.check.at.localeCompare(a.check.at)));

  const said = mergeTurns(ends, now, since).map((item) => ({ ...item, text: redact(item.text) }));
  const roots = ends.filter(({ startedAt }) => startedAt !== undefined).map(({ root }) => root);
  const mine = await withoutClosed([...said, ...(await unpushedIn(roots, now))], env);
  const checks = forgotten.filter(({ confidence }) => confidence === "likely").map(asLeftItem);
  const all: LeftItem[] = [
    ...mine.map((item) => ({ ...item, project: path.basename(item.root) })),
    // An agent often lists the check under "Waiting on you" as well.
    ...checks.filter((check) => !mine.some((item) => item.root === check.root && isSameThing(item.text, check.text))),
  ].toSorted((a, b) => b.at.localeCompare(a.at));
  return {
    sessions: sessions.length,
    agents,
    turns: recent.length,
    recorded: recent.filter((turn) => turn.recorded).length,
    forgotten,
    waiting: all.filter((item) => !item.isEarlier),
    earlier: all.filter((item) => item.isEarlier),
  };
}

export function daysAgo(now: Date, days: number): Date {
  return new Date(now.getTime() - days * MS.day);
}
