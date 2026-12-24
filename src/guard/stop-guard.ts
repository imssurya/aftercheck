/**
 * The follow-up guard: a hook for the end of an agent's turn (Claude Code, Codex, Gemini CLI, Antigravity).
 *
 * When the agent ends a turn by telling the user to check something later ("watch the
 * error rate for a few days") and no follow-up was recorded in that turn, it stops the
 * turn once and asks the agent to record one with aftercheck.
 *
 * This file must stay dependency-free (node: built-ins only, no imports from the rest
 * of src/): `npm run build` copies its compiled JS into the Claude Code plugin as
 * claude-plugin/scripts/stop-guard.mjs, which runs at the end of every turn (~50 ms).
 * `aftercheck init` copies the same file next to the other agents' hooks.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** The agents whose hooks we answer, as `--format` names them. */
export const HOOK_FORMATS = ["claude", "codex", "gemini", "antigravity"] as const;
export type HookFormat = (typeof HOOK_FORMATS)[number];

/** What the guard reads from the hook's input. The names are Claude Code's; `parseInput` maps the other agents' to them. */
export interface StopHookInput {
  stop_hook_active?: boolean;
  last_assistant_message?: string;
  transcript_path?: string;
  cwd?: string;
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
/** A negation in the two words before a match: "I haven't recorded a follow-up", "not yet created a follow-up". */
const NEGATED = /(?:\b(?:not|never|no)|n['’]t)(?:\s+[\w'’-]+){0,2}\s+$/i;
/** Before a verb: the start of a clause, or a word a verb follows ("to check", "I'll watch"). */
const VERB_BEFORE =
  /(?:^|[,:;|("“—–]|\s-|\b(?:to|and|or|then|please|also|just|again|let['’]?s|I|we|you|(?:I|we|you)['’](?:d|ll)|will|would|should|can|could|must|might|may))[\s*_]*$/i;
/** After a verb: its object ("check the rate"), where a noun would have a verb or nothing. */
const OBJECT_AFTER = /^\s+(?:the|that|if|whether|how|it|them|for)\b/i;

/** Does the message say a follow-up was recorded (and not that it wasn't)? */
export function saysRecorded(text: string): boolean {
  for (const match of text.matchAll(HANDLED)) {
    if (!NEGATED.test(text.slice(Math.max(0, match.index - 40), match.index))) return true;
  }
  return false;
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

/** Leaves out what isn't said to the user: inline code, links' targets and file paths. */
function plain(sentence: string): string {
  return sentence
    .replace(/`[^`]*`/g, "X")
    .replace(/\]\([^)]*\)/g, "]")
    .replace(/(?:~|\.{1,2})?(?:\/[\w.@-]+){2,}/g, "X");
}

function defersCheck(raw: string, now: Date): boolean {
  const sentence = plain(raw);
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
  const hit = sentencesOf(text).find((sentence) => defersCheck(sentence, now));
  if (!hit) return undefined;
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
    if (isPrompt(entry)) start = index;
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

/** The private store, for follow-ups that don't belong in a repo: AFTERCHECK_HOME, else ~/.aftercheck. */
export function privateHome(env: Env): string | undefined {
  if (env.AFTERCHECK_HOME) return path.resolve(env.AFTERCHECK_HOME);
  const home = env.HOME ?? env.USERPROFILE;
  return home ? path.join(home, ".aftercheck") : undefined;
}

/** The private store's projects folder, once `aftercheck init --private` has made it. */
export function privateProjects(env: Env): string | undefined {
  const home = privateHome(env);
  const projects = home ? path.join(home, "projects") : undefined;
  return projects && existsSync(projects) ? projects : undefined;
}

function realPath(file: string): string {
  try {
    return realpathSync(file);
  } catch {
    return path.resolve(file);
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
    return checkout && existsSync(checkout) ? checkout : undefined;
  } catch {
    return undefined; // .git is a folder: a normal checkout.
  }
}

export function placeOf(start: string): ProjectPlace {
  let current = path.resolve(start);
  for (;;) {
    const git = path.join(current, ".git");
    if (existsSync(git)) return { root: current, isGit: true, mainCheckout: mainCheckoutOf(git) };
    const parent = path.dirname(current);
    if (parent === current) return { root: path.resolve(start), isGit: false };
    current = parent;
  }
}

/** Finds a repo's own `.aftercheck/`, walking up from `start` to the git root. Never the private store itself. */
export function findFollowupDir(start: string, env: Env = {}): string | undefined {
  const home = privateHome(env);
  let current = path.resolve(start);
  for (;;) {
    const candidate = path.join(current, ".aftercheck");
    if (candidate !== home && existsSync(candidate)) return candidate;
    const parent = path.dirname(current);
    if (existsSync(path.join(current, ".git")) || parent === current) return undefined;
    current = parent;
  }
}

/** Outside git, a folder belongs to the nearest folder above it that has private follow-ups. */
function privateDirFor(projects: string, place: ProjectPlace): string {
  const own = privateDir(projects, place.mainCheckout ?? place.root);
  if (place.isGit) return own;
  for (let current = place.root; ; current = path.dirname(current)) {
    const candidate = privateDir(projects, current);
    if (existsSync(candidate)) return candidate;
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
  return projects ? { dir: privateDirFor(projects, place), isPrivate: true } : undefined;
}

/** A quick look, without parsing, at whether any private follow-up may be due. Keeps session start fast when nothing is. */
export function mayBeDue(env: Env, now: Date): boolean {
  const projects = privateProjects(env);
  if (!projects) return false;
  const today = isoDay(localDay(now));
  const isDue = (file: string): boolean => {
    const text = readFileSync(file, "utf8");
    const due = /^due:\s*["']?(\d{4}-\d{2}-\d{2})/m.exec(text)?.[1];
    return due !== undefined && due <= today && !/^status:\s*["']?done/m.test(text);
  };
  const dirs = [...readdirSync(projects).map((name) => path.join(projects, name)), ...knownRepos(env).map((root) => path.join(root, ".aftercheck"))];
  return dirs.some((dir) => {
    try {
      return readdirSync(dir).some((name) => /\.ya?ml$/.test(name) && isDue(path.join(dir, name)));
    } catch {
      return false;
    }
  });
}

/** Whether a session in this folder may need a reminder: it has its own follow-ups, or a private one may be due. */
export function shouldRemind(cwd: string, env: Env, now: Date): boolean {
  return followupPlace(cwd, env)?.isPrivate === false || mayBeDue(env, now);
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
  try {
    return readdirSync(dir)
      .filter((name) => /\.ya?ml$/.test(name))
      .some((name) => statSync(path.join(dir, name)).mtimeMs >= since.getTime());
  } catch {
    return false;
  }
}

const FALLBACK_WINDOW_MS = 15 * 60 * 1000;

export function stopGuard(
  input: StopHookInput,
  env: Env,
  options: { cwd: string; now: Date; format?: HookFormat },
): GuardDecision {
  const format = options.format ?? "claude";
  if (input.skip) return { block: false, why: input.skip };
  if (input.stop_hook_active === true) return { block: false, why: "Claude is already continuing after a stop hook" };
  if ((env.AFTERCHECK_GUARD ?? "").toLowerCase() === "off") return { block: false, why: "AFTERCHECK_GUARD=off" };
  // Another agent started from inside Claude Code inherits its variables, but not its project.
  const project = format === "claude" ? env.CLAUDE_PROJECT_DIR : undefined;
  const dir = followupPlace(project ?? input.cwd ?? options.cwd, env)?.dir;
  if (!dir) return { block: false, why: "this project has no .aftercheck/ folder" };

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
  spawnSync(command, [...cli, "hook", "session-start", "--format", format], {
    input: raw,
    stdio: ["pipe", "inherit", "ignore"],
    timeout: 25_000,
    // npx is a .cmd file on Windows, which Node can only start through a shell.
    shell: process.platform === "win32",
  });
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
    const decision = stopGuard(parseInput(raw), process.env, { cwd: process.cwd(), now: new Date(), format });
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
