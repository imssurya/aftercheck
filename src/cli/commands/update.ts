import { checklistItems, closeFollowup, snoozeFollowup, tickItems } from "../../core/actions.js";
import { storeWith } from "../../core/projects.js";
import { resultSchema } from "../../core/schema.js";
import type { FollowupResult } from "../../core/schema.js";
import type { Store } from "../../core/store.js";
import type { LoadedFollowup } from "../../core/types.js";
import { closeTurnItem, isTurnId, postponeTurnItem } from "../../core/your-turn.js";
import { parseCommandArgs } from "../args.js";
import { createContext, savedHint, UsageError } from "../context.js";
import type { CliIo, CommandContext } from "../context.js";

/** Says what closing did: the round that was saved, or the follow-up that's now done. */
function printClosed(context: CommandContext, store: Store, closed: LoadedFollowup, note: string | undefined): void {
  const { data } = closed;
  const round = data.status === "open" ? data.history.at(-1) : undefined;
  const result = round ? round.result : data.result;
  const outcome = [result, note].filter(Boolean).join(", ");
  const what = round ? `Saved round ${data.history.length}${data.times ? ` of ${data.times}` : ""} of` : result === "dropped" ? "Dropped" : "Closed";
  context.out(`${context.style(what, "green")} ${closed.id}${outcome && result !== "dropped" ? `: ${outcome}` : note ? `: ${note}` : ""}`);
  if (round) context.out(`Next: ${data.due}. To stop repeating it: ${context.cli} drop ${closed.id}`);
  context.out(context.style(savedHint(context, store, closed.path, " so everyone sees it's done"), "dim"));
}

/** Takes something off "Your turn". */
async function closeTurn(context: CommandContext, id: string): Promise<number> {
  const item = await closeTurnItem(id, { env: context.io.env, now: context.io.now });
  if (context.json) context.printJson(item);
  else context.out(`${context.style("Off your list", "green")}: ${item.text}`);
  return 0;
}

function parseResult(text: string | undefined): FollowupResult | undefined {
  if (text === undefined) return undefined;
  const parsed = resultSchema.safeParse(text);
  if (!parsed.success) throw new UsageError("--result takes pass, fail or dropped");
  return parsed.data;
}

export async function dropCommand(args: string[], io: CliIo): Promise<number> {
  const { values, positionals } = parseCommandArgs(args, { note: { type: "string" } });
  if (values.help) {
    io.stdout('aftercheck drop <id> [--note "why"]\n\n  Closes a follow-up nobody needs any more (result: dropped). A repeating one stops.\n');
    return 0;
  }
  const [ref] = positionals;
  if (!ref || positionals.length > 1) throw new UsageError('Usage: aftercheck drop <id> [--note "…"]');
  const context = await createContext(io, values);
  if (isTurnId(ref)) return closeTurn(context, ref);
  const store = await storeWith(context.store, ref, io.env);
  const dropped = await closeFollowup(store, ref, { today: context.today, note: values.note, result: "dropped" });
  if (context.json) context.printJson({ id: dropped.id, path: dropped.path, followup: dropped.data });
  else printClosed(context, store, dropped, values.note);
  return 0;
}

export async function doneCommand(args: string[], io: CliIo): Promise<number> {
  const { values, positionals } = parseCommandArgs(args, {
    note: { type: "string" },
    result: { type: "string" },
    item: { type: "string", multiple: true },
  });
  if (values.help) {
    io.stdout(
      [
        'aftercheck done <id> [--result pass|fail|dropped] [--note "what happened"]',
        "aftercheck done <id> --item <n> [--item <n>…]",
        "",
        "  The result comes from the pass rule when an agent check was recorded; --result sets it otherwise.",
        "  A repeating follow-up saves this round and moves to its next date.",
        "  Closes a follow-up (status: done), or with --item ticks checklist items (numbered as `run` shows them).",
        "  With an id from \"Your turn\" (turn-…), takes it off that list.",
        "",
      ].join("\n"),
    );
    return 0;
  }
  const [ref] = positionals;
  if (!ref || positionals.length > 1) throw new UsageError('Usage: aftercheck done <id> [--note "…"] [--item <n>]');
  const context = await createContext(io, values);
  if (isTurnId(ref)) return closeTurn(context, ref);
  const store = await storeWith(context.store, ref, io.env);

  if (values.item && values.item.length > 0) {
    const numbers = values.item.map(Number);
    if (numbers.some((number) => !Number.isInteger(number) || number < 1)) {
      throw new UsageError("--item takes the item's number, starting at 1");
    }
    const updated = await tickItems(store, ref, numbers);
    const items = checklistItems(updated.data);
    if (context.json) {
      context.printJson({ id: updated.id, items });
      return 0;
    }
    for (const number of numbers) context.out(`Ticked ${number}: ${items[number - 1]?.text ?? ""}`);
    const done = items.filter((item) => item.done).length;
    context.out(`${done} of ${items.length} checklist items done in ${updated.id}.`);
    return 0;
  }

  const closed = await closeFollowup(store, ref, { today: context.today, note: values.note, result: parseResult(values.result) });
  if (context.json) {
    context.printJson({ id: closed.id, path: closed.path, followup: closed.data });
    return 0;
  }
  printClosed(context, store, closed, values.note);
  return 0;
}

export async function snoozeCommand(args: string[], io: CliIo): Promise<number> {
  const { values, positionals } = parseCommandArgs(args, {});
  if (values.help) {
    io.stdout("aftercheck snooze <id> <when>\n\n  Moves the due date: YYYY-MM-DD, tomorrow, or from today: 3d, 1w.\n  With an id from \"Your turn\" (turn-…), makes it a check for that day.\n");
    return 0;
  }
  const [ref, until] = positionals;
  if (!ref || !until || positionals.length > 2) throw new UsageError("Usage: aftercheck snooze <id> <when>  (e.g. 3d or 2026-12-20)");
  const context = await createContext(io, values);
  if (isTurnId(ref)) {
    const created = await postponeTurnItem(ref, until, { env: io.env, now: io.now });
    if (context.json) context.printJson({ id: created.id, path: created.path, followup: created.data });
    else context.out(`Now a check, due ${created.data.due}: ${created.id}`);
    return 0;
  }
  const snoozed = await snoozeFollowup(await storeWith(context.store, ref, io.env), ref, { until, today: context.today });
  if (context.json) {
    context.printJson({ id: snoozed.id, due: snoozed.data.due });
    return 0;
  }
  context.out(`Snoozed ${snoozed.id} to ${snoozed.data.due}.`);
  return 0;
}
