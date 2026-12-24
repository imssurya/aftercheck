// Packs the package and runs it through `npx` in a fresh git repo, the way
// users will: add, due, hook session-start, and an MCP handshake.
// Needs the npm registry for yaml and zod. Run: npm run build && npm run smoke
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
// npm and npx are .cmd files on Windows, which Node can only start through a shell. No argument here needs more than quotes.
const shell = process.platform === "win32";
const words = (args) => (shell ? args.map((arg) => (/[\s]/.test(arg) ? `"${arg}"` : arg)) : args);
const work = mkdtempSync(path.join(tmpdir(), "aftercheck-smoke-"));
const repo = path.join(work, "repo");
mkdirSync(path.join(repo, ".git"), { recursive: true });
// Every command below inherits this, so a private store on this machine is never read or written.
process.env.AFTERCHECK_HOME = path.join(work, "no-private-store");

function step(name, fn) {
  process.stdout.write(`- ${name} … `);
  const result = fn();
  process.stdout.write("ok\n");
  return result;
}

try {
  const tarball = step("npm pack", () => {
    const out = execFileSync("npm", words(["pack", "--json", "--pack-destination", work]), { cwd: root, encoding: "utf8", shell });
    const [info] = JSON.parse(out);
    const files = info.files.map((file) => file.path);
    for (const needed of [
      "dist/cli.js",
      "schema/followup.schema.json",
      "snippets/agents.md",
      "examples/github-workflow.yml",
      "claude-plugin/scripts/stop-guard.mjs",
      "board/index.html",
      "board/icon.svg",
      "menubar/AftercheckBar.swift",
      "menubar/icon.svg",
      "menubar/app-icon.png",
    ]) {
      if (!files.includes(needed)) throw new Error(`${needed} is missing from the package`);
    }
    if (files.some((file) => file.startsWith("tests/") || file.startsWith("src/"))) throw new Error("tests or src leaked into the package");
    return path.join(work, info.filename);
  });
  const npx = (args, input) =>
    execFileSync("npx", words(["--yes", `--package=${tarball}`, "aftercheck", ...args]), {
      shell,
      cwd: repo,
      encoding: "utf8",
      input,
      env: { ...process.env, AFTERCHECK_NOW: "2026-12-06T09:00:00Z" },
    });

  step("npx aftercheck --version", () => {
    if (!/^\d+\.\d+\.\d+/.test(npx(["--version"]))) throw new Error("no version");
  });
  step("npx aftercheck add", () => {
    npx(["add", "Smoke test", "--due", "today", "--expect", "It works", "--item", "Look at it"]);
  });
  step("npx aftercheck due", () => {
    const out = npx(["due"]);
    if (!out.includes("1 follow-up is due")) throw new Error(out);
  });
  step("npx aftercheck hook session-start", () => {
    const out = JSON.parse(npx(["hook", "session-start"]));
    if (!out.systemMessage.includes("Smoke test")) throw new Error(JSON.stringify(out));
  });
  step("npx aftercheck next", () => {
    const out = npx(["next"]);
    if (!out.includes("Smoke test")) throw new Error(out);
  });
  step("npx aftercheck board --serve starts, and stops with its stdin", () => {
    const out = npx(["board", "--serve"], "");
    if (!/^http:\/\/127\.0\.0\.1:\d+\/#[\w-]{32}\n$/.test(out)) throw new Error(out);
  });
  step("npx aftercheck validate", () => {
    npx(["validate"]);
  });
  step("npx aftercheck init (Claude Code) writes a working guard", () => {
    const plan = JSON.parse(npx(["init", "--agents", "claude", "--json"]));
    if (!plan.changes.some((item) => item.file === ".claude/hooks/aftercheck-guard.mjs" && item.action === "create")) {
      throw new Error(JSON.stringify(plan.changes));
    }
    // A fresh project: this repo already has a follow-up written seconds ago, which the guard would count.
    const fresh = path.join(work, "fresh");
    mkdirSync(path.join(fresh, ".aftercheck"), { recursive: true });
    const out = execFileSync(process.execPath, [path.join(repo, ".claude/hooks/aftercheck-guard.mjs")], {
      cwd: fresh,
      encoding: "utf8",
      input: JSON.stringify({ last_assistant_message: "Shipped. Check the error rate in 3 days.", cwd: fresh }),
    });
    if (!out.includes('"decision":"block"')) throw new Error(`guard did not block: ${out}`);
  });
  step("npx aftercheck hook stop", () => {
    const out = npx(["hook", "stop"], JSON.stringify({ last_assistant_message: "All done.", cwd: repo }));
    if (out !== "") throw new Error(out);
  });
  await new Promise((resolve, reject) => {
    process.stdout.write("- npx aftercheck mcp (initialize + tools/list) … ");
    const child = spawn("npx", words(["--yes", `--package=${tarball}`, "aftercheck", "mcp"]), { cwd: repo, shell });
    let output = "";
    let names = "";
    child.stdout.on("data", (chunk) => {
      output += chunk;
      const lines = output.trim().split("\n");
      if (lines.length >= 2) {
        const list = JSON.parse(lines[1]);
        names = list.result.tools.map((tool) => tool.name).join(",");
        child.stdin.end(); // It stops by itself then. Killing it would only stop the shell around it on Windows.
      }
    });
    child.on("close", () => {
      if (names !== "add_followup,list_due,run_check,record_result,close_followup,past_results") return reject(new Error(names || output));
      process.stdout.write("ok\n");
      return resolve();
    });
    child.on("error", reject);
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } })}\n`);
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`);
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" })}\n`);
  });
  console.log("Smoke test passed.");
} finally {
  // Windows holds on to a folder for a moment after the last program in it has stopped.
  rmSync(work, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
}
