import { resumeCommand } from "../../board/ask.js";
import { byProject, loadAgenda, onlyProject } from "../../core/agenda.js";
import type { Agenda, AgendaItem, ClosedItem, ProjectAgenda } from "../../core/agenda.js";
import { whenText } from "../../core/dates.js";
import { sourceText } from "../../core/your-turn.js";
import type { YourTurnItem } from "../../core/your-turn.js";
import { parseCommandArgs } from "../args.js";
import { createContext, UsageError } from "../context.js";
import type { CliIo, CommandContext, Style } from "../context.js";
import { reportProblems } from "./list.js";

const USAGE = `aftercheck next [--by-project] [--project <name>] [--all] [--json]

  Every project's follow-ups in one list: overdue, due today, this week, later, and closed in the last 14 days.
  On top is your turn: what agents left for you at the end of a chat, and work that was never pushed or committed.
  \`done <id>\` takes one off the list, \`snooze <id> 3d\` makes it a check for that day.

  --by-project      group the list by project, the ones with something due first
  --project <name>  only projects with this in their name
  --all             every "your turn" item, also from earlier chats, not only the newest 5

  Without private follow-ups (aftercheck init --private) it only knows this repo.`;

/** How many "your turn" items to print before saying how many more there are. */
const SHOWN = 5;
const NOTE_LENGTH = 90;

interface PrintOptions {
  /** Name the project on each line. Not needed under a project's own heading. */
  withProject: boolean;
  all: boolean;
}

function inBrackets(context: CommandContext, ...parts: (string | undefined | false)[]): string {
  return context.style(`(${parts.filter(Boolean).join(", ")})`, "dim");
}

function printTurns(context: CommandContext, items: readonly YourTurnItem[], withProject: boolean): void {
  for (const item of items) {
    context.out(`- ${item.text}  ${inBrackets(context, withProject && item.project, sourceText(item, context.today))}`);
    context.out(context.style(`  ${item.id}`, "dim"));
    const reopen = resumeCommand(item, context.io.env);
    if (reopen) context.out(context.style(`  ${reopen}`, "dim"));
  }
}

function printYourTurn(context: CommandContext, { yourTurn, earlier }: Pick<Agenda, "yourTurn" | "earlier">, { withProject, all }: PrintOptions): void {
  if (yourTurn.length + earlier.length === 0) return;
  context.out(context.style("Your turn", "bold", "yellow"));
  const shown = all ? yourTurn : yourTurn.slice(0, SHOWN);
  printTurns(context, shown, withProject);
  const rest = [
    shown.length < yourTurn.length ? `${yourTurn.length - shown.length} more` : undefined,
    !all && earlier.length > 0 ? `${earlier.length} older, probably settled` : undefined,
  ].filter(Boolean);
  if (rest.length > 0) context.out(`  ${rest.join(", and ")}: add --all to see them.`);
  context.out("");
  if (!all || earlier.length === 0) return;
  context.out(`${context.style("Earlier", "bold")}  ${context.style("(you've had a newer chat there since, so these may be settled)", "dim")}`);
  printTurns(context, earlier, withProject);
  context.out("");
}

function printOpen(context: CommandContext, heading: string, items: readonly AgendaItem[], color: Style, withProject = true): void {
  if (items.length === 0) return;
  context.out(context.style(heading, "bold", color));
  for (const item of items) {
    const when = item.due <= context.today ? whenText(item.due, context.today) : item.due;
    context.out(`- ${item.title}  ${inBrackets(context, withProject && item.project, when, item.repeats)}`);
    context.out(context.style(`  ${item.id}`, "dim"));
  }
  context.out("");
}

/** Closing notes can be long. The file and the board have all of it. */
function shorten(note: string): string {
  const line = note.replace(/\s+/g, " ");
  return line.length <= NOTE_LENGTH ? line : `${line.slice(0, NOTE_LENGTH).replace(/\s+\S*$/, "")}…`;
}

function printClosed(context: CommandContext, items: readonly ClosedItem[], withProject = true): void {
  if (items.length === 0) return;
  context.out(context.style("Recently closed", "bold"));
  for (const item of items) {
    const color = item.result === "pass" ? "green" : item.result === "fail" ? "red" : "dim";
    const note = item.note ? `: ${shorten(item.note)}` : "";
    context.out(`- ${context.style(item.result ?? "done", color)}  ${item.title}${note}  ${inBrackets(context, withProject && item.project, item.closed)}`);
  }
  context.out("");
}

/** "2 checks due, 1 your turn", for a project's heading. */
export function projectSummary({ dueCount, yourTurn, open }: ProjectAgenda): string {
  const parts = [
    dueCount > 0 ? `${dueCount} check${dueCount === 1 ? "" : "s"} due` : undefined,
    yourTurn.length > 0 ? `${yourTurn.length} your turn` : undefined,
  ].filter(Boolean);
  if (parts.length > 0) return parts.join(", ");
  return open.length > 0 ? `next check ${open[0]?.due}` : "nothing open";
}

function printProject(context: CommandContext, group: ProjectAgenda, all: boolean): void {
  context.out(`${context.style(group.project, "bold", "cyan")}  ${context.style(projectSummary(group), "dim")}`);
  context.out("");
  printOpen(context, "Due", group.open.slice(0, group.dueCount), "red", false);
  printYourTurn(context, group, { withProject: false, all });
  printOpen(context, "Later", group.open.slice(group.dueCount), "cyan", false);
  printClosed(context, group.closed, false);
}

export async function nextCommand(args: string[], io: CliIo): Promise<number> {
  const { values } = parseCommandArgs(args, { "by-project": { type: "boolean" }, project: { type: "string" }, all: { type: "boolean" } });
  if (values.help) {
    io.stdout(`${USAGE}\n`);
    return 0;
  }
  const context = await createContext(io, values);
  const everything = await loadAgenda(io.env, io.now, context.store);
  const agenda = values.project === undefined ? everything : onlyProject(everything, values.project);
  const groups = byProject(agenda);
  if (values.project !== undefined && groups.length === 0) {
    const names = byProject(everything).map(({ project }) => project);
    throw new UsageError(`Nothing for a project called "${values.project}".${names.length > 0 ? ` There is something for: ${names.join(", ")}` : ""}`);
  }
  reportProblems(context, agenda.problems);
  if (context.json) {
    context.printJson(values["by-project"] ? { today: agenda.today, projects: groups, problems: agenda.problems } : agenda);
    return 0;
  }
  const { overdue, dueToday, thisWeek, later, closed } = agenda;
  const all = values.all ?? false;
  if (values["by-project"]) {
    for (const group of groups) printProject(context, group, all);
  } else {
    printYourTurn(context, agenda, { withProject: true, all });
    printOpen(context, "Overdue", overdue, "red");
    printOpen(context, "Today", dueToday, "yellow");
    printOpen(context, "This week", thisWeek, "cyan");
    printOpen(context, "Later", later, "cyan");
    printClosed(context, closed);
  }
  if (overdue.length + dueToday.length + thisWeek.length + later.length === 0) context.out("No follow-ups are open.");
  else context.out(`Run one from any folder: ${context.cli} run <id>`);
  return 0;
}
