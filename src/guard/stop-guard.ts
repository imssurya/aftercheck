/**
 * The follow-up guard: a Claude Code Stop hook.
 *
 * When Claude ends a turn by telling the user to check something later ("watch the
 * error rate for a few days") and no follow-up was recorded in that turn, it stops the
 * turn once and asks Claude to record one with aftercheck.
 *
 * This file must stay dependency-free (node: built-ins only, no imports from the rest
 * of src/): `npm run build` copies its compiled JS into the Claude Code plugin as
 * claude-plugin/scripts/stop-guard.mjs, which runs at the end of every turn (~50 ms).
 */
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** The fields of Claude Code's Stop hook input that the guard reads. */
export interface StopHookInput {
  stop_hook_active?: boolean;
  last_assistant_message?: string;
  transcript_path?: string;
  cwd?: string;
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

/**
 * The phrase lists. To teach the guard a new phrasing, add it here and add a row to
 * the table in tests/guard/stop-guard.test.ts.
 */
export const PHRASES = {
  /** Verbs of checking, in the present or future (not "checked"). */
  check: [
    String.raw`check(?:ing)?`,
    String.raw`re-?check`,
    String.raw`double-check`,
    "verify",
    "monitor",
    "watch",
    String.raw`look (?:at|again at|into)`,
    String.raw`re-?measure`,
    "measure",
    "compare",
    "confirm",
    "track",
    String.raw`follow[- ]up`,
    "revisit",
    "review",
    String.raw`see (?:if|whether|how)`,
    "make sure",
  ],
  /** When: a time in the future, or after the change goes out. */
  later: [
    String.raw`(?:in|after|over|within|for)\s+(?:the\s+next\s+|the\s+coming\s+)?${NUMBER}\s+(?:hours?|days?|weeks?|months?)`,
    String.raw`(?:in|after|within)\s+an?\s+(?:hour|day|week|month)`,
    String.raw`${NUMBER}\s+(?:hours?|days?|weeks?)\s+(?:later|from now|after)`,
    String.raw`over the (?:next|coming) (?:few )?(?:hours|days|weeks)`,
    String.raw`(?:next|the coming)\s+(?:week|month|sprint|release|${WEEKDAY})`,
    String.raw`this\s+(?:week|weekend|month)(?!'s)`,
    String.raw`(?:tomorrow|later today|later this week|end of (?:the )?week|this weekend)`,
    String.raw`on\s+${WEEKDAY}`,
    String.raw`(?:on\s+)?\d{1,2}(?:st|nd|rd|th)?\s+${MONTH}`,
    String.raw`${MONTH}\s+\d{1,2}(?:st|nd|rd|th)?`,
    String.raw`\d{4}-\d{2}-\d{2}`,
    String.raw`once\s+(?:it['’]?s|it is|this is|they['’]?re|they are|the [\w-]+(?: [\w-]+)? (?:is|are|has|have)(?: been)?)\s+(?:live|deployed|released|rolled out|shipped|merged|in production|out)`,
    String.raw`after\s+(?:the\s+|this\s+|it\s+)?(?:release|deploy(?:ment)?|rollout|launch|ships|goes live|is deployed|is released)`,
    String.raw`after\s+(?:deploying|releasing|shipping|launching|rolling (?:it |this )?out)`,
    String.raw`(?:after|once)\s+(?:you|we)\s+(?:deploy|release|ship|launch|merge|roll (?:it |this )?out)`,
    String.raw`once\s+(?:deployed|released|shipped|merged|live)`,
    String.raw`after\s+(?:the|this|your)\s+(?:[\w-]+\s+){1,2}(?:ships|goes (?:live|out)|lands|rolls out|is (?:deployed|released|live|out|merged))`,
    String.raw`before and after`,
    String.raw`post-?(?:release|launch|deploy(?:ment)?)`,
  ],
  /** Phrases that defer a check on their own, including an offer to record one instead of recording it. */
  strong: [
    String.raw`keep an eye on`,
    String.raw`check back`,
    String.raw`follow up on`,
    String.raw`circle back`,
    String.raw`(?:I(?:\s+(?:can|could|will)|['’]ll)|me to|should I|shall I|happy to)\s+(?:also\s+)?(?:(?:record|add|create|set up)\s+(?:a|an|that|this)\s+(?:aftercheck\s+)?follow-?up|record\s+(?:one|it|that|this|these|them))`,
  ],
  /**
   * The message says a follow-up was recorded. Only real evidence counts: an offer
   * ("I can record this as an aftercheck follow-up") is exactly the case to catch.
   */
  handled: [
    String.raw`\.aftercheck/[\w.-]+\.ya?ml`,
    String.raw`\b(?:recorded|added|created|saved|wrote) (?:a|an|the|this|that|it as an?) (?:aftercheck )?follow-?up`,
  ],
} as const;

function anyOf(parts: readonly string[]): RegExp {
  return new RegExp(String.raw`\b(?:${parts.join("|")})\b`, "i");
}

const CHECK = anyOf(PHRASES.check);
const LATER = anyOf(PHRASES.later);
const STRONG = anyOf(PHRASES.strong);
const HANDLED = new RegExp(`(?:${PHRASES.handled.join("|")})`, "gi");
/** A negation in the two words before a match: "I haven't recorded a follow-up", "not yet created a follow-up". */
const NEGATED = /(?:\b(?:not|never|no)|n['’]t)(?:\s+[\w'’-]+){0,2}\s+$/i;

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

/** The first sentence that defers a check to later, if the message doesn't already record it. */
export function findDeferredCheck(text: string): string | undefined {
  if (saysRecorded(text)) return undefined;
  const hit = sentencesOf(text).find((sentence) => STRONG.test(sentence) || (CHECK.test(sentence) && LATER.test(sentence)));
  if (!hit) return undefined;
  return hit.length > MAX_QUOTE ? `${hit.slice(0, MAX_QUOTE - 1)}…` : hit;
}

/** Does the sentence defer a check by its phrase alone ("keep an eye on"), without needing a date? */
export function isStrongDeferral(sentence: string): boolean {
  return STRONG.test(sentence);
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

export interface TurnSummary {
  /** When the current turn's prompt was sent. */
  startedAt?: Date;
  recorded: boolean;
  /** Claude's last text in the turn (for Claude Code versions without last_assistant_message). */
  lastText?: string;
}

/** Reads the current turn (after the last prompt) from a Claude Code transcript (JSONL). */
export function readTurn(transcript: string): TurnSummary {
  const entries: Json[] = [];
  for (const line of transcript.split("\n")) {
    if (!line.trim()) continue;
    try {
      const parsed: unknown = JSON.parse(line);
      if (isRecord(parsed)) entries.push(parsed);
    } catch {
      // A partly written last line is normal while Claude Code is still writing.
    }
  }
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
    lastText,
  };
}

/** Finds `.aftercheck/` from the project folder, walking up to the git root. */
export function findFollowupDir(start: string): string | undefined {
  let current = path.resolve(start);
  for (;;) {
    const candidate = path.join(current, ".aftercheck");
    if (existsSync(candidate)) return candidate;
    const parent = path.dirname(current);
    if (existsSync(path.join(current, ".git")) || parent === current) return undefined;
    current = parent;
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
  env: Readonly<Record<string, string | undefined>>,
  options: { cwd: string; now: Date },
): GuardDecision {
  if (input.stop_hook_active === true) return { block: false, why: "Claude is already continuing after a stop hook" };
  if ((env.AFTERCHECK_GUARD ?? "").toLowerCase() === "off") return { block: false, why: "AFTERCHECK_GUARD=off" };
  const dir = findFollowupDir(env.CLAUDE_PROJECT_DIR ?? input.cwd ?? options.cwd);
  if (!dir) return { block: false, why: "this project has no .aftercheck/ folder" };

  let turn: TurnSummary = { recorded: false };
  if (input.transcript_path) {
    try {
      turn = readTurn(readFileSync(input.transcript_path, "utf8"));
    } catch {
      // No transcript: rely on the message and the folder.
    }
  }
  const text = input.last_assistant_message ?? turn.lastText ?? "";
  const sentence = findDeferredCheck(text);
  if (!sentence) return { block: false, why: "no deferred check in the last message" };
  if (turn.recorded) return { block: false, why: "a follow-up was recorded in this turn" };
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

/** The hook's stdout for a decision: block JSON, or nothing. */
export function hookOutput(decision: GuardDecision): string {
  if (!decision.block) return "";
  return `${JSON.stringify({
    decision: "block",
    reason: decision.reason,
    systemMessage: "aftercheck: asked Claude to record the follow-up it mentioned",
  })}\n`;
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
  return {
    stop_hook_active: parsed.stop_hook_active === true,
    last_assistant_message: text("last_assistant_message"),
    transcript_path: text("transcript_path"),
    cwd: text("cwd"),
  };
}

async function main(): Promise<void> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  try {
    const decision = stopGuard(parseInput(Buffer.concat(chunks).toString("utf8")), process.env, {
      cwd: process.cwd(),
      now: new Date(),
    });
    process.stdout.write(hookOutput(decision));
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
  await main();
}
