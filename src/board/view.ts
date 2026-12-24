/** How the board was last sorted. Each start gets a new address, so the browser can't remember it; the private store does. */
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { privateHome } from "../guard/stop-guard.js";
import type { Env } from "../guard/stop-guard.js";

export const viewSchema = z.enum(["day", "project"]);

export type View = z.output<typeof viewSchema>;

const FILE = "board.json";

export async function readView(env: Env): Promise<View> {
  try {
    return z.object({ view: viewSchema }).parse(JSON.parse(await readFile(path.join(privateHome(env) ?? "", FILE), "utf8"))).view;
  } catch {
    return "day";
  }
}

/** Does nothing without a private store: a look at the board shouldn't create one. */
export async function saveView(env: Env, view: View): Promise<void> {
  const home = privateHome(env);
  if (home && existsSync(home)) await writeFile(path.join(home, FILE), `${JSON.stringify({ view })}\n`);
}
