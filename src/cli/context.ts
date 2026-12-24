import { readFileSync } from "node:fs";
import path from "node:path";
import { localDate } from "../core/dates.js";
import { rememberRepo } from "../core/projects.js";
import { loadFollowups, resolveStore } from "../core/store.js";
import type { LoadResult, Store } from "../core/store.js";
import { homeOf } from "../guard/stop-guard.js";
import { isPrerelease, releaseOf } from "../setup/connect.js";
import type { RunProgram } from "../setup/connect.js";

/** Everything a command touches from the outside world, so tests can fake it. */
export interface CliIo {
  stdout(text: string): void;
  stderr(text: string): void;
  readStdin(): Promise<string>;
  /** Asks the person a question. Only in a terminal. */
  ask?(question: string): Promise<string>;
  /** Runs another program, such as `claude plugin install`, and waits for it. */
  run: RunProgram;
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
  /** Where to put a new follow-up: usually `store`, but a worktree gets its own folder. */
  storeForNew(): Promise<Store>;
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
  return isPrerelease(packageVersion()) ? "npx aftercheck@next" : "npx aftercheck";
}

/** How hooks and tools should start us: a checkout starts itself, else npx fetches this release. */
export function hookCommandLine(io: CliIo): string {
  const cli = cliCommand(io);
  return cli.startsWith("npx ") ? releaseOf(packageVersion()).cli : cli;
}

export async function createContext(
  io: CliIo,
  options: { dir?: string; json?: boolean; cwd?: string },
): Promise<CommandContext> {
  const dir = options.dir ?? io.env.AFTERCHECK_DIR;
  const where = { cwd: options.cwd ?? io.cwd, dir, env: io.env };
  const store = await resolveStore(where);
  await rememberRepo(store, io.env).catch(() => undefined); // Only for `next`; a read-only home must not stop the command.
  const useColor = io.isTTY && !io.env.NO_COLOR && !options.json;
  return {
    io,
    store,
    today: localDate(io.now),
    json: options.json ?? false,
    storeForNew: () => resolveStore({ ...where, forNew: true }),
    cli: cliCommand(io),
    load: () => loadFollowups(store),
    out: (text) => io.stdout(`${text}\n`),
    err: (text) => io.stderr(`${text}\n`),
    printJson: (value) => io.stdout(`${JSON.stringify(value, null, 2)}\n`),
    style: (text, ...styles) =>
      useColor ? styles.reduce((acc, style) => `\u001b[${ANSI[style][0]}m${acc}\u001b[${ANSI[style][1]}m`, text) : text,
  };
}

/** A path as people type it: relative to here, or from ~ when it's elsewhere. */
export function relativePath(context: CommandContext, file: string): string {
  const relative = path.relative(context.io.cwd, file) || file;
  const home = homeOf(context.io.env);
  return relative.startsWith("..") && home && file.startsWith(home + path.sep) ? `~${file.slice(home.length)}` : relative;
}

/** What to do with a changed file: commit it, unless it's in the private store. */
export function savedHint(context: CommandContext, store: Store, file: string, why: string): string {
  return store.isPrivate ? `Kept privately in ${relativePath(context, path.dirname(file))}, only on this machine.` : `Commit ${relativePath(context, file)}${why}.`;
}
