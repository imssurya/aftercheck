import { z } from "zod";
import { checkSchema } from "../sources/index.js";
import { readingSchema } from "../sources/agent.js";
import { isInterval, isValidDate } from "./dates.js";

export const dateSchema = z
  .string()
  .refine(isValidDate, { message: "Use a date like 2026-12-11" })
  .meta({ format: "date", pattern: "^\\d{4}-\\d{2}-\\d{2}$" });

const instantSchema = z
  .string()
  .refine((value) => isValidDate(value) || (/^\d{4}-\d{2}-\d{2}T/.test(value) && !Number.isNaN(Date.parse(value))), {
    message: "Use a date (2026-12-04) or an ISO datetime (2026-12-04T09:30:00Z)",
  })
  .meta({ examples: ["2026-12-04", "2026-12-04T09:30:00Z"] });

export const changeSchema = z
  .strictObject({
    summary: z.string().min(1).optional().describe("What changed, in a few words."),
    pr: z
      .union([z.number().int().positive(), z.string().min(1)])
      .optional()
      .describe("Pull request number or URL."),
    commit: z.string().min(1).optional().describe("Commit SHA."),
    release: z.string().min(1).optional().describe("App or package version that carries the change, e.g. 1.5.0."),
    shipped: instantSchema
      .optional()
      .describe("When the change went live. Windows are measured from here. Default: the follow-up's created date."),
  })
  .describe("The change this follow-up checks on.");

/** How it turned out. pass and fail come from the pass rule or a person; dropped means nobody needs it any more. */
export const resultSchema = z.enum(["pass", "fail", "dropped"]);

export type FollowupResult = z.output<typeof resultSchema>;

const roundSchema = z
  .strictObject({
    due: dateSchema.describe("When this round was due."),
    closed: dateSchema.describe("When it was closed."),
    result: resultSchema.optional(),
    note: z.string().optional(),
    readings: z
      .array(readingSchema.extend({ check: z.number().int().positive().describe("The check's number, starting at 1.") }))
      .optional()
      .describe("What agent checks recorded in this round."),
  })
  .describe("A finished round of a repeating follow-up.");

export const repeatSchema = z
  .string()
  .refine(isInterval, { message: "Use days, weeks or months, like 7d, 2w or 1mo" })
  .meta({ pattern: "^[1-9]\\d*\\s*(d|w|mo)$", examples: ["7d", "2w", "1mo"] });

export const followupSchema = z
  .strictObject({
    title: z.string().min(1).describe("What to check, as a short sentence."),
    due: dateSchema.describe("The day the follow-up falls due (YYYY-MM-DD)."),
    repeat: repeatSchema.optional().describe("Do it again this often: 7d, 2w, 1mo. Closing a round saves its result to history and moves due on."),
    times: z.number().int().min(2).optional().describe("How many rounds in all, e.g. 3 readings. Default: until it's dropped."),
    expect: z
      .string()
      .min(1)
      .describe("What should be true if the change worked, with numbers when there are any."),
    if_pass: z.string().min(1).optional().describe("What to do when it passes, decided now, before the numbers are in."),
    if_fail: z.string().min(1).optional().describe("What to do when it fails, e.g. \"turn the flag off and tell @octocat\". Shown, never run."),
    owner: z.string().min(1).optional().describe('Who to tell, e.g. "@octocat". Mentioned in the GitHub issue.'),
    change: changeSchema.optional(),
    follows: z.string().min(1).optional().describe("The id of the follow-up before this one, e.g. week 1 of the same change."),
    checks: z
      .array(checkSchema)
      .default([])
      .describe("Metric checks and checklists. Each has a source: manual, posthog, sentry, …"),
    notify: z
      .array(z.string().min(1))
      .default([])
      .describe("Where to report when it's due, e.g. [github-issue]."),
    status: z.enum(["open", "done"]).default("open").describe("open until someone runs `aftercheck done`."),
    created: dateSchema.optional().describe("When the follow-up was written. Default: the date in the file name."),
    closed: dateSchema.optional().describe("Set by `aftercheck done`."),
    result: resultSchema.optional().describe("How it turned out, set by `aftercheck done` or `aftercheck drop`."),
    note: z.string().optional().describe("The outcome, set by `aftercheck done --note`."),
    history: z.array(roundSchema).default([]).describe("Finished rounds of a repeating follow-up, oldest first."),
  })
  .refine((followup) => followup.times === undefined || followup.repeat !== undefined, {
    path: ["times"],
    message: "Set repeat too, e.g. repeat: 7d",
  })
  .describe("An aftercheck follow-up: a check on a shipped change, due on a date.");

export type Followup = z.output<typeof followupSchema>;
export type FollowupInput = z.input<typeof followupSchema>;
export type Change = z.output<typeof changeSchema>;

/**
 * Optional fields left as null (an agent's `"pr": null`, YAML's `pr: ~`) mean "not set".
 * Removes null-valued keys from objects, recursively; arrays keep their items.
 */
export function withoutNulls(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutNulls);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, item]) => item !== null)
      .map(([key, item]) => [key, withoutNulls(item)]),
  );
}

function unionMessage(issue: z.core.$ZodIssueInvalidUnion): string {
  const expected = new Set<string>();
  for (const branch of issue.errors) {
    for (const sub of branch) if (sub.code === "invalid_type") expected.add(sub.expected);
  }
  return expected.size > 0 ? `Expected ${[...expected].join(" or ")}` : issue.message;
}

/** Turns zod issues into `path: message` lines that point at the YAML. */
export function formatIssues(error: z.ZodError): string[] {
  return error.issues.map((issue) => {
    const path = issue.path
      .map((part, index) => (typeof part === "number" ? `[${part}]` : `${index === 0 ? "" : "."}${String(part)}`))
      .join("");
    let message = issue.message;
    if (issue.code === "unrecognized_keys") message = `Unknown field(s): ${issue.keys.join(", ")}`;
    if (issue.code === "invalid_type" && issue.message.endsWith("received undefined")) message = "Required";
    if (issue.code === "invalid_union") message = unionMessage(issue);
    return path ? `${path}: ${message}` : message;
  });
}
