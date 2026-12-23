import { readFileSync } from "node:fs";
import path from "node:path";
import { localDate } from "../core/dates.js";
import { loadFollowups, resolveStore } from "../core/store.js";
import type { LoadResult, Store } from "../core/store.js";

/** Everything a command touches from the outside world, so tests can fake it. */
export interface CliIo {
  stdout(text: string): void;
  stderr(text: string): void;
  readStdin(): Promise<string>;
  /** Asks the person a question. Only in a terminal. */
  ask?(question: string): Promise<string>;
  cwd: string;
  env: Readonly<Record<string, string | undefined>>;
  now: Date;
  fetch: typeof fetch;
  isTTY: boolean;
  /** The script path that started us (process.argv[1]). */
  argv1?: string;
}

export interface CommandContext {
  io: CliIo;
  store: Store;
  today: string;
  json: boolean;
  /** How to tell people (and agents) to run us, e.g. "npx aftercheck". */
  cli: string;
  load(): Promise<LoadResult>;
  out(text: string): void;
  err(text: string): void;
  printJson(value: unknown): void;
  style(text: string, ...styles: Style[]): string;
}

export type Style = "bold" | "dim" | "red" | "green" | "yellow" | "cyan";

const ANSI: Readonly<Record<Style, [number, number]>> = {
  bold: [1, 22],
  dim: [2, 22],
  red: [31, 39],
  green: [32, 39],
  yellow: [33, 39],
  cyan: [36, 39],
};

export class UsageError extends Error {
  override readonly name = "UsageError";
}

export function packageVersion(): string {
  const raw: unknown = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
  return typeof raw === "object" && raw !== null && "version" in raw ? String(raw.version) : "0.0.0";
}

/** How to invoke this CLI in hints: AFTERCHECK_CLI, else a local checkout's path, else npx. */
export function cliCommand(io: CliIo): string {
  if (io.env.AFTERCHECK_CLI) return io.env.AFTERCHECK_CLI;
  const script = io.argv1;
  if (script && /[\\/]dist[\\/]cli\.js$/.test(script) && !/[\\/]node_modules[\\/]/.test(script)) {
    return `node ${path.resolve(script)}`;
  }
  return "npx aftercheck";
}

export async function createContext(
  io: CliIo,
  options: { dir?: string; json?: boolean; cwd?: string },
): Promise<CommandContext> {
  const dir = options.dir ?? io.env.AFTERCHECK_DIR;
  const store = await resolveStore({ cwd: options.cwd ?? io.cwd, dir });
  const useColor = io.isTTY && !io.env.NO_COLOR && !options.json;
  return {
    io,
    store,
    today: localDate(io.now),
    json: options.json ?? false,
    cli: cliCommand(io),
    load: () => loadFollowups(store),
    out: (text) => io.stdout(`${text}\n`),
    err: (text) => io.stderr(`${text}\n`),
    printJson: (value) => io.stdout(`${JSON.stringify(value, null, 2)}\n`),
    style: (text, ...styles) =>
      useColor ? styles.reduce((acc, style) => `\u001b[${ANSI[style][0]}m${acc}\u001b[${ANSI[style][1]}m`, text) : text,
  };
}

export function relativePath(context: CommandContext, file: string): string {
  return path.relative(context.io.cwd, file) || file;
}
