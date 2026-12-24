/** What the end-of-turn hook keeps for "Your turn": what counts as left for the user, and how it's saved. */
import { mkdir, readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { endTurn, findYourTurn, HOOK_FORMATS, isTemporary, parseInput, redact } from "../../src/guard/stop-guard.js";
import type { HookFormat, SessionTurn } from "../../src/guard/stop-guard.js";
import { tempFolder } from "../helpers/temp.js";

const NOW = new Date("2026-12-24T09:00:00Z");

const texts = (message: string): string[] => findYourTurn(message).map(({ text }) => text);

describe("findYourTurn", () => {
  it.each([
    ["a bold heading", "All merged.\n\n**Waiting on you:**\n1. Test the upload on your phone.\n2. Approve the privacy text."],
    ["a heading with #", "## Waiting on you\n\n- Test the upload on your phone.\n- Approve the privacy text."],
    ["a plain line", "Still waiting on you, whenever you're ready:\n\n* Test the upload on your phone.\n* Approve the privacy text."],
    ["a count", "Two things need your answer:\n1. Test the upload on your phone.\n\n2. Approve the privacy text."],
    ["your part", "**Your part**\n- [ ] Test the upload on your phone.\n- [ ] Approve the privacy text.\n\nThe rest is done."],
    ["what you need to do", "**What you need to do before the release**\n1. Test the upload on your phone.\n   - on a slow network\n2. Approve the privacy text."],
    ["a table", "**Left for you**\n\n| # | What | Why |\n|---|---|---|\n| 1 | Test the upload on your phone. | new code |\n| 2 | Approve the privacy text. | legal |"],
    ["finished items", "**Waiting on you:**\n- ~~Rename the key~~\n- [x] Sign in\n- ✅ Pay the bill\n- Test the upload on your phone.\n- Approve the privacy text."],
  ])("finds the list under %s", (_name, message) => {
    expect(texts(message)).toEqual(["Test the upload on your phone.", "Approve the privacy text."]);
  });

  it.each([
    ["nothing is left", "Saved, and nothing is waiting on you:\n- the notes are up to date\n- the branch is pushed"],
    ["a list of what was done", "**What I changed**\n- The upload\n- The privacy text"],
    ["things to know", "What you need to know:\n- It's slower at night"],
    ["someone else's turn", "**Waiting on the maintainers:**\n- PR 12\n- PR 14"],
    ["the machine's turn", "Waiting for your build to finish:\n- iOS\n- Android"],
    ["a quote", "The template says:\n> **Waiting on you:**\n> - Sign here"],
    ["a code block", "Add this:\n```md\n**Waiting on you:**\n- Sign here\n```\nThen commit it."],
    ["an answered heading", "**Waiting on you:** nothing."],
    ["a sentence with a list after it", "I need to say that it is waiting for you to finish. Then it goes on.\n- one"],
  ])("finds nothing in %s", (_name, message) => {
    expect(texts(message)).toEqual([]);
  });

  it("takes what's on the heading's own line", () => {
    expect(texts("**Still waiting on you:** should I start with the first option? It means two more tables.")).toEqual(["should I start with the first option?"]);
  });

  it("shortens an item to what there is to do, and drops the Markdown", () => {
    const item = "1. **Photos:** open the [test page](https://example.com/a) on a phone and look at `three` photos. Is that OK? The page was rebuilt this morning, and the old one is still there under its previous address in case you want to compare them.";
    expect(texts(`Your turn:\n${item}`)).toEqual(["Photos: open the test page on a phone and look at three photos. Is that OK?"]);
    expect(texts(`Your turn:\n- ${"word ".repeat(100)}`)[0]).toHaveLength(241 - 1);
  });

  it("finds the question a message ends on", () => {
    expect(findYourTurn("The branch is ready.\n\nShall I push it to GitHub?")).toEqual([{ kind: "question", text: "Shall I push it to GitHub?" }]);
    expect(findYourTurn("Ready.\n\n**Do you want me to push it?**")).toEqual([{ kind: "question", text: "Do you want me to push it?" }]);
  });

  it.each([
    ["Why did it fail? The key was missing.\n\nIt works now."],
    ["All done.\n\nAnything else?"],
    ["Done.\n\nWhat would you like to do next?"],
    ["Pick one:\n- the first one?\n- or this one?"],
    ["**Waiting on you:** nothing. Keep the laptop plugged in until the upload is done."],
  ])("leaves out %j", (message) => {
    expect(texts(message)).toEqual([]);
  });
});

/** One end of a turn, as each agent's hook sends it. */
const INPUTS: Record<HookFormat, (session: string, cwd: string, says: string, transcript: string) => Record<string, unknown>> = {
  claude: (session, cwd, says, transcript) => ({ session_id: session, cwd, last_assistant_message: says, transcript_path: transcript || undefined }),
  codex: (session, cwd, says, transcript) => ({ session_id: session, cwd, last_assistant_message: says, transcript_path: transcript || undefined, turn_id: "t" }),
  gemini: (session, cwd, says, transcript) => ({ session_id: session, cwd, prompt_response: says, transcript_path: transcript || undefined }),
  antigravity: (session, cwd, _says, transcript) => ({ conversationId: session, rootConversationId: session, workspacePaths: [cwd], transcriptPath: transcript, terminationReason: "NO_TOOL_CALL" }),
};

const SAYS = "Merged.\n\n**Waiting on you:**\n- Test the upload on your phone.\n- Approve the privacy text.";

let base = "";
let env: Record<string, string> = {};

/** Ends a turn in a folder below `base`. */
function end(says: string, options: { format?: HookFormat; session?: string; cwd?: string; again?: boolean; env?: Record<string, string>; transcript?: string; now?: Date } = {}): boolean {
  const { format = "claude", session = "s1", cwd = "shop", again = false, transcript = "", now = NOW } = options;
  const input = { ...INPUTS[format](session, path.join(base, cwd), says, transcript), stop_hook_active: again };
  return endTurn(parseInput(JSON.stringify(input)), { ...env, ...options.env }, { cwd: base, now, format }).block;
}

/** An agent's session file with these lines. */
async function chat(...lines: Record<string, unknown>[]): Promise<string> {
  return path.join(await tempFolder({ "t.jsonl": lines.map((line) => JSON.stringify(line)).join("\n") }), "t.jsonl");
}

async function saved(): Promise<Record<string, SessionTurn>> {
  const dir = path.join(base, "home/.aftercheck/your-turn");
  const names = await readdir(dir).catch(() => []);
  return Object.fromEntries(await Promise.all(names.map(async (name) => [name, JSON.parse(await readFile(path.join(dir, name), "utf8"))] as const)));
}

beforeEach(async () => {
  base = await tempFolder({ "home/.aftercheck/projects/x": "", "shop/.git/HEAD": "", "shop/src/x": "" });
  env = { HOME: path.join(base, "home") };
});

describe("the end of a turn", () => {
  it.each(HOOK_FORMATS)("keeps what %s left for the user", async (format) => {
    const transcript = path.join(await tempFolder({ "t.jsonl": [{ type: "USER_INPUT", created_at: NOW.toISOString(), content: "Merge" }, { type: "PLANNER_RESPONSE", created_at: NOW.toISOString(), content: SAYS }].map((line) => JSON.stringify(line)).join("\n") }), "t.jsonl");
    expect(end(SAYS, { format, transcript, cwd: "shop/src" })).toBe(false);
    expect(await saved()).toEqual({
      [`${format}-s1.json`]: {
        agent: format,
        session: "s1",
        root: path.join(base, "shop"),
        cwd: path.join(base, "shop/src"),
        at: NOW.toISOString(),
        startedAt: NOW.toISOString(),
        items: [
          { kind: "list", text: "Test the upload on your phone." },
          { kind: "list", text: "Approve the privacy text." },
        ],
      },
    });
  });

  it("keeps one list per session: the newest, until nothing is left", async () => {
    end(SAYS);
    end("**Waiting on you:**\n- Send the form.", { session: "s2" });
    end("Done.\n\n**Waiting on you:**\n- Approve the privacy text.");
    const files = await saved();
    expect(files["claude-s1.json"]?.items).toEqual([{ kind: "list", text: "Approve the privacy text." }]);
    expect(files["claude-s2.json"]?.items).toHaveLength(1);
    end("Everything is merged.");
    expect((await saved())["claude-s1.json"]?.items).toEqual([]);
  });

  it("knows when the chat started: from its file, else from its first turn", async () => {
    end(SAYS, { transcript: "", session: "first" });
    end("Done.", { session: "first", now: new Date(NOW.getTime() + 3_600_000) });
    end(SAYS, { session: "claude", transcript: await chat({ type: "user", entrypoint: "cli", timestamp: "2026-12-20T10:00:00.000Z" }, { type: "user", timestamp: "2026-12-21T10:00:00.000Z" }) });
    end(SAYS, { format: "gemini", session: "gemini", transcript: await chat({ sessionId: "x", startTime: "2026-12-19T10:00:00.000Z" }) });
    end(SAYS, { session: "script", transcript: await chat({ type: "user", entrypoint: "sdk-cli", timestamp: "2026-12-20T10:00:00.000Z" }) });
    end("Done.", { format: "codex", session: "exec", transcript: await chat({ timestamp: "2026-12-20T10:00:00.000Z", type: "session_meta", payload: { id: "x", source: "exec" } }) });
    const files = await saved();
    expect(Object.fromEntries(Object.entries(files).map(([name, { startedAt }]) => [name, startedAt]))).toEqual({
      "claude-first.json": NOW.toISOString(),
      "claude-claude.json": "2026-12-20T10:00:00.000Z",
      "gemini-gemini.json": "2026-12-19T10:00:00.000Z",
      "claude-script.json": undefined,
    });
  });

  it("keeps the list when a hook sends the agent back and the second answer is short", async () => {
    expect(end(`Check the error rate in 3 days.\n\n${SAYS}`)).toBe(true);
    end("Recorded a follow-up for 27 December.", { again: true });
    expect((await saved())["claude-s1.json"]?.items).toHaveLength(2);
  });

  it("only this account can read it, and keys are taken out", async () => {
    end("**Waiting on you:**\n- Put sk-ant-api03-abcdefghijklmnop1234 in the settings.");
    expect((await saved())["claude-s1.json"]?.items).toEqual([{ kind: "list", text: "Put [redacted] in the settings." }]);
    // Windows has no such modes: there, a home folder is its owner's to begin with.
    expect((await stat(path.join(base, "home/.aftercheck/your-turn/claude-s1.json"))).mode & 0o777).toBe(process.platform === "win32" ? 0o666 : 0o600);
  });

  it("takes out codes that would do something in a terminal", async () => {
    end("**Waiting on you:**\n- Test \u001B]0;title\u0007\u001B[2Jthe \u202Eupload.");
    expect((await saved())["claude-s1.json"]?.items).toEqual([{ kind: "list", text: "Test the upload." }]);
  });

  it("never stops a script's chat for the private list, where the answer is what the script prints", async () => {
    const says = "Release notes: a new retry. Monitor the error rate over the next few days.";
    const run = async (entrypoint: string): Promise<boolean> => end(says, { transcript: await chat({ type: "user", entrypoint, timestamp: "2026-12-20T10:00:00.000Z", message: { content: "Go" } }) });
    expect(await run("cli")).toBe(true);
    expect(await run("sdk-cli")).toBe(false);
    // Claude Code says who started it after the message, which can be a whole file.
    const long = await chat({ type: "user", message: { content: "x".repeat(900_000) }, entrypoint: "sdk-cli", timestamp: "2026-12-20T10:00:00.000Z" }, { type: "assistant" });
    expect(end(says, { transcript: long, session: "long" })).toBe(false);
    expect((await saved())["claude-long.json"]).toBeUndefined();
    await mkdir(path.join(base, "shop/.aftercheck"));
    expect(await run("sdk-cli")).toBe(true);
  });

  it("sees that a check was recorded before a skill was loaded", async () => {
    const at = { timestamp: "2026-12-20T10:00:00.000Z" };
    const call = { type: "tool_use", name: "mcp__aftercheck__add_followup", input: {} };
    const transcript = await chat(
      { type: "user", message: { content: "Go" }, ...at },
      { type: "assistant", message: { content: [call] }, ...at },
      { type: "user", isMeta: true, message: { content: [{ type: "text", text: "Base directory for this skill: /x" }] }, ...at },
    );
    expect(end("Keep an eye on the error rate for a few days.", { transcript })).toBe(false);
  });

  it("sees that a check was recorded before Claude Code made room in the chat", async () => {
    const at = { timestamp: "2026-12-20T10:00:00.000Z" };
    const call = { type: "tool_use", name: "mcp__aftercheck__add_followup", input: {} };
    const transcript = await chat(
      { type: "user", message: { content: "Go" }, ...at },
      { type: "assistant", message: { content: [call] }, ...at },
      { type: "user", isCompactSummary: true, message: { content: "This session is being continued from a previous conversation." }, ...at },
    );
    expect(end("Keep an eye on the error rate for a few days.", { transcript })).toBe(false);
  });

  it("keeps nothing when it's turned off, or without private follow-ups", async () => {
    end(SAYS, { env: { AFTERCHECK_YOUR_TURN: "off" } });
    end(SAYS, { env: { HOME: base } });
    expect(await saved()).toEqual({});
    expect(await readdir(base)).toEqual(["home", "shop"]);
  });

  it("keeps a session whose id looks like a path inside the folder", async () => {
    end(SAYS, { session: "../../x" });
    expect(Object.keys(await saved())).toEqual(["claude-x.json"]);
  });

  it("knows the folders of one-off runs, which a real list leaves out", () => {
    expect(["/tmp/a", "/private/tmp/a", "/var/folders/x/a", String.raw`C:\Users\dev\AppData\Local\Temp\a`, String.raw`C:\Windows\Temp\a`].every(isTemporary)).toBe(true);
    expect(["/home/dev/tmp/a", "/Users/dev/shop", String.raw`C:\Users\dev\Temp\a`].some(isTemporary)).toBe(false);
  });
});

const due = (title: string, status = "open"): string => `title: ${title}\ndue: 2026-12-28\nexpect: Fine\nstatus: ${status}\n`;

async function stopsFor(message: string, files: Record<string, string>): Promise<boolean> {
  base = await tempFolder({ "home/.aftercheck/projects/x": "", "shop/.git/HEAD": "", "shop/.aftercheck/README.md": "", ...files });
  env = { HOME: path.join(base, "home") };
  // The follow-ups were there before this turn.
  const transcript = path.join(await tempFolder({ "t.jsonl": JSON.stringify({ type: "user", timestamp: "2099-01-01T00:00:00Z", message: { content: "Go" } }) }), "t.jsonl");
  const input = { last_assistant_message: message, cwd: path.join(base, "shop"), transcript_path: transcript };
  return endTurn(input, env, { cwd: base, now: NOW }).block;
}

describe("a check that's already recorded", () => {
  it("isn't asked for again on its day", async () => {
    expect(await stopsFor("We check the sign-up rate on 28 December.", { "shop/.aftercheck/a.yml": due("Sign-up rate holds") })).toBe(false);
    expect(await stopsFor("28 December: your first check is due.", { "home/.aftercheck/projects/web-1/a.yml": due("Prices") })).toBe(false);
  });

  it("isn't asked for again when the message says it's due and names its project", async () => {
    const files = { "home/.aftercheck/projects/web-shop-a1b2c3/a.yml": due("Hear the new ringtone") };
    expect(await stopsFor("28 December: your first real check is due, the sound test for Web Shop.", files)).toBe(false);
    expect(await stopsFor("28 December: your first real check is due, the crash rate for Notes.", files)).toBe(true);
    // Asking for a check in that project isn't a report of the one that's there.
    expect(await stopsFor("Check the crash rate in the shop on 28 December.", files)).toBe(true);
  });

  it("isn't asked for again when the message says it's due and names the same device", async () => {
    const files = { "home/.aftercheck/projects/web-1/a.yml": due("Hear the new ringtone on the P40") };
    expect(await stopsFor("**28 December:** your first check is due, the sound test on the P40.", files)).toBe(false);
    expect(await stopsFor("**28 December:** your first check is due, the sound test on the P50.", files)).toBe(true);
    expect(await stopsFor("Check the crash rate on the P40 on 28 December.", files)).toBe(true);
  });

  it("is still asked for when it's another one, another day, or closed", async () => {
    expect(await stopsFor("Check the crash rate on 28 December.", { "shop/.aftercheck/a.yml": due("Prices") })).toBe(true);
    expect(await stopsFor("Check the prices on 29 December.", { "shop/.aftercheck/a.yml": due("Prices") })).toBe(true);
    expect(await stopsFor("Check the prices on 28 December.", { "shop/.aftercheck/a.yml": due("Prices", "done") })).toBe(true);
    expect(await stopsFor("Check it in 4 days.", { "home/.aftercheck/projects/web-1/a.yml": due("Prices") })).toBe(true);
    // One word in common isn't enough in another project.
    expect(await stopsFor("Check the crash rate on 28 December.", { "home/.aftercheck/projects/web-1/a.yml": due("Crash screen") })).toBe(true);
  });
});

describe("redact", () => {
  it.each([
    "sk-proj-abcdefghij1234567890",
    "npm_abcdefghij1234567890",
    "sb_secret_abcdefghij1234567890",
    "xoxb-1234567890-abcdefghij",
    "AKIAABCDEFGHIJKLMNOP",
    "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.abc123",
  ])("hides %s", (key) => {
    expect(redact(`The key is ${key}.`)).toMatch(/^The key is \[redacted\]\.?$/);
  });

  it("leaves words alone", () => {
    const text = "Ask-me-anything, pk-lists and the risk-free-rate stay; so does task-1234.";
    expect(redact(text)).toBe(text);
  });
});
