import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach } from "vitest";

const created: string[] = [];

afterEach(async () => {
  // Windows won't remove a folder that a git we started is still in, so it tries again.
  await Promise.all(created.splice(0).map((dir) => rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })));
});

/** A throwaway folder that looks like a git repo, removed after the test. */
export async function tempRepo(files: Readonly<Record<string, string>> = {}): Promise<string> {
  const dir = await tempFolder(files);
  await mkdir(path.join(dir, ".git"), { recursive: true });
  return dir;
}

/** A throwaway folder outside git, removed after the test. Its path has no symlinks in it. */
export async function tempFolder(files: Readonly<Record<string, string>> = {}): Promise<string> {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), "aftercheck-test-")));
  created.push(dir);
  for (const [name, content] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(dir, name)), { recursive: true });
    await writeFile(path.join(dir, name), content);
  }
  return dir;
}
