import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { ASK_AGENTS, findAskAgent } from "../../board/ask.js";
import { createBoard, listen } from "../../board/server.js";
import { errorMessage } from "../../core/redact.js";
import { parseCommandArgs } from "../args.js";
import { createContext, UsageError } from "../context.js";
import type { CliIo } from "../context.js";
import { packageFile } from "./init.js";

const USAGE = `aftercheck board [--port <n>] [--no-open] [--agent <name>]

  Opens every project's follow-ups in your browser: what's overdue, due today, coming up, and lately closed.
  Close, move or drop them there. "Ask Claude" copies a command that opens it in the right project.
  It only answers on this machine, with a new random token each time, and never runs a check or a command itself.

  --port <n>   use this port (default: any free one)
  --no-open    print the address without opening it
  --agent      whom to ask: ${ASK_AGENTS.join(", ")} (default: the first of them you have)
  --serve      for the menu bar app: print the address, and stop when stdin closes`;

/** Checks the value of --agent, for the board and for the menu bar app that opens it. */
export function parseAskAgent(name: string | undefined): string | undefined {
  if (name !== undefined && !ASK_AGENTS.includes(name)) throw new UsageError(`--agent is one of: ${ASK_AGENTS.join(", ")}`);
  return name;
}

function openInBrowser(url: string): void {
  const [command, args]: [string, string[]] =
    process.platform === "darwin" ? ["open", [url]] : process.platform === "win32" ? ["rundll32.exe", ["url.dll,FileProtocolHandler", url]] : ["xdg-open", [url]];
  // Without a browser to open (a server, a container) the printed address is enough.
  spawn(command, args, { stdio: "ignore", detached: true }).on("error", () => undefined).unref();
}

export async function boardCommand(args: string[], io: CliIo): Promise<number> {
  const { values, positionals } = parseCommandArgs(args, {
    port: { type: "string" },
    "no-open": { type: "boolean" },
    serve: { type: "boolean" },
    agent: { type: "string" },
  });
  if (values.help) {
    io.stdout(`${USAGE}\n`);
    return 0;
  }
  if (positionals.length > 0) throw new UsageError(USAGE);
  const wanted = values.port === undefined ? 0 : Number(values.port);
  if (!Number.isInteger(wanted) || wanted < 0 || wanted > 65_535) throw new UsageError("--port takes a port number, e.g. --port 4123");
  const agent = findAskAgent(io.env, parseAskAgent(values.agent));
  const context = await createContext(io, values);
  const token = randomBytes(24).toString("base64url");
  const server = createBoard({
    token,
    env: io.env,
    now: () => (io.env.AFTERCHECK_NOW ? io.now : new Date()),
    current: values.serve ? undefined : context.store,
    agent,
    assets: {
      html: await packageFile("board/index.html"),
      css: await packageFile("board/board.css"),
      js: await packageFile("board/board.js"),
      icon: await packageFile("board/icon.svg"),
    },
  });
  let port: number;
  try {
    port = await listen(server, wanted);
  } catch (error) {
    throw new UsageError(`The board couldn't start on port ${wanted}: ${errorMessage(error)}`);
  }
  const url = `http://127.0.0.1:${port}/#${token}`;
  if (values.serve) {
    context.out(url);
    process.stdin.resume();
    await once(process.stdin, "close");
  } else {
    context.out(`The board is at ${url}`);
    context.out(context.style("Only this machine can open it. Press Ctrl+C to stop.", "dim"));
    if (!values["no-open"]) openInBrowser(url);
    await Promise.race([once(process, "SIGINT"), once(process, "SIGTERM")]);
  }
  server.closeAllConnections();
  server.close();
  return 0;
}
