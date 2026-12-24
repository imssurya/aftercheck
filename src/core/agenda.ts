/** One list of follow-ups across projects, for `aftercheck next`, the MCP server and the board. */
import path from "node:path";
import type { Env } from "../guard/stop-guard.js";
import { addDays, localDate } from "./dates.js";
import { listProjects } from "./projects.js";
import type { Project, ProjectFollowups } from "./projects.js";
import { repeatText } from "./repeat.js";
import type { FollowupResult } from "./schema.js";
import { loadFollowups } from "./store.js";
import type { FileProblem, Store } from "./store.js";
import type { LoadedFollowup } from "./types.js";
import { loadYourTurn } from "./your-turn.js";
import type { YourTurnItem } from "./your-turn.js";

export interface AgendaItem {
  project: string;
  /** The project's folder. */
  root: string;
  /** The folder with the follow-up's file. */
  dir: string;
  isPrivate: boolean;
  id: string;
  title: string;
  due: string;
  expect: string;
  if_pass?: string;
  if_fail?: string;
  checks: string[];
  /** "2 of 3" or "every month", for a repeating follow-up. */
  repeats?: string;
}

export interface ClosedItem {
  project: string;
  id: string;
  title: string;
  closed: string;
  result?: FollowupResult;
  note?: string;
}

export interface Agenda {
  today: string;
  /** What agents left for the user, newest first. */
  yourTurn: YourTurnItem[];
  overdue: AgendaItem[];
  dueToday: AgendaItem[];
  /** Due in the next 7 days. */
  thisWeek: AgendaItem[];
  later: AgendaItem[];
  /** Closed in the last 14 days, newest first. Each finished round of a repeating follow-up counts. */
  closed: ClosedItem[];
  problems: FileProblem[];
}

const WEEK = 7;
const RECENT = 14;

function closedItems(project: string, { id, data }: LoadedFollowup): ClosedItem[] {
  const rounds = data.history.map(({ closed, result, note }) => ({ project, id, title: data.title, closed, result, note }));
  if (data.status !== "done") return rounds;
  return [...rounds, { project, id, title: data.title, closed: data.closed ?? data.due, result: data.result, note: data.note }];
}

export function buildAgenda(projects: readonly ProjectFollowups[], today: string, yourTurn: YourTurnItem[] = []): Agenda {
  const open = projects
    .flatMap(({ name, store, followups }) =>
      followups
        .filter((item) => item.data.status === "open")
        .map(({ id, data }): AgendaItem => ({
          project: name,
          root: store.root,
          dir: store.dir,
          isPrivate: store.isPrivate,
          id,
          title: data.title,
          due: data.due,
          expect: data.expect,
          if_pass: data.if_pass,
          if_fail: data.if_fail,
          checks: data.checks.map((check) => check.source),
          repeats: repeatText(data),
        })),
    )
    .toSorted((a, b) => a.due.localeCompare(b.due) || a.id.localeCompare(b.id));
  const weekEnd = addDays(today, WEEK);
  const since = addDays(today, -RECENT);
  return {
    today,
    yourTurn,
    overdue: open.filter((item) => item.due < today),
    dueToday: open.filter((item) => item.due === today),
    thisWeek: open.filter((item) => item.due > today && item.due <= weekEnd),
    later: open.filter((item) => item.due > weekEnd),
    closed: projects
      .flatMap(({ name, followups }) => followups.flatMap((item) => closedItems(name, item)))
      .filter((item) => item.closed >= since)
      .toSorted((a, b) => b.closed.localeCompare(a.closed)),
    problems: projects.flatMap((project) => project.problems),
  };
}

/** Every known project, and `current` when it isn't one of them. */
export async function knownProjects(env: Env, current?: Store): Promise<Project[]> {
  const projects = await listProjects(env);
  if (!current?.exists || projects.some((project) => project.store.dir === current.dir)) return projects;
  return [...projects, { name: path.basename(current.root), store: current }];
}

export async function loadProject(project: Project): Promise<ProjectFollowups> {
  return { ...project, ...(await loadFollowups(project.store)) };
}

export async function loadAgenda(env: Env, now: Date, current?: Store): Promise<Agenda> {
  const projects = await knownProjects(env, current);
  const [followups, yourTurn] = await Promise.all([Promise.all(projects.map(loadProject)), loadYourTurn({ env, now, projects })]);
  return buildAgenda(followups, localDate(now), yourTurn);
}
