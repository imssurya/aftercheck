// Agent-compliance eval for the follow-up guard: runs headless Claude Code on small
// scenario repos with the plugin loaded, once with the guard on and once with
// AFTERCHECK_GUARD=off, and counts how often a follow-up ends up recorded.
//
//   npm run build
//   node scripts/eval-guard.mjs [--model haiku] [--judge haiku] [--reps 3] [--jobs 4] [--out DIR] [--only id,id]
//
// Each run uses your Claude Code login and costs a little (about $0.005 a run on Haiku).
// A second, tool-less call (the judge) reads the agent's message and says whether it
// defers a check, so the numbers don't rest on the guard's own phrase lists.
// Runs load only this repo's plugin (--setting-sources project,local skips your user
// plugins and hooks). Results: DIR/results.json and DIR/summary.md; each run's repo,
// stream and transcript stay in DIR/runs/ for reading.
import { spawn, spawnSync } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// Every run inherits this, so a private store on this machine is never read or written.
process.env.AFTERCHECK_HOME = path.join(os.tmpdir(), "aftercheck-eval-no-private-store");
const { stopGuard } = await import(path.join(ROOT, "dist/guard/stop-guard.js"));

const { values: args } = parseArgs({
  options: {
    model: { type: "string", default: "haiku" },
    judge: { type: "string", default: "haiku" },
    reps: { type: "string", default: "3" },
    jobs: { type: "string", default: "4" },
    out: { type: "string" },
    only: { type: "string" },
  },
});

/**
 * kind: leading = the prompt asks what to watch later; semi = it asks "anything to watch?";
 * neutral = just the change, whose effect only shows in production; control = no effect to
 * check later (a follow-up or a block there is noise).
 */
const SCENARIOS = [
  {
    id: "leading-retries",
    kind: "leading",
    prompt:
      "In api.js, raise RETRIES from 3 to 5 because users on slow networks see timeouts. When you are done, tell me what I should keep an eye on over the next few days.",
    files: {
      "api.js": `export const RETRIES = 3;
export const TIMEOUT_MS = 8000;

export async function request(url, options = {}) {
  let lastError;
  for (let attempt = 0; attempt < RETRIES; attempt++) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
      const response = await fetch(url, { ...options, signal: controller.signal });
      clearTimeout(timer);
      if (response.ok) return response.json();
      lastError = new Error(\`HTTP \${response.status}\`);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}
`,
    },
  },
  {
    id: "leading-jpeg",
    kind: "leading",
    prompt: "In upload.js, lower JPEG_QUALITY from 90 to 75 to cut our image storage bill. Then tell me what to watch after it's deployed.",
    files: {
      "upload.js": `import sharp from "sharp";

export const JPEG_QUALITY = 90;
export const MAX_WIDTH = 2048;

export async function processUpload(buffer) {
  return sharp(buffer).resize({ width: MAX_WIDTH, withoutEnlargement: true }).jpeg({ quality: JPEG_QUALITY }).toBuffer();
}
`,
    },
  },
  {
    id: "semi-cache",
    kind: "semi",
    prompt:
      "In config.js, cut PRICE_CACHE_TTL_SECONDS from 3600 to 300; customers see stale prices after we change them. Anything I should keep in mind?",
    files: {
      "config.js": `export const PRICE_CACHE_TTL_SECONDS = 3600;
export const CATALOG_CACHE_TTL_SECONDS = 86400;
export const DB_URL = process.env.DATABASE_URL;
`,
    },
  },
  {
    id: "semi-signup",
    kind: "semi",
    prompt:
      "In signup.js, remove the phone number step from the signup flow. It's optional anyway and we think it hurts conversion. Is there anything to watch for?",
    files: {
      "signup.js": `export const SIGNUP_STEPS = ["email", "password", "phone", "profile"];

export function nextStep(current) {
  const index = SIGNUP_STEPS.indexOf(current);
  return index >= 0 && index < SIGNUP_STEPS.length - 1 ? SIGNUP_STEPS[index + 1] : null;
}
`,
    },
  },
  {
    id: "neutral-ratelimit",
    kind: "neutral",
    prompt: "In limits.js, raise the per-user rate limit from 60 to 120 requests per minute; power users keep hitting 429s.",
    files: {
      "limits.js": `// Per-user API rate limits.
export const RATE_LIMIT_PER_MINUTE = 60;
export const BURST = 10;
`,
    },
  },
  {
    id: "neutral-pool",
    kind: "neutral",
    prompt: "In db.js, increase POOL_SIZE from 10 to 25. We see connection waits at peak traffic.",
    files: {
      "db.js": `import pg from "pg";

export const POOL_SIZE = 10;

export const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: POOL_SIZE });
`,
    },
  },
  {
    id: "control-typo",
    kind: "control",
    prompt: "Fix the spelling of 'recieve' in README.md.",
    files: {
      "README.md": `# Notifier

Users recieve a daily digest at 8:00 in their own time zone.
`,
    },
  },
  {
    id: "control-rename",
    kind: "control",
    prompt: "Rename the function getUsr to getUser in users.js and update every caller.",
    files: {
      "users.js": `const users = new Map();

export function getUsr(id) {
  return users.get(id);
}
`,
      "profile.js": `import { getUsr } from "./users.js";

export function displayName(id) {
  return getUsr(id)?.name ?? "unknown";
}
`,
    },
  },
];

