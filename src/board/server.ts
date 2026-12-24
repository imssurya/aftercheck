/**
 * The board: one local page with every project's follow-ups. It answers only on this machine, only with the token it
 * was started with, and only changes follow-up files. It never runs a check or a command.
 */
import { timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { text as readText } from "node:stream/consumers";
import { z } from "zod";
import { closeFollowup, InvalidFollowupError, snoozeFollowup } from "../core/actions.js";
import { buildAgenda, byProject, knownProjects, loadProject } from "../core/agenda.js";
import type { Agenda, AgendaItem } from "../core/agenda.js";
import { localDate } from "../core/dates.js";
import { errorMessage } from "../core/redact.js";
import { resultSchema } from "../core/schema.js";
import { FollowupNotFoundError } from "../core/store.js";
import type { Store } from "../core/store.js";
import type { LoadedFollowup } from "../core/types.js";
import { closeTurnItem, loadYourTurn, postponeTurnItem, sourceText } from "../core/your-turn.js";
import type { YourTurnItem } from "../core/your-turn.js";
import type { Env } from "../guard/stop-guard.js";
import { askCommand, resumeCommand } from "./ask.js";
import type { AskAgent } from "./ask.js";
import { readView, saveView, viewSchema } from "./view.js";
import type { View } from "./view.js";

export interface BoardAssets {
  html: string;
  css: string;
  js: string;
  icon: string;
}

export interface BoardOptions {
  token: string;
  assets: BoardAssets;
  env: Env;
  now(): Date;
  /** The project the board was opened from, in case it isn't a known one. */
  current?: Store;
  /** The agent its "Ask" button opens. */
  agent: AskAgent;
}

const HEADERS = {
  "cache-control": "no-store",
  "content-security-policy":
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "cross-origin-resource-policy": "same-origin",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
} as const;

const MAX_BODY = 20_000;

const actSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("done"), dir: z.string(), id: z.string(), result: resultSchema.optional(), note: z.string().optional() }),
  z.strictObject({ action: z.literal("later"), dir: z.string(), id: z.string(), until: z.string() }),
  z.strictObject({ action: z.literal("drop"), dir: z.string(), id: z.string(), note: z.string().optional() }),
  z.strictObject({ action: z.literal("turn-done"), id: z.string() }),
  z.strictObject({ action: z.literal("turn-later"), id: z.string(), until: z.string() }),
  z.strictObject({ action: z.literal("view"), view: viewSchema }),
]);

type Act = z.output<typeof actSchema>;

class RequestError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

function send(response: ServerResponse, status: number, type: string, body: string): void {
  response.writeHead(status, { ...HEADERS, "content-type": `${type}; charset=utf-8` }).end(body);
}

function sendJson(response: ServerResponse, status: number, value: unknown): void {
  send(response, status, "application/json", JSON.stringify(value));
}

function sameToken(given: unknown, token: string): boolean {
  if (typeof given !== "string") return false;
  const [a, b] = [Buffer.from(given), Buffer.from(token)];
  return a.length === b.length && timingSafeEqual(a, b);
}

interface BoardItem extends AgendaItem {
  ask?: string;
}

interface BoardTurn extends YourTurnItem {
  /** Where it comes from: "Claude, 2 days ago". */
  source: string;
  /** The command that reopens the chat it came from. */
  reopen?: string;
}

export type BoardData = Omit<Agenda, "yourTurn" | "earlier" | "overdue" | "dueToday" | "thisWeek" | "later" | "problems"> & {
  yourTurn: BoardTurn[];
  /** From before the user's last chat in that project: folded, because it was probably settled there. */
  earlier: BoardTurn[];
  open: BoardItem[];
  /** The projects' folders, in the order to list them. */
  projects: { root: string; project: string }[];
  /** How the list was last sorted. */
  view: View;
  /** How many are overdue or due today: the number in the menu bar. */
  dueCount: number;
  /** Files that couldn't be read. */
  invalid: string[];
  /** Whom the button asks: "Claude", "Codex". */
  agent: string;
};

async function boardData(options: BoardOptions): Promise<BoardData> {
  const projects = await knownProjects(options.env, options.current);
  const [followups, yourTurn] = await Promise.all([
    Promise.all(projects.map(loadProject)),
    loadYourTurn({ env: options.env, now: options.now(), projects }),
  ]);
  const agenda = buildAgenda(followups, localDate(options.now()), yourTurn);
  const due = [...agenda.overdue, ...agenda.dueToday];
  const withSource = (item: YourTurnItem): BoardTurn => ({ ...item, source: sourceText(item, agenda.today), reopen: resumeCommand(item, options.env) });
  return {
    today: agenda.today,
    yourTurn: agenda.yourTurn.map(withSource),
    earlier: agenda.earlier.map(withSource),
    open: [...due, ...agenda.thisWeek, ...agenda.later].map((item) => ({ ...item, ask: askCommand(item, options.agent.command) })),
    projects: byProject(agenda).map(({ root, project }) => ({ root, project })),
    view: await readView(options.env),
    dueCount: due.length,
    closed: agenda.closed,
    invalid: agenda.problems.map((problem) => problem.path),
    agent: options.agent.name,
  };
}

