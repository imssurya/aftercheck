/**
 * The follow-up guard: a hook for the end of an agent's turn (Claude Code, Codex, Gemini CLI, Antigravity).
 *
 * When the agent ends a turn by telling the user to check something later ("watch the
 * error rate for a few days") and no follow-up was recorded in that turn, it stops the
 * turn once and asks the agent to record one with aftercheck.
 *
 * It also keeps what the agent left for the user ("Waiting on you: test it on a phone") in the private store, for the
 * "Your turn" list. That never stops a turn.
 *
 * This file must stay dependency-free (node: built-ins only, no imports from the rest
 * of src/): `npm run build` copies its compiled JS into the Claude Code plugin as
 * claude-plugin/scripts/stop-guard.mjs, which runs at the end of every turn (~50 ms).
 * `aftercheck init` copies the same file next to the other agents' hooks.
 */
import { spawnSync } from "node:child_process";
import type { SpawnSyncOptions } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";

/** The agents whose hooks we answer, as `--format` names them. */
export const HOOK_FORMATS = ["claude", "codex", "gemini", "antigravity"] as const;
export type HookFormat = (typeof HOOK_FORMATS)[number];

/** What the guard reads from the hook's input. The names are Claude Code's; `parseInput` maps the other agents' to them. */
export interface StopHookInput {
  stop_hook_active?: boolean;
  last_assistant_message?: string;
  transcript_path?: string;
  cwd?: string;
  /** The session's id, as the agent's own resume command takes it. */
  session?: string;
  /** Why this turn isn't one to look at: it was cut short, or its answer goes to another agent. */
  skip?: string;
}

export interface GuardPass {
  block: false;
  why: string;
}

export interface GuardBlock {
  block: true;
  sentence: string;
  reason: string;
}

export type GuardDecision = GuardPass | GuardBlock;

const NUMBER = String.raw`(?:\d+|a few|a couple(?: of)?|several|one|two|three|four|five|six|seven|eight|nine|ten|fourteen|thirty)`;
// "may" is left out: it is far more often a verb than a month.
const MONTH = String.raw`(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)`;
const WEEKDAY = String.raw`(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)`;
/** "run" as a thing to do, not "that run" or "has run". */
const RUN = String.raw`(?<!\b(?:that|this|the|a|last|first|has|have|had)\s)run`;
const OFFER = String.raw`(?:I(?:\s+(?:can|could|will)|['’]ll)|me to|should I|shall I|happy to)(?:\s+also)?`;

/**
 * The phrase lists. To teach the guard a new phrasing, add it here and add a row to
 * the table in tests/guard/stop-guard.test.ts.
 */
export const PHRASES = {
  /** Verbs of checking, in the present or future (not "checked"). These are hardly ever nouns. */
  check: [
    "checking",
    "verify",
    "monitor",
    String.raw`(?<!\bthey )look (?:at|again at|into)`,
    String.raw`re-?measure`,
    "compare",
    "confirm",
    "revisit",
    String.raw`see (?:if|whether|how|that)`,
    "make sure",
    String.raw`(?:re-?)?${RUN}\s+[^.;]{1,60}?\s(?:again|once more)`,
  ],
  /** Words that are a verb ("check the rate") or a noun ("the bill check"). As a noun they count only when it's scheduled. */
  checkOrNoun: [
    String.raw`(?:re-?|double-)?check(?!-?(?:up|in|out|list))`,
    "watch",
    "measure",
    "track",
    String.raw`follow[- ]up`,
    "review",
  ],
  /** What makes a noun a check still to do: "the price re-check is due 4 Jan", "the next monthly check". */
  scheduled: ["due", "next", "scheduled", "planned", "owed", "reminder", String.raw`needs?`, String.raw`(?:re-?)?${RUN}`, "around"],
  /** When: a time in the future, or after the change goes out. */
  later: [
    String.raw`(?:in|after|over|within|for)\s+(?:the\s+next\s+|the\s+coming\s+)?${NUMBER}\s+(?:hours?|days?|weeks?|months?)`,
    String.raw`(?:in|after|within)\s+an?\s+(?:hour|day|week|month)`,
    String.raw`${NUMBER}\s+(?:hours?|days?|weeks?)\s+(?:later|from now|after)`,
    String.raw`over the (?:next|coming) (?:few )?(?:hours|days|weeks)`,
    String.raw`(?:next|the coming)\s+(?:week|month|sprint|release|${WEEKDAY})(?!['’]s)`,
    String.raw`this\s+(?:week|weekend|month)(?!'s)`,
    String.raw`(?:tomorrow(?!['’]s)|later today|later this week|end of (?:the )?week|this weekend)`,
    String.raw`on\s+${WEEKDAY}`,
    String.raw`once\s+(?:it['’]?s|it is|this is|they['’]?re|they are|the [\w-]+(?: [\w-]+)? (?:is|are|has|have)(?: been)?)\s+(?:live|deployed|released|rolled out|shipped|merged|in production|out)`,
    String.raw`after\s+(?:the\s+|this\s+|it\s+)?(?:release|deploy(?:ment)?|rollout|launch|ships|goes live|is deployed|is released)`,
    String.raw`after\s+(?:deploying|releasing|shipping|launching|rolling (?:it |this )?out)`,
    String.raw`(?:after|once)\s+(?:you|we)\s+(?:deploy|release|ship|launch|merge|roll (?:it |this )?out)`,
    String.raw`after\s+(?:the|this|your)\s+(?:[\w-]+\s+){1,2}goes live`,
    String.raw`once\s+(?:deployed|released|shipped|merged|live)`,
    String.raw`after\s+(?:the|this|your)\s+(?:[\w-]+\s+){1,2}(?:ships|goes (?:live|out)|lands|rolls out|is (?:deployed|released|live|out|merged))`,
    String.raw`before and after`,
    String.raw`post-?(?:release|launch|deploy(?:ment)?)`,
  ],
  /** Phrases that defer a check on their own. */
  strong: [String.raw`keep an eye on`, String.raw`check back`, String.raw`follow up on`, String.raw`circle back`],
  /** An offer to record a follow-up instead of recording it. "record it" needs a check in the same sentence. */
  offer: [
    String.raw`${OFFER}\s+(?:record|add|create|set up)\s+(?:a|an|that|this)\s+(?:aftercheck\s+)?follow-?up`,
  ],
  offerIt: [String.raw`${OFFER}\s+record\s+(?:one|it|that|this|these|them)`],
  /**
   * The message says a follow-up was recorded. Only real evidence counts: an offer
   * ("I can record this as an aftercheck follow-up") is exactly the case to catch.
   */
  handled: [
    String.raw`\.aftercheck/[\w.-]+\.ya?ml`,
    String.raw`\b(?:recorded|added|created|saved|wrote) (?:a|an|the|this|that|it as an?) (?:aftercheck )?follow-?up`,
  ],
  /** The sentence is about a check that's written down already: "the check for 7 January is already recorded". */
  reported: [String.raw`already (?:recorded|tracked|scheduled|on (?:the|your) (?:reminder )?list)`],
} as const;

function anyOf(parts: readonly string[], flags = "i"): RegExp {
  return new RegExp(String.raw`\b(?:${parts.join("|")})\b`, flags);
}

