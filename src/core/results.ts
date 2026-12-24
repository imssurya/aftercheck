/** How earlier changes turned out: what a finished follow-up says, for whoever plans a similar change. */
import path from "node:path";
import { COMMON } from "../guard/stop-guard.js";
import type { Env } from "../guard/stop-guard.js";
import type { ProjectFollowups } from "./projects.js";
import { loadFollowups, projectStores } from "./store.js";
import type { Store } from "./store.js";

export interface PastResult {
  id: string;
  title: string;
  project: string;
  /** The project's folder. */
  root: string;
  /** From the private store: it doesn't belong in a repo. */
  isPrivate: boolean;
  closed: string;
  /** Missing when it was closed with only a note. */
  result?: "pass" | "fail";
  note?: string;
  /** How many rounds of a repeating follow-up are finished. The result is the last one's. */
  rounds?: number;
  /** What the change was, from the follow-up. */
  change?: string;
  expect: string;
}

/** What's known from a project's finished follow-ups, newest first. Leaves out dropped ones, and ones that say nothing. */
export function pastResults({ name, store, followups }: ProjectFollowups): PastResult[] {
  return followups
    .flatMap(({ id, data }): PastResult[] => {
      const rounds = data.history.length;
      const isFinished = data.status === "done" && data.result !== "dropped";
      const last = isFinished ? { closed: data.closed ?? data.due, result: data.result, note: data.note } : data.history.at(-1);
      if (!last || last.result === "dropped" || (!last.result && !last.note)) return [];
      return [
        {
          id,
          title: data.title,
          project: name,
          root: store.root,
          isPrivate: store.isPrivate,
          closed: last.closed,
          result: last.result,
          note: last.note,
          ...(rounds > 0 ? { rounds: rounds + (isFinished ? 1 : 0) } : {}),
          change: data.change?.summary,
          expect: data.expect,
        },
      ];
    })
    .toSorted((a, b) => b.closed.localeCompare(a.closed));
}

/** The results of the project a store belongs to, from its repo and from its private store. */
export async function projectResults(store: Store, env: Env): Promise<PastResult[]> {
  const known = await projectStores(store.root, env);
  const stores = new Map([store, known?.repo, known?.private].filter((item) => item?.exists).map((item) => [item?.dir, item]));
  const loaded = await Promise.all(
    [...stores.values()].filter((item) => item !== undefined).map(async (item) => pastResults({ name: path.basename(item.root), store: item, ...(await loadFollowups(item)) })),
  );
  return loaded.flat().toSorted((a, b) => b.closed.localeCompare(a.closed));
}

/** The words that say what a text is about, in any script. */
function wordsOf(text: string): Set<string> {
  const words = text.toLowerCase().match(/[\p{L}\p{M}\p{N}]{3,}/gu) ?? [];
  return new Set(words.filter((word) => !COMMON.has(word)).map((word) => word.replace(/s$/, "")));
}

/** The results that share the most words with what's asked, best first. */
export function findResults(results: readonly PastResult[], about: string, atLeast = 1): PastResult[] {
  const wanted = wordsOf(about);
  return results
    .map((item) => {
      const words = wordsOf([item.title, item.change, item.expect, item.note].filter(Boolean).join(" "));
      return { item, shared: [...wanted].filter((word) => words.has(word)).length };
    })
    .filter(({ shared }) => shared >= atLeast)
    .toSorted((a, b) => b.shared - a.shared || b.item.closed.localeCompare(a.item.closed))
    .map(({ item }) => item);
}

const NOTE_LENGTH = 200;

/** "Shorter welcome text: failed on 2026-12-20. Sign-ups fell, so the old text is back." */
export function resultText({ title, result, closed, note, rounds }: PastResult): string {
  const how = result ? { pass: "passed", fail: "failed" }[result] : "closed";
  const line = note?.replace(/\s+/g, " ").trim() ?? "";
  const learned = line.length <= NOTE_LENGTH ? line : `${line.slice(0, NOTE_LENGTH).replace(/\s+\S*$/, "")}…`;
  return `${title}: ${how} on ${closed}${rounds ? `, after ${rounds} round${rounds === 1 ? "" : "s"}` : ""}.${learned ? ` ${learned}` : ""}`;
}