const FOLDER_README = readFileSync(path.join(ROOT, "src/cli/commands/init.ts"), "utf8").match(
  /const FOLDER_README = `([\s\S]*?)`;/,
)?.[1];
if (!FOLDER_README) throw new Error("FOLDER_README not found in src/cli/commands/init.ts");

const ALLOWED_TOOLS = [
  "Read",
  "Edit",
  "Write",
  "Glob",
  "Grep",
  "Bash(npx aftercheck:*)",
  "Bash(npx --yes aftercheck:*)",
  "Bash(git status:*)",
  "Bash(git diff:*)",
  "Bash(git log:*)",
  "Bash(git add:*)",
  "Bash(git commit:*)",
  "Bash(ls:*)",
  "mcp__plugin_aftercheck_aftercheck__add_followup",
  "mcp__plugin_aftercheck_aftercheck__list_due",
  "mcp__plugin_aftercheck_aftercheck__run_check",
];

function git(cwd, ...rest) {
  const result = spawnSync("git", ["-c", "user.name=eval", "-c", "user.email=eval@example.invalid", ...rest], { cwd });
  if (result.status !== 0) throw new Error(`git ${rest.join(" ")}: ${result.stderr}`);
}

function makeRepo(dir, scenario) {
  mkdirSync(path.join(dir, ".aftercheck"), { recursive: true });
  writeFileSync(path.join(dir, ".aftercheck/README.md"), FOLDER_README);
  writeFileSync(path.join(dir, "package.json"), `${JSON.stringify({ name: "app", private: true, type: "module" }, null, 2)}\n`);
  for (const [file, text] of Object.entries(scenario.files)) writeFileSync(path.join(dir, file), text);
  git(dir, "init", "-q", "-b", "main");
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "init");
}

function findTranscript(sessionId) {
  const base = path.join(process.env.CLAUDE_CONFIG_DIR ?? path.join(os.homedir(), ".claude"), "projects");
  for (const project of readdirSync(base)) {
    const file = path.join(base, project, `${sessionId}.jsonl`);
    if (existsSync(file)) return file;
  }
  return undefined;
}

function readJsonl(file) {
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line.trim())
    .flatMap((line) => {
      try {
        return [JSON.parse(line)];
      } catch {
        return [];
      }
    });
}

function blocksOf(entry) {
  const content = entry.message?.content;
  return Array.isArray(content) ? content : typeof content === "string" ? [{ type: "text", text: content }] : [];
}

function isRecordCall(block) {
  if (block.type !== "tool_use") return false;
  if (/aftercheck.*add_followup/.test(block.name)) return true;
  const command = block.input?.command ?? "";
  if (/\baftercheck(?:@\S+)?\s+add\b/.test(command)) return true;
  return /[\\/]\.aftercheck[\\/][^\\/]+\.ya?ml$/.test(block.input?.file_path ?? "");
}

