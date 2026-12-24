/**
 * "Your turn": what agents left for the user, across projects. The hook at the end of a turn collects it
 * (`collectTurn` in src/guard/stop-guard.ts) into ~/.aftercheck/your-turn/, one file per session. It never goes into a repo.
 */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { findYourTurn, isLeftBehind, keywords, readTurnFile, saveTurn, turnRoot, yourTurnDir } from "../guard/stop-guard.js";
import type { Env, HookFormat, SessionTurn } from "../guard/stop-guard.js";
import { readSessions } from "../scan/sessions.js";
import type { Session } from "../scan/sessions.js";
import { addFollowup } from "./actions.js";
import { daysBetween, localDate, MS } from "./dates.js";
import { gitState } from "./git-state.js";
import type { GitState } from "./git-state.js";
import { listProjects } from "./projects.js";
import type { Project } from "./projects.js";
import { FollowupNotFoundError, projectStores } from "./store.js";
import type { LoadedFollowup } from "./types.js";

export interface YourTurnItem {
  /** `turn-` and a hash, for `aftercheck done` and the agents' tools. */
  id: string;
  /** list: from a "Waiting on you" list. question: what the chat ended on. git: work that's only on this machine. */
  kind: "list" | "question" | "git";
  text: string;
  project: string;
  /** The project's folder. */
  root: string;
  /** ISO time: when the agent said it, or how old the oldest of the work is. */
  at: string;
  /** The user went on in a newer chat of the project, so it's probably settled. Shown only when asked for. */
  isEarlier: boolean;
  /** The session it came from. Not for `git`. */
  from?: { agent: HookFormat; session: string; cwd: string };
}

const KEEP_MS = 14 * MS.day;
/** A question isn't left behind while someone may still be typing the answer. */
const QUIET_MS = 30 * 60 * 1000;
const CLOSED_FILE = "closed.json";
const SESSION_FILE = /^(?:claude|codex|gemini|antigravity)-.*\.json$/;
/** What a hook leaves behind when it's stopped halfway. */
const DRAFT = /\.json\.\d+$/;
const CLOSED_KEEP_MS = 60 * MS.day;

/** How people know each agent. */
export const AGENT_NAMES: Readonly<Record<HookFormat, string>> = { claude: "Claude", codex: "Codex", gemini: "Gemini", antigravity: "Antigravity" };

function numbersIn(text: string): Set<string> {
  return new Set(text.match(/\d+/g) ?? []);
}

/** The same thing said twice: nearly the same words, and no different number in it ("PR #12" isn't "PR #14"). */
export function isSameThing(a: string, b: string): boolean {
  if (a.toLowerCase() === b.toLowerCase()) return true;
  const [numbersA, numbersB] = [numbersIn(a), numbersIn(b)];
  if (numbersA.size > 0 && numbersB.size > 0 && ![...numbersA].some((number) => numbersB.has(number))) return false;
  const [wordsA, wordsB] = [keywords(a), keywords(b)];
  const shared = [...wordsA].filter((word) => wordsB.has(word)).length;
  return shared > 0 && shared / (wordsA.size + wordsB.size - shared) >= 0.6;
}

export function turnId(root: string, text: string): string {
  return `turn-${createHash("sha256").update(`${root}\n${text}`).digest("hex").slice(0, 8)}`;
}

