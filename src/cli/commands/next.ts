import { resumeCommand } from "../../board/ask.js";
import { loadAgenda } from "../../core/agenda.js";
import type { AgendaItem, ClosedItem } from "../../core/agenda.js";
import { whenText } from "../../core/dates.js";
import { sourceText } from "../../core/your-turn.js";
import type { YourTurnItem } from "../../core/your-turn.js";
import { parseCommandArgs } from "../args.js";
import { createContext } from "../context.js";
import type { CliIo, CommandContext, Style } from "../context.js";
import { reportProblems } from "./list.js";

const USAGE = `aftercheck next [--json]

  Every project's follow-ups in one list: overdue, due today, this week, later, and closed in the last 14 days.
  On top is your turn: what agents left for you at the end of a chat, and work that was never pushed or committed.
  \`done <id>\` takes one off the list, \`snooze <id> 3d\` makes it a check for that day.
  Without private follow-ups (aftercheck init --private) it only knows this repo.`;

function printOpen(context: CommandContext, heading: string, items: readonly AgendaItem[], color: Style): void {
  if (items.length === 0) return;
  context.out(context.style(heading, "bold", color));
  for (const item of items) {
    const when = item.due <= context.today ? whenText(item.due, context.today) : item.due;
    const repeats = item.repeats ? `, ${item.repeats}` : "";
    context.out(`- ${item.title}  ${context.style(`(${item.project}, ${when}${repeats})`, "dim")}`);
    context.out(context.style(`  ${item.id}`, "dim"));
  }
  context.out("");
}

export function printYourTurn(context: CommandContext, items: readonly YourTurnItem[]): void {
  if (items.length === 0) return;
  context.out(context.style("Your turn", "bold", "yellow"));
  for (const item of items) {
    context.out(`- ${item.text}  ${context.style(`(${item.project}, ${sourceText(item, context.today)})`, "dim")}`);
    context.out(context.style(`  ${item.id}`, "dim"));
    const reopen = resumeCommand(item, context.io.env);
    if (reopen) context.out(context.style(`  ${reopen}`, "dim"));
  }
  context.out("");
}

const NOTE_LENGTH = 90;

/** Closing notes can be long. The file and the board have all of it. */
function shorten(note: string): string {
  const line = note.replace(/\s+/g, " ");
  return line.length <= NOTE_LENGTH ? line : `${line.slice(0, NOTE_LENGTH).replace(/\s+\S*$/, "")}…`;
}

function printClosed(context: CommandContext, items: readonly ClosedItem[]): void {
  if (items.length === 0) return;
  context.out(context.style("Recently closed", "bold"));
  for (const item of items) {
    const color = item.result === "pass" ? "green" : item.result === "fail" ? "red" : "dim";
    const note = item.note ? `: ${shorten(item.note)}` : "";
    context.out(`- ${context.style(item.result ?? "done", color)}  ${item.title}${note}  ${context.style(`(${item.project}, ${item.closed})`, "dim")}`);
  }
  context.out("");
}

export async function nextCommand(args: string[], io: CliIo): Promise<number> {
  const { values } = parseCommandArgs(args, {});
  if (values.help) {
    io.stdout(`${USAGE}\n`);
    return 0;
  }
  const context = await createContext(io, values);
  const agenda = await loadAgenda(io.env, io.now, context.store);
  reportProblems(context, agenda.problems);
  if (context.json) {
    context.printJson(agenda);
    return 0;
  }
  const { yourTurn, overdue, dueToday, thisWeek, later, closed } = agenda;
  printYourTurn(context, yourTurn);
  printOpen(context, "Overdue", overdue, "red");
  printOpen(context, "Today", dueToday, "yellow");
  printOpen(context, "This week", thisWeek, "cyan");
  printOpen(context, "Later", later, "cyan");
  printClosed(context, closed);
  if (overdue.length + dueToday.length + thisWeek.length + later.length === 0) context.out("No follow-ups are open.");
  else context.out(`Run one from any folder: ${context.cli} run <id>`);
  return 0;
}