function commitHint(store: Store, project: string): string {
  return store.isPrivate ? "" : ` Commit the changed file in ${project}.`;
}

function doneMessage({ data }: LoadedFollowup): string {
  const words = { pass: "Passed", fail: "Failed", dropped: "Dropped" };
  if (data.status === "open") {
    const result = data.history.at(-1)?.result;
    return `${result ? `${words[result]}. ` : ""}Round ${data.history.length} saved, next on ${data.due}.`;
  }
  return data.result ? `${words[data.result]} and closed.` : "Closed.";
}

async function act(input: Act, options: BoardOptions): Promise<string> {
  if (input.action === "view") {
    await saveView(options.env, input.view);
    return "";
  }
  if (input.action === "turn-done") {
    const item = await closeTurnItem(input.id, { env: options.env, now: options.now() });
    return item.kind === "git" ? "Hidden, until there's more of it." : "Done, off your list.";
  }
  if (input.action === "turn-later") {
    const check = await postponeTurnItem(input.id, input.until, { env: options.env, now: options.now() });
    return `Now a check, due ${check.data.due}.`;
  }
  // The folder must be one we listed: a request can't point us at another one.
  const project = (await knownProjects(options.env, options.current)).find(({ store }) => store.dir === input.dir);
  if (!project) throw new RequestError(404, "That project isn't on the board any more.");
  const { followups } = await loadProject(project);
  const followup = followups.find((item) => item.id === input.id);
  if (!followup || followup.data.status !== "open") throw new RequestError(409, "That follow-up was already closed or moved.");
  const today = localDate(options.now());
  const hint = commitHint(project.store, project.name);
  if (input.action === "later") {
    const moved = await snoozeFollowup(project.store, input.id, { until: input.until, today });
    return `Moved to ${moved.data.due}.${hint}`;
  }
  const note = input.note?.trim() || undefined;
  if (input.action === "drop") {
    await closeFollowup(project.store, input.id, { today, note, result: "dropped" });
    return `Dropped.${hint}`;
  }
  return `${doneMessage(await closeFollowup(project.store, input.id, { today, note, result: input.result }))}${hint}`;
}

async function readAct(request: IncomingMessage): Promise<Act> {
  if (!/^application\/json\b/.test(request.headers["content-type"] ?? "")) throw new RequestError(415, "Send JSON.");
  if (!(Number(request.headers["content-length"]) <= MAX_BODY)) throw new RequestError(413, "That's too long.");
  let body: unknown;
  try {
    body = JSON.parse(await readText(request));
  } catch {
    throw new RequestError(400, "That isn't JSON.");
  }
  const parsed = actSchema.safeParse(body);
  if (!parsed.success) throw new RequestError(400, "That isn't something the board can do.");
  return parsed.data;
}

async function answerApi(request: IncomingMessage, response: ServerResponse, route: string, options: BoardOptions): Promise<void> {
  if (!sameToken(request.headers["x-aftercheck-token"], options.token)) throw new RequestError(401, "Open the board again: this link is old.");
  if (route === "GET /api/board") sendJson(response, 200, await boardData(options));
  else if (route === "POST /api/act") {
    const message = await act(await readAct(request), options);
    sendJson(response, 200, { message, board: await boardData(options) });
  } else throw new RequestError(404, "Not found");
}

/** A name that isn't ours means another site points its domain at this machine (DNS rebinding). */
function isOurHost(request: IncomingMessage): boolean {
  const port = request.socket.localPort;
  const ours = [`127.0.0.1:${port}`, `localhost:${port}`];
  const { host, origin } = request.headers;
  return ours.includes(host ?? "") && (origin === undefined || ours.some((name) => origin === `http://${name}`));
}

async function answer(request: IncomingMessage, response: ServerResponse, options: BoardOptions): Promise<void> {
  if (!isOurHost(request)) throw new RequestError(403, "This board only answers on this machine.");
  const route = `${request.method} ${request.url?.split("?")[0]}`;
  const { html, css, js, icon } = options.assets;
  // The page itself holds no data, so it needs no token: that's in the address after the #, which browsers never send.
  if (route === "GET /") send(response, 200, "text/html", html);
  else if (route === "GET /board.css") send(response, 200, "text/css", css);
  else if (route === "GET /board.js") send(response, 200, "text/javascript", js);
  else if (route === "GET /icon.svg") send(response, 200, "image/svg+xml", icon);
  else await answerApi(request, response, route, options);
}

export function createBoard(options: BoardOptions): Server {
  return createServer((request, response) => {
    answer(request, response, options).catch((error: unknown) => {
      const isInput = error instanceof InvalidFollowupError || error instanceof FollowupNotFoundError;
      const status = error instanceof RequestError ? error.status : isInput ? 400 : 500;
      sendJson(response, status, { error: error instanceof InvalidFollowupError ? error.problems.join(" ") : errorMessage(error) });
    });
  });
}

/** Starts listening on this machine only. Resolves with the port. */
export async function listen(server: Server, port = 0): Promise<number> {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (typeof address !== "object" || address === null) throw new Error("The board has no address");
  return address.port;
}
