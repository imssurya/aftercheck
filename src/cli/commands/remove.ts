/** `aftercheck remove`: takes aftercheck out of this computer's agents again. */
import { readdir, rm, rmdir } from "node:fs/promises";
import path from "node:path";
import { claudeProgram } from "../../board/ask.js";
import { privateHome, privateProjects } from "../../guard/stop-guard.js";
import { installedPlugins, pluginRemovalCommands } from "../../setup/connect.js";
import { applyUserSetup, planUserRemoval } from "../../setup/setup.js";
import { parseCommandArgs } from "../args.js";
import { createContext, relativePath, UsageError } from "../context.js";
import type { CliIo, CommandContext } from "../context.js";
import { plural } from "../waiting.js";
import { printChanges } from "./init.js";
import { hasMenubarApp, removeMenubarApp } from "./menubar.js";

const USAGE = `aftercheck remove [--with-list] [--dry-run] [--yes]

  Takes aftercheck out of this computer's agents: the Claude Code plugin, the hooks and tools in Codex, Antigravity and
  Gemini CLI, and the menu bar app. Your other settings stay as they are. Your list stays too, unless you say --with-list.
  What \`aftercheck init\` put in a repo is part of that repo, so it stays there.

  --with-list   also delete your list and your private follow-ups (~/.aftercheck). It asks first.
  --dry-run     show what would go, change nothing
  --yes         with --with-list: don't ask`;

/** Everything aftercheck keeps in ~/.aftercheck besides the projects. Other files there aren't ours to delete. */
const OUR_FILES = ["README.md", "board.json", "last-reminder", "last-your-turn.json", "picked.json", "repos.json", "your-turn"];
/** A project's folder ends with a piece of a hash. */
const OUR_PROJECT = /-[0-9a-f]{6}$/;

async function countFollowups(projects: string): Promise<number> {
  const files = await readdir(projects, { recursive: true });
  return files.filter((file) => OUR_PROJECT.test(file.split(path.sep)[0] ?? "") && /\.ya?ml$/.test(file)).length;
}

async function deleteList(home: string): Promise<void> {
  const projects = path.join(home, "projects");
  const names = await readdir(projects);
  for (const name of names.filter((entry) => OUR_PROJECT.test(entry))) await rm(path.join(projects, name), { recursive: true });
  for (const name of OUR_FILES) await rm(path.join(home, name), { recursive: true, force: true });
  await rmdir(projects).catch(() => undefined);
  await rmdir(home).catch(() => undefined);
}

async function listPart(context: CommandContext, options: { withList: boolean; dryRun: boolean; yes: boolean }): Promise<void> {
  const { env, ask, isTTY } = context.io;
  const home = privateHome(env);
  const projects = privateProjects(env);
  if (!home || !projects) return;
  const where = relativePath(context, home);
  if (!options.withList) {
    context.out(`Your list stays in ${where}. To delete it as well: ${context.cli} remove --with-list`);
    return;
  }
  const what = `${where}, with ${plural(await countFollowups(projects), "check")} you or your agents recorded`;
  if (options.dryRun) {
    context.out(`Would delete ${what}.`);
    return;
  }
  if (!options.yes) {
    if (!ask || !isTTY) throw new UsageError(`This deletes ${what}. Add --yes if you're sure.`);
    const answer = await ask(`Delete ${what}? This can't be undone. Yes (y), no (n): `);
    if (!answer.trim().toLowerCase().startsWith("y")) {
      context.out(`Kept ${where}.`);
      return;
    }
  }
  await deleteList(home);
  context.out(`Deleted ${where}.`);
}

export async function removeCommand(args: string[], io: CliIo): Promise<number> {
  const { values } = parseCommandArgs(args, { "with-list": { type: "boolean" }, "dry-run": { type: "boolean" }, yes: { type: "boolean", short: "y" } });
  if (values.help) {
    io.stdout(`${USAGE}\n`);
    return 0;
  }
  const context = await createContext(io, values);
  const dryRun = values["dry-run"] ?? false;
  const claude = claudeProgram(io.env);
  const plugins = installedPlugins(io.env).map(({ id }) => id);
  const commands = pluginRemovalCommands(plugins);
  const { changes, problems: unread } = await planUserRemoval(io.env);
  const hasApp = hasMenubarApp(io.env);
  if (commands.length + changes.length + unread.length === 0 && !hasApp) context.out("aftercheck isn't in any agent's own settings on this computer.");
  else {
    context.out(`${context.style("aftercheck remove", "bold")}${dryRun ? context.style("  [dry run: nothing changed]", "yellow") : ""}`);
    printChanges(context, changes.map((item) => ({ ...item, file: relativePath(context, item.file) })));
    for (const command of commands) context.out(`  ${context.style("run      ", "cyan")} claude ${command.join(" ")}`);
    if (hasApp) context.out(`  ${context.style("delete   ", "red")} the menu bar app`);
  }
  const problems = unread.map(({ agent, message }) => `${agent.name}: ${message}`);
  if (!claude && plugins.length > 0) {
    problems.push(`The claude program wasn't found, so type this in Claude Code: ${plugins.map((id) => `/plugin uninstall ${id}`).join("  and  ")}`);
  }
  if (!dryRun) {
    for (const { agent, message } of await applyUserSetup({ changes })) problems.push(`${agent.name}: ${message}`);
    for (const command of claude ? commands : []) {
      const { ok, stdout, stderr } = io.run(claude ?? "claude", command);
      if (!ok) problems.push(`claude ${command.join(" ")}: ${(stderr.trim() || stdout.trim()).split("\n").at(-1) ?? ""}`);
    }
    if (hasApp) await removeMenubarApp(io.env);
  }
  context.out("");
  for (const problem of problems) context.out(`${context.style("Didn't work:", "red")} ${problem}`);
  if (problems.length > 0 && !dryRun) context.out("Everything else is out.");
  if (!dryRun && problems.length === 0 && commands.length + changes.length > 0) context.out("Removed. Chats that are open now have it until you close them.");
  await listPart(context, { withList: values["with-list"] ?? false, dryRun, yes: values.yes ?? false });
  return problems.length > 0 ? 1 : 0;
}
