/** Runs the hooks `init` writes, the way each agent starts them on this system. */
import { execFileSync, spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { AgentId } from "../../src/setup/agents.js";
import { applySetup, planSetup } from "../../src/setup/setup.js";
import { tempFolder } from "../helpers/temp.js";

const IS_WINDOWS = process.platform === "win32";
// Each hook starts programs, which can take long on a busy machine.
const SLOW = { timeout: 30_000 };

interface Hook {
  command: string;
  args?: string[];
  commandWindows?: string;
}

/** Says how it was started, in place of aftercheck. */
const ECHO = 'console.log("started", process.argv.slice(2).join(" "));\n';

async function repoWith(agent: AgentId): Promise<{ repo: string; hooks: Record<string, Hook> }> {
  const repo = await tempFolder({ "echo.mjs": ECHO, "deep/er/x": "x" });
  execFileSync("git", ["init", "-q"], { cwd: repo });
  const plan = await planSetup(repo, {
    hooks: true,
    mcp: false,
    workflow: "never",
    local: false,
    agents: [agent],
    cli: `node ${path.join(repo, "echo.mjs")}`,
    extraInstructionFiles: [],
    snippet: "",
    workflowTemplate: "",
    folderReadme: "# Follow-ups\n",
    guardScript: await readFile(new URL("../../claude-plugin/scripts/stop-guard.mjs", import.meta.url), "utf8"),
  });
  await applySetup(repo, plan);
  const file = agent === "claude" ? ".claude/settings.json" : ".codex/hooks.json";
  const { hooks } = JSON.parse(await readFile(path.join(repo, file), "utf8"));
  return { repo, hooks: { start: hooks.SessionStart[0].hooks[0], stop: hooks.Stop[0].hooks[0] } };
}

/** Claude Code starts a hook with `args` itself. Codex uses sh, or cmd.exe on Windows, with its whole command in quotes. */
function run(hook: Hook | undefined, cwd: string, root: string): { stdout: string; status: number | null } {
  if (!hook) throw new Error("no such hook");
  const input = JSON.stringify({ cwd, session_id: "s1", last_assistant_message: "Shipped. Check the error rate in 3 days." });
  const options = { cwd, input, encoding: "utf8" as const, env: { ...process.env, HOME: root, USERPROFILE: root, AFTERCHECK_HOME: path.join(root, "none") } };
  if (hook.args) return spawnSync(hook.command, hook.args.map((arg) => arg.replace("${CLAUDE_PROJECT_DIR}", root)), options);
  if (IS_WINDOWS) return spawnSync("cmd.exe", ["/C", `"${hook.commandWindows ?? hook.command}"`], { ...options, windowsVerbatimArguments: true });
  return spawnSync("sh", ["-c", hook.command], options);
}

describe.each(["claude", "codex"] as const)("the hooks for %s", (agent) => {
  it("run from a folder inside the repo", SLOW, async () => {
    const { repo, hooks } = await repoWith(agent);
    const inside = path.join(repo, "deep", "er");
    const start = run(hooks.start, inside, repo);
    expect(start).toMatchObject({ status: 0 });
    expect(start.stdout).toContain(`started hook session-start --format ${agent}`);
    const stop = run(hooks.stop, inside, repo);
    expect(stop).toMatchObject({ status: 0 });
    expect(JSON.parse(stop.stdout)).toMatchObject({ decision: "block" });
  });
});

it("Codex's hooks do nothing where there's no copied script", SLOW, async () => {
  const { hooks } = await repoWith("codex");
  const elsewhere = await tempFolder();
  expect(run(hooks.start, elsewhere, elsewhere)).toMatchObject({ status: 0, stdout: "" });
  expect(run(hooks.stop, elsewhere, elsewhere)).toMatchObject({ status: 0, stdout: "" });
});
