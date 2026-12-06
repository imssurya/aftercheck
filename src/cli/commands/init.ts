import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseCommandArgs } from "../args.js";
import { createContext, relativePath, UsageError } from "../context.js";
import type { CliIo, CommandContext } from "../context.js";

const DEFAULT_HOOK_COMMAND = "npx --yes aftercheck hook session-start";
const SNIPPET_START = "<!-- aftercheck:start -->";
const SNIPPET_END = "<!-- aftercheck:end -->";

const FOLDER_README = `# Follow-ups

Each file here is a follow-up on a shipped change: what should happen, when to check, and how
(a PostHog funnel, Sentry issues, a checklist…). They are written by people and agents with
[aftercheck](https://www.npmjs.com/package/aftercheck) and committed with the change.

- What's due: \`npx aftercheck due\`
- Run the checks: \`npx aftercheck run <id>\`
- Close one: \`npx aftercheck done <id> --note "what happened"\`
`;

/** Files shipped in the package (snippets/, examples/), read from the package root. */
export async function packageFile(relative: string): Promise<string> {
  return readFile(new URL(`../../../${relative}`, import.meta.url), "utf8");
}

async function readIfExists(file: string): Promise<string | undefined> {
  try {
    return await readFile(file, "utf8");
  } catch {
    return undefined;
  }
}

async function writeNew(context: CommandContext, file: string, content: string): Promise<string> {
  if ((await readIfExists(file)) !== undefined) return `kept ${relativePath(context, file)} (already there)`;
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, content);
  return `wrote ${relativePath(context, file)}`;
}

/** Adds (or refreshes) the agent snippet between its markers. */
export function mergeSnippet(existing: string | undefined, snippet: string): string {
  const block = snippet.trim();
  if (!existing) return `${block}\n`;
  const start = existing.indexOf(SNIPPET_START);
  const end = existing.indexOf(SNIPPET_END);
  if (start !== -1 && end > start) {
    return `${existing.slice(0, start)}${block}${existing.slice(end + SNIPPET_END.length)}`;
  }
  return `${existing.trimEnd()}\n\n${block}\n`;
}

interface HookSettings {
  hooks?: Record<string, unknown>;
  [key: string]: unknown;
}

/** Adds a SessionStart command hook to Claude Code settings, unless one for aftercheck is there. */
export function mergeHook(existing: string | undefined, command: string): { text: string; changed: boolean } {
  let settings: HookSettings = {};
  if (existing?.trim()) {
    const parsed: unknown = JSON.parse(existing);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new UsageError("The settings file is not a JSON object");
    settings = Object.fromEntries(Object.entries(parsed));
  }
  const hooks: Record<string, unknown> =
    typeof settings.hooks === "object" && settings.hooks !== null ? Object.fromEntries(Object.entries(settings.hooks)) : {};
  const sessionStart = Array.isArray(hooks.SessionStart) ? [...hooks.SessionStart] : [];
  if (JSON.stringify(sessionStart).includes("hook session-start")) {
    return { text: existing ?? "", changed: false };
  }
  sessionStart.push({ hooks: [{ type: "command", command, timeout: 30 }] });
  const next = { ...settings, hooks: { ...hooks, SessionStart: sessionStart } };
  return { text: `${JSON.stringify(next, null, 2)}\n`, changed: true };
}

export async function initCommand(args: string[], io: CliIo): Promise<number> {
  const { values } = parseCommandArgs(args, {
    hook: { type: "boolean" },
    local: { type: "boolean" },
    "hook-command": { type: "string" },
    workflow: { type: "boolean" },
    snippet: { type: "string" },
  });
  if (values.help) {
    io.stdout(
      [
        "aftercheck init [--hook [--local] [--hook-command <cmd>]] [--workflow] [--snippet <file>]",
        "",
        "  Creates .aftercheck/ with a short README. Options:",
        "  --hook          add the SessionStart hook to .claude/settings.json (--local: settings.local.json)",
        `  --hook-command  the hook's command (default: ${DEFAULT_HOOK_COMMAND})`,
        "  --workflow      write .github/workflows/aftercheck.yml (daily run that opens issues)",
        "  --snippet FILE  add the agent instructions to AGENTS.md, CLAUDE.md, …",
        "",
      ].join("\n"),
    );
    return 0;
  }
  const context = await createContext(io, values);
  const root = context.store.root;
  const done: string[] = [];
  done.push(await writeNew(context, path.join(context.store.dir, "README.md"), FOLDER_README));

  if (values.hook) {
    const file = path.join(root, ".claude", values.local ? "settings.local.json" : "settings.json");
    const merged = mergeHook(await readIfExists(file), values["hook-command"] ?? DEFAULT_HOOK_COMMAND);
    if (merged.changed) {
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, merged.text);
      done.push(`added the SessionStart hook to ${relativePath(context, file)}`);
    } else {
      done.push(`kept ${relativePath(context, file)} (it already has the hook)`);
    }
  }
  if (values.workflow) {
    const file = path.join(root, ".github", "workflows", "aftercheck.yml");
    done.push(await writeNew(context, file, await packageFile("examples/github-workflow.yml")));
  }
  if (values.snippet) {
    const file = path.resolve(io.cwd, values.snippet);
    await writeFile(file, mergeSnippet(await readIfExists(file), await packageFile("snippets/agents.md")));
    done.push(`added the agent instructions to ${relativePath(context, file)}`);
  }
  if (context.json) {
    context.printJson({ dir: context.store.dir, done });
    return 0;
  }
  for (const line of done) context.out(`- ${line}`);
  if (!values.hook && !values.snippet) {
    context.out("");
    context.out("Next: tell your agent about it (--snippet AGENTS.md), and show due follow-ups at session start (--hook).");
  }
  return 0;
}
