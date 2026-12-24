/**
 * Finds checks an agent put off in past Claude Code sessions ("watch the error rate for a few days") that were
 * never recorded. Reads the transcripts Claude Code keeps on this machine; nothing is sent anywhere.
 */
import { createReadStream, existsSync } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";
import { MS } from "../core/dates.js";
import { redact } from "../core/redact.js";
import { blocksOf, dayDeferredTo, findDeferredCheck, isPrompt, isRecord, isStrongDeferral, recordsFollowup, schedulesItself } from "../guard/stop-guard.js";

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
  session: string;
  project: string;
  /** The folder the session ran in. */
  cwd: string;
}

export interface ScanResult {
  sessions: number;
  turns: number;
  /** Turns that recorded a follow-up. */
  recorded: number;
  /** Deferred checks with no follow-up recorded then or later in the session, newest first, each listed once. */
  forgotten: DeferredCheck[];
}

export interface ScanOptions {
  /** Claude Code's `projects` folder. */
  projectsDir: string;
  /** Only sessions started in this folder or below it. Leave out for every project. */
  root?: string;
  since: Date;
}

interface Turn {
  at: string;
  cwd: string;
  text: string;
  recorded: boolean;
  /** The agent scheduled its own return (a wake-up or a cron job). */
  scheduled: boolean;
  shipped: boolean;
}

const PARALLEL = 4;
const SHIPS = /\bgit\s+(?:-C\s+\S+\s+)?(?:commit|push|merge)\b|\bgh\s+pr\s+(?:create|merge)\b|\b(?:deploy|publish)\b/;
const TEMP = /^(?:\/private)?\/(?:tmp|var\/folders)\//;

/** Claude Code names a project's folder after its path, with everything but letters and digits as "-". */
export function projectFolderName(root: string): string {
  return root.replace(/[^A-Za-z0-9]/g, "-");
}

function isInside(folder: string, root: string): boolean {
  const relative = path.relative(root, folder);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

/** Adds one transcript entry to the session's turns. */
function addEntry(turns: Turn[], entry: Record<string, unknown>): void {
  if (entry.isSidechain === true) return;
  if (isPrompt(entry) && entry.isMeta !== true) {
    turns.push({
      at: typeof entry.timestamp === "string" ? entry.timestamp : "",
      cwd: typeof entry.cwd === "string" ? entry.cwd : "",
      text: "",
      recorded: false,
      scheduled: false,
      shipped: false,
    });
    return;
  }
  const turn = turns.at(-1);
  if (!turn || entry.type !== "assistant") return;
  for (const block of blocksOf(entry)) {
    if (block.type === "text" && typeof block.text === "string") turn.text = block.text;
    if (recordsFollowup(block)) turn.recorded = true;
    if (schedulesItself(block)) turn.scheduled = true;
    const command = block.type === "tool_use" && isRecord(block.input) ? block.input.command : undefined;
    if (typeof command === "string" && SHIPS.test(command)) turn.shipped = true;
  }
}

async function readTurns(file: string): Promise<Turn[]> {
  const turns: Turn[] = [];
  for await (const line of createInterface({ input: createReadStream(file), crlfDelay: Infinity })) {
    // Tool output is most of a transcript and never starts a turn. Quotes inside text are escaped, so this can't match prose.
    if (!/"type":\s*"(?:user|assistant)"/.test(line) || /"type":\s*"tool_result"/.test(line)) continue;
    try {
      const entry: unknown = JSON.parse(line);
      if (isRecord(entry)) addEntry(turns, entry);
    } catch {
      // The last line of a running session can be cut off.
    }
  }
  return turns;
}

/** The transcript files worth reading: right project, and touched since the cutoff. */
async function transcripts(options: ScanOptions): Promise<string[]> {
  if (!existsSync(options.projectsDir)) return [];
  const prefix = options.root === undefined ? "" : projectFolderName(options.root);
  const files: string[] = [];
  for (const folder of await readdir(options.projectsDir, { withFileTypes: true })) {
    if (!folder.isDirectory() || !folder.name.startsWith(prefix)) continue;
    const dir = path.join(options.projectsDir, folder.name);
    for (const name of await readdir(dir)) {
      const file = path.join(dir, name);
      if (name.endsWith(".jsonl") && (await stat(file)).mtimeMs >= options.since.getTime()) files.push(file);
    }
  }
  return files;
}

/** Reads the sessions a few at a time, in order. */
async function readSessions(files: readonly string[]): Promise<{ file: string; turns: Turn[] }[]> {
  const sessions: { file: string; turns: Turn[] }[] = [];
  for (let start = 0; start < files.length; start += PARALLEL) {
    const batch = files.slice(start, start + PARALLEL);
    sessions.push(...(await Promise.all(batch.map(async (file) => ({ file, turns: await readTurns(file) })))));
  }
  return sessions;
}

/** Words too common in these sentences to tell two checks apart. */
const COMMON = new Set(
  "about after again around before check checked checking date days from have into keep last later look more next once over recheck same should still that them then there they this today tomorrow until watch week weeks when will with your january february march april june july august september october november december".split(" "),
);

function keywords(sentence: string): Set<string> {
  const words = sentence.toLowerCase().match(/[a-z]{4,}/g) ?? [];
  return new Set(words.map((word) => word.replace(/s$/, "")).filter((word) => !COMMON.has(word)));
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
  const result: ScanResult = { sessions: 0, turns: 0, recorded: 0, forgotten: [] };
  for (const { file, turns } of await readSessions(await transcripts(options))) {
    const cwd = turns[0]?.cwd ?? "";
    // Folder names are ambiguous ("a-b" or "a/b"), so the session's own folder decides.
    if (options.root === undefined ? TEMP.test(cwd) : !isInside(cwd, options.root)) continue;
    const recent = turns.filter((turn) => Date.parse(turn.at) >= options.since.getTime());
    if (recent.length === 0) continue;
    result.sessions += 1;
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
        session: path.basename(file, ".jsonl"),
        project: path.basename(cwd),
        cwd,
      });
    }
  }
  result.forgotten = withoutRepeats(result.forgotten.toSorted((a, b) => b.at.localeCompare(a.at)));
  return result;
}

export function daysAgo(now: Date, days: number): Date {
  return new Date(now.getTime() - days * MS.day);
}
