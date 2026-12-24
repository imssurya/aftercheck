import { main } from "../../src/cli/main.js";
import type { RunProgram } from "../../src/setup/connect.js";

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
  run?: RunProgram;
  isTTY?: boolean;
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
    run: options.run ?? ((program) => ({ ok: false, stdout: "", stderr: `${program}: not in tests` })),
    cwd: options.cwd,
    // A beta says "npx aftercheck@next"; the tests are about the rest of the text.
    env: { AFTERCHECK_CLI: "npx aftercheck", ...options.env },
    now: options.now ?? new Date("2026-12-06T09:00:00Z"),
    fetch: options.fetch ?? globalThis.fetch,
    isTTY: options.isTTY ?? false,
    argv1: "/usr/local/lib/node_modules/aftercheck/dist/cli.js",
  });
  return { code, stdout, stderr };
}
