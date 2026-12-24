import { spawnSync } from "node:child_process";
import type { SpawnSyncOptionsWithStringEncoding } from "node:child_process";
import type { ProgramResult } from "../setup/connect.js";

/** Runs a program without a terminal, and waits for it. Installing a plugin downloads it, which can take a while. */
export function runProgram(program: string, args: readonly string[]): ProgramResult {
  const options: SpawnSyncOptionsWithStringEncoding = { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 180_000, maxBuffer: 32 * 1024 * 1024 };
  // Node can start a .cmd file only through a shell. Every argument here is a fixed word or a checked name.
  const { status, stdout, stderr, error } =
    process.platform === "win32" && program.endsWith(".cmd")
      ? spawnSync([program, ...args].map((part) => (/[\s&()]/.test(part) ? `"${part}"` : part)).join(" "), { ...options, shell: true })
      : spawnSync(program, args, options);
  return { ok: status === 0, stdout: stdout ?? "", stderr: stderr || (error?.message ?? "") };
}
