#!/usr/bin/env node
import { createInterface } from "node:readline/promises";
import { text } from "node:stream/consumers";
import { main } from "./cli/main.js";
import { runProgram } from "./cli/run-program.js";

function now(): Date {
  // AFTERCHECK_NOW pins the clock (ISO datetime) for demos and tests.
  const pinned = process.env.AFTERCHECK_NOW;
  const parsed = pinned ? new Date(pinned) : undefined;
  return parsed && !Number.isNaN(parsed.getTime()) ? parsed : new Date();
}

async function ask(question: string): Promise<string> {
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await terminal.question(question);
  } finally {
    terminal.close();
  }
}

process.exitCode = await main(process.argv.slice(2), {
  stdout: (chunk) => process.stdout.write(chunk),
  stderr: (chunk) => process.stderr.write(chunk),
  readStdin: () => text(process.stdin),
  ask: process.stdin.isTTY ? ask : undefined,
  run: runProgram,
  cwd: process.cwd(),
  env: process.env,
  now: now(),
  fetch: globalThis.fetch,
  isTTY: Boolean(process.stdout.isTTY),
  argv1: process.argv[1],
});
