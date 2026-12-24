import { dueFollowups } from "../../core/actions.js";
import { whenText } from "../../core/dates.js";
import { repeatText } from "../../core/repeat.js";
import { followupState } from "../../core/runner.js";
import type { FollowupResult } from "../../core/schema.js";
import type { FileProblem } from "../../core/store.js";
import type { FollowupState, LoadedFollowup } from "../../core/types.js";
import { parseCommandArgs } from "../args.js";
import { createContext, relativePath, UsageError } from "../context.js";
import type { CliIo, CommandContext } from "../context.js";

export interface FollowupSummary {
  id: string;
  path: string;
  title: string;
  due: string;
  state: FollowupState;
  owner?: string;
  expect: string;
  if_pass?: string;
  if_fail?: string;
  checks: string[];
  /** "2 of 3" or "every month". */
  repeats?: string;
  result?: FollowupResult;
}

export function summarize(followup: LoadedFollowup, today: string): FollowupSummary {
  return {
    id: followup.id,
    path: followup.path,
    title: followup.data.title,
    due: followup.data.due,
    state: followupState(followup.data, today),
    owner: followup.data.owner,
    expect: followup.data.expect,
    if_pass: followup.data.if_pass,
    if_fail: followup.data.if_fail,
    checks: followup.data.checks.map((check) => check.source),
    repeats: repeatText(followup.data),
    result: followup.data.result,
  };
}

export function reportProblems(context: CommandContext, problems: readonly FileProblem[]): void {
  for (const problem of problems) {
    context.err(context.style(`! ${relativePath(context, problem.path)} is invalid and was skipped:`, "yellow"));
    for (const line of problem.problems) context.err(`    ${line}`);
  }
}

const STATE_STYLE = { overdue: "red", due: "yellow", upcoming: "cyan", done: "dim" } as const;

function printRow(context: CommandContext, item: FollowupSummary): void {
  const state = context.style(item.state.padEnd(8), STATE_STYLE[item.state]);
  const checks = item.checks.length > 0 ? context.style(` [${item.checks.join(", ")}]`, "dim") : "";
  context.out(`${state} ${item.due}  ${item.id}`);
  const facts = [item.repeats, item.result].filter(Boolean).join(", ");
  context.out(`         ${item.title}${facts ? ` (${facts})` : ""}${checks}`);
}

export async function listCommand(args: string[], io: CliIo): Promise<number> {
  const { values } = parseCommandArgs(args, { all: { type: "boolean" } });
  if (values.help) {
    io.stdout("aftercheck list [--all] [--json]\n\n  Open follow-ups, soonest first. --all includes done ones.\n");
    return 0;
  }
  const context = await createContext(io, values);
  const { followups, problems } = await context.load();
  reportProblems(context, problems);
  const shown = followups.filter((item) => values.all || item.data.status === "open").map((item) => summarize(item, context.today));
  if (context.json) {
    context.printJson(shown);
    return 0;
  }
  if (shown.length === 0) {
    const where = context.store.isPrivate ? "this project" : context.store.exists ? relativePath(context, context.store.dir) : "this repo";
    context.out(`No ${values.all ? "" : "open "}follow-ups in ${where}. Add one: ${context.cli} add --help`);
    return 0;
  }
  for (const item of shown) printRow(context, item);
  return 0;
}

export async function dueCommand(args: string[], io: CliIo): Promise<number> {
  const { values } = parseCommandArgs(args, { within: { type: "string" } });
  if (values.help) {
    io.stdout("aftercheck due [--within <days>] [--json]\n\n  Open follow-ups due today or earlier (or within N days).\n");
    return 0;
  }
  const within = values.within === undefined ? 0 : Number(values.within.replace(/d$/, ""));
  if (!Number.isInteger(within) || within < 0) throw new UsageError("--within takes a number of days, e.g. --within 3");
  const context = await createContext(io, values);
  const { followups, problems } = await context.load();
  reportProblems(context, problems);
  const due = dueFollowups(followups, context.today, within).map((item) => summarize(item, context.today));
  if (context.json) {
    context.printJson(due);
    return 0;
  }
  if (due.length === 0) {
    const next = followups.find((item) => item.data.status === "open");
    context.out(
      next ? `Nothing is due. Next: "${next.data.title}" on ${next.data.due}.` : "Nothing is due, and no follow-ups are open.",
    );
    return 0;
  }
  context.out(context.style(`${due.length} follow-up${due.length === 1 ? " is" : "s are"} due:`, "bold"));
  for (const item of due) {
    context.out(`- ${item.title} ${context.style(`(${whenText(item.due, context.today)})`, item.due < context.today ? "red" : "yellow")}`);
    context.out(context.style(`  ${item.id} · expected: ${item.expect}`, "dim"));
  }
  context.out("");
  context.out(`Run the checks: ${context.cli} run   ·   Close one: ${context.cli} done <id> --note "…"`);
  return 0;
}
