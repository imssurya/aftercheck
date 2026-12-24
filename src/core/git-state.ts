/**
 * Work that's only on this machine: commits nobody pushed, and changes nobody committed. Read from git itself, not from
 * what an agent said about it.
 */
import { execFile } from "node:child_process";
import { lstat } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

export interface GitState {
  branch: string;
  /** Commits on this branch that are on no remote. Always 0 in a repo without a remote. */
  unpushed: number;
  /** Changed files git knows of, but not ones that tools write by themselves. New files are left out: they're often logs and downloads. */
  changed: number;
  /** When the work was last touched. */
  touched?: Date;
  /** When the oldest of it was made. */
  since?: Date;
}

const run = promisify(execFile);
const LIMIT_MS = 2000;
/** Enough to say how old the changes are, without looking at every file of a big one. */
const LOOKED_AT = 50;

async function git(root: string, ...args: string[]): Promise<string> {
  const { stdout } = await run("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", ...args], {
    cwd: root,
    timeout: LIMIT_MS,
    maxBuffer: 8 * 1024 * 1024,
    windowsHide: true,
  });
  return stdout;
}

/** The files `git status --porcelain=v2 -z` lists as changed, relative to the root. */
export function changedFiles(status: string): string[] {
  const files: string[] = [];
  const entries = status.split("\0");
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index] ?? "";
    // 1 XY sub mH mI mW hH hI path; 2 has a score before the path, and the old path as the next entry; u has three hashes.
    const fields = { "1": 8, "2": 9, u: 10 }[entry[0] ?? ""];
    if (fields !== undefined) files.push(entry.split(" ").slice(fields).join(" "));
    if (entry.startsWith("2 ")) index += 1;
  }
  return files;
}

/** Files that change without anyone working on them: the system's, editors' and agents' settings, caches, generated code. */
const WRITTEN_BY_TOOLS = /(?:^|\/)(?:\.DS_Store|Thumbs\.db|desktop\.ini|\.(?:claude|firebase|idea|vscode)\/.*|[^/]*\.cache|GeneratedPluginRegistrant\.\w+)$/;

async function modifiedAt(file: string): Promise<number | undefined> {
  try {
    return (await lstat(file)).mtimeMs;
  } catch {
    return undefined; // Deleted: its age isn't known.
  }
}

/** Nothing for a folder that isn't a git repo, or when git isn't there or takes too long. */
export async function gitState(root: string): Promise<GitState | undefined> {
  try {
    const [status, remotes, log] = await Promise.all([
      git(root, "status", "--porcelain=v2", "--branch", "--untracked-files=no", "-z"),
      git(root, "for-each-ref", "--count=1", "refs/remotes"),
      git(root, "log", "--format=%ct", "--max-count=500", "HEAD", "--not", "--remotes").catch(() => ""), // No commits yet.
    ]);
    const branch = /(?:^|\0)# branch\.head ([^\0]+)/.exec(status)?.[1] ?? "";
    const commits = remotes === "" || branch === "(detached)" ? [] : log.split("\n").filter(Boolean).map((seconds) => Number(seconds) * 1000);
    const files = changedFiles(status).filter((file) => !WRITTEN_BY_TOOLS.test(file));
    const ages = await Promise.all(files.slice(0, LOOKED_AT).map((file) => modifiedAt(path.join(root, file))));
    const times = [...commits, ...ages.filter((time) => time !== undefined)];
    return {
      branch,
      unpushed: commits.length,
      changed: files.length,
      ...(times.length === 0 ? {} : { touched: new Date(Math.max(...times)), since: new Date(Math.min(...times)) }),
    };
  } catch {
    return undefined;
  }
}
