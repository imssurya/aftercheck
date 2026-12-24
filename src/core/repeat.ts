/** Repeating follow-ups: closing one round saves its result to `history` and moves the due date on. */
import { addInterval } from "./dates.js";
import type { Followup } from "./schema.js";
import type { EarlierResult, LoadedFollowup } from "./types.js";

/** Which round is open now (or was the last one), starting at 1. */
export function roundOf(followup: Followup): number {
  return followup.history.length + 1;
}

const UNITS: Readonly<Record<string, string>> = { d: "day", w: "week", mo: "month" };

/** "7d" as "every 7 days", "1mo" as "every month". */
function everyText(interval: string): string {
  const [, count = "", unit = ""] = /^(\d+)\s*(\w+)$/.exec(interval.trim()) ?? [];
  const name = UNITS[unit] ?? unit;
  return count === "1" ? `every ${name}` : `every ${count} ${name}s`;
}

/** "2 of 3" or "every month"; undefined when it doesn't repeat. */
export function repeatText(followup: Followup): string | undefined {
  if (!followup.repeat) return undefined;
  return followup.times ? `${roundOf(followup)} of ${followup.times}` : everyText(followup.repeat);
}

export function isLastRound(followup: Followup): boolean {
  return !followup.repeat || (followup.times !== undefined && roundOf(followup) >= followup.times);
}

/**
 * The next due date after `today`. Counted from the first round, so a snooze moves one round and not the rest, and
 * "the 31st of each month" doesn't drift to the 28th after February.
 */
export function nextDue(followup: Followup, repeat: string, today: string): string {
  const first = followup.history[0]?.due ?? followup.due;
  const after = followup.due > today ? followup.due : today;
  let next = first;
  for (let count = 1; next <= after; count += 1) next = addInterval(first, repeat, count);
  return next;
}

/** What came before, oldest first: the follow-ups it `follows`, then its own finished rounds. */
export function earlierResults(followup: LoadedFollowup, others: readonly LoadedFollowup[]): EarlierResult[] {
  const chain: LoadedFollowup[] = [followup];
  for (;;) {
    const wanted = chain[0]?.data.follows;
    const previous = wanted === undefined ? undefined : others.find((item) => item.id === wanted);
    if (!previous || chain.some((item) => item.id === previous.id)) break;
    chain.unshift(previous);
  }
  return chain.flatMap((item) => {
    const rounds = item.data.history.map(({ due, result, note }) => ({ id: item.id, due, result, note }));
    if (item === followup) return rounds;
    const { due, result, note, status } = item.data;
    return [...rounds, { id: item.id, due, result, note: status === "open" ? "still open" : note }];
  });
}
