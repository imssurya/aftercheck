/** The guard with Codex, Gemini CLI and Antigravity: what their hooks send, what they want back, and their session files. */
import { execFileSync } from "node:child_process";
import { utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { callsRecordFollowup, hookOutput, parseInput, readTurn, shouldRemind, stopGuard } from "../../src/guard/stop-guard.js";
import type { GuardDecision, HookFormat } from "../../src/guard/stop-guard.js";
import { tempFolder, tempRepo } from "../helpers/temp.js";

const NOW = new Date("2026-12-06T10:30:00Z");
const SAYS = "Merged. Check the error rate in 3 days.";
const lines = (...entries: unknown[]): string => entries.map((entry) => JSON.stringify(entry)).join("\n");

/** One turn, as each agent writes it down. `call` is a tool call the agent made in it. */
const SESSIONS: Record<Exclude<HookFormat, "claude">, (at: string, says: string, call?: { name: string; args: unknown }) => string> = {
  codex: (at, says, call) =>
    lines(
      { timestamp: at, type: "event_msg", payload: { type: "task_started", turn_id: "t" } },
      { timestamp: at, type: "turn_context", payload: { cwd: "/work" } },
      { timestamp: at, type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "Merge it" }] } },
      ...(call ? [{ timestamp: at, type: "response_item", payload: { type: "function_call", name: call.name, arguments: JSON.stringify(call.args) } }] : []),
      { timestamp: at, type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: says }] } },
    ),
  gemini: (at, says, call) =>
    lines(
      { id: "u", timestamp: at, type: "user", content: [{ text: "Merge it" }] },
      { id: "g", timestamp: at, type: "gemini", content: says, toolCalls: call ? [{ ...call, result: [] }] : [] },
      { id: "i", timestamp: at, type: "info", content: "note" },
    ),
  antigravity: (at, says, call) =>
    lines(
      { type: "USER_INPUT", source: "USER_EXPLICIT", created_at: at, content: "Merge it" },
      { type: "PLANNER_RESPONSE", source: "MODEL", created_at: at, tool_calls: [call ?? { name: "view_file", args: {} }] },
      { type: "GENERIC", source: "MODEL", created_at: at, content: "tool output" },
      { type: "PLANNER_RESPONSE", source: "MODEL", created_at: at, content: says },
    ),
};

/** The end-of-turn hook's input, as each agent sends it. */
const INPUTS: Record<Exclude<HookFormat, "claude">, (cwd: string, transcript: string, again: boolean) => Record<string, unknown>> = {
  codex: (cwd, transcript, again) => ({ hook_event_name: "Stop", cwd, transcript_path: transcript, last_assistant_message: SAYS, stop_hook_active: again, turn_id: "t" }),
  gemini: (cwd, transcript, again) => ({ hook_event_name: "AfterAgent", cwd, transcript_path: transcript, prompt: "Merge it", prompt_response: SAYS, stop_hook_active: again }),
  // It doesn't say what the last message was, so the guard reads that from the session file.
  antigravity: (cwd, transcript, again) => ({
    hookEventName: "Stop",
    cwd,
    workspacePaths: [cwd],
    transcriptPath: transcript,
    continuationActive: again,
    terminationReason: "NO_TOOL_CALL",
    conversationId: "c",
    rootConversationId: "c",
  }),
};

const FORMATS = ["codex", "gemini", "antigravity"] as const;

async function decide(format: (typeof FORMATS)[number], options: { call?: { name: string; args: unknown }; again?: boolean; input?: object } = {}): Promise<GuardDecision> {
  const repo = await tempRepo({ ".aftercheck/README.md": "x", "session.jsonl": SESSIONS[format]("2026-12-06T10:00:00Z", SAYS, options.call) });
  const input = { ...INPUTS[format](repo, path.join(repo, "session.jsonl"), options.again ?? false), ...options.input };
  return stopGuard(parseInput(JSON.stringify(input)), { CLAUDE_PROJECT_DIR: "/somewhere/else" }, { cwd: "/", now: NOW, format });
}

describe.each(FORMATS)("the guard with %s", (format) => {
  it("steps in once, and never while the agent is already going on because of it", async () => {
    expect(await decide(format)).toMatchObject({ block: true, sentence: "Check the error rate in 3 days." });
    expect(await decide(format, { again: true })).toMatchObject({ block: false });
  });

  it("answers in the agent's own words", async () => {
    const decision = await decide(format);
    const answer = JSON.parse(hookOutput(decision, format));
    expect(answer.decision).toBe({ codex: "block", gemini: "deny", antigravity: "continue" }[format]);
    expect(answer.reason).toContain("add_followup");
    expect(JSON.stringify(answer)).not.toContain("Claude");
    expect(hookOutput({ block: false, why: "" }, format)).toBe("");
  });

  it("stays quiet when the follow-up was recorded in the turn", async () => {
    expect(await decide(format, { call: { name: "mcp_aftercheck_add_followup", args: {} } })).toMatchObject({ block: false, why: "a follow-up was recorded in this turn" });
    expect(await decide(format, { call: { name: "shell", args: { command: "npx --yes aftercheck@0 add 'Errors' --due 3d" } } })).toMatchObject({ block: false });
  });

  it("counts a follow-up file written since the turn began, however long ago that was", async () => {
    const repo = await tempRepo({ ".aftercheck/2026-12-06-x.yml": "title: x\n", "session.jsonl": SESSIONS[format]("2026-12-06T10:00:00Z", SAYS) });
    const run = (): GuardDecision =>
      stopGuard(parseInput(JSON.stringify(INPUTS[format](repo, path.join(repo, "session.jsonl"), false))), {}, { cwd: "/", now: NOW, format });
    await utimes(path.join(repo, ".aftercheck/2026-12-06-x.yml"), NOW, new Date("2026-12-06T10:05:00Z"));
    expect(run()).toMatchObject({ block: false, why: "a follow-up file changed in this turn" });
    await utimes(path.join(repo, ".aftercheck/2026-12-06-x.yml"), NOW, new Date("2026-12-06T09:55:00Z"));
    expect(run().block).toBe(true);
  });
});

