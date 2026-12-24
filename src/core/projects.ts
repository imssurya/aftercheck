/**
 * Every project on this machine that has follow-ups: the private store's folders, and the repos with their own
 * `.aftercheck/` that aftercheck has been run in (kept in ~/.aftercheck/repos.json). Only once the private store
 * is set up; without it aftercheck stays inside the current repo and writes nothing in the home folder.
 */
import { cp, mkdir, readdir, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { knownRepos, privateHome, privateProjects } from "../guard/stop-guard.js";
import type { Env } from "../guard/stop-guard.js";
import { ensureStore, findFollowup, FOLLOWUP_DIR, FollowupNotFoundError, loadFollowups, projectRootOf } from "./store.js";
import type { FileProblem, Store } from "./store.js";
import type { LoadedFollowup } from "./types.js";

export interface Project {
  name: string;
  store: Store;
}

export interface ProjectFollowups extends Project {
  followups: LoadedFollowup[];
  problems: FileProblem[];
}

async function isFolder(file: string): Promise<boolean> {
  try {
    return (await stat(file)).isDirectory();
  } catch {
    return false;
  }
}

/** Two projects can share a folder name; the parent folder tells them apart. */
function withUniqueNames(projects: readonly Project[]): Project[] {
  return projects.map((project) => {
    const isTaken = projects.some((other) => other !== project && other.name === project.name);
    return isTaken ? { ...project, name: path.join(path.basename(path.dirname(project.store.root)), project.name) } : project;
  });
}

export async function listProjects(env: Env): Promise<Project[]> {
  const folder = privateProjects(env);
  if (!folder) return [];
  const projects: Project[] = [];
  for (const root of knownRepos(env)) {
    const dir = path.join(root, FOLLOWUP_DIR);
    if (await isFolder(dir)) projects.push({ name: path.basename(root), store: { dir, root, exists: true, isPrivate: false } });
  }
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(folder, entry.name);
    const root = (await projectRootOf(dir)) ?? dir;
    projects.push({ name: path.basename(root), store: { dir, root, exists: true, isPrivate: true } });
  }
  return withUniqueNames(projects).toSorted((a, b) => a.name.localeCompare(b.name));
}

export async function loadProjects(env: Env): Promise<ProjectFollowups[]> {
  const projects = await listProjects(env);
  return Promise.all(projects.map(async (project) => ({ ...project, ...(await loadFollowups(project.store)) })));
}

/** Remembers a repo with its own `.aftercheck/`, so `next` and the board can list it. */
export async function rememberRepo(store: Store, env: Env): Promise<void> {
  const home = privateHome(env);
  if (!home || !privateProjects(env) || store.isPrivate || !store.exists || path.basename(store.dir) !== FOLLOWUP_DIR) return;
  const known = knownRepos(env);
  if (known.includes(store.root)) return;
  await writeFile(path.join(home, "repos.json"), `${JSON.stringify([...known, store.root].toSorted(), null, 2)}\n`);
}

/** The store that has this follow-up: the current one, else the only other project with it. */
export async function storeWith(store: Store, ref: string, env: Env): Promise<Store> {
  const { followups } = await loadFollowups(store);
  try {
    findFollowup(followups, ref);
    return store;
  } catch (error) {
    if (!(error instanceof FollowupNotFoundError)) throw error;
    const matches: Store[] = [];
    for (const project of await loadProjects(env)) {
      try {
        findFollowup(project.followups, ref);
        matches.push(project.store);
      } catch {
        // Not in this project.
      }
    }
    const [only] = matches;
    if (matches.length !== 1 || !only) throw error;
    return only;
  }
}

/** The full id of a follow-up in this project, or in the only other project that has it. */
export async function fullId(store: Store, ref: string, env: Env): Promise<string> {
  const { followups } = await loadFollowups(await storeWith(store, ref, env));
  return findFollowup(followups, ref).id;
}

/** Turns the private store on. */
export async function createPrivateStore(env: Env): Promise<{ home: string; created: boolean }> {
  const home = privateHome(env);
  if (!home) throw new Error("No home folder found. Set AFTERCHECK_HOME to a folder for your private follow-ups.");
  const created = privateProjects(env) === undefined;
  await mkdir(path.join(home, "projects"), { recursive: true });
  return { home, created };
}

/** Moves every file of one store into another. Nothing is overwritten. */
export async function moveStore(from: Store, to: Store): Promise<string[]> {
  const names = (await readdir(from.dir)).filter((name) => name !== "project.json");
  const taken = to.exists ? new Set(await readdir(to.dir)) : new Set<string>();
  const clash = names.filter((name) => taken.has(name));
  if (clash.length > 0) throw new Error(`Already in ${to.dir}: ${clash.join(", ")}. Nothing was moved.`);
  await ensureStore(to);
  for (const name of names) await cp(path.join(from.dir, name), path.join(to.dir, name), { recursive: true });
  await rm(from.dir, { recursive: true });
  return names.filter((name) => /\.ya?ml$/.test(name));
}
