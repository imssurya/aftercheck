import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { Document, isMap, isScalar, parseDocument, visit } from "yaml";
import { findFollowupDir, followupPlace, placeOf, privateDir, privateProjects } from "../guard/stop-guard.js";
import type { Env } from "../guard/stop-guard.js";
import { getNotifier } from "../notifiers/index.js";
import { DATE_PATTERN } from "./dates.js";
import { followupSchema, formatIssues, withoutNulls } from "./schema.js";
import type { Followup } from "./schema.js";
import type { LoadedFollowup } from "./types.js";
import { inThisVersion } from "./version.js";

export const FOLLOWUP_DIR = ".aftercheck";
export const SCHEMA_URL = "https://unpkg.com/aftercheck@0/schema/followup.schema.json";

export interface Store {
  /** The folder with the follow-up files: a repo's `.aftercheck`, or a project's folder in the private store. */
  dir: string;
  /** The project's folder (usually the repo root). */
  root: string;
  exists: boolean;
  /** In ~/.aftercheck, only on this machine: there is nothing to commit. */
  isPrivate: boolean;
}

export interface FileProblem {
  path: string;
  problems: string[];
}

export interface LoadResult {
  followups: LoadedFollowup[];
  problems: FileProblem[];
}

export class FollowupNotFoundError extends Error {
  override readonly name = "FollowupNotFoundError";
}

async function isDirectory(candidate: string): Promise<boolean> {
  try {
    return (await stat(candidate)).isDirectory();
  } catch {
    return false;
  }
}

async function exists(candidate: string): Promise<boolean> {
  try {
    await stat(candidate);
    return true;
  } catch {
    return false;
  }
}

const PROJECT_FILE = "project.json";

/** The project folder a private folder belongs to, from its project.json. */
export async function projectRootOf(dir: string): Promise<string | undefined> {
  try {
    const parsed: unknown = JSON.parse(await readFile(path.join(dir, PROJECT_FILE), "utf8"));
    return typeof parsed === "object" && parsed !== null && "root" in parsed && typeof parsed.root === "string" ? parsed.root : undefined;
  } catch {
    return undefined;
  }
}

export interface ResolveOptions {
  cwd: string;
  dir?: string;
  env?: Env;
  /**
   * For a new follow-up: a worktree gets its own `.aftercheck` (it's committed with the change), and a folder
   * outside git becomes its own project.
   */
  forNew?: boolean;
}

/**
 * Finds where a folder's follow-ups live: an explicit `dir`, else the nearest `.aftercheck` walking up from
 * `cwd` to the git root, else (for a worktree) its main checkout's, else the private store when it's set up.
 * With none of these it points at `<git root or cwd>/.aftercheck`, created on the first `add`.
 */
export async function resolveStore(options: ResolveOptions): Promise<Store> {
  const { cwd, env = {} } = options;
  if (options.dir) {
    const dir = path.resolve(cwd, options.dir);
    return { dir, root: path.dirname(dir), exists: await isDirectory(dir), isPrivate: false };
  }
  const place = placeOf(cwd);
  const found = followupPlace(cwd, env);
  const relative = found ? path.relative(place.root, found.dir) : "";
  // To another drive, Windows has no relative path.
  const isOwn = found !== undefined && !found.isPrivate && !relative.startsWith("..") && !path.isAbsolute(relative);
  if (found && !found.isPrivate && (isOwn || !options.forNew || !place.isGit)) {
    return { dir: found.dir, root: path.dirname(found.dir), exists: true, isPrivate: false };
  }
  if (found?.isPrivate) {
    const projects = path.dirname(found.dir);
    const root = place.mainCheckout ?? place.root;
    const dir = options.forNew ? privateDir(projects, root) : found.dir;
    return { dir, root: (await projectRootOf(dir)) ?? root, exists: await isDirectory(dir), isPrivate: true };
  }
  return { dir: path.join(place.root, FOLLOWUP_DIR), root: place.root, exists: false, isPrivate: false };
}

/** A project's two possible stores, its repo folder and its private one. Undefined until the private store is set up. */
export async function projectStores(cwd: string, env: Env): Promise<{ repo: Store; private: Store } | undefined> {
  const projects = privateProjects(env);
  if (!projects) return undefined;
  const place = placeOf(cwd);
  const root = place.mainCheckout ?? place.root;
  const repoDir = findFollowupDir(cwd, env) ?? path.join(root, FOLLOWUP_DIR);
  const dir = privateDir(projects, root);
  return {
    repo: { dir: repoDir, root: path.dirname(repoDir), exists: await isDirectory(repoDir), isPrivate: false },
    private: { dir, root, exists: await isDirectory(dir), isPrivate: true },
  };
}

/** Creates the store's folder. A private one also notes which project it's for. */
export async function ensureStore(store: Store): Promise<void> {
  await mkdir(store.dir, { recursive: true });
  const note = path.join(store.dir, PROJECT_FILE);
  if (store.isPrivate && !(await exists(note))) await writeFile(note, `${JSON.stringify({ root: store.root }, null, 2)}\n`);
}

function idFromPath(file: string): string {
  return path.basename(file).replace(/\.ya?ml$/, "");
}

/** The date at the start of an id like `2026-12-06-photos-load`. */
export function dateFromId(id: string): string | undefined {
  const prefix = id.slice(0, 10);
  return DATE_PATTERN.test(prefix) ? prefix : undefined;
}

