/** Which agent the board's "Ask" button opens, and the command it copies. */
import { accessSync, constants } from "node:fs";
import path from "node:path";
import type { AgendaItem } from "../core/agenda.js";
import type { Env } from "../guard/stop-guard.js";

export interface AskAgent {
  id: string;
  /** As on the button: "Ask Codex". */
  name: string;
  /** What starts it in a terminal, with a first prompt after it. */
  command: string;
}

interface KnownAgent extends AskAgent {
  /** Where it's installed when it isn't on the PATH. "~" is the home folder. */
  elsewhere: readonly string[];
}

const CLAUDE: KnownAgent = { id: "claude", name: "Claude", command: "claude", elsewhere: ["~/.local/bin/claude", "~/.claude/local/claude"] };

/** In the order they're looked for. */
const KNOWN: readonly KnownAgent[] = [
  CLAUDE,
  { id: "codex", name: "Codex", command: "codex", elsewhere: ["/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex"] },
  { id: "gemini", name: "Gemini", command: "gemini -i", elsewhere: [] },
  { id: "antigravity", name: "Antigravity", command: "agy -i", elsewhere: ["~/.gemini/bin/agy"] },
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

export function shellQuote(text: string): string {
  return `'${text.replaceAll("'", String.raw`'\''`)}'`;
}

/** The command for an agent that's installed, with the whole path when a terminal wouldn't find it by its name. */
function installed({ id, name, command, elsewhere }: KnownAgent, env: Env, canRun: CanRun): AskAgent | undefined {
  const [program = "", ...flags] = command.split(" ");
  const folders = [...(env.PATH ?? "").split(path.delimiter).filter(Boolean), ...USUAL_FOLDERS];
  if (folders.some((folder) => canRun(path.join(folder, program)))) return { id, name, command };
  const home = env.HOME;
  const places = elsewhere.filter((file) => home || !file.startsWith("~")).map((file) => file.replace(/^~/, home ?? ""));
  const file = places.find(canRun);
  if (file === undefined) return undefined;
  // Claude Code sets up the shell itself, so its name is enough.
  return { id, name, command: id === "claude" ? command : [shellQuote(file), ...flags].join(" ") };
}

/** The agent to ask: the one that was picked, else the first one installed, else Claude. */
export function findAskAgent(env: Env, picked?: string, canRun: CanRun = isExecutable): AskAgent {
  const wanted = picked === undefined ? KNOWN : KNOWN.filter(({ id }) => id === picked);
  for (const known of wanted) {
    const agent = installed(known, env, canRun);
    if (agent) return agent;
  }
  const { id, name, command } = wanted[0] ?? CLAUDE;
  return { id, name, command };
}

/**
 * The command that opens the agent in the project to run one check. People paste it into a terminal, and folder and file
 * names can come from someone else's repo, so anything unusual gets no command.
 */
export function askCommand(item: Pick<AgendaItem, "root" | "id">, command = "claude"): string | undefined {
  if (!/^\w[\w.-]*$/.test(item.id) || /\p{Cc}/u.test(item.root)) return undefined;
  const prompt = `Run the aftercheck follow-up ${item.id}: measure what it asks for, record it, and tell me the result.`;
  return `cd ${shellQuote(item.root)} && ${command} ${shellQuote(prompt)}`;
}
