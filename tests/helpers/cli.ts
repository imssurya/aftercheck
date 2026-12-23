import { main } from "../../src/cli/main.js";

export interface CliRun {
  code: number;
  stdout: string;
  stderr: string;
}

export interface CliOptions {
  cwd: string;
  now?: Date;
  env?: Record<string, string | undefined>;
  fetch?: typeof fetch;
  stdin?: string;
  ask?: (question: string) => Promise<string>;
}

/** Runs the CLI in-process with fake IO. */
export async function runCli(args: readonly string[], options: CliOptions): Promise<CliRun> {
  let stdout = "";
  let stderr = "";
  const code = await main(args, {
    stdout: (text) => {
      stdout += text;
    },
    stderr: (text) => {
      stderr += text;
    },
    readStdin: () => Promise.resolve(options.stdin ?? ""),
    ask: options.ask,
    cwd: options.cwd,
    env: options.env ?? {},
    now: options.now ?? new Date("2026-12-06T09:00:00Z"),
    fetch: options.fetch ?? globalThis.fetch,
    isTTY: false,
    argv1: "/usr/local/lib/node_modules/aftercheck/dist/cli.js",
  });
  return { code, stdout, stderr };
}