export function parseFollowup(text: string, file: string): { followup?: Followup; problems: string[] } {
  const doc = parseDocument(text, { prettyErrors: true });
  if (doc.errors.length > 0) {
    return { problems: doc.errors.map((error) => `YAML: ${error.message.split("\n")[0] ?? error.message}`) };
  }
  const parsed = followupSchema.safeParse(withoutNulls(doc.toJS()));
  if (!parsed.success) return { problems: formatIssues(parsed.error) };
  const problems = parsed.data.notify
    .filter((name) => !getNotifier(name))
    .map((name) => `notify: unknown notifier "${name}"`);
  if (!dateFromId(idFromPath(file)) && !parsed.data.created) {
    problems.push("The file name should start with a date (YYYY-MM-DD-…), or set created:");
  }
  return problems.length > 0 ? { problems } : { followup: parsed.data, problems: [] };
}

export async function loadFollowups(store: Store): Promise<LoadResult> {
  if (!store.exists) return { followups: [], problems: [] };
  const names = (await readdir(store.dir)).filter((name) => /\.ya?ml$/.test(name)).toSorted();
  const followups: LoadedFollowup[] = [];
  const problems: FileProblem[] = [];
  for (const name of names) {
    const file = path.join(store.dir, name);
    const result = parseFollowup(await readFile(file, "utf8"), file);
    if (result.followup) followups.push({ id: idFromPath(file), path: file, data: result.followup });
    else problems.push({ path: file, problems: result.problems });
  }
  followups.sort((a, b) => a.data.due.localeCompare(b.data.due) || a.id.localeCompare(b.id));
  return { followups, problems };
}

function slugOf(id: string): string {
  return dateFromId(id) ? id.slice(11) : id;
}

/** Finds a follow-up by full id, by the part after the date, or by a unique prefix of either. */
export function findFollowup(followups: readonly LoadedFollowup[], ref: string): LoadedFollowup {
  const wanted = ref.trim().replace(/\.ya?ml$/, "");
  const exact = followups.find((item) => item.id === wanted);
  if (exact) return exact;
  const bySlug = followups.filter((item) => slugOf(item.id) === wanted);
  const matches =
    bySlug.length > 0
      ? bySlug
      : followups.filter((item) => item.id.startsWith(wanted) || slugOf(item.id).startsWith(wanted));
  if (matches.length === 1 && matches[0]) return matches[0];
  if (matches.length > 1) {
    throw new FollowupNotFoundError(`"${ref}" matches several follow-ups: ${matches.map((item) => item.id).join(", ")}`);
  }
  throw new FollowupNotFoundError(`No follow-up "${ref}". Run \`aftercheck list --all\` to see them.`);
}

export function slugify(title: string): string {
  const words = title
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9\s-]/g, " ")
    .split(/[\s-]+/)
    .filter(Boolean)
    .slice(0, 6);
  return words.join("-").slice(0, 48).replace(/-+$/, "") || "follow-up";
}

const KEY_ORDER = [
  "title", "due", "repeat", "times", "owner", "expect", "if_pass", "if_fail", "change", "follows", "checks", "notify",
  "status", "created", "closed", "result", "note", "history",
];

function keyRank(key: string): number {
  return KEY_ORDER.includes(key) ? KEY_ORDER.indexOf(key) : KEY_ORDER.length;
}

function ordered(content: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const entries = Object.entries(content).filter(
    ([, value]) => value !== undefined && !(Array.isArray(value) && value.length === 0),
  );
  return Object.fromEntries(entries.toSorted(([a], [b]) => keyRank(a) - keyRank(b)));
}

/** Short lists of single words read better inline: `funnel: [a, b]`. Sentences stay one per line. */
function compactShortLists(doc: Document): void {
  visit(doc, {
    Seq(_key, node) {
      const isWords = node.items.every((item) => isScalar(item) && /^[^\s,[\]{}]{1,40}$/.test(String(item.value)));
      if (isWords && node.items.length > 0 && node.items.length <= 8) node.flow = true;
    },
  });
}

/** YAML for a new follow-up file. `content` is what the author wrote (defaults are not filled in). */
export function renderFollowup(content: Readonly<Record<string, unknown>>, id: string): string {
  const doc = new Document(ordered(content));
  compactShortLists(doc);
  const header = [
    `# yaml-language-server: $schema=${SCHEMA_URL}`,
    inThisVersion(`# aftercheck follow-up. Run its checks: npx aftercheck run ${id}`),
    inThisVersion(`# Close it: npx aftercheck done ${id} --note "what happened"`),
  ].join("\n");
  return `${header}\n${doc.toString({ lineWidth: 0, flowCollectionPadding: false })}`;
}

export async function writeNewFollowup(
  store: Store,
  followup: Followup,
  content: Readonly<Record<string, unknown>>,
  slug: string,
): Promise<LoadedFollowup> {
  await ensureStore(store);
  const created = followup.created ?? followup.due;
  let id = `${created}-${slug}`;
  for (let attempt = 2; await exists(path.join(store.dir, `${id}.yml`)); attempt += 1) {
    id = `${created}-${slug}-${attempt}`;
  }
  const file = path.join(store.dir, `${id}.yml`);
  await writeFile(file, renderFollowup(content, id), { flag: "wx" });
  return { id, path: file, data: followup };
}

/**
 * Edits a follow-up file in place, keeping its comments and layout, and
 * re-validates it before writing.
 */
export async function editFollowup(file: string, edit: (doc: Document) => void): Promise<Followup> {
  const doc = parseDocument(await readFile(file, "utf8"));
  if (!isMap(doc.contents)) throw new Error(`${file} is not a YAML mapping`);
  edit(doc);
  const text = doc.toString({ lineWidth: 0, flowCollectionPadding: false });
  const result = parseFollowup(text, file);
  if (!result.followup) throw new Error(`The edit would make ${path.basename(file)} invalid: ${result.problems.join("; ")}`);
  await writeFile(file, text);
  return result.followup;
}
