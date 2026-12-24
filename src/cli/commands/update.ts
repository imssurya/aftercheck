import { checklistItems, closeFollowup, snoozeFollowup, tickItems } from "../../core/actions.js";
import { storeWith } from "../../core/projects.js";
import { parseCommandArgs } from "../args.js";
import { createContext, savedHint, UsageError } from "../context.js";
import type { CliIo } from "../context.js";

export async function doneCommand(args: string[], io: CliIo): Promise<number> {
  const { values, positionals } = parseCommandArgs(args, {
    note: { type: "string" },
    item: { type: "string", multiple: true },
  });
  if (values.help) {
    io.stdout(
      [
        'aftercheck done <id> [--note "what happened"]',
        "aftercheck done <id> --item <n> [--item <n>…]",
        "",
        "  Closes a follow-up (status: done), or with --item ticks checklist items (numbered as `run` shows them).",
        "",
      ].join("\n"),
    );
    return 0;
  }
  const [ref] = positionals;
  if (!ref || positionals.length > 1) throw new UsageError('Usage: aftercheck done <id> [--note "…"] [--item <n>]');
  const context = await createContext(io, values);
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

  const closed = await closeFollowup(store, ref, { today: context.today, note: values.note });
  if (context.json) {
    context.printJson({ id: closed.id, path: closed.path, followup: closed.data });
    return 0;
  }
  context.out(`${context.style("Closed", "green")} ${closed.id}${values.note ? `: ${values.note}` : ""}`);
  context.out(context.style(savedHint(context, store, closed.path, " so everyone sees it's done"), "dim"));
  return 0;
}

export async function snoozeCommand(args: string[], io: CliIo): Promise<number> {
  const { values, positionals } = parseCommandArgs(args, {});
  if (values.help) {
    io.stdout("aftercheck snooze <id> <when>\n\n  Moves the due date: YYYY-MM-DD, tomorrow, or from today: 3d, 1w.\n");
    return 0;
  }
  const [ref, until] = positionals;
  if (!ref || !until || positionals.length > 2) throw new UsageError("Usage: aftercheck snooze <id> <when>  (e.g. 3d or 2026-12-20)");
  const context = await createContext(io, values);
  const snoozed = await snoozeFollowup(await storeWith(context.store, ref, io.env), ref, { until, today: context.today });
  if (context.json) {
    context.printJson({ id: snoozed.id, due: snoozed.data.due });
    return 0;
  }
  context.out(`Snoozed ${snoozed.id} to ${snoozed.data.due}.`);
  return 0;
}
