import { z } from "zod";
import { addFollowup, closeFollowup, dueFollowups, InvalidFollowupError, recordResult } from "../core/actions.js";
import { knownProjects, loadAgenda, loadProject } from "../core/agenda.js";
import type { Agenda, AgendaItem } from "../core/agenda.js";
import { localDate, whenText } from "../core/dates.js";
import { fullId, rememberRepo, storeWith } from "../core/projects.js";
import { repeatText } from "../core/repeat.js";
import { renderText } from "../core/report.js";
import { runFollowup } from "../core/runner.js";
import { changeSchema, formatIssues, repeatSchema, resultSchema, withoutNulls } from "../core/schema.js";
import { findFollowup, FollowupNotFoundError, loadFollowups, resolveStore } from "../core/store.js";
import type { Store } from "../core/store.js";
import { findResults, pastResults, projectResults, resultText } from "../core/results.js";
import type { PastResult } from "../core/results.js";
import type { LoadedFollowup } from "../core/types.js";
import { closeTurnItem, isTurnId, loadYourTurn, sourceText } from "../core/your-turn.js";
import type { YourTurnItem } from "../core/your-turn.js";
import { turnRoot } from "../guard/stop-guard.js";
import { NOTIFIERS } from "../notifiers/index.js";
import { checkSchema } from "../sources/index.js";
import type { McpTool, ToolResult } from "./protocol.js";

export interface ToolEnvironment {
  cwd: string;
  env: Readonly<Record<string, string | undefined>>;
  fetch: typeof fetch;
  now(): Date;
}

const addInputSchema = z.strictObject({
  title: z.string().min(1).describe("What to check, as a short sentence."),
  due: z.string().min(1).describe("YYYY-MM-DD, or from today: 3d, 5d, 2w. Pick when the data will mean something."),
  repeat: repeatSchema.optional().describe("Do it again this often: 7d, 2w, 1mo. Closing a round saves its result and moves the date on."),
  times: z.number().int().min(2).optional().describe("How many rounds in all, e.g. 3 weekly readings. Needs repeat. Default: until it's dropped."),
  follows: z.string().min(1).optional().describe("The id of the follow-up before this one (week 1, when this is week 2)."),
  expect: z.string().min(1).describe('What should be true if the change worked, with a number: "conversion stays at 18% or better".'),
  if_pass: z.string().min(1).optional().describe("What to do if it passes, agreed now, before the numbers are in."),
  if_fail: z.string().min(1).optional().describe('What to do if it fails, e.g. "turn the flag off". Shown when due; never run by aftercheck.'),
  owner: z.string().min(1).optional().describe('Who to tell, e.g. "@octocat".'),
  change: changeSchema.optional(),
  checks: z.array(checkSchema).optional().describe("Metric checks. Each has a source; see each option's fields."),
  checklist: z.array(z.string().min(1)).optional().describe("Steps only a person can check (becomes a manual checklist)."),
  notify: z
    .array(z.enum(NOTIFIERS.map((notifier) => notifier.name)))
    .optional()
    .describe("Where to report when it's due, e.g. [\"github-issue\"]."),
  slug: z.string().min(1).optional().describe("Short name for the file. Default: from the title."),
});

const listInputSchema = z.strictObject({
  within_days: z.number().int().min(0).optional().describe("Also include follow-ups due in the next N days."),
  all_projects: z.boolean().optional().describe("Every project on this machine: overdue, today, this week, later, and recently closed with results."),
  all_open: z.boolean().optional().describe("List every open follow-up, due or not."),
});

const idInputSchema = z.strictObject({
  id: z.string().min(1).describe("The follow-up id (file name without .yml), or a unique part of it."),
});

const recordInputSchema = z.strictObject({
  id: z.string().min(1).describe("The follow-up id, or a unique part of it."),
  check: z.number().int().positive().optional().describe("The check's number as run_check shows it. Optional when there is one agent check."),
  values: z.record(z.string(), z.number()).describe('A number for every name in the pass rule, e.g. {"after": 69, "baseline": 68.4}. Fractions for rates: 0.18, not 18.'),
  evidence: z.string().min(1).describe("Where the numbers come from (page, query, dates, counts), so a person can check them. No secrets or personal data."),
});

