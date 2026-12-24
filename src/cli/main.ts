import { InvalidFollowupError } from "../core/actions.js";
import { errorMessage } from "../core/redact.js";
import { FollowupNotFoundError } from "../core/store.js";
import { createMcpServer, serveStdio } from "../mcp/protocol.js";
import { createTools, SERVER_INSTRUCTIONS } from "../mcp/tools.js";
import { addCommand } from "./commands/add.js";
import { boardCommand } from "./commands/board.js";
import { hookCommand } from "./commands/hook.js";
import { initCommand } from "./commands/init.js";
import { dueCommand, listCommand } from "./commands/list.js";
import { menubarCommand } from "./commands/menubar.js";
import { moveCommand } from "./commands/move.js";
import { nextCommand } from "./commands/next.js";
import { resultsCommand } from "./commands/results.js";
import { recordCommand } from "./commands/record.js";
import { reportCommand, runCommand } from "./commands/run.js";
import { scanCommand } from "./commands/scan.js";
import { doneCommand, dropCommand, snoozeCommand } from "./commands/update.js";
import { sourcesCommand, validateCommand } from "./commands/validate.js";
import { packageVersion, UsageError } from "./context.js";
import type { CliIo } from "./context.js";

type Command = (args: string[], io: CliIo) => Promise<number>;

export const HELP = `aftercheck: follow-ups on shipped changes, kept in the repo (.aftercheck/*.yml) or privately (~/.aftercheck)

Usage: aftercheck <command> [options]

  scan [--all-projects] [--pick]             checks your agent put off and never recorded; --pick records them
  add <title> --due <when> --expect <text>   record a follow-up (see add --help)
  list [--all]                               open follow-ups, soonest first
  due [--within <days>]                      what is due today or overdue
  next [--by-project]                        every project in one list: your turn, overdue, this week, later
  board                                      the same list as a page in your browser, with buttons
  menubar --install | --uninstall            a macOS menu bar icon: how many are due, and one notification a day
  run [id…]                                  run the checks of due (or given) follow-ups
  report [id…] [--notify]                    Markdown report; --notify opens/updates GitHub issues
  record <id> --value <name>=<n> --evidence <text>  save an agent check's reading
  done <id> [--note <text>] [--item <n>]     close a follow-up, or tick checklist items
  drop <id> [--note <text>]                  close one nobody needs any more; stops a repeating one
  results [words]                            how earlier changes turned out: pass or fail, and what was learned
  snooze <id> <when>                         move the due date (3d, 1w, 2026-12-20)
  validate                                   check every file against the schema
  sources                                    check sources and notifiers, with examples
  init [--private]                           set up this repo for its agents, or private follow-ups for every folder
  move --private | --repo                    move this project's follow-ups out of the repo, or into it
  hook session-start | stop                  agent hooks: due follow-ups at start; the follow-up guard at stop
  mcp                                        start the MCP server (stdio)

Options for every command: --json, --dir <path to .aftercheck>, --help
Secrets come only from environment variables (aftercheck sources lists them).`;

async function mcpCommand(args: string[], io: CliIo): Promise<number> {
  if (args.includes("--help") || args.includes("-h")) {
    io.stdout("aftercheck mcp\n\n  Starts the MCP server on stdio. Tools: add_followup, list_due, run_check, record_result, close_followup, past_results.\n");
    return 0;
  }
  const server = createMcpServer(
    { name: "aftercheck", version: packageVersion(), instructions: SERVER_INSTRUCTIONS },
    createTools({ cwd: io.cwd, env: io.env, fetch: io.fetch, now: () => new Date() }),
  );
  await serveStdio(server, process.stdin, process.stdout);
  return 0;
}

export const COMMANDS: Readonly<Record<string, Command>> = {
  add: addCommand,
  list: listCommand,
  ls: listCommand,
  due: dueCommand,
  next: nextCommand,
  results: resultsCommand,
  board: boardCommand,
  menubar: menubarCommand,
  run: runCommand,
  report: reportCommand,
  record: recordCommand,
  done: doneCommand,
  close: doneCommand,
  drop: dropCommand,
  snooze: snoozeCommand,
  validate: validateCommand,
  sources: sourcesCommand,
  scan: scanCommand,
  init: initCommand,
  move: moveCommand,
  hook: hookCommand,
  mcp: mcpCommand,
};

export async function main(argv: readonly string[], io: CliIo): Promise<number> {
  const [name, ...args] = argv;
  if (!name || name === "help" || name === "--help" || name === "-h") {
    io.stdout(`${HELP}\n`);
    return 0;
  }
  if (name === "--version" || name === "-v" || name === "version") {
    io.stdout(`${packageVersion()}\n`);
    return 0;
  }
  const command = COMMANDS[name];
  if (!command) {
    io.stderr(`Unknown command "${name}".\n\n${HELP}\n`);
    return 2;
  }
  try {
    return await command(args, io);
  } catch (error) {
    if (error instanceof UsageError) {
      io.stderr(`${error.message}\n`);
      return 2;
    }
    if (error instanceof InvalidFollowupError || error instanceof FollowupNotFoundError) {
      io.stderr(`${error.message}\n`);
      return 1;
    }
    io.stderr(`aftercheck: ${errorMessage(error)}\n`);
    return 1;
  }
}
