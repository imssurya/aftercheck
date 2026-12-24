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
  // The last start with an end after it: with an end missing, what follows isn't ours to replace.
  const start = existing.lastIndexOf(SNIPPET_START);
  const end = existing.indexOf(SNIPPET_END, start);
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
    parsed = JSON.parse(existing.replace(/^\uFEFF/, "")); // Some Windows editors start a file with this mark.
  } catch {
    throw new SetupError(`${file} is not valid JSON; fix it first (aftercheck won't overwrite it).`);
  }
  if (!isObject(parsed)) throw new SetupError(`${file} is not a JSON object.`);
  return parsed;
}

/** Indented like the file was, so taking our part out later gives the same file back. */
function serialize(value: JsonObject, existing?: string): string {
  const indent = /^[ \t]+(?=")/m.exec(existing ?? "")?.[0] ?? 2;
  return `${JSON.stringify(value, null, indent)}${existing && !existing.endsWith("\n") ? "" : "\n"}`;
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
  return { text: serialize({ ...settings, hooks: allHooks }, existing), changed: true };
}

/** Adds command hooks under one name, as Antigravity wants them, unless that name is there. */
export function mergeNamedHooks(existing: string | undefined, name: string, hooks: readonly HookSpec[], file: string): Merged {
  const all = parseObject(existing, file);
  if (name in all) return { text: existing ?? "", changed: false };
  const events = Object.fromEntries(hooks.map(({ event, command, timeout }) => [event, [{ type: "command", command, timeout }]]));
  return { text: serialize({ ...all, [name]: events }, existing), changed: true };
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
  return { text: serialize({ ...config, [options.key]: servers }, existing), changed: true };
}

function tomlString(value: string): string {
  return JSON.stringify(value);
}

/** Matches the header of a server's table, however it's spaced and quoted. With `isUnder`, also of the tables under it. */
function tomlHeader(name: string, { isUnder = false } = {}): RegExp {
  return new RegExp(String.raw`^\s*\[\s*["']?mcp_servers["']?\s*\.\s*["']?${name}["']?\s*${isUnder ? String.raw`[.\]]` : String.raw`\]`}`);
}

/** Is the server there, as a table or as a key? A second one would make the whole file invalid. */
function hasTomlServer(lines: readonly string[], options: { file: string; name: string }): boolean {
  const { name, file } = options;
  let table = "";
  for (const line of lines) {
    if (tomlHeader(name).test(line)) return true;
    const header = /^\s*\[+\s*([^\]]*?)\s*\]/.exec(line);
    if (header) table = (header[1] ?? "").replace(/["'\s]/g, "");
    else if (table === "mcp_servers" && new RegExp(`^\\s*["']?${name}["']?\\s*[.=]`).test(line)) return true;
    else if (table === "" && new RegExp(`^\\s*mcp_servers\\s*\\.\\s*["']?${name}["']?\\s*[.=]`).test(line)) return true;
    else if (table === "" && /^\s*mcp_servers\s*=/.test(line)) {
      if (new RegExp(`\\b${name}["']?\\s*=`).test(line)) return true;
      throw new SetupError(`${file} has all its MCP servers on one line (mcp_servers = …). Make each one a table, such as [mcp_servers.docs], and try again.`);
    }
  }
  return false;
}

/** Appends an `[mcp_servers.<name>]` table to a Codex config.toml unless it's there. */
export function mergeTomlServer(
  existing: string | undefined,
  options: { file: string; name: string; command: string; args: readonly string[] },
): Merged {
  const header = `[mcp_servers.${options.name}]`;
  if (existing && hasTomlServer(existing.split("\n"), options)) return { text: existing, changed: false };
  const block = [header, `command = ${tomlString(options.command)}`, `args = [${options.args.map(tomlString).join(", ")}]`].join("\n");
  const text = existing?.trim() ? `${existing.trimEnd()}\n\n${block}\n` : `${block}\n`;
  return { text, changed: true };
}

/** An object without one of its keys. */
function without(object: JsonObject, key: string): JsonObject {
  return Object.fromEntries(Object.entries(object).filter(([name]) => name !== key));
}

/** The file's new content, or nothing when all it had was ours. */
function whatIsLeft(settings: JsonObject, existing: string): string | undefined {
  return Object.keys(settings).length === 0 ? undefined : serialize(settings, existing);
}

/** Takes the hooks with this marker out again, from a file in Claude Code's shape. */
export function removeHooks(existing: string, marker: string, file: string): string | undefined {
  if (!existing.includes(marker)) return existing;
  const settings = parseObject(existing, file);
  const isOurs = (value: unknown): boolean => JSON.stringify(value).includes(marker);
  const events = Object.entries(isObject(settings.hooks) ? settings.hooks : {}).flatMap(([event, groups]): [string, unknown][] => {
    if (!Array.isArray(groups) || !isOurs(groups)) return [[event, groups]];
    const left = groups.flatMap((group: unknown): unknown[] => {
      if (!isObject(group) || !Array.isArray(group.hooks) || !isOurs(group)) return [group];
      const hooks = group.hooks.filter((hook) => !isOurs(hook));
      return hooks.length > 0 ? [{ ...group, hooks }] : [];
    });
    return left.length > 0 ? [[event, left]] : [];
  });
  return whatIsLeft(events.length > 0 ? { ...settings, hooks: Object.fromEntries(events) } : without(settings, "hooks"), existing);
}

/** Takes the hooks under this name out again, from a file in Antigravity's shape. */
export function removeNamedHooks(existing: string, name: string, file: string): string | undefined {
  if (!existing.includes(`"${name}"`)) return existing;
  const all = parseObject(existing, file);
  return name in all ? whatIsLeft(without(all, name), existing) : existing;
}

export function removeJsonServer(existing: string, options: { file: string; key: string; name: string }): string | undefined {
  if (!existing.includes(`"${options.name}"`)) return existing;
  const config = parseObject(existing, options.file);
  const servers = config[options.key];
  if (!isObject(servers) || !(options.name in servers)) return existing;
  const left = without(servers, options.name);
  return whatIsLeft(Object.keys(left).length > 0 ? { ...config, [options.key]: left } : without(config, options.key), existing);
}

/** Takes `[mcp_servers.<name>]` out again, with any tables under it. Comments after it stay: they're about what comes next. */
export function removeTomlServer(existing: string, name: string): string | undefined {
  const lines = existing.split("\n");
  const ours = tomlHeader(name, { isUnder: true });
  const start = lines.findIndex((line) => ours.test(line));
  if (start === -1) return existing;
  const length = lines.slice(start + 1).findIndex((line) => /^\s*\[/.test(line) && !ours.test(line));
  let end = length === -1 ? lines.length : start + 1 + length;
  while (end > start + 1 && /^\s*(?:#|$)/.test(lines[end - 1] ?? "")) end -= 1;
  const before = lines.slice(0, start).join("\n").trimEnd();
  const after = lines.slice(end).join("\n").replace(/^\s*\n/, "");
  const text = [before, after].filter((part) => part.trim()).join("\n\n");
  // A table under it can also stand further down.
  return text ? removeTomlServer(`${text.trimEnd()}\n`, name) : undefined;
}