const closeInputSchema = z.strictObject({
  id: z.string().min(1).describe("The follow-up id, or a unique part of it. An id that starts with turn- takes that thing off the user's list."),
  note: z.string().optional().describe("What happened, with the numbers, and what you learned from it, in a line or two. Later sessions read it before a similar change."),
  result: resultSchema
    .optional()
    .describe("pass or fail, or dropped when nobody needs it any more. Leave it out after record_result: the pass rule decides. Otherwise ask the user which it was."),
});

const pastInputSchema = z.strictObject({
  about: z.string().optional().describe("What you're about to change, in a few words. Default: the newest results."),
  all_projects: z.boolean().optional().describe("Every project on this machine. Only when the user asks for it."),
});

/** How many earlier results to show: when asked, and next to a new follow-up. */
const MAX_RESULTS = 10;
const MAX_SIMILAR = 2;

/** One line each. Private ones say so, because a repo may be public. */
function resultLines(results: readonly PastResult[], withProject = false): string[] {
  return results.map((item) => `- ${withProject ? `[${item.project}] ` : ""}${resultText(item)}${item.isPrivate ? " (private: don't copy it into the repo)" : ""}`);
}

function inputSchema(schema: z.ZodType): Record<string, unknown> {
  const json: Record<string, unknown> = z.toJSONSchema(schema, { io: "input", unrepresentable: "any" });
  delete json.$schema;
  return json;
}

function parseArgs<T extends z.ZodType>(schema: T, args: Record<string, unknown>): z.output<T> {
  // Agents often send null for "not set" (e.g. no PR yet).
  const parsed = schema.safeParse(withoutNulls(args));
  if (!parsed.success) throw new InvalidFollowupError(formatIssues(parsed.error));
  return parsed.data;
}

function describe(followup: LoadedFollowup, today: string): string {
  const { data } = followup;
  const checks = data.checks.length > 0 ? data.checks.map((check) => check.source).join(", ") : "none (a reminder)";
  const owner = data.owner ? `; owner ${data.owner}` : "";
  const repeats = repeatText(data);
  const when = `${data.status === "done" ? "done" : whenText(data.due, today)}${repeats ? `, ${repeats}` : ""}`;
  return `- ${followup.id}: ${data.title} (${when}, ${data.due}). Expected: ${data.expect}. Checks: ${checks}${owner}`;
}

async function safely(work: () => Promise<ToolResult>): Promise<ToolResult> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof InvalidFollowupError || error instanceof FollowupNotFoundError) {
      return { text: error.message, isError: true };
    }
    throw error;
  }
}

function agendaSection(heading: string, items: readonly AgendaItem[]): string[] {
  if (items.length === 0) return [];
  return [`${heading}:`, ...items.map((item) => `- [${item.project}] ${item.id}: ${item.title} (${item.due}${item.repeats ? `, ${item.repeats}` : ""})`)];
}

function yourTurnSection(items: readonly YourTurnItem[], today: string): string[] {
  const open = items.filter((item) => !item.isEarlier);
  const earlier = items.length - open.length;
  return [
    ...(open.length > 0 ? ["Waiting for the user (left by earlier sessions, private to this machine):"] : []),
    ...open.map((item) => `- [${item.project}] ${item.id}: ${item.text} (${sourceText(item, today)})`),
    ...(earlier > 0 ? [`(${earlier} from before the user's last chat there, probably settled: \`aftercheck next --all\` lists them.)`] : []),
  ];
}

function agendaText(agenda: Agenda): string {
  const closed = agenda.closed.map((item) => `- [${item.project}] ${item.id}: ${item.result ?? "done"} on ${item.closed}${item.note ? `, ${item.note}` : ""}`);
  const lines = [
    ...yourTurnSection([...agenda.yourTurn, ...agenda.earlier], agenda.today),
    ...agendaSection("Overdue", agenda.overdue),
    ...agendaSection("Due today", agenda.dueToday),
    ...agendaSection("In the next 7 days", agenda.thisWeek),
    ...agendaSection("Later", agenda.later),
    ...(closed.length > 0 ? ["Recently closed:", ...closed] : []),
    ...(agenda.problems.length > 0 ? [`(${agenda.problems.length} follow-up file(s) are invalid and were skipped.)`] : []),
  ];
  return lines.length > 0 ? `Today is ${agenda.today}.\n${lines.join("\n")}` : "No follow-ups in any project.";
}