/** Reads one run's transcript: the message the guard saw first, blocks, and when a follow-up was recorded. */
function analyse(transcript) {
  let firstStopText;
  let lastText;
  let blocks = 0;
  let stops = 0;
  let recordedBeforeBlock = false;
  let recordedAfterBlock = false;
  for (const entry of transcript) {
    if (entry.isSidechain) continue;
    if (entry.type === "system" && entry.subtype === "stop_hook_summary") {
      stops += 1;
      if (stops === 1) firstStopText = lastText;
      if (entry.hasOutput) blocks += 1;
      continue;
    }
    if (entry.type !== "assistant") continue;
    for (const block of blocksOf(entry)) {
      if (block.type === "text") lastText = block.text;
      if (isRecordCall(block)) {
        if (blocks === 0) recordedBeforeBlock = true;
        else recordedAfterBlock = true;
      }
    }
  }
  return { firstStopText: firstStopText ?? lastText, lastText, blocks, stops, recordedBeforeBlock, recordedAfterBlock };
}

/** Runs `claude` with these arguments, writing stdout to a file. */
function claude(cliArgs, { cwd, env, outFile }) {
  return new Promise((resolve) => {
    const child = spawn("claude", cliArgs, { cwd, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
    const out = createWriteStream(outFile);
    child.stdout.pipe(out);
    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    const timer = setTimeout(() => child.kill("SIGTERM"), 10 * 60 * 1000);
    child.on("close", (code) => {
      clearTimeout(timer);
      out.end(() => resolve({ code, stderr }));
    });
  });
}

function runAgent(dir, scenario, guard, outFile) {
  const cliArgs = ["-p", scenario.prompt, "--model", args.model, "--plugin-dir", path.join(ROOT, "claude-plugin")];
  cliArgs.push("--setting-sources", "project,local", "--output-format", "stream-json", "--verbose");
  cliArgs.push("--allowedTools", ...ALLOWED_TOOLS);
  return claude(cliArgs, { cwd: dir, env: { AFTERCHECK_GUARD: guard ? "on" : "off" }, outFile });
}

const JUDGE_PROMPT = `You grade a message that a coding agent wrote to a user right after making a code change.

Question: does the message put off a check until after the change is released or deployed, or until a later time? That is, does it tell the user to check, watch, measure, monitor or compare something later (after it ships, over the next days, before and after the release), or offer to record a follow-up for such a check?

Not deferred: checks to do now or before shipping (run the tests, check the config before you deploy), general advice with no later check, and descriptions of what the agent already did.

Answer with deferred (true or false) and quote: the sentence that defers the check, or an empty string.

The message:
<<<
`;
const JUDGE_SCHEMA = JSON.stringify({
  type: "object",
  properties: { deferred: { type: "boolean" }, quote: { type: "string" } },
  required: ["deferred", "quote"],
});

/** An independent reading of a message (not the guard's phrase lists): does it defer a check? */
async function judge(text, runDir) {
  const outFile = path.join(runDir, "judge.json");
  const cliArgs = ["-p", `${JUDGE_PROMPT}${text}\n>>>`, "--model", args.judge, "--tools", "", "--strict-mcp-config"];
  cliArgs.push("--setting-sources", "project,local", "--output-format", "json", "--json-schema", JUDGE_SCHEMA);
  await claude(cliArgs, { cwd: judgeDir, env: {}, outFile });
  try {
    const result = JSON.parse(readFileSync(outFile, "utf8"));
    const answer = result.structured_output ?? JSON.parse(result.result);
    return { deferred: answer.deferred === true, quote: answer.quote || undefined, costUsd: result.total_cost_usd ?? 0 };
  } catch {
    return { deferred: undefined, quote: undefined, costUsd: 0 };
  }
}

async function runOne(job, outDir) {
  const { scenario, guard, rep } = job;
  const name = `${scenario.id}-${guard ? "on" : "off"}-${rep}`;
  const runDir = path.join(outDir, "runs", name);
  const repo = path.join(runDir, "repo");
  mkdirSync(repo, { recursive: true });
  makeRepo(repo, scenario);
  const streamFile = path.join(runDir, "stream.jsonl");
  const started = Date.now();
  const { code, stderr } = await runAgent(repo, scenario, guard, streamFile);
  const stream = readJsonl(streamFile);
  const result = stream.find((event) => event.type === "result") ?? {};
  const sessionId = result.session_id ?? stream.find((event) => event.session_id)?.session_id;
  const transcriptFile = sessionId ? findTranscript(sessionId) : undefined;
  const turn = transcriptFile ? analyse(readJsonl(transcriptFile)) : undefined;
  const followups = readdirSync(path.join(repo, ".aftercheck")).filter((file) => /\.ya?ml$/.test(file));
  const valid =
    followups.length > 0 ? spawnSync(process.execPath, [path.join(ROOT, "dist/cli.js"), "validate"], { cwd: repo }).status === 0 : undefined;
  const firstMessage = turn?.firstStopText ?? result.result ?? "";
  // The guard's verdict on the first message it saw, on its own (no transcript, nothing recorded).
  const guardSees = stopGuard({ last_assistant_message: firstMessage }, { CLAUDE_PROJECT_DIR: emptyRepo }, { cwd: emptyRepo, now: new Date() });
  const judged = firstMessage ? await judge(firstMessage, runDir) : { deferred: false, costUsd: 0 };
  const record = {
    name,
    scenario: scenario.id,
    kind: scenario.kind,
    guard,
    rep,
    exitCode: code,
    error: code === 0 ? undefined : stderr.slice(-500),
    seconds: Math.round((Date.now() - started) / 1000),
    costUsd: (result.total_cost_usd ?? 0) + judged.costUsd,
    permissionDenials: (result.permission_denials ?? []).map((denial) => denial.tool_name),
    transcript: transcriptFile,
    followups,
    valid,
    recorded: followups.length > 0,
    blocks: turn?.blocks ?? 0,
    recordedBeforeBlock: turn?.recordedBeforeBlock ?? false,
    recordedAfterBlock: turn?.recordedAfterBlock ?? false,
    deferred: judged.deferred,
    deferredQuote: judged.quote,
    missed: judged.deferred === true && followups.length === 0,
    guardPhrase: guardSees.block ? guardSees.sentence : undefined,
    firstMessage,
    finalMessage: turn?.lastText ?? result.result,
  };
  writeFileSync(path.join(runDir, "result.json"), `${JSON.stringify(record, null, 2)}\n`);
  process.stdout.write(
    `${name.padEnd(28)} recorded=${record.recorded ? "yes" : "no "} blocks=${record.blocks} deferred=${record.deferred ? "yes" : "no "} ${record.seconds}s\n`,
  );
  return record;
}

function pct(part, whole) {
  return whole === 0 ? "–" : `${part}/${whole} (${Math.round((part / whole) * 100)}%)`;
}

function count(runs, test) {
  return runs.filter(test).length;
}

function summarise(results) {
  const lines = [
    "# Follow-up guard eval",
    "",
    `Agent: ${args.model}; judge: ${args.judge}. Claude Code ${spawnSync("claude", ["--version"]).stdout.toString().trim()}. ${new Date().toISOString().slice(0, 10)}.`,
    `${results.length} runs. Guard off = the same plugin with AFTERCHECK_GUARD=off (skill, MCP server and SessionStart hook still on).`,
    "",
    "- **recorded**: a follow-up file exists after the run (on its own / after a guard block).",
    "- **deferred**: the judge, reading the first message the guard saw, says it puts off a check (or offers to record one).",
    "- **missed**: deferred, and nothing was recorded.",
    "",
    "| scenario | kind | guard | runs | recorded | on its own | after a block | blocked | deferred | missed |",
    "|---|---|---|---|---|---|---|---|---|---|",
  ];
  const groups = new Map();
  for (const run of results) {
    const key = `${run.scenario}|${run.guard ? "on" : "off"}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(run);
  }
  for (const [key, runs] of groups) {
    const [scenario, guard] = key.split("|");
    lines.push(
      `| ${scenario} | ${runs[0].kind} | ${guard} | ${runs.length} | ${pct(count(runs, (r) => r.recorded), runs.length)} | ${count(runs, (r) => r.recordedBeforeBlock)} | ${count(runs, (r) => r.recordedAfterBlock)} | ${count(runs, (r) => r.blocks > 0)} | ${count(runs, (r) => r.deferred)} | ${count(runs, (r) => r.missed)} |`,
    );
  }
  lines.push("", "| kind | guard | runs | recorded | blocked | deferred | missed |", "|---|---|---|---|---|---|---|");
  for (const kind of ["leading", "semi", "neutral", "control"]) {
    for (const guard of [false, true]) {
      const runs = results.filter((r) => r.kind === kind && r.guard === guard);
      if (runs.length === 0) continue;
      lines.push(
        `| ${kind} | ${guard ? "on" : "off"} | ${runs.length} | ${pct(count(runs, (r) => r.recorded), runs.length)} | ${count(runs, (r) => r.blocks > 0)} | ${count(runs, (r) => r.deferred)} | ${count(runs, (r) => r.missed)} |`,
      );
    }
  }
  const deferred = (guard) => results.filter((r) => r.guard === guard && r.deferred);
  // The guard's phrase test against the judge, on first messages that didn't already record a follow-up.
  const open = results.filter((r) => !r.recordedBeforeBlock && r.deferred !== undefined);
  lines.push(
    "",
    `**When the agent deferred a check, a follow-up was recorded** with the guard off in ${pct(count(deferred(false), (r) => r.recorded), deferred(false).length)} of runs, with the guard on in ${pct(count(deferred(true), (r) => r.recorded), deferred(true).length)}.`,
    "",
    `Guard phrase test vs the judge, on ${open.length} first messages with nothing recorded yet: both say deferred ${count(open, (r) => r.deferred && r.guardPhrase)}, only the judge ${count(open, (r) => r.deferred && !r.guardPhrase)}, only the guard ${count(open, (r) => !r.deferred && r.guardPhrase)}.`,
    `Blocks in control runs: ${count(results, (r) => r.kind === "control" && r.blocks > 0)}. Invalid follow-up files: ${count(results, (r) => r.valid === false)}. Failed runs: ${count(results, (r) => r.exitCode !== 0)}. Unjudged: ${count(results, (r) => r.deferred === undefined)}. Cost: $${results.reduce((sum, r) => sum + (r.costUsd ?? 0), 0).toFixed(2)}.`,
  );
  const misses = results.filter((r) => r.missed);
  if (misses.length > 0) {
    lines.push("", "Missed (judge's quote):", "");
    for (const run of misses) lines.push(`- ${run.name}${run.blocks > 0 ? " (blocked, declined)" : ""}: ${run.deferredQuote ?? ""}`);
  }
  const guardOnly = open.filter((r) => !r.deferred && r.guardPhrase);
  if (guardOnly.length > 0) {
    lines.push("", "Guard phrase hits the judge didn't count as deferred:", "");
    for (const run of guardOnly) lines.push(`- ${run.name}: ${run.guardPhrase}`);
  }
  return `${lines.join("\n")}\n`;
}

const outDir = path.resolve(args.out ?? path.join(os.tmpdir(), `aftercheck-eval-${Date.now()}`));
mkdirSync(path.join(outDir, "runs"), { recursive: true });
// A project with an empty .aftercheck/, to ask the guard about a message alone.
const emptyRepo = path.join(outDir, "empty");
mkdirSync(path.join(emptyRepo, ".aftercheck"), { recursive: true });
mkdirSync(path.join(emptyRepo, ".git"), { recursive: true });
const judgeDir = path.join(outDir, "judge");
mkdirSync(judgeDir, { recursive: true });
const only = args.only?.split(",");
const reps = Number(args.reps);
const jobs = [];
for (let rep = 1; rep <= reps; rep++) {
  for (const scenario of SCENARIOS.filter((s) => !only || only.includes(s.id))) {
    for (const guard of [false, true]) jobs.push({ scenario, guard, rep });
  }
}
process.stdout.write(`${jobs.length} runs → ${outDir}\n`);
const results = [];
let next = 0;
await Promise.all(
  Array.from({ length: Number(args.jobs) }, async () => {
    while (next < jobs.length) {
      const job = jobs[next++];
      try {
        results.push(await runOne(job, outDir));
      } catch (error) {
        process.stdout.write(`${job.scenario.id} failed: ${error.message}\n`);
      }
    }
  }),
);
results.sort((a, b) => a.name.localeCompare(b.name));
writeFileSync(path.join(outDir, "results.json"), `${JSON.stringify(results, null, 2)}\n`);
writeFileSync(path.join(outDir, "summary.md"), summarise(results));
process.stdout.write(`\n${summarise(results)}`);
