/** Which agent the board's "Ask" button opens, and the command it copies. */
import { accessSync, constants, existsSync } from "node:fs";
import path from "node:path";
import type { AgendaItem } from "../core/agenda.js";
import { AGENT_NAMES } from "../core/your-turn.js";
import type { YourTurnItem } from "../core/your-turn.js";
import { homeOf } from "../guard/stop-guard.js";
import type { Env } from "../guard/stop-guard.js";

export interface AskAgent {
  id: string;
  /** As on the button: "Ask Codex". */
  name: string;
  /** What starts it in a terminal, with a first prompt after it. */
  command: string;
  /** What reopens a session, with the session's id after it. */
  resume: string;
}

interface KnownAgent {
  id: string;
  name: string;
  program: string;
  /** What comes before a first prompt, and before a session's id. */
  flags: { ask: string; resume: string };
  /** Where it's installed when it isn't on the PATH. "~" is the home folder. */
  elsewhere: readonly string[];
}

const CLAUDE: KnownAgent = {
  id: "claude",
  name: AGENT_NAMES.claude,
  program: "claude",
  flags: { ask: "", resume: "--resume" },
  elsewhere: ["~/.local/bin/claude", "~/.claude/local/claude"],
};

/** In the order they're looked for. */
const KNOWN: readonly KnownAgent[] = [
  CLAUDE,
  {
    id: "codex",
    name: AGENT_NAMES.codex,
    program: "codex",
    flags: { ask: "", resume: "resume" },
    elsewhere: ["/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex"],
  },
  { id: "gemini", name: AGENT_NAMES.gemini, program: "gemini", flags: { ask: "-i", resume: "--resume" }, elsewhere: [] },
  { id: "antigravity", name: AGENT_NAMES.antigravity, program: "agy", flags: { ask: "-i", resume: "--conversation" }, elsewhere: ["~/.gemini/bin/agy"] },
];

export const ASK_AGENTS: readonly string[] = KNOWN.map(({ id }) => id);

/** The menu bar app starts with a short PATH, without these. */
const USUAL_FOLDERS = ["/opt/homebrew/bin", "/usr/local/bin"];

export type CanRun = (file: string) => boolean;

function isExecutable(file: string): boolean {
  try {
    accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

type Platform = NodeJS.Platform;

/** PowerShell also ends a quoted text at these. Doubled, each is part of the text. */
const POWERSHELL_QUOTES = /['\u2018\u2019\u201A\u201B]/g;

/** Quotes a text for the terminal people paste into: on Windows that's PowerShell. */
export function shellQuote(text: string, platform: Platform = process.platform): string {
  return platform === "win32" ? `'${text.replace(POWERSHELL_QUOTES, "$&$&")}'` : `'${text.replaceAll("'", String.raw`'\''`)}'`;
}

/** Windows' own PowerShell doesn't know `&&`. A `;` works there and in Git Bash. */
function inFolder(folder: string, command: string, platform: Platform): string {
  if (platform !== "win32") return `cd ${shellQuote(folder, platform)} && ${command}`;
  // PowerShell's `cd` takes [ ] in a name for a pattern, also between quotes.
  const cd = /[[\]]/.test(folder) ? "Set-Location -LiteralPath" : "cd";
  return `${cd} ${shellQuote(folder, platform)}; ${command}`;
}

function commandsOf({ id, name, flags }: KnownAgent, program: string): AskAgent {
  return { id, name, command: [program, flags.ask].filter(Boolean).join(" "), resume: `${program} ${flags.resume}` };
}

interface FoundProgram {
  file: string;
  /** A terminal finds it by its name. */
  isOnPath: boolean;
}

function findProgram({ program, elsewhere }: KnownAgent, env: Env, canRun: CanRun, platform: Platform): FoundProgram | undefined {
  const isWindows = platform === "win32";
  const { join } = isWindows ? path.win32 : path.posix;
  const folders = [...(env.PATH ?? "").split(isWindows ? ";" : ":").filter(Boolean), ...(isWindows ? [] : USUAL_FOLDERS)];
  const names = isWindows ? [`${program}.exe`, `${program}.cmd`] : [program];
  const onPath = folders.flatMap((folder) => names.map((name) => join(folder, name))).find(canRun);
  if (onPath !== undefined) return { file: onPath, isOnPath: true };
  const home = homeOf(env);
  const places = elsewhere.filter((file) => home || !file.startsWith("~")).map((file) => file.replace(/^~/, home ?? "") + (isWindows ? ".exe" : ""));
  const file = places.find(canRun);
  return file === undefined ? undefined : { file, isOnPath: false };
}

/** The commands for an agent that's installed, with the whole path when a terminal wouldn't find it by its name. */
function installed(known: KnownAgent, env: Env, canRun: CanRun, platform: Platform): AskAgent | undefined {
  const found = findProgram(known, env, canRun, platform);
  if (!found) return undefined;
  // Claude Code sets up the shell itself, so its name is enough.
  if (found.isOnPath || known.id === "claude") return commandsOf(known, known.program);
  return commandsOf(known, `${platform === "win32" ? "& " : ""}${shellQuote(found.file, platform)}`);
}

/** Claude Code's program, to run its own commands with. */
export function claudeProgram(env: Env): string | undefined {
  return findProgram(CLAUDE, env, isExecutable, process.platform)?.file;
}

/** The agent to ask: the one that was picked, else the first one installed, else Claude. */
export function findAskAgent(env: Env, picked?: string, canRun: CanRun = isExecutable, platform: Platform = process.platform): AskAgent {
  const wanted = picked === undefined ? KNOWN : KNOWN.filter(({ id }) => id === picked);
  for (const known of wanted) {
    const agent = installed(known, env, canRun, platform);
    if (agent) return agent;
  }
  const known = wanted[0] ?? CLAUDE;
  return commandsOf(known, known.program);
}

/** The command that reopens the chat an item came from. Nothing when its folder is gone, or for work git told us about. */
export function resumeCommand(
  { from }: Pick<YourTurnItem, "from">,
  env: Env,
  exists: (folder: string) => boolean = existsSync,
  platform: Platform = process.platform,
): string | undefined {
  if (!from || !/^[\w-]+$/.test(from.session) || /\p{Cc}/u.test(from.cwd) || !exists(from.cwd)) return undefined;
  return inFolder(from.cwd, `${findAskAgent(env, from.agent, isExecutable, platform).resume} ${from.session}`, platform);
}

/**
 * The command that opens the agent in the project to run one check. People paste it into a terminal, and folder and file
 * names can come from someone else's repo, so anything unusual gets no command.
 */
export function askCommand(item: Pick<AgendaItem, "root" | "id">, command = "claude", platform: Platform = process.platform): string | undefined {
  if (!/^\w[\w.-]*$/.test(item.id) || /\p{Cc}/u.test(item.root)) return undefined;
  const prompt = `Run the aftercheck follow-up ${item.id}: measure what it asks for, record it, and tell me the result.`;
  return inFolder(item.root, `${command} ${shellQuote(prompt, platform)}`, platform);
}
