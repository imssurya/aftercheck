/**
 * Finds and reads the sessions coding agents keep on this machine, as a list of turns. Each agent has one small reader;
 * what a line means is in src/guard/stop-guard.ts, which reads the same files.
 */
import { createReadStream, existsSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";
import type { Readable } from "node:stream";
import zlib from "node:zlib";
import type { Env, Json, TurnEvent } from "../guard/stop-guard.js";
import { blocksOf, callsRecordFollowup, isPrompt, isRecord, recordsFollowup, schedulesItself, TURN_EVENTS } from "../guard/stop-guard.js";

export type ScanAgent = "claude" | "codex" | "gemini";

export interface Turn {
  /** ISO time of the prompt that started it. */
  at: string;
  cwd: string;
  text: string;
  recorded: boolean;
  /** The agent scheduled its own return (a wake-up or a cron job). */
  scheduled: boolean;
  shipped: boolean;
}

export interface Session {
  agent: ScanAgent;
  /** What the agent's own resume command takes. */
  id: string;
  turns: Turn[];
  /** A script ran it, so nobody was in this chat. */
  isScript?: boolean;
}

export interface SessionOptions {
  env: Env;
  /** Only sessions in this folder or below it, when the agent's file names tell. */
  root?: string;
  since: Date;
}

/** One agent: where its session files are, and how to read one. */
interface SessionSource {
  files(options: SessionOptions): Promise<string[]>;
  /** Nothing for a file that isn't someone's own session. */
  read(file: string): Promise<Session | undefined>;
}

const PARALLEL = 4;
const SHIPS = /\bgit\s+(?:-C\s+\S+\s+)?(?:commit|push|merge)\b|\bgh\s+pr\s+(?:create|merge)\b|\b(?:deploy|publish)\b/;

function newTurn(at: string, cwd: string): Turn {
  return { at, cwd, text: "", recorded: false, scheduled: false, shipped: false };
}

function parseLine(line: string): Json | undefined {
  try {
    const entry: unknown = JSON.parse(line);
    return isRecord(entry) ? entry : undefined;
  } catch {
    return undefined; // The last line of a running session can be cut off.
  }
}

/** Adds what one line says to the session's turns. */
function addEvent(turns: Turn[], { prompt, cwd, text, calls }: TurnEvent): void {
  if (prompt !== undefined) turns.push(newTurn(prompt, turns.at(-1)?.cwd ?? ""));
  const turn = turns.at(-1);
  if (!turn) return;
  if (cwd) turn.cwd = cwd;
  if (text) turn.text = text;
  if (!calls) return;
  if (callsRecordFollowup(calls)) turn.recorded = true;
  if (SHIPS.test(calls)) turn.shipped = true;
}

function homeOf(env: Env): string | undefined {
  // Never the account's own home folder when HOME isn't set, so a test can't read real sessions.
  return env.HOME ?? env.USERPROFILE;
}

/** The files in a folder that match and were touched since the cutoff. */
async function recentFiles(dir: string, pattern: RegExp, since: Date): Promise<string[]> {
  const files: string[] = [];
  for (const name of await readdir(dir).catch(() => [])) {
    const file = path.join(dir, name);
    if (pattern.test(name) && (await stat(file)).mtimeMs >= since.getTime()) files.push(file);
  }
  return files;
}

async function foldersIn(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  return entries.filter((entry) => entry.isDirectory()).map((entry) => path.join(dir, entry.name));
}

/** Claude Code names a project's folder after its path, with everything but letters and digits as "-". */
export function projectFolderName(root: string): string {
  return root.replace(/[^A-Za-z0-9]/g, "-");
}

/** Adds one Claude Code transcript entry to the session's turns. */
function addClaudeEntry(turns: Turn[], entry: Json): void {
  if (entry.isSidechain === true) return;
  if (isPrompt(entry) && entry.isMeta !== true) {
    turns.push(newTurn(typeof entry.timestamp === "string" ? entry.timestamp : "", typeof entry.cwd === "string" ? entry.cwd : ""));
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

const claude: SessionSource = {
  async files({ env, root, since }) {
    const home = homeOf(env);
    const config = env.CLAUDE_CONFIG_DIR ?? (home && path.join(home, ".claude"));
    if (!config) return [];
    const prefix = root === undefined ? "" : projectFolderName(root);
    const folders = (await foldersIn(path.join(config, "projects"))).filter((folder) => path.basename(folder).startsWith(prefix));
    return (await Promise.all(folders.map((folder) => recentFiles(folder, /\.jsonl$/, since)))).flat();
  },
  async read(file) {
    const turns: Turn[] = [];
    let isScript = false;
    for await (const line of createInterface({ input: createReadStream(file), crlfDelay: Infinity })) {
      // Tool output is most of a transcript and never starts a turn. Quotes inside text are escaped, so this can't match prose.
      if (!/"type":\s*"(?:user|assistant)"/.test(line) || /"type":\s*"tool_result"/.test(line)) continue;
      const entry = parseLine(line);
      if (!entry) continue;
      if (turns.length === 0) isScript = typeof entry.entrypoint === "string" && entry.entrypoint.startsWith("sdk");
      addClaudeEntry(turns, entry);
    }
    return { agent: "claude", id: path.basename(file, ".jsonl"), turns, isScript };
  },
};

/** Codex compresses sessions after a while. Node reads those from 22.15 on; before that they're left out. */
const canUnzip = typeof zlib.createZstdDecompress === "function";

/** Subagents, automatic reviews and Codex's own upkeep have files too, and nobody reads their answers. */
function isOwnCodexSession({ thread_source: thread, source }: Json): boolean {
  if (thread === "subagent" || thread === "guardian_review" || thread === "memory_consolidation") return false;
  return !isRecord(source) || "custom" in source;
}

const codex: SessionSource = {
  async files({ env, since }) {
    const home = homeOf(env);
    const base = env.CODEX_HOME ?? (home && path.join(home, ".codex"));
    if (!base) return [];
    // sessions/2026/12/24/rollout-….jsonl; archiving a session moves it to one flat folder.
    let folders = [path.join(base, "sessions")];
    for (let depth = 0; depth < 3; depth += 1) folders = (await Promise.all(folders.map(foldersIn))).flat();
    folders.push(path.join(base, "archived_sessions"));
    const pattern = canUnzip ? /^rollout-.*\.jsonl(?:\.zst)?$/ : /^rollout-.*\.jsonl$/;
    return (await Promise.all(folders.map((folder) => recentFiles(folder, pattern, since)))).flat();
  },
  async read(file) {
    const turns: Turn[] = [];
    let id = "";
    let cwd = "";
    let isScript = false;
    const raw = createReadStream(file);
    const input: Readable = file.endsWith(".zst") ? raw.pipe(zlib.createZstdDecompress()) : raw;
    for await (const line of createInterface({ input, crlfDelay: Infinity })) {
      if (/"type":\s*"\w+_output"/.test(line)) continue; // What tools printed: most of the file.
      const entry = parseLine(line);
      if (!entry) continue;
      if (entry.type === "session_meta" && isRecord(entry.payload) && !id) {
        if (!isOwnCodexSession(entry.payload)) return undefined;
        id = String(entry.payload.id);
        isScript = entry.payload.source === "exec";
      }
      const event = TURN_EVENTS.codex(entry);
      cwd = event.cwd || cwd;
      addEvent(turns, { ...event, cwd });
    }
    return { agent: "codex", id, turns, isScript };
  },
};

/** A Gemini CLI chat as it stands: messages are written again when they change, and going back removes the later ones. */
export function geminiMessages(lines: readonly string[]): Json[] {
  let messages = new Map<unknown, Json>();
  for (const line of lines) {
    const entry = parseLine(line);
    if (!entry) continue;
    if (typeof entry.$rewindTo === "string") {
      const ids = [...messages.keys()];
      messages = new Map([...messages].slice(0, Math.max(0, ids.indexOf(entry.$rewindTo))));
    } else if (isRecord(entry.$set) && Array.isArray(entry.$set.messages)) {
      messages = new Map(entry.$set.messages.filter(isRecord).map((message) => [message.id, message]));
    } else if (typeof entry.id === "string") {
      messages.set(entry.id, entry);
    }
  }
  return [...messages.values()];
}

const gemini: SessionSource = {
  async files({ env, since }) {
    const home = env.GEMINI_CLI_HOME ?? homeOf(env);
    if (!home) return [];
    // tmp/<project>/chats/session-….jsonl; subagents' chats are in folders below that.
    const projects = await foldersIn(path.join(home, ".gemini", "tmp"));
    return (await Promise.all(projects.map((project) => recentFiles(path.join(project, "chats"), /^session-.*\.jsonl$/, since)))).flat();
  },
  async read(file) {
    const marker = path.join(path.dirname(file), "..", ".project_root");
    if (!existsSync(marker)) return undefined;
    const cwd = (await readFile(marker, "utf8")).trim();
    const lines = (await readFile(file, "utf8")).split("\n");
    const turns: Turn[] = [];
    for (const message of geminiMessages(lines)) addEvent(turns, { ...TURN_EVENTS.gemini(message), cwd });
    const id = parseLine(lines[0] ?? "")?.sessionId;
    return { agent: "gemini", id: typeof id === "string" ? id : "latest", turns };
  },
};

const SOURCES: readonly SessionSource[] = [claude, codex, gemini];

/** Every agent's sessions touched since the cutoff, a few files at a time, in order. */
export async function readSessions(options: SessionOptions): Promise<Session[]> {
  const sessions: Session[] = [];
  for (const source of SOURCES) {
    const files = await source.files(options);
    for (let start = 0; start < files.length; start += PARALLEL) {
      const batch = await Promise.all(files.slice(start, start + PARALLEL).map((file) => source.read(file).catch(() => undefined)));
      sessions.push(...batch.filter((session) => session !== undefined));
    }
  }
  return sessions;
}