/** One entry per thing. A newer list that repeats part of an older one takes its place: agents write the whole list again. */
export function mergeTurns(turns: readonly SessionTurn[], now: Date, since = new Date(now.getTime() - KEEP_MS)): Omit<YourTurnItem, "project">[] {
  const kept: Omit<YourTurnItem, "project">[] = [];
  const isRecent = ({ at }: SessionTurn): boolean => Date.parse(at) > since.getTime();
  for (const turn of turns.filter(isRecent).toSorted((a, b) => b.at.localeCompare(a.at))) {
    const { agent, session, root, cwd, at, items } = turn;
    const isEarlier = isLeftBehind(turn, turns);
    const newer = kept.filter((item) => item.root === root);
    const isRepeat = ({ text }: { text: string }): boolean => newer.some((item) => isSameThing(item.text, text));
    const isOldList = items.some((item) => item.kind === "list" && isRepeat(item));
    for (const { kind, text } of items) {
      if (isRepeat({ text }) || (kind === "list" && isOldList)) continue;
      if (kind === "question" && now.getTime() - Date.parse(at) < QUIET_MS) continue;
      kept.push({ id: turnId(root, text), kind, text, root, at, isEarlier, from: { agent, session, cwd: cwd || root } });
    }
  }
  return kept;
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

/** What to say about work that has been left alone for a day. Nothing about work someone is in the middle of. */
export function describeGit(root: string, state: GitState | undefined, now: Date): Omit<YourTurnItem, "project"> | undefined {
  if (!state?.touched || !state.since || now.getTime() - state.touched.getTime() < MS.day) return undefined;
  const parts = [
    state.unpushed > 0 ? `${plural(state.unpushed, "commit")} not pushed` : undefined,
    state.changed > 0 ? `${plural(state.changed, "changed file")} not committed` : undefined,
  ].filter(Boolean);
  if (parts.length === 0) return undefined;
  const text = `${state.branch}: ${parts.join(", ")}`;
  return { id: turnId(root, text), kind: "git", text, root, at: state.since.toISOString(), isEarlier: false };
}

function daysAgoText(at: string, today: string): string {
  const days = daysBetween(localDate(new Date(at)), today);
  return days <= 0 ? "today" : days === 1 ? "yesterday" : `${days} days ago`;
}

/** Where an item comes from: "Claude, 2 days ago", "Codex asked yesterday", "since 2026-12-21". */
export function sourceText({ kind, from, at }: YourTurnItem, today: string): string {
  if (!from) return `since ${localDate(new Date(at))}`;
  return `${AGENT_NAMES[from.agent]}${kind === "question" ? " asked " : ", "}${daysAgoText(at, today)}`;
}

const closedSchema = z.array(z.object({ root: z.string(), text: z.string(), at: z.string() }));

type ClosedThing = z.output<typeof closedSchema>[number];

async function readClosed(dir: string): Promise<ClosedThing[]> {
  try {
    return closedSchema.parse(JSON.parse(await readFile(path.join(dir, CLOSED_FILE), "utf8")));
  } catch {
    return [];
  }
}

async function writeClosed(dir: string, closed: readonly ClosedThing[]): Promise<void> {
  await writeFile(path.join(dir, CLOSED_FILE), `${JSON.stringify(closed, null, 2)}\n`, { mode: 0o600 });
}

/** Forgets what was closed long ago: by then no chat says it again. */
async function recentlyClosed(dir: string, now: Date): Promise<ClosedThing[]> {
  const closed = await readClosed(dir);
  const recent = closed.filter(({ at }) => now.getTime() - Date.parse(at) < CLOSED_KEEP_MS);
  if (recent.length < closed.length) await writeClosed(dir, recent).catch(() => undefined);
  return recent;
}

/** Reads the sessions' files, and clears out the ones that are too old to show. */
async function removeOldDraft(file: string): Promise<void> {
  const saved = await stat(file).catch(() => undefined);
  if (saved && Date.now() - saved.mtimeMs > MS.hour) await rm(file, { force: true }).catch(() => undefined);
}

async function readTurns(dir: string, now: Date): Promise<SessionTurn[]> {
  const turns: SessionTurn[] = [];
  for (const name of await readdir(dir).catch(() => [])) {
    const file = path.join(dir, name);
    if (DRAFT.test(name)) await removeOldDraft(file);
    if (!SESSION_FILE.test(name)) continue;
    const turn = readTurnFile(file);
    if (turn && now.getTime() - Date.parse(turn.at) >= KEEP_MS) await rm(file, { force: true }).catch(() => undefined);
    else if (turn) turns.push(turn);
  }
  return turns;
}

/** Leaves out what the user already closed, also when an agent said it again in other words. */
export async function withoutClosed<T extends Omit<YourTurnItem, "project">>(items: readonly T[], env: Env): Promise<T[]> {
  const dir = yourTurnDir(env);
  const closed = dir ? await readClosed(dir) : [];
  return items.filter(({ root, kind, text }) => !closed.some((item) => item.root === root && (kind === "git" ? item.text === text : isSameThing(item.text, text))));
}

export interface YourTurnOptions {
  env: Env;
  now: Date;
  /** The projects to look for unpushed work in. Default: every known one. */
  projects?: readonly Project[];
  /** Only this project. */
  root?: string;
}

/** Everything that's waiting for the user, newest first. Empty until the private store is set up. */
export async function loadYourTurn({ env, now, projects, root }: YourTurnOptions): Promise<YourTurnItem[]> {
  const dir = yourTurnDir(env);
  if (!dir) return [];
  const known = projects ?? (await listProjects(env));
  const turns = (await readTurns(dir, now)).filter((turn) => root === undefined || turn.root === root);
  const said = mergeTurns(turns, now);
  // Also a project whose chats left nothing: its work may still not be pushed.
  const roots = root === undefined ? new Set([...known.map((project) => project.store.root), ...turns.map((turn) => turn.root)]) : new Set([root]);
  const left = await Promise.all(
    [...roots].filter((folder) => existsSync(path.join(folder, ".git"))).map(async (folder) => describeGit(folder, await gitState(folder), now)),
  );
  await recentlyClosed(dir, now);
  const nameOf = (folder: string): string => known.find((project) => project.store.root === folder)?.name ?? path.basename(folder);
  return (await withoutClosed([...said, ...left.filter((item) => item !== undefined)], env))
    .map((item) => ({ ...item, project: nameOf(item.root) }))
    .toSorted((a, b) => b.at.localeCompare(a.at));
}

export function isTurnId(ref: string): boolean {
  return /^turn-[0-9a-f]+$/.test(ref);
}

async function findTurnItem(id: string, options: YourTurnOptions): Promise<YourTurnItem> {
  const item = (await loadYourTurn(options)).find((candidate) => candidate.id === id);
  if (!item) throw new FollowupNotFoundError(`Nothing in "Your turn" has the id ${id}. It may already be closed.`);
  return item;
}

/** Takes an item off the list for good, also when an agent mentions it again. */
export async function closeTurnItem(id: string, options: YourTurnOptions): Promise<YourTurnItem> {
  const item = await findTurnItem(id, options);
  const dir = yourTurnDir(options.env);
  if (!dir) return item;
  const recent = await recentlyClosed(dir, options.now);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await writeClosed(dir, [...recent, { root: item.root, text: item.text, at: options.now.toISOString() }]);
  return item;
}

const TITLE_LENGTH = 100;

export function shortTitle(sentence: string): string {
  if (sentence.length <= TITLE_LENGTH) return sentence;
  return `${sentence.slice(0, TITLE_LENGTH).replace(/\s+\S*$/, "")}…`;
}

/** Makes something from a chat a check with a date. Always a private one: a chat's words don't belong in a repo. */
export async function recordPrivately({ root, text, due }: { root: string; text: string; due: string }, { env, now }: YourTurnOptions): Promise<LoadedFollowup> {
  const stores = await projectStores(root, env);
  if (!stores) throw new FollowupNotFoundError("Set up private follow-ups first: aftercheck init --private");
  const title = shortTitle(text);
  return addFollowup(stores.private, { title, due, expect: title === text ? "Done" : text }, localDate(now));
}

export async function postponeTurnItem(id: string, due: string, options: YourTurnOptions): Promise<LoadedFollowup> {
  const item = await findTurnItem(id, options);
  const created = await recordPrivately({ ...item, due }, options);
  await closeTurnItem(id, options);
  return created;
}

/** What past sessions left for the user: the end of each one's last turn. `rootOf` says which project a folder belongs to. */
export function turnsOf(sessions: readonly Session[], rootOf: (cwd: string) => string | undefined): SessionTurn[] {
  return sessions.flatMap(({ agent, id, turns, isScript }) => {
    const last = turns.at(-1);
    const root = last && rootOf(last.cwd);
    if (!last || !root || !id) return [];
    // A chat without an answer says nothing yet, also not that the user was back.
    const startedAt = isScript || !turns.some(({ text }) => text) ? undefined : turns[0]?.at;
    const items = findYourTurn(last.text);
    return items.length === 0 && startedAt === undefined ? [] : [{ agent, session: id, root, cwd: last.cwd, at: last.at, ...(startedAt === undefined ? {} : { startedAt }), items }];
  });
}

/** Fills the list from the last days' sessions, so it isn't empty on the first day. Never replaces what the hook kept. */
export async function collectFromSessions(env: Env, now: Date): Promise<number> {
  const since = new Date(now.getTime() - KEEP_MS);
  const dir = yourTurnDir(env);
  if (!dir || existsSync(dir)) return 0;
  const turns = turnsOf(await readSessions({ env, since }), (cwd) => turnRoot(cwd, env)).filter((turn) => Date.parse(turn.at) >= since.getTime());
  for (const turn of turns) {
    try {
      saveTurn(env, turn);
    } catch {
      // One chat that can't be saved must not stop the setup.
    }
  }
  return mergeTurns(turns, now).filter((item) => !item.isEarlier).length;
}