describe("session files of other agents", () => {
  it("reads only the last turn", () => {
    for (const format of FORMATS) {
      const earlier = SESSIONS[format]("2026-12-06T09:00:00Z", "Recorded.", { name: "mcp__aftercheck__add_followup", args: {} });
      const turn = readTurn(`${earlier}\n${SESSIONS[format]("2026-12-06T10:00:00Z", SAYS)}\n{"cut`, format);
      expect(turn).toEqual({ startedAt: new Date("2026-12-06T10:00:00Z"), recorded: false, scheduled: false, lastText: SAYS });
    }
  });

  it("survives a format it doesn't know", () => {
    const strange = lines({ type: "USER_INPUT" }, { type: "user", timestamp: 5 }, { type: "event_msg" }, { type: "response_item", payload: [] }, []);
    for (const format of FORMATS) expect(readTurn(strange, format)).toMatchObject({ recorded: false });
  });

  it("tells recording from reading about it", () => {
    expect(callsRecordFollowup(JSON.stringify({ name: "add_followup", namespace: "mcp__aftercheck" }))).toBe(true);
    expect(callsRecordFollowup(JSON.stringify({ input: 'await tools.exec_command({cmd: "npx aftercheck add x"})' }))).toBe(true);
    expect(callsRecordFollowup(JSON.stringify({ command: "npx aftercheck due" }))).toBe(false);
    expect(callsRecordFollowup(JSON.stringify({ name: "add_followup", server: "other" }))).toBe(false);
  });
});

describe("Antigravity's Stop hook", () => {
  it("leaves cancelled turns and subagents alone", async () => {
    expect(await decide("antigravity", { input: { terminationReason: "USER_CANCELED" } })).toEqual({ block: false, why: "the turn was cut short (USER_CANCELED)" });
    expect(await decide("antigravity", { input: { rootConversationId: "main" } })).toEqual({ block: false, why: "a subagent's turn" });
  });

  it("uses the first workspace when there is no working folder", () => {
    expect(parseInput(JSON.stringify({ cwd: "", workspacePaths: ["/work", "/other"] })).cwd).toBe("/work");
    expect(parseInput(JSON.stringify({ cwd: "", workspacePaths: [] })).cwd).toBeUndefined();
  });
});

describe("shouldRemind", () => {
  it("is quick to say no", async () => {
    const env = { HOME: await tempFolder({ ".aftercheck/projects/web-1/2026-12-01-x.yml": "title: x\ndue: 2026-12-09\n" }) };
    const folder = await tempFolder();
    expect(shouldRemind(folder, env, NOW)).toBe(false);
    expect(shouldRemind(folder, env, new Date("2026-12-09T10:00:00Z"))).toBe(true);
    expect(shouldRemind(await tempRepo({ ".aftercheck/README.md": "x" }), env, NOW)).toBe(true);
    expect(shouldRemind(folder, {}, NOW)).toBe(false);
  });
});

/** The compiled script, started the way the agents start it. */
describe("the installed script", () => {
  let script = "";
  beforeAll(() => {
    script = fileURLToPath(new URL("../../claude-plugin/scripts/stop-guard.mjs", import.meta.url));
  });

  function run(args: string[], input: unknown, home: string): string {
    return execFileSync(process.execPath, [script, ...args], { input: JSON.stringify(input), encoding: "utf8", env: { HOME: home, USERPROFILE: home, PATH: process.env.PATH } });
  }

  it("reads --format", async () => {
    const repo = await tempRepo({ ".aftercheck/README.md": "x" });
    const answer = JSON.parse(run(["--format", "gemini"], INPUTS.gemini(repo, "/nope", false), await tempFolder()));
    expect(answer.decision).toBe("deny");
  });

  it("session-start starts aftercheck only when something may be due, and passes the input on", async () => {
    const home = await tempFolder({ "echo.mjs": 'import { text } from "node:stream/consumers"; console.log(process.argv.slice(2).join(" "), JSON.parse(await text(process.stdin)).cwd);\n' });
    const args = ["session-start", "--format", "codex", process.execPath, path.join(home, "echo.mjs")];
    const repo = await tempRepo({ ".aftercheck/README.md": "x" });
    expect(run(args, { cwd: repo }, home)).toBe(`hook session-start --format codex ${repo}\n`);
    expect(run(args, { cwd: await tempFolder() }, home)).toBe("");
    await writeFile(path.join(home, "echo.mjs"), "process.exit(3)");
    expect(run(args, { cwd: repo }, home)).toBe("");
  });
});
