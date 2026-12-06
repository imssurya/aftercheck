#!/usr/bin/env node
import { text } from "node:stream/consumers";
import { main } from "./cli/main.js";

function now(): Date {
  // AFTERCHECK_NOW pins the clock (ISO datetime) for demos and tests.
  const pinned = process.env.AFTERCHECK_NOW;
  const parsed = pinned ? new Date(pinned) : undefined;
  return parsed && !Number.isNaN(parsed.getTime()) ? parsed : new Date();
}

process.exitCode = await main(process.argv.slice(2), {
  stdout: (chunk) => process.stdout.write(chunk),
  stderr: (chunk) => process.stderr.write(chunk),
  readStdin: () => text(process.stdin),
  cwd: process.cwd(),
  env: process.env,
  now: now(),
  fetch: globalThis.fetch,
  isTTY: Boolean(process.stdout.isTTY),
  argv1: process.argv[1],
});
