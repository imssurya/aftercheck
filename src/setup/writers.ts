/**
 * Pure merge functions for `aftercheck init`: each takes the current file content
 * (or undefined) and returns the new content and whether it changed. Re-running is
 * always safe: nothing is duplicated and other settings are kept.
 */

export interface Merged {
  text: string;
  changed: boolean;
}

const SNIPPET_START = "<!-- aftercheck:start -->";
const SNIPPET_END = "<!-- aftercheck:end -->";

export class SetupError extends Error {
  override readonly name = "SetupError";
}

/** Adds (or refreshes) the agent instructions between their markers. */
export function mergeSnippet(existing: string | undefined, snippet: string): Merged {
  const block = snippet.trim();
  if (!existing) return { text: `${block}\n`, changed: true };
  const start = existing.indexOf(SNIPPET_START);
  const end = existing.indexOf(SNIPPET_END);
  const text =
    start !== -1 && end > start
      ? `${existing.slice(0, start)}${block}${existing.slice(end + SNIPPET_END.length)}`
      : `${existing.trimEnd()}\n\n${block}\n`;
  return { text, changed: text !== existing };
}

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseObject(existing: string | undefined, file: string): JsonObject {
  if (!existing?.trim()) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(existing);
  } catch {
    throw new SetupError(`${file} is not valid JSON; fix it first (aftercheck won't overwrite it).`);
  }
  if (!isObject(parsed)) throw new SetupError(`${file} is not a JSON object.`);
  return parsed;
}

function serialize(value: JsonObject): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

export interface HookSpec {
  event: string;
  command: string;
  /** With these, Claude Code starts the command itself, without a shell. */
  args?: readonly string[];
  /** Codex runs this one on Windows. */
  commandWindows?: string;
  /** In the agent's own unit: seconds, or milliseconds for Gemini CLI. */
  timeout: number;
  /** Any of these identifies our hook, so a second run doesn't add it again. */
  markers: readonly string[];
  /** What Gemini CLI shows next to the hook's message. Without it, that's the whole command. */
  name?: string;
}

/** Adds command hooks to a file in Claude Code's shape (Codex and Gemini CLI share it), skipping events that already have ours. */
export function mergeHooks(existing: string | undefined, hooks: readonly HookSpec[], file: string): Merged {
  const settings = parseObject(existing, file);
  const allHooks: JsonObject = isObject(settings.hooks) ? { ...settings.hooks } : {};
  let changed = false;
  for (const hook of hooks) {
    const current = allHooks[hook.event];
    const groups: unknown[] = Array.isArray(current) ? [...current] : [];
    const already = JSON.stringify(groups);
    if (hook.markers.some((marker) => already.includes(marker))) continue;
    const { name, command, args, commandWindows, timeout } = hook;
    // JSON leaves out what's undefined.
    groups.push({ hooks: [{ name, type: "command", command, args, commandWindows, timeout }] });
    allHooks[hook.event] = groups;
    changed = true;
  }
  if (!changed) return { text: existing ?? "", changed: false };
  return { text: serialize({ ...settings, hooks: allHooks }), changed: true };
}

/** Adds command hooks under one name, as Antigravity wants them, unless that name is there. */
export function mergeNamedHooks(existing: string | undefined, name: string, hooks: readonly HookSpec[], file: string): Merged {
  const all = parseObject(existing, file);
  if (name in all) return { text: existing ?? "", changed: false };
  const events = Object.fromEntries(hooks.map(({ event, command, timeout }) => [event, [{ type: "command", command, timeout }]]));
  return { text: serialize({ ...all, [name]: events }), changed: true };
}

/** Adds an MCP server entry to a JSON config, leaving an existing entry of the same name alone. */
export function mergeJsonServer(
  existing: string | undefined,
  options: { file: string; key: string; name: string; server: JsonObject },
): Merged {
  const config = parseObject(existing, options.file);
  const current = config[options.key];
  const servers: JsonObject = isObject(current) ? { ...current } : {};
  if (options.name in servers) return { text: existing ?? "", changed: false };
  servers[options.name] = options.server;
  return { text: serialize({ ...config, [options.key]: servers }), changed: true };
}

function tomlString(value: string): string {
  return JSON.stringify(value);
}

/** Appends an `[mcp_servers.<name>]` table to a Codex config.toml unless it's there. */
export function mergeTomlServer(
  existing: string | undefined,
  options: { name: string; command: string; args: readonly string[] },
): Merged {
  const header = `[mcp_servers.${options.name}]`;
  if (existing?.split("\n").some((line) => line.trim() === header)) return { text: existing, changed: false };
  const block = [header, `command = ${tomlString(options.command)}`, `args = [${options.args.map(tomlString).join(", ")}]`].join("\n");
  const text = existing?.trim() ? `${existing.trimEnd()}\n\n${block}\n` : `${block}\n`;
  return { text, changed: true };
}
