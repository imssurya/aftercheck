/** Prints what past chats left behind, for `aftercheck scan` and the first `npx aftercheck`. */
import { resumeCommand } from "../board/ask.js";
import { sourceText } from "../core/your-turn.js";
import type { LeftItem, ScanResult } from "../scan/scan.js";
import type { ScanAgent } from "../scan/sessions.js";
import type { CommandContext } from "./context.js";

const AGENTS: Readonly<Record<ScanAgent, string>> = { claude: "Claude Code", codex: "Codex", gemini: "Gemini CLI" };

/** How many to print before saying how many more there are. */
const SHOWN = 10;

export function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

/** "Read 41 Claude Code chats from the last 14 days.", "Read 41 chats (38 Claude Code, 3 Codex) from the last 14 days." */
export function readText({ sessions, agents }: ScanResult, days: number): string {
  const counts = Object.entries(AGENTS).flatMap(([id, name]) => {
    const count = agents[id as ScanAgent];
    return count === undefined ? [] : [`${count} ${name}`];
  });
  const chats = counts.length === 1 ? `${counts[0]} chat${sessions === 1 ? "" : "s"}` : `${plural(sessions, "chat")} (${counts.join(", ")})`;
  return `Read ${chats} from the last ${plural(days, "day")}.`;
}

/** Things one chat left at the same moment, so where they come from is said once. */
function byChat(items: readonly LeftItem[]): LeftItem[][] {
  const groups: LeftItem[][] = [];
  for (const item of items) {
    const last = groups.at(-1);
    const isSame = last?.[0]?.from !== undefined && last[0].from.session === item.from?.session && last[0].at === item.at;
    if (last && isSame) last.push(item);
    else groups.push([item]);
  }
  return groups;
}

function printItems(context: CommandContext, items: readonly LeftItem[], withProject: boolean): void {
  for (const group of byChat(items)) {
    for (const { text, kind, due } of group) {
      const day = due === undefined ? "" : ` for ${due}`;
      context.out(`- ${text}${kind === "check" ? context.style(`  (a check${day}, not recorded)`, "yellow") : ""}`);
    }
    const [first] = group;
    if (!first) continue;
    const kind = group.every((item) => item.kind === "question") ? "question" : "list";
    context.out(context.style(`  ${[withProject && first.project, sourceText({ ...first, kind }, context.today)].filter(Boolean).join(", ")}`, "dim"));
    const reopen = resumeCommand(first, context.io.env);
    if (reopen) context.out(context.style(`  ${reopen}`, "dim"));
  }
}

export interface WaitingOptions {
  /** Name the project on each line. */
  withProject: boolean;
  all: boolean;
  /** The command that shows everything, for the last line. */
  allCommand: string;
}

/** The list: what's still waiting, and how much is probably settled. */
export function printWaiting(context: CommandContext, { waiting, earlier }: ScanResult, { withProject, all, allCommand }: WaitingOptions): void {
  const heading = waiting.length === 0 ? "Nothing is waiting for you" : `${plural(waiting.length, "thing")} ${waiting.length === 1 ? "is" : "are"} waiting for you`;
  context.out(context.style(`${heading}${withProject ? "" : " in this project"}.`, "bold"));
  const shown = all ? waiting : waiting.slice(0, SHOWN);
  printItems(context, shown, withProject);
  if (all && earlier.length > 0) {
    context.out(`\n${context.style("Older", "bold")}  ${context.style("(you've had a newer chat there since, so these are probably settled)", "dim")}`);
    printItems(context, earlier, withProject);
  }
  if (all) return;
  const rest = [
    shown.length < waiting.length ? `${waiting.length - shown.length} more` : undefined,
    earlier.length > 0 ? `${earlier.length} older, probably settled` : undefined,
  ].filter(Boolean);
  if (rest.length > 0) context.out(`\n${rest.join(", and ")}: ${allCommand}`);
}
