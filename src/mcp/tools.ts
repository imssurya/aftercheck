import { z } from "zod";
import { addFollowup, closeFollowup, dueFollowups, getFollowup, InvalidFollowupError } from "../core/actions.js";
import { localDate, whenText } from "../core/dates.js";
import { renderText } from "../core/report.js";
import { runFollowup } from "../core/runner.js";
import { changeSchema, formatIssues, withoutNulls } from "../core/schema.js";
import { FollowupNotFoundError, loadFollowups, resolveStore } from "../core/store.js";
import type { Store } from "../core/store.js";
import type { LoadedFollowup } from "../core/types.js";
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
  expect: z.string().min(1).describe('What should be true if the change worked, with a number: "conversion stays at 18% or better".'),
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
  all_open: z.boolean().optional().describe("List every open follow-up, due or not."),
});

const idInputSchema = z.strictObject({
  id: z.string().min(1).describe("The follow-up id (file name without .yml), or a unique part of it."),
});

const closeInputSchema = z.strictObject({
  id: z.string().min(1).describe("The follow-up id, or a unique part of it."),
  note: z.string().optional().describe("What happened, with the numbers. Saved in the file."),
});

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
  const when = data.status === "done" ? "done" : whenText(data.due, today);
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

export function createTools(environment: ToolEnvironment): McpTool[] {
  const store = (): Promise<Store> =>
    resolveStore({ cwd: environment.env.CLAUDE_PROJECT_DIR ?? environment.cwd, dir: environment.env.AFTERCHECK_DIR });
  const today = (): string => localDate(environment.now());

  return [
    {
      name: "add_followup",
      description:
        "Record a follow-up on a change whose effect shows later (a metric that should move, crashes to watch, a check a person must do). Writes .aftercheck/<date>-<slug>.yml; commit it with the change. Use this instead of only telling the user to check later.",
      inputSchema: inputSchema(addInputSchema),
      annotations: { title: "Add a follow-up", readOnlyHint: false, destructiveHint: false, idempotentHint: false },
      call: (args) =>
        safely(async () => {
          const input = parseArgs(addInputSchema, args);
          // Write the checks as the agent gave them, without zod's defaults filled in.
          const checks = Array.isArray(args.checks) ? args.checks.map(withoutNulls) : undefined;
          const created = await addFollowup(await store(), { ...input, checks }, today());
          return { text: `Created ${created.path} (id ${created.id}, due ${created.data.due}). Commit it with the change.` };
        }),
    },
    {
      name: "list_due",
      description: "List open follow-ups that are due today or overdue (optionally also upcoming ones), with what each expects.",
      inputSchema: inputSchema(listInputSchema),
      annotations: { title: "List due follow-ups", readOnlyHint: true, openWorldHint: false },
      call: (args) =>
        safely(async () => {
          const input = parseArgs(listInputSchema, args);
          const { followups, problems } = await loadFollowups(await store());
          const day = today();
          const picked = input.all_open
            ? followups.filter((item) => item.data.status === "open")
            : dueFollowups(followups, day, input.within_days ?? 0);
          const lines = picked.map((item) => describe(item, day));
          const warning = problems.length > 0 ? `\n(${problems.length} follow-up file(s) are invalid: run \`aftercheck validate\`.)` : "";
          const text = picked.length > 0 ? `${picked.length} follow-up(s), today is ${day}:\n${lines.join("\n")}${warning}` : `Nothing is due (today is ${day}).${warning}`;
          return { text };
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
          const followup = await getFollowup(await store(), id);
          const report = await runFollowup(followup, { fetch: environment.fetch, env: environment.env, now: environment.now() });
          return { text: renderText(report) };
        }),
    },
    {
      name: "close_followup",
      description:
        "Mark a follow-up done, with a note of what happened. Only when the user agrees it is settled. Then commit the changed file.",
      inputSchema: inputSchema(closeInputSchema),
      annotations: { title: "Close a follow-up", readOnlyHint: false, destructiveHint: false, idempotentHint: true },
      call: (args) =>
        safely(async () => {
          const { id, note } = parseArgs(closeInputSchema, args);
          const closed = await closeFollowup(await store(), id, { today: today(), note });
          return { text: `Closed ${closed.id}. Commit ${closed.path}.` };
        }),
    },
  ];
}

export const SERVER_INSTRUCTIONS =
  "aftercheck keeps follow-ups on shipped changes in the repo (.aftercheck/*.yml). When you tell the user to check something later (a metric, new crashes, a manual test), record it with add_followup instead. When follow-ups are due, mention them, run them with run_check and report the numbers; close them with close_followup only when the user agrees.";