const CHECK = anyOf(PHRASES.check);
const CHECK_OR_NOUN = anyOf(PHRASES.checkOrNoun);
const EACH_CHECK_OR_NOUN = anyOf(PHRASES.checkOrNoun, "gi");
const SCHEDULED = anyOf(PHRASES.scheduled);
const LATER = anyOf(PHRASES.later);
const STRONG = anyOf(PHRASES.strong);
const OFFERED = anyOf(PHRASES.offer);
const OFFERED_IT = anyOf(PHRASES.offerIt);
const HANDLED = new RegExp(`(?:${PHRASES.handled.join("|")})`, "gi");
const REPORTED = anyOf(PHRASES.reported, "gi");
/** A negation in the two words before a match: "I haven't recorded a follow-up", "not yet created a follow-up". */
const NEGATED = /(?:\b(?:not|never|no)|n['’]t)(?:\s+[\w'’-]+){0,2}\s+$/i;
/** Before a verb: the start of a clause, or a word a verb follows ("to check", "I'll watch"). */
const VERB_BEFORE =
  /(?:^|[,:;|("“—–]|\s-|\b(?:to|and|or|then|please|also|just|again|let['’]?s|I|we|you|(?:I|we|you)['’](?:d|ll)|will|would|should|can|could|must|might|may))[\s*_]*$/i;
/** After a verb: its object ("check the rate"), where a noun would have a verb or nothing. */
const OBJECT_AFTER = /^\s+(?:the|that|if|whether|how|it|them|for)\b/i;

/** Does the text say it, and not that it isn't so? */
function says(text: string, phrases: RegExp): boolean {
  for (const match of text.matchAll(phrases)) {
    if (!NEGATED.test(text.slice(Math.max(0, match.index - 40), match.index))) return true;
  }
  return false;
}

/** Does the message say a follow-up was recorded (and not that it wasn't)? */
export function saysRecorded(text: string): boolean {
  return says(text, HANDLED);
}

/** Words too common in these sentences to tell two checks apart. */
export const COMMON = new Set(
  "about after again around before check checked checking date days from have into keep last later look more next once over recheck same should still that them then there they this today tomorrow until watch week weeks when will with your january february march april june july august september october november december".split(" "),
);

export function keywords(sentence: string): Set<string> {
  const words = sentence.toLowerCase().match(/[a-z]{4,}/g) ?? [];
  return new Set(words.map((word) => word.replace(/s$/, "")).filter((word) => !COMMON.has(word)));
}

const MAX_QUOTE = 220;

/** The message as sentences, without code blocks, quotes or list markers. */
export function sentencesOf(text: string): string[] {
  const prose = text
    .replace(/```[\s\S]*?```/g, " ")
    .split("\n")
    .filter((line) => !line.trimStart().startsWith(">"))
    .join("\n");
  return prose
    .split(/(?<=[.!?])\s+|\n+/)
    .map((sentence) => sentence.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, "").trim())
    .filter((sentence) => sentence.length > 0);
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const DATES = new RegExp(
  String.raw`\b(?:(\d{4})-(\d{2})-(\d{2})|(\d{1,2})(?:st|nd|rd|th)?\s+(${MONTH})(?:\s+(\d{4}))?|(${MONTH})\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?)\b`,
  "gi",
);
const DAY_MS = 86_400_000;

function dayNumber(year: number, month: number, day: number): number {
  return Math.round(Date.UTC(year, month, day) / DAY_MS);
}

function isoDay(day: number): string {
  return new Date(day * DAY_MS).toISOString().slice(0, 10);
}

/** The dates a sentence names, as day numbers. Without a year, the one nearest to `today`. */
function datesIn(sentence: string, today: number): number[] {
  const thisYear = new Date(today * DAY_MS).getUTCFullYear();
  return [...sentence.matchAll(DATES)].map(([, isoYear, isoMonth, isoDate, dayFirst, monthAfter, yearA, monthFirst, dayAfter, yearB]) => {
    if (isoYear) return dayNumber(Number(isoYear), Number(isoMonth) - 1, Number(isoDate));
    const month = MONTHS.indexOf((monthAfter ?? monthFirst ?? "").slice(0, 3).toLowerCase());
    const day = Number(dayFirst ?? dayAfter);
    const year = yearA ?? yearB;
    if (year) return dayNumber(Number(year), month, day);
    const [nearest = 0] = [thisYear - 1, thisYear, thisYear + 1]
      .map((candidate) => dayNumber(candidate, month, day))
      .toSorted((a, b) => Math.abs(a - today) - Math.abs(b - today));
    return nearest;
  });
}

function localDay(now: Date): number {
  return dayNumber(now.getFullYear(), now.getMonth(), now.getDate());
}

const COUNTS: Readonly<Record<string, number>> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, fourteen: 14, thirty: 30 };
const UNIT_DAYS: Readonly<Record<string, number>> = { hour: 1 / 24, day: 1, week: 7, month: 30 };
const SPAN = /\b(\d+|an?|(?:a )?few|(?:a )?couple(?: of)?|several|one|two|three|four|five|six|seven|eight|nine|ten|fourteen|thirty)\s+(hour|day|week|month)s?\b/i;

/** The day a deferred check is for, YYYY-MM-DD, when the sentence says: a date still to come, "tomorrow", "in 5 days", "next week". */
export function dayDeferredTo(sentence: string, now: Date): string | undefined {
  const today = localDay(now);
  const coming = datesIn(sentence, today).filter((day) => day > today);
  if (coming.length > 0) return isoDay(Math.min(...coming));
  if (/\btomorrow\b(?!['’]s)/i.test(sentence)) return isoDay(today + 1);
  const span = SPAN.exec(sentence);
  if (span?.[1] && span[2] && LATER.test(sentence)) {
    const count = Number(span[1]) || COUNTS[span[1].toLowerCase()] || 3;
    const days = Math.round(count * (UNIT_DAYS[span[2].toLowerCase()] ?? 1));
    if (days >= 1) return isoDay(today + days);
  }
  if (/\bnext week\b(?!['’]s)/i.test(sentence)) return isoDay(today + 7);
  if (/\bnext month\b/i.test(sentence)) return isoDay(today + 30);
  return undefined;
}

/** Every day still to come that the sentence names or counts to. */
export function daysNamed(sentence: string, now: Date): string[] {
  const today = localDay(now);
  const named = datesIn(sentence, today).filter((day) => day > today).map(isoDay);
  return [...new Set([...named, dayDeferredTo(sentence, now)])].filter((day) => day !== undefined);
}

/** Leaves out what isn't said to the user: inline code, links' targets and file paths. */
function plain(sentence: string): string {
  return sentence
    .replace(/`[^`]*`/g, "X")
    .replace(/\]\([^)]*\)/g, "]")
    .replace(/(?:~|\.{1,2})?(?:\/[\w.@-]+){2,}/g, "X");
}

function defersCheck(raw: string, now: Date): boolean {
  const sentence = plain(raw);
  if (says(sentence, REPORTED)) return false;
  // Someone else's words: 'agents often say "keep an eye on it"'.
  const unquoted = sentence.replace(/["“][^"”]*(?:["”]|$)/g, "X");
  if (STRONG.test(unquoted) || OFFERED.test(unquoted)) return true;
  const isCheck = CHECK.test(sentence);
  if (OFFERED_IT.test(unquoted) && (isCheck || CHECK_OR_NOUN.test(sentence))) return true;
  const today = localDay(now);
  const isDated = datesIn(sentence, today).some((day) => day > today);
  if (!isDated && !LATER.test(sentence)) return false;
  if (isCheck) return true;
  const words = [...sentence.matchAll(EACH_CHECK_OR_NOUN)];
  const isVerb = words.some((word) => VERB_BEFORE.test(sentence.slice(0, word.index)) || (!/up$/i.test(word[0]) && OBJECT_AFTER.test(sentence.slice(word.index + word[0].length))));
  return isVerb || (words.length > 0 && SCHEDULED.test(sentence));
}

/** The first sentence that defers a check to later, if the message doesn't already record it. `now` is when it was said. */
export function findDeferredCheck(text: string, now: Date): string | undefined {
  if (saysRecorded(text)) return undefined;
  const found = sentencesOf(text).find((sentence) => defersCheck(sentence, now));
  if (!found) return undefined;
  const hit = redact(found); // Before the cut, which could leave half a key that nothing recognises.
  return hit.length > MAX_QUOTE ? `${hit.slice(0, MAX_QUOTE - 1)}…` : hit;
}

/** Does the sentence defer a check by its phrase alone ("keep an eye on"), without needing a date? */
export function isStrongDeferral(sentence: string): boolean {
  return STRONG.test(sentence) || OFFERED.test(sentence) || OFFERED_IT.test(sentence);
}

/** One parsed JSON object (a transcript line, a content block, the hook input). */
export type Json = Record<string, unknown>;

export function isRecord(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function contentOf(entry: Json): unknown {
  return isRecord(entry.message) ? entry.message.content : undefined;
}

export function blocksOf(entry: Json): Json[] {
  const content = contentOf(entry);
  return Array.isArray(content) ? content.filter(isRecord) : [];
}

/** A user entry that starts a turn: a prompt, not a tool result. */
export function isPrompt(entry: Json): boolean {
  if (entry.type !== "user" || entry.isSidechain === true) return false;
  if (entry.isCompactSummary === true) return false; // Claude Code's own summary of the chat so far.
  if (typeof contentOf(entry) === "string") return true;
  const blocks = blocksOf(entry);
  return blocks.length > 0 && blocks.every((block) => block.type === "text");
}

/** Does this tool call record an aftercheck follow-up? */
export function recordsFollowup(block: Json): boolean {
  if (block.type !== "tool_use") return false;
  const name = typeof block.name === "string" ? block.name : "";
  const input = isRecord(block.input) ? block.input : {};
  if (name.endsWith("add_followup") && name.includes("aftercheck")) return true;
  const command = typeof input.command === "string" ? input.command : "";
  if (/\baftercheck(?:@\S+)?\s+add\b/.test(command) || /cli\.js\s+add\b/.test(command)) return true;
  const file = typeof input.file_path === "string" ? input.file_path : "";
  return /[\\/]\.aftercheck[\\/][^\\/]+\.ya?ml$/.test(file);
}

const SCHEDULERS = new Set(["ScheduleWakeup", "CronCreate", "Monitor"]);

/** Does this tool call make the agent come back by itself (a wake-up, a cron job, a monitor)? */
export function schedulesItself(block: Json): boolean {
  return block.type === "tool_use" && typeof block.name === "string" && SCHEDULERS.has(block.name);
}

export interface TurnSummary {
  /** When the current turn's prompt was sent. */
  startedAt?: Date;
  recorded: boolean;
  /** The agent scheduled its own return, so what it said it would check has a way back. */
  scheduled: boolean;
  /** Claude's last text in the turn (for Claude Code versions without last_assistant_message). */
  lastText?: string;
}

/** What one line of a Codex, Gemini CLI or Antigravity session file says. Most lines say nothing we need. */
export interface TurnEvent {
  /** A prompt, which starts a turn: when it was sent. */
  prompt?: string;
  /** The folder the agent works in. */
  cwd?: string;
  /** Something the agent told the user. */
  text?: string;
  /** Tool calls, as JSON. */
  calls?: string;
}

function stringOf(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** Message content is a string or a list of parts, some of them text. */
function textOf(content: unknown): string {
  return Array.isArray(content) ? content.map((part) => (isRecord(part) ? stringOf(part.text) : "")).join("") : stringOf(content);
}

function codexEvent({ type: kind, timestamp, payload }: Json): TurnEvent {
  if (!isRecord(payload)) return {};
  const type = stringOf(payload.type);
  if (kind === "session_meta" || kind === "turn_context") return { cwd: stringOf(payload.cwd) };
  if (kind === "event_msg") return type === "task_started" || type === "turn_started" ? { prompt: stringOf(timestamp) } : {};
  if (kind !== "response_item") return {};
  if (type === "message") return payload.role === "assistant" ? { text: textOf(payload.content) } : {};
  return type.endsWith("_call") ? { calls: JSON.stringify(payload) } : {};
}

function geminiEvent({ type, timestamp, content, toolCalls }: Json): TurnEvent {
  if (type === "user") return { prompt: stringOf(timestamp) };
  if (type !== "gemini") return {};
  const calls = Array.isArray(toolCalls) ? toolCalls.filter(isRecord).map(({ name, args }) => ({ name, args })) : [];
  return { text: textOf(content), calls: JSON.stringify(calls) };
}

function antigravityEvent({ type, created_at: at, content, tool_calls: calls }: Json): TurnEvent {
  if (type === "USER_INPUT") return { prompt: stringOf(at) };
  return type === "PLANNER_RESPONSE" ? { text: textOf(content), calls: JSON.stringify(calls ?? []) } : {};
}

export const TURN_EVENTS = { codex: codexEvent, gemini: geminiEvent, antigravity: antigravityEvent } as const;

/** Do these tool calls record a follow-up? Each agent names its tools differently, so this looks for the words. */
export function callsRecordFollowup(calls: string): boolean {
  if (calls.includes("aftercheck") && calls.includes("add_followup")) return true;
  return /\baftercheck(?:@[^\s"\\]+)?\s+add\b|cli\.js\s+add\b/.test(calls);
}

function dateOf(text: string): Date | undefined {
  const date = new Date(text);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

function lastTurn(entries: readonly Json[], eventOf: (entry: Json) => TurnEvent): TurnSummary {
  let turn: TurnSummary = { recorded: false, scheduled: false };
  for (const entry of entries) {
    const { prompt, text, calls } = eventOf(entry);
    if (prompt !== undefined) turn = { startedAt: dateOf(prompt), recorded: false, scheduled: false };
    if (text) turn.lastText = text;
    if (calls && callsRecordFollowup(calls)) turn.recorded = true;
  }
  return turn;
}

/** Reads the current turn (after the last prompt) from an agent's session file (JSONL). */
export function readTurn(transcript: string, format: HookFormat = "claude"): TurnSummary {
  const entries: Json[] = [];
  for (const line of transcript.split("\n")) {
    if (!line.trim()) continue;
    try {
      const parsed: unknown = JSON.parse(line);
      if (isRecord(parsed)) entries.push(parsed);
    } catch {
      // A partly written last line is normal while the agent is still writing.
    }
  }
  if (format !== "claude") return lastTurn(entries, TURN_EVENTS[format]);
  let start = -1;
  entries.forEach((entry, index) => {
    if (isPrompt(entry) && entry.isMeta !== true) start = index; // Claude Code adds a loaded skill's text as a user's.
  });
  const turn = entries.slice(start + 1).filter((entry) => entry.type === "assistant" && entry.isSidechain !== true);
  const prompt = entries[start];
  const startedAt = prompt && typeof prompt.timestamp === "string" ? new Date(prompt.timestamp) : undefined;
  let lastText: string | undefined;
  for (const entry of turn) {
    for (const block of blocksOf(entry)) {
      if (block.type === "text" && typeof block.text === "string") lastText = block.text;
    }
  }
  return {
    startedAt: startedAt && !Number.isNaN(startedAt.getTime()) ? startedAt : undefined,
    recorded: turn.some((entry) => blocksOf(entry).some(recordsFollowup)),
    scheduled: turn.some((entry) => blocksOf(entry).some(schedulesItself)),
    lastText,
  };
}

/** The environment variables that say where things are. */
export type Env = Readonly<Record<string, string | undefined>>;

/** The home folder, which Windows calls USERPROFILE. Never the account's own when neither is set, so a test can't read real chats. */
export function homeOf(env: Env): string | undefined {
  // On Windows agents use USERPROFILE. HOME can be set there too, by Git or at work, to another folder.
  return process.platform === "win32" ? (env.USERPROFILE ?? env.HOME) : (env.HOME ?? env.USERPROFILE);
}

/** The private store, for follow-ups that don't belong in a repo: AFTERCHECK_HOME, else ~/.aftercheck. */
export function privateHome(env: Env): string | undefined {
  if (env.AFTERCHECK_HOME) return fullPath(env.AFTERCHECK_HOME);
  const home = homeOf(env);
  return home ? path.join(fullPath(home), ".aftercheck") : undefined;
}

/** The private store's projects folder, once `aftercheck init --private` has made it. */
export function privateProjects(env: Env): string | undefined {
  const home = privateHome(env);
  const projects = home ? path.join(home, "projects") : undefined;
  return projects && existsSync(projects) ? projects : undefined;
}

/** A full path, always spelled the same way: on Windows "c:\\shop" and "C:\\Shop" are one folder. */
export function fullPath(file: string): string {
  const full = path.resolve(file);
  if (process.platform !== "win32") return full;
  try {
    // The disk's own spelling, unless that's another path: a link or a mapped drive.
    const real = realpathSync.native(full);
    if (real.toLowerCase() === full.toLowerCase()) return real;
  } catch {
    // It isn't there (any more).
  }
  return full.replace(/^[a-z]:/, (drive) => drive.toUpperCase());
}

function realPath(file: string): string {
  try {
    return fullPath(realpathSync(file));
  } catch {
    return fullPath(file);
  }
}

/** The private folder for a project: its name, plus a hash of its path to tell two "web" folders apart. */
export function privateDir(projects: string, root: string): string {
  const real = realPath(root);
  const name = path.basename(real).replace(/[^\w.-]+/g, "-") || "root";
  return path.join(projects, `${name}-${createHash("sha256").update(real).digest("hex").slice(0, 6)}`);
}

export interface ProjectPlace {
  /** The git root above the folder, or the folder itself outside git. */
  root: string;
  isGit: boolean;
  /** For a git worktree: the main checkout it belongs to. */
  mainCheckout?: string;
}

/** In a worktree, `.git` is a file: "gitdir: /repo/.git/worktrees/name". */
function mainCheckoutOf(gitFile: string): string | undefined {
  try {
    const target = /^gitdir:\s*(.+?)\s*$/m.exec(readFileSync(gitFile, "utf8"))?.[1];
    const checkout = target && /^(.*)[\\/]\.git[\\/]worktrees[\\/][^\\/]+$/.exec(path.resolve(path.dirname(gitFile), target))?.[1];
    return checkout && existsSync(checkout) ? fullPath(checkout) : undefined;
  } catch {
    return undefined; // .git is a folder: a normal checkout.
  }
}

export function placeOf(start: string): ProjectPlace {
  const folder = fullPath(start);
  let current = folder;
  for (;;) {
    const git = path.join(current, ".git");
    if (existsSync(git)) return { root: current, isGit: true, mainCheckout: mainCheckoutOf(git) };
    const parent = path.dirname(current);
    if (parent === current) return { root: folder, isGit: false };
    current = parent;
  }
}

/** Finds a repo's own `.aftercheck/`, walking up from `start` to the git root. Never the private store itself. */
export function findFollowupDir(start: string, env: Env = {}): string | undefined {
  const home = privateHome(env);
  let current = fullPath(start);
  for (;;) {
    const candidate = path.join(current, ".aftercheck");
    if (candidate !== home && existsSync(candidate)) return candidate;
    const parent = path.dirname(current);
    if (existsSync(path.join(current, ".git")) || parent === current) return undefined;
    current = parent;
  }
}

/** The project a folder belongs to. Outside git that's the nearest folder above it with private follow-ups. */
function projectRoot(projects: string, place: ProjectPlace): string {
  const own = place.mainCheckout ?? place.root;
  if (place.isGit) return own;
  for (let current = place.root; ; current = path.dirname(current)) {
    if (existsSync(privateDir(projects, current))) return current;
    if (path.dirname(current) === current) return own;
  }
}

export interface FollowupPlace {
  dir: string;
  isPrivate: boolean;
}

/**
 * Where a folder's follow-ups live: the repo's own `.aftercheck/`, else its main checkout's (for a worktree),
 * else the private store, if that's set up.
 */
export function followupPlace(start: string, env: Env): FollowupPlace | undefined {
  const own = findFollowupDir(start, env);
  if (own) return { dir: own, isPrivate: false };
  const place = placeOf(start);
  const shared = place.mainCheckout ? path.join(place.mainCheckout, ".aftercheck") : undefined;
  if (shared && existsSync(shared)) return { dir: shared, isPrivate: false };
  const projects = privateProjects(env);
  return projects ? { dir: privateDir(projects, projectRoot(projects, place)), isPrivate: true } : undefined;
}

interface Peek {
  due?: string;
  isOpen: boolean;
  /** What the follow-up is about: its title and what it expects. */
  text: string;
  /** Is there something to learn from it: a finished check or round, with a result or a note? */
  hasResult: boolean;
}

/** What a follow-up file says at a glance, without parsing the YAML. */
function peek(file: string): Peek {
  const text = readFileSync(file, "utf8");
  return {
    due: /^due:\s*["']?(\d{4}-\d{2}-\d{2})/m.exec(text)?.[1],
    isOpen: !/^status:\s*["']?done/m.test(text),
    text: [...text.matchAll(/^(?:title|expect):.*$/gm)].map(([line]) => line.replace(/^\w+:/, "")).join(" "),
    hasResult: /^history:/m.test(text) || (/^status:\s*["']?done/m.test(text) && !/^result:\s*["']?dropped/m.test(text) && /^(?:result|note):/m.test(text)),
  };
}

/** Every follow-up file on this machine that aftercheck knows of. */
function followupFiles(env: Env): string[] {
  const projects = privateProjects(env);
  if (!projects) return [];
  const dirs = [...readdirSync(projects).map((name) => path.join(projects, name)), ...knownRepos(env).map((root) => path.join(root, ".aftercheck"))];
  return dirs.flatMap(filesIn);
}

function filesIn(dir: string): string[] {
  try {
    return readdirSync(dir)
      .filter((name) => /\.ya?ml$/.test(name))
      .map((name) => path.join(dir, name));
  } catch {
    return [];
  }
}

export interface KnownFollowup extends Peek {
  /** The folder its file is in, one for each project. */
  dir: string;
}

/** What's recorded, open or closed: in this folder, and everywhere else on this machine that aftercheck knows of. */
export function knownFollowups(dir: string | undefined, env: Env): KnownFollowup[] {
  return [...new Set([...(dir ? filesIn(dir) : []), ...followupFiles(env)])].flatMap((file) => {
    try {
      return [{ dir: path.dirname(file), ...peek(file) }];
    } catch {
      return [];
    }
  });
}

/** A quick look, without parsing, at whether any private follow-up may be due. Keeps session start fast when nothing is. */
export function mayBeDue(env: Env, now: Date): boolean {
  const today = isoDay(localDay(now));
  const isDue = (file: string): boolean => {
    const { due, isOpen } = peek(file);
    return isOpen && due !== undefined && due <= today;
  };
  return followupFiles(env).some(isDue);
}

/**
 * Did the user go on in a newer chat of the project, after this one's last turn? Then that's where they answered, or
 * chose not to, and nobody should have to tick it off as well. A chat that was already open doesn't count.
 */
export function isLeftBehind({ root, session, at }: SessionTurn, turns: readonly SessionTurn[]): boolean {
  return turns.some((other) => other.root === root && other.session !== session && other.startedAt !== undefined && Date.parse(other.startedAt) > Date.parse(at));
}

/** Did the last chat in this project leave something for the user? */
function hasOpenTurn(cwd: string, env: Env): boolean {
  const dir = yourTurnDir(env);
  const root = dir && existsSync(dir) ? turnRoot(cwd, env) : undefined;
  if (!dir || !root) return false;
  const turns = readdirSync(dir)
    .map((name) => readTurnFile(path.join(dir, name)))
    .filter((turn) => turn !== undefined)
    .filter((turn) => turn.root === root);
  return turns.some((turn) => turn.items.length > 0 && !isLeftBehind(turn, turns));
}

/**
 * Whether a session in this folder may need a reminder: its own follow-ups, a private one that may be due, something left
 * for the user, or results the agent should know of.
 */
export function shouldRemind(cwd: string, env: Env, now: Date): boolean {
  const place = followupPlace(cwd, env);
  if (!place) return false;
  return !place.isPrivate || mayBeDue(env, now) || hasOpenTurn(cwd, env) || filesIn(place.dir).some((file) => peek(file).hasResult);
}

/** Repos with their own `.aftercheck/` that aftercheck has seen on this machine, kept in the private store. */
export function knownRepos(env: Env): string[] {
  const home = privateHome(env);
  if (!home) return [];
  try {
    const parsed: unknown = JSON.parse(readFileSync(path.join(home, "repos.json"), "utf8"));
    return Array.isArray(parsed) ? parsed.filter((root): root is string => typeof root === "string") : [];
  } catch {
    return [];
  }
}

function changedSince(dir: string, since: Date): boolean {
  return filesIn(dir).some((file) => (statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0) >= since.getTime());
}

/** Words that only say which day or which check: "28 December: your first check is due". */
const NAMES_NO_CHECK = new RegExp(String.raw`^(?:${MONTH}|${WEEKDAY}|first|real|your|comes?)$`, "i");

/** Reports a check that exists, where "check the prices on Monday" asks for one. */
const SAYS_DUE = /\b(?:checks?|follow-?ups?|reminders?)\s+(?:is|are|comes?|falls?)\s+due\b/i;

/** Names like "S23" or "v2", which `keywords` leaves out. */
function modelNames(text: string): string[] {
  return text.toLowerCase().match(/\b[a-z]+\d+\b/g) ?? [];
}

/**
 * Is the sentence about a check that's already recorded: open, for the day it names, and about the same thing? In another
 * project it takes more to be sure. A sentence that only says something is due ("28 December: your first check is due")
 * reports a check, and asks for none.
 */
function isRecordedFor(sentence: string, dir: string, env: Env, now: Date): boolean {
  const day = dayDeferredTo(sentence, now);
  if (day === undefined) return false;
  const isReport = SAYS_DUE.test(sentence);
  const words = [...keywords(sentence), ...(isReport ? modelNames(sentence) : [])].filter((word) => !NAMES_NO_CHECK.test(word));
  const onlyReports = words.length === 0 && /\bdue\b/i.test(sentence);
  return [...new Set([...filesIn(dir), ...followupFiles(env)])].some((file) => {
    try {
      const { due, isOpen, text } = peek(file);
      if (!isOpen || due !== day) return false;
      const known = new Set([...keywords(text), ...modelNames(text)]);
      // "The sound check for Web Shop is due" may name the project, not the title.
      if (isReport) for (const word of keywords(path.basename(path.dirname(file)))) known.add(word);
      return onlyReports || words.filter((word) => known.has(word)).length >= (isReport || path.dirname(file) === dir ? 1 : 2);
    } catch {
      return false;
    }
  });
}

const FALLBACK_WINDOW_MS = 15 * 60 * 1000;

interface HookOptions {
  cwd: string;
  now: Date;
  format?: HookFormat;
}

/** The folder the session is in. */
function folderOf(input: StopHookInput, env: Env, { cwd, format = "claude" }: HookOptions): string {
  // Another agent started from inside Claude Code inherits its variables, but not its project.
  const project = format === "claude" ? env.CLAUDE_PROJECT_DIR : undefined;
  return project ?? input.cwd ?? cwd;
}

export function stopGuard(
  input: StopHookInput,
  env: Env,
  options: HookOptions,
): GuardDecision {
  const format = options.format ?? "claude";
  if (input.skip) return { block: false, why: input.skip };
  if (input.stop_hook_active === true) return { block: false, why: "Claude is already continuing after a stop hook" };
  if ((env.AFTERCHECK_GUARD ?? "").toLowerCase() === "off") return { block: false, why: "AFTERCHECK_GUARD=off" };
  const place = followupPlace(folderOf(input, env, { ...options, format }), env);
  if (!place) return { block: false, why: "this project has no .aftercheck/ folder" };
  // A private list is for the person's own chats. A script would print our answer instead of the one it asked for.
  if (place.isPrivate && RUN_WITHOUT_CHAT.test(headOf(input.transcript_path))) return { block: false, why: "a script runs this chat" };
  const { dir } = place;

  let turn: TurnSummary = { recorded: false, scheduled: false };
  if (input.transcript_path) {
    try {
      turn = readTurn(readFileSync(input.transcript_path, "utf8"), format);
    } catch {
      // No transcript: rely on the message and the folder.
    }
  }
  const text = input.last_assistant_message ?? turn.lastText ?? "";
  const sentence = findDeferredCheck(text, options.now);
  if (!sentence) return { block: false, why: "no deferred check in the last message" };
  if (turn.recorded) return { block: false, why: "a follow-up was recorded in this turn" };
  if (turn.scheduled) return { block: false, why: "the agent scheduled its own return in this turn" };
  const since = turn.startedAt ?? new Date(options.now.getTime() - FALLBACK_WINDOW_MS);
  if (changedSince(dir, since)) return { block: false, why: "a follow-up file changed in this turn" };
  if (isRecordedFor(sentence, dir, env, options.now)) return { block: false, why: "an open follow-up is already due that day" };

  return {
    block: true,
    sentence,
    reason: [
      `You told the user to check something later: "${sentence}"`,
      "Record it as an aftercheck follow-up now, so it comes back when it's due: call the add_followup tool (or run `npx aftercheck add --help`) with a title, a due date, what you expect (with a number if there is one), the change (PR, commit, when it shipped), and a check: `source: agent` for a number you can measure with your tools, or a checklist for what only a person can judge. Then tell the user in one line what you recorded.",
      "If it really doesn't need a follow-up, say so in one line and finish.",
    ].join("\n"),
  };
}

/** Something an agent left for the user: an item of its "Waiting on you" list, or the question it ended on. */
export interface TurnItem {
  kind: "list" | "question";
  text: string;
}

/** What one session left for the user at the end of its last turn, as kept in ~/.aftercheck/your-turn/. */
export interface SessionTurn {
  agent: HookFormat;
  session: string;
  /** The project's folder. */
  root: string;
  /** The folder the session ran in, for the command that reopens it: a worktree, or a folder inside the project. */
  cwd: string;
  /** When the turn ended. */
  at: string;
  /** When someone started the chat. Not for one a script ran: that doesn't show the user was back in the project. */
  startedAt?: string;
  items: TurnItem[];
}

/** What only the user can give: "waiting for your OK", not "waiting for your build to finish". */
const ANSWER = String.raw`(?:answers?|approval|attention|call|choice|confirmation|decisions?|feedback|go-ahead|hands?|help|input|OK|okay|reply|review|sign-?off|signature|test|word|words|yes)`;
/** Words before it: "Two things are still …", "What's still …", "Open questions …". */
const WAITING_LEAD = String.raw`(?:(?:still|now|also|and|currently|all|only|open|that|which|what(?:['’]?s| is| are)?|it(?:['’]s| is)?|(?:the |these |those )?(?:[\w-]+ )?(?:things?|items?|steps?|points?|questions?|decisions?)|is|are|left|remaining|ready)\s+)*`;
/** A line that introduces what the user has to do. */
const WAITING_HEADING = new RegExp(
  String.raw`^${WAITING_LEAD}(?:waiting (?:on|for) (?:you\b|your ${ANSWER}\b)|left (?:for|to) you\b|on your side\b|needs? (?:you\b|your ${ANSWER}\b)|your (?:turn|part|call|to-?dos?)\b|for you\b|only you can\b|you(?:['’]ll)? (?:still )?(?:need|have) to (?!know|remember|understand|be aware)\w*)[^.!?]{0,70}$`,
  "i",
);
const NOTHING = /\b(?:nothing|none|no|not|never|don['’]t|isn['’]t|aren['’]t|won['’]t)\b/i;
/** "Waiting on you: nothing. Keep the laptop plugged in." */
const SAYS_NOTHING = /^(?:nothing|none)\b/i;
/** A question that only keeps the chat going. */
const SMALL_TALK = /^(?:anything else|what(?:['’]s| is) next|what (?:would|do) you (?:like|want)(?: me)? to (?:do|work on)(?: next)?\??$|how can I help|what can I|does (?:that|this) (?:help|make sense)|ready)/i;
const LIST_LINE = /^(\s*)(?:[-*+•]|\d+[.)])\s+(.*)$/;
const DONE_ITEM = /^(?:\[x\]|~~|✅|☑)/i;
const MAX_ITEMS = 12;
const MAX_ITEM = 240;
const GIST = 150;

/** Markdown as someone reads it. The cells of a table's row become a list. */
export function readable(text: string): string {
  // Colours, links and other codes for a terminal are taken out: these texts get printed in one.
  return stripVTControlCharacters(text)
    .replace(/^\s*\|(.*?)\|?\s*$/, (_row, cells: string) => cells.split("|").map((cell) => cell.trim()).filter(Boolean).join(", "))
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\*\*|__|`/g, "")
    .replace(/(^|[\s(])[*_](\S(?:[^*_]*\S)?)[*_](?=$|[\s).,:;!?])/g, "$1$2")
    .replace(/^#+\s*/, "")
    .replace(/\s+/g, " ")
    .replace(/[\p{Cc}\p{Bidi_Control}]/gu, "")
    .trim();
}

/** The part of a list item that says what to do: its first sentence, with the next ones while it stays short, up to what it asks. */
function gist(item: string): string {
  let text = "";
  for (const sentence of sentencesOf(redact(readable(item)))) {
    const longer = text ? `${text} ${sentence}` : sentence;
    if (text && longer.length > (sentence.endsWith("?") ? MAX_ITEM : GIST)) break;
    text = longer;
    if (sentence.endsWith("?")) break;
  }
  return text.length > MAX_ITEM ? `${text.slice(0, MAX_ITEM).replace(/\s+\S*$/, "")}…` : text.replace(/:$/, "");
}

/** The top-level items of the list that starts right after `index`, or a table's first column. */
function itemsAfter(lines: readonly string[], index: number): string[] {
  const items: string[] = [];
  let indent: number | undefined;
  let cells: string[] | undefined;
  for (const line of lines.slice(index + 1)) {
    if (line.trim() === "") continue;
    const [, space = "", text = ""] = LIST_LINE.exec(line) ?? [];
    if (text && !cells) {
      indent ??= space.length;
      if (space.length <= indent) items.push(text);
    } else if (line.trimStart().startsWith("|") && indent === undefined) {
      const row = line.split("|").slice(1).map((cell) => cell.trim());
      // The rows after |---|; a first column that only counts is skipped.
      if (/^:?-+:?$/.test(row[0] ?? "")) cells = [];
      else if (cells) items.push((/^\d*\.?$/.test(row[0] ?? "") ? row[1] : row[0]) ?? "");
    } else if (indent === undefined || !/^\s/.test(line)) break;
  }
  return items.map((item) => item.replace(/^\[ \]\s*/, "")).filter((item) => item !== "" && !DONE_ITEM.test(item));
}

/** The question a message ends on, if it needs an answer. */
function lastQuestion(prose: string): string | undefined {
  const last = prose.trimEnd().split("\n").at(-1) ?? "";
  // The last item of a list is one of its options or points.
  if (LIST_LINE.test(last) || last.startsWith("|") || last.startsWith(">")) return undefined;
  const question = sentencesOf(readable(last)).at(-1) ?? "";
  return question.endsWith("?") && !SMALL_TALK.test(question) && question.length <= MAX_ITEM ? question : undefined;
}

/** What a message leaves for the user: the items under a "Waiting on you" heading, and the question it ends on. */
export function findYourTurn(message: string): TurnItem[] {
  const prose = message.replace(/```[\s\S]*?(?:```|$)/g, "");
  const lines = prose.split("\n");
  const found: TurnItem[] = [];
  lines.forEach((line, index) => {
    if (LIST_LINE.test(line) || /^\s*[>|]/.test(line)) return;
    const [heading = "", ...rest] = readable(line).split(/:(?=\s|$)/);
    if (!WAITING_HEADING.test(heading.trim()) || NOTHING.test(heading)) return;
    const said = rest.join(":").trim();
    const items = said ? [said] : itemsAfter(lines, index);
    found.push(...items.map((text): TurnItem => ({ kind: "list", text: gist(text) })));
  });
  const question = lastQuestion(prose);
  if (question && !found.some(({ text }) => text.includes(question))) found.push({ kind: "question", text: question });
  return found.filter(({ text }) => text !== "" && !SAYS_NOTHING.test(text) && !(NOTHING.test(text) && text.length < 30)).slice(0, MAX_ITEMS);
}

const REPLACEMENT = "[redacted]";

/** Token shapes worth hiding even when we don't know the exact value. */
const TOKEN_PATTERNS: readonly RegExp[] = [
  /\bph[xc]_[A-Za-z0-9_-]{8,}/g, // PostHog keys
  /\bsntry[su]_[A-Za-z0-9_=+/-]{8,}/g, // Sentry auth tokens
  /\bgh[pousr]_[A-Za-z0-9]{16,}/g, // GitHub tokens
  /\bgithub_pat_[A-Za-z0-9_]{16,}/g,
  /\b(?:sk|pk|rk)[-_][A-Za-z0-9_-]{16,}/g, // OpenAI, Anthropic, Stripe
  /\bnpm_[A-Za-z0-9]{20,}/g, // "npm-publish-workflow" is a file.
  /\b(?:sbp|sb_secret|sb_publishable|glpat|xox[abeprs]|xapp|whsec|dop_v1)[-_][A-Za-z0-9_-]{10,}/g, // Supabase, GitLab, Slack, Stripe, DigitalOcean
  /\bhf_[A-Za-z0-9]{16,}/g, // Hugging Face. "hf_hub_download" is a function.
  /\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}/g, // SendGrid
  /\bhttps:\/\/hooks\.slack\.com\/[\w/-]+/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, // AWS
  /\bAIza[A-Za-z0-9_-]{30,}/g, // Google
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]*)?/g, // JSON web tokens
];

/** `NAME=value` for names that end like this. Settings such as "require_password=true" aren't secrets. */
function secretNamed(names: string, character: string): RegExp {
  const notASetting = String.raw`(?!=|\[redacted\]|(?:true|false|null|none|undefined|required|optional)\b)`;
  return new RegExp(String.raw`((?:${names})\s*=\s*)${notASetting}(?:"[^"]+"|'[^']+'|${character}{4,})`, "gi");
}

/** Secrets that come after something worth keeping, which is the first group. */
const NAMED_SECRETS: readonly RegExp[] = [
  /\b((?:Bearer|Token)\s+)(?=[A-Za-z0-9._~+/=-]*\d|[A-Za-z0-9._~+/=-]{24})[A-Za-z0-9._~+/=-]{8,}/gi, // Not "token verification".
  /(\b[a-z][a-z0-9+.-]{0,30}:\/\/[^\s/:@]*:)[^\s/]+(?=@)/gi, // postgres://user:password@host
  /([?&][\w-]{0,60}(?:password|passwd|pwd)=)[^\s"'`&]{4,}/gi, // In a web address, "&" starts the next value.
  secretNamed("password|passwd|pwd", String.raw`[^\s"'\x60]`), // Elsewhere it can be part of a password.
  secretNamed("api_?key|access_?key|private_?key|secret|token", String.raw`[^\s"'\x60&,;)]`),
  /(key=["']?)(?=[^\s"'`&,;)]{0,200}\d)[^\s"'`&,;)]{8,}/gi, // Any other key, when there's a number in it.
];

/** Hides API keys: the ones given, and anything that looks like one. */
export function redact(text: string, secrets: readonly string[] = []): string {
  let result = text;
  for (const secret of secrets) {
    if (secret.length >= 4) result = result.split(secret).join(REPLACEMENT);
  }
  for (const pattern of TOKEN_PATTERNS) {
    result = result.replace(pattern, REPLACEMENT);
  }
  for (const pattern of NAMED_SECRETS) result = result.replace(pattern, `$1${REPLACEMENT}`);
  return result;
}

/** Folders that tests and one-off runs use. */
const TEMPORARY = /^(?:\/private)?\/(?:tmp|var\/folders)\/|^[a-z]:[\\/](?:.*[\\/]AppData[\\/]Local|Windows)[\\/]Temp[\\/]/i;

export function isTemporary(folder: string): boolean {
  return TEMPORARY.test(folder);
}

/** Where "Your turn" is kept, once `aftercheck init --private` has made the private store. Nothing when it's turned off. */
export function yourTurnDir(env: Env): string | undefined {
  if ((env.AFTERCHECK_YOUR_TURN ?? "").toLowerCase() === "off") return undefined;
  const projects = privateProjects(env);
  return projects ? path.join(path.dirname(projects), "your-turn") : undefined;
}

/** The project a session in this folder belongs to, for "Your turn". Nothing for a throwaway folder. */
export function turnRoot(cwd: string, env: Env): string | undefined {
  const projects = privateProjects(env);
  if (!projects || (isTemporary(cwd) && !isTemporary(projects))) return undefined;
  return projectRoot(projects, placeOf(cwd));
}

function turnFile(dir: string, agent: HookFormat, session: string): string {
  return path.join(dir, `${agent}-${session.replace(/[^\w-]/g, "").slice(0, 80)}.json`);
}

/**
 * Saves what a session left for the user, in place of what it left before. A chat that left nothing is kept too: it
 * shows that the user has been back in the project. Only this account can read the file.
 */
export function saveTurn(env: Env, turn: SessionTurn): void {
  const dir = yourTurnDir(env);
  if (!dir) return;
  const file = turnFile(dir, turn.agent, turn.session);
  if (turn.items.length === 0 && turn.startedAt === undefined) {
    rmSync(file, { force: true });
    return;
  }
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const items = turn.items.map(({ kind, text }) => ({ kind, text: redact(text) }));
  // Written next to it and moved into place, so a list is never read half-written.
  const draft = `${file}.${process.pid}`;
  const text = `${JSON.stringify({ ...turn, items }, null, 2)}\n`;
  writeFileSync(draft, text, { mode: 0o600 });
  try {
    renameSync(draft, file);
  } catch {
    // Windows says no while another program, such as a virus scanner, looks at the file.
    writeFileSync(file, text, { mode: 0o600 });
    rmSync(draft, { force: true });
  }
}

export function readTurnFile(file: string): SessionTurn | undefined {
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (!isRecord(parsed) || !Array.isArray(parsed.items)) return undefined;
    const agent = HOOK_FORMATS.find((known) => known === parsed.agent);
    const items = parsed.items.filter(isRecord).map(({ kind, text }): TurnItem => ({ kind: kind === "question" ? "question" : "list", text: stringOf(text) }));
    const turn = { session: stringOf(parsed.session), root: stringOf(parsed.root), cwd: stringOf(parsed.cwd), at: stringOf(parsed.at) };
    const startedAt = dateOf(stringOf(parsed.startedAt))?.toISOString();
    return agent && turn.root && dateOf(turn.at) ? { agent, ...turn, ...(startedAt === undefined ? {} : { startedAt }), items } : undefined;
  } catch {
    return undefined;
  }
}

/** Enough of a session file to have its first message in it, and how far to go when that message is a long one. */
const HEAD_BYTES = 256 * 1024;
const LONGEST_HEAD = 64 * HEAD_BYTES;
const FIRST_TIME = /"(?:timestamp|startTime|created_at)":\s*"([^"]+)"/;
/** `claude -p` and the Agent SDK, and `codex exec`. */
const RUN_BY_SCRIPT = /"entrypoint":\s*"sdk|"source":\s*"exec"/;
/** Only `claude -p` and `codex exec`: an app made with the Agent SDK can have someone in the chat. */
const RUN_WITHOUT_CHAT = /"entrypoint":\s*"sdk-cli"|"source":\s*"exec"/;

/** The start of a session file, up to the end of a line: what Claude Code says about a message comes after its text. */
function headOf(file: string | undefined): string {
  if (!file || !existsSync(file)) return "";
  const part = Buffer.alloc(HEAD_BYTES);
  const descriptor = openSync(file, "r");
  const read = (position: number): string => part.toString("utf8", 0, readSync(descriptor, part, 0, HEAD_BYTES, position));
  try {
    let head = read(0);
    for (let position = HEAD_BYTES; position < LONGEST_HEAD; position += HEAD_BYTES) {
      const more = read(position);
      const end = more.indexOf("\n");
      head += end === -1 ? more : more.slice(0, end);
      if (end !== -1 || more === "") break;
    }
    return head;
  } finally {
    closeSync(descriptor);
  }
}

/** When someone started this chat: from its file, else its first turn we saw. Nothing when a script runs it. */
function chatStart(transcript: string | undefined, before: SessionTurn | undefined, now: Date): string | undefined {
  const head = headOf(transcript);
  if (RUN_BY_SCRIPT.test(head)) return undefined;
  return dateOf(FIRST_TIME.exec(head)?.[1] ?? "")?.toISOString() ?? before?.startedAt ?? now.toISOString();
}

/** Keeps what this turn left for the user. It takes the place of what the session's turn before it left. */
function collectTurn(input: StopHookInput, env: Env, options: HookOptions): void {
  const { format = "claude", now } = options;
  const dir = yourTurnDir(env);
  if (!dir || !input.session || input.skip) return;
  const cwd = folderOf(input, env, options);
  const root = turnRoot(cwd, env);
  if (!root) return;
  const message = input.last_assistant_message ?? (input.transcript_path ? readTurn(readFileSync(input.transcript_path, "utf8"), format).lastText : undefined);
  const before = readTurnFile(turnFile(dir, format, input.session));
  let items = findYourTurn(message ?? "");
  if (input.stop_hook_active === true) {
    // A hook sent the agent back, and its second answer is often one line. What the first one listed still counts.
    const listed = before?.items ?? [];
    items = [...listed, ...items.filter((item) => !listed.some(({ text }) => text === item.text))].slice(0, MAX_ITEMS);
  }
  const startedAt = chatStart(input.transcript_path, before, now);
  saveTurn(env, { agent: format, session: input.session, root, cwd, at: now.toISOString(), ...(startedAt === undefined ? {} : { startedAt }), items });
}

/** The end of a turn: keeps what the agent left for the user, and says whether it still has to record a check. */
export function endTurn(input: StopHookInput, env: Env, options: HookOptions): GuardDecision {
  try {
    collectTurn(input, env, options);
  } catch {
    // The list is a help, never a reason to disturb a session.
  }
  return stopGuard(input, env, options);
}

/** Each agent's word for "don't stop yet". */
const KEEP_GOING: Record<HookFormat, string> = { claude: "block", codex: "block", gemini: "deny", antigravity: "continue" };

/** The hook's stdout for a decision: JSON that keeps the agent going, or nothing. */
export function hookOutput(decision: GuardDecision, format: HookFormat = "claude"): string {
  if (!decision.block) return "";
  const systemMessage = `aftercheck: asked ${format === "claude" ? "Claude" : "the agent"} to record the follow-up it mentioned`;
  return `${JSON.stringify({
    decision: KEEP_GOING[format],
    reason: decision.reason,
    // Antigravity has no message for the person here.
    ...(format === "antigravity" ? {} : { systemMessage }),
  })}\n`;
}

/** Antigravity's Stop hook also runs for subagents and for turns that were cancelled or failed. */
function skipReason(input: Json): string | undefined {
  const { terminationReason: reason, conversationId, rootConversationId } = input;
  if (typeof reason === "string" && reason !== "NO_TOOL_CALL") return `the turn was cut short (${reason})`;
  return typeof rootConversationId === "string" && rootConversationId !== conversationId ? "a subagent's turn" : undefined;
}

export function parseInput(raw: string): StopHookInput {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  if (!isRecord(parsed)) return {};
  const text = (key: string): string | undefined => (typeof parsed[key] === "string" ? parsed[key] : undefined);
  const folders: unknown[] = Array.isArray(parsed.workspacePaths) ? parsed.workspacePaths : [];
  return {
    stop_hook_active: parsed.stop_hook_active === true || parsed.continuationActive === true,
    last_assistant_message: text("last_assistant_message") ?? text("prompt_response"),
    transcript_path: text("transcript_path") ?? text("transcriptPath"),
    session: text("session_id") ?? text("conversationId"),
    cwd: text("cwd") || folders.find((folder): folder is string => typeof folder === "string"),
    skip: skipReason(parsed),
  };
}

/**
 * `session-start --format codex npx --yes aftercheck@0`: the start hook in someone's own agent settings. It runs in every
 * folder, so it starts aftercheck itself (about a second through npx) only when there may be something to say.
 */
function startSession(raw: string, format: HookFormat, [command, ...cli]: readonly string[]): void {
  const cwd = parseInput(raw).cwd ?? process.cwd();
  if (command === undefined || !shouldRemind(cwd, process.env, new Date())) return;
  const args = [...cli, "hook", "session-start", "--format", format];
  const options: SpawnSyncOptions = { input: raw, stdio: ["pipe", "inherit", "ignore"], timeout: 25_000 };
  if (process.platform === "win32") {
    // npx is a .cmd file on Windows, which Node can only start through a shell. These words come from our own settings.
    spawnSync([command, ...args].map((part) => (/\s/.test(part) ? `"${part}"` : part)).join(" "), { ...options, shell: true });
    return;
  }
  spawnSync(command, args, options);
}

async function main(args: readonly string[]): Promise<void> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  const raw = Buffer.concat(chunks).toString("utf8");
  const flag = args.indexOf("--format");
  const format = HOOK_FORMATS.find((known) => flag !== -1 && known === args[flag + 1]) ?? "claude";
  try {
    if (args[0] === "session-start") {
      startSession(raw, format, args.slice(flag + 2));
      return;
    }
    const decision = endTurn(parseInput(raw), process.env, { cwd: process.cwd(), now: new Date(), format });
    process.stdout.write(hookOutput(decision, format));
  } catch {
    // Never break someone's session.
  }
}

/** True when this file is the script node was started with. Compares real paths: on macOS /var and /tmp are symlinks. */
export function isEntryPoint(scriptArg: string | undefined, moduleUrl: string): boolean {
  if (!scriptArg) return false;
  try {
    return realpathSync(scriptArg) === realpathSync(fileURLToPath(moduleUrl));
  } catch {
    return false;
  }
}

if (isEntryPoint(process.argv[1], import.meta.url)) {
  await main(process.argv.slice(2));
}