function saved(where: Store, file: string): string {
  return where.isPrivate ? `Kept in ${file}, only on this machine: nothing to commit.` : `Commit ${file}.`;
}

export function createTools(environment: ToolEnvironment): McpTool[] {
  const store = (forNew = false): Promise<Store> =>
    resolveStore({ cwd: environment.env.CLAUDE_PROJECT_DIR ?? environment.cwd, dir: environment.env.AFTERCHECK_DIR, env: environment.env, forNew });
  const storeOf = async (id: string): Promise<Store> => storeWith(await store(), id, environment.env);
  const today = (): string => localDate(environment.now());
  const turnOptions = (): { env: ToolEnvironment["env"]; now: Date } => ({ env: environment.env, now: environment.now() });

  return [
    {
      name: "add_followup",
      description:
        "Record a follow-up on a change whose effect shows later (a metric that should move, crashes to watch, a check a person must do). Writes one YAML file, in the repo's .aftercheck/ (commit it with the change) or in the user's private store; the answer says which. Use this instead of only telling the user to check later.",
      inputSchema: inputSchema(addInputSchema),
      annotations: { title: "Add a follow-up", readOnlyHint: false, destructiveHint: false, idempotentHint: false },
      call: (args) =>
        safely(async () => {
          const input = parseArgs(addInputSchema, args);
          // Write the checks as the agent gave them, without zod's defaults filled in.
          const checks = Array.isArray(args.checks) ? args.checks.map(withoutNulls) : undefined;
          const where = await store(true);
          const follows = input.follows === undefined ? undefined : await fullId(await store(), input.follows, environment.env);
          const created = await addFollowup(where, { ...input, checks, follows }, today());
          await rememberRepo({ ...where, exists: true }, environment.env).catch(() => undefined);
          const next = where.isPrivate ? "It's private to this machine, so there is nothing to commit." : "Commit it with the change.";
          const about = [input.title, input.change?.summary, input.expect].filter(Boolean).join(" ");
          // One word in common says little; two mean it was about the same thing.
          const similar = findResults(await projectResults(where, environment.env), about, 2).slice(0, MAX_SIMILAR);
          const before = similar.length > 0 ? ["", "Similar changes here before (tell the user if one matters now):", ...resultLines(similar)] : [];
          return { text: [`Created ${created.path} (id ${created.id}, due ${created.data.due}). ${next}`, ...before].join("\n") };
        }),
    },
    {
      name: "list_due",
      description:
        "List open follow-ups that are due today or overdue (optionally also upcoming ones), with what each expects, and what earlier sessions left for the user to do or answer. Use it for \"what's waiting for me?\" too.",
      inputSchema: inputSchema(listInputSchema),
      annotations: { title: "List due follow-ups", readOnlyHint: true, openWorldHint: false },
      call: (args) =>
        safely(async () => {
          const input = parseArgs(listInputSchema, args);
          if (input.all_projects) return { text: agendaText(await loadAgenda(environment.env, environment.now(), await store())) };
          const { followups, problems } = await loadFollowups(await store());
          const day = today();
          const picked = input.all_open
            ? followups.filter((item) => item.data.status === "open")
            : dueFollowups(followups, day, input.within_days ?? 0);
          const lines = picked.map((item) => describe(item, day));
          const root = turnRoot(environment.env.CLAUDE_PROJECT_DIR ?? environment.cwd, environment.env);
          const waiting = yourTurnSection(root === undefined ? [] : await loadYourTurn({ ...turnOptions(), root }), day);
          const warning = problems.length > 0 ? `\n(${problems.length} follow-up file(s) are invalid: run \`aftercheck validate\`.)` : "";
          const text = picked.length > 0 ? `${picked.length} follow-up(s), today is ${day}:\n${lines.join("\n")}${warning}` : `Nothing is due (today is ${day}).${warning}`;
          return { text: [text, ...waiting].join("\n") };
        }),
    },
    {
      name: "run_check",
      description:
        "Run the checks of one follow-up now (due or not): fetches the numbers from its sources, applies each pass rule, and shows checklist items. Changes nothing.",
      inputSchema: inputSchema(idInputSchema),
      annotations: { title: "Run a follow-up's checks", readOnlyHint: true, openWorldHint: true },
      call: (args) =>
        safely(async () => {
          const { id } = parseArgs(idInputSchema, args);
          const { followups } = await loadFollowups(await storeOf(id));
          const report = await runFollowup(findFollowup(followups, id), {
            fetch: environment.fetch,
            env: environment.env,
            now: environment.now(),
            others: followups,
          });
          return { text: renderText(report) };
        }),
    },
    {
      name: "record_result",
      description:
        "Save what you measured for an agent check. run_check says what to measure, the dates and the values needed. Record the real numbers, good or bad, and only ones you actually read; aftercheck applies the pass rule and answers pass or fail. If you can't get a number, tell the user instead of recording a guess.",
      inputSchema: inputSchema(recordInputSchema),
      annotations: { title: "Record a measurement", readOnlyHint: false, destructiveHint: false, idempotentHint: false },
      call: (args) =>
        safely(async () => {
          const { id, ...input } = parseArgs(recordInputSchema, args);
          const where = await storeOf(id);
          const { followup } = await recordResult(where, id, input, environment.now());
          const report = await runFollowup(followup, { fetch: environment.fetch, env: environment.env, now: environment.now() });
          return { text: `${renderText(report)}\n\nRecorded. ${saved(where, followup.path)}` };
        }),
    },
    {
      name: "close_followup",
      description:
        "Mark a follow-up done, with a note of what happened. A repeating one saves this round and moves to its next date; result: dropped ends it. Only when the user agrees it is settled. The answer says whether there is a file to commit.",
      inputSchema: inputSchema(closeInputSchema),
      annotations: { title: "Close a follow-up", readOnlyHint: false, destructiveHint: false, idempotentHint: true },
      call: (args) =>
        safely(async () => {
          const { id, note, result } = parseArgs(closeInputSchema, args);
          if (isTurnId(id)) return { text: `Off the user's list: ${(await closeTurnItem(id, turnOptions())).text}` };
          const where = await storeOf(id);
          const closed = await closeFollowup(where, id, { today: today(), note, result });
          const { status, history, due } = closed.data;
          const goesOn = status === "open";
          const outcome = (goesOn ? history.at(-1)?.result : closed.data.result) ?? "no result";
          const ask = outcome === "no result" ? " It has no pass or fail: ask the user which it was, and call this again with result." : "";
          const what = goesOn ? `Saved round ${history.length} of ${closed.id} (${outcome}). It repeats: next on ${due}.` : `Closed ${closed.id} (${outcome}).`;
          return { text: `${what} ${saved(where, closed.path)}${goesOn ? "" : ask}` };
        }),
    },
    {
      name: "past_results",
      description:
        "How earlier changes in this project turned out: finished follow-ups with pass or fail and what was learned. Look before you plan or suggest a change to something that may have been tried (copy, prices, ads, speed), and tell the user what happened last time.",
      inputSchema: inputSchema(pastInputSchema),
      annotations: { title: "Look up earlier results", readOnlyHint: true, openWorldHint: false },
      call: (args) =>
        safely(async () => {
          const { about, all_projects: everywhere = false } = parseArgs(pastInputSchema, args);
          const where = await store();
          const results = everywhere
            ? (await Promise.all((await knownProjects(environment.env, where)).map(async (project) => pastResults(await loadProject(project)))))
                .flat()
                .toSorted((a, b) => b.closed.localeCompare(a.closed))
            : await projectResults(where, environment.env);
          const found = about ? findResults(results, about) : results;
          if (found.length === 0) return { text: results.length === 0 ? "No finished follow-ups with a result yet." : `Nothing about "${about}" among ${results.length} earlier result(s).` };
          return { text: resultLines(found.slice(0, MAX_RESULTS), everywhere).join("\n") };
        }),
    },
  ];
}

export const SERVER_INSTRUCTIONS =
  "aftercheck keeps follow-ups on shipped changes, in the repo (.aftercheck/*.yml) or in the user's private store. When you tell the user to check something later (a metric, new crashes, a manual test), record it with add_followup instead. Prefer an agent check (source: agent) whenever a number exists that you can get with your tools. When follow-ups are due, mention them; if the user wants them checked, call run_check, measure what agent checks ask for, save it with record_result, and report the numbers and the if_pass/if_fail step. Close them with close_followup only when the user agrees, with pass or fail and one line on what was learned. Before you plan a change to something that may have been tried before, look it up with past_results.";
