/**
 * The operations behind both the CLI and the MCP server, so the two never drift.
 */
import { isMap, isScalar, isSeq } from "yaml";
import type { Document } from "yaml";
import { readingSchema, valuesNeeded } from "../sources/agent.js";
import { getNotifier } from "../notifiers/index.js";
import type { ClosedFollowup, NotifyResult } from "../notifiers/notifier.js";
import { addDays, endOfDay, resolveDate } from "./dates.js";
import { errorMessage, redact } from "./redact.js";
import { isLastRound, nextDue, roundOf } from "./repeat.js";
import { recordedResult } from "./runner.js";
import { followupSchema, formatIssues, withoutNulls } from "./schema.js";
import type { Followup, FollowupResult } from "./schema.js";
import { editFollowup, findFollowup, loadFollowups, slugify, writeNewFollowup } from "./store.js";
import type { Store } from "./store.js";
import type { FollowupReport, LoadedFollowup } from "./types.js";

export class InvalidFollowupError extends Error {
  override readonly name = "InvalidFollowupError";

  constructor(readonly problems: string[]) {
    super(`The follow-up is not valid:\n- ${problems.join("\n- ")}`);
  }
}

export interface AddInput {
  title: string;
  /** YYYY-MM-DD, today, tomorrow, or a duration from today such as 5d. */
  due: string;
  /** Do it again this often: 7d, 2w, 1mo. */
  repeat?: string;
  /** How many rounds in all. */
  times?: number;
  /** The full id of the follow-up before this one. */
  follows?: string;
  expect: string;
  if_pass?: string;
  if_fail?: string;
  owner?: string;
  change?: Record<string, unknown>;
  checks?: unknown[];
  /** Shortcut: plain items become one `source: manual` check. */
  checklist?: string[];
  notify?: string[];
  slug?: string;
}

export async function addFollowup(store: Store, input: AddInput, today: string): Promise<LoadedFollowup> {
  let due: string;
  try {
    due = resolveDate(input.due, today);
  } catch (error) {
    throw new InvalidFollowupError([`due: ${errorMessage(error)}`]);
  }
  const checks: unknown[] = (input.checks ?? []).map(sourceFirst);
  const prefilled = checks.findIndex((check) => typeof check === "object" && check !== null && "results" in check);
  if (prefilled !== -1) throw new InvalidFollowupError([`checks[${prefilled}].results: Leave this out; readings are recorded once it's measured.`]);
  if (input.checklist && input.checklist.length > 0) checks.push({ source: "manual", items: input.checklist });
  const candidate = {
    title: input.title,
    due,
    repeat: input.repeat ?? undefined,
    times: input.times ?? undefined,
    follows: input.follows ?? undefined,
    owner: input.owner ?? undefined,
    expect: input.expect,
    if_pass: input.if_pass ?? undefined,
    if_fail: input.if_fail ?? undefined,
    change: withoutNulls(input.change) ?? undefined,
    checks: withoutNulls(checks),
    notify: input.notify ?? [],
    status: "open",
    created: today,
  };
  const parsed = followupSchema.safeParse(candidate);
  if (!parsed.success) throw new InvalidFollowupError(formatIssues(parsed.error));
  const unknown = parsed.data.notify.filter((name) => !getNotifier(name));
  if (unknown.length > 0) throw new InvalidFollowupError(unknown.map((name) => `notify: unknown notifier "${name}"`));
  const slug = input.slug ? slugify(input.slug) : slugify(input.title);
  return writeNewFollowup(store, parsed.data, candidate, slug);
}

/** Puts `source:` first in a check, keeping the author's order for the rest. */
function sourceFirst(check: unknown): unknown {
  if (typeof check !== "object" || check === null || Array.isArray(check) || !("source" in check)) return check;
  const { source, ...rest } = Object.fromEntries(Object.entries(check));
  return { source, ...rest };
}

export async function getFollowup(store: Store, ref: string): Promise<LoadedFollowup> {
  const { followups } = await loadFollowups(store);
  return findFollowup(followups, ref);
}

export interface CloseOptions {
  today: string;
  note?: string;
  /** Default: what the pass rule says, when everything it needs is recorded. */
  result?: FollowupResult;
}

/** Moves a repeating follow-up to its next round: the result goes to `history`, readings and ticks are cleared. */
function startNextRound(doc: Document, followup: Followup, repeat: string, options: CloseOptions, result?: FollowupResult): void {
  const readings = followup.checks.flatMap((check, index) =>
    check.source === "agent" ? (check.results ?? []).map((reading) => ({ check: index + 1, ...reading })) : [],
  );
  const round = {
    due: followup.due,
    closed: options.today,
    ...(result ? { result } : {}),
    ...(options.note ? { note: options.note } : {}),
    ...(readings.length > 0 ? { readings } : {}),
  };
  if (isSeq(doc.get("history", true))) doc.addIn(["history"], doc.createNode(round));
  else doc.set("history", doc.createNode([round]));
  doc.set("due", nextDue(followup, repeat, options.today));
  followup.checks.forEach((check, index) => {
    if (check.source === "agent") doc.deleteIn(["checks", index, "results"]);
    if (check.source !== "manual") return;
    check.items.forEach((_item, item) => {
      const node = doc.getIn(["checks", index, "items", item], true);
      if (isMap(node)) node.set("done", false);
    });
  });
}

/**
 * Closes a follow-up with its result. A repeating one stays open and moves to its next date, until its last round or
 * until it's dropped.
 */
export async function closeFollowup(store: Store, ref: string, options: CloseOptions): Promise<LoadedFollowup> {
  const target = await getFollowup(store, ref);
  const { data: before } = target;
  const result = options.result ?? (await recordedResult(target, endOfDay(options.today)));
  const { repeat } = before;
  const goesOn = repeat !== undefined && before.status === "open" && result !== "dropped" && !isLastRound(before);
  const data = await editFollowup(target.path, (doc) => {
    if (goesOn) {
      startNextRound(doc, before, repeat, options, result);
      return;
    }
    doc.set("status", "done");
    doc.set("closed", options.today);
    if (result) doc.set("result", result);
    else doc.delete("result");
    if (options.note) doc.set("note", options.note);
  });
  return { ...target, data };
}

/** Numbers manual checklist items 1…n across all of a follow-up's checklists. */
export function checklistItems(followup: Followup): { check: number; item: number; text: string; done: boolean }[] {
  const items: { check: number; item: number; text: string; done: boolean }[] = [];
  followup.checks.forEach((check, checkIndex) => {
    if (check.source !== "manual") return;
    check.items.forEach((item, itemIndex) => {
      items.push({
        check: checkIndex,
        item: itemIndex,
        text: typeof item === "string" ? item : item.text,
        done: typeof item !== "string" && item.done,
      });
    });
  });
  return items;
}

function tickItem(doc: Document, check: number, item: number, text: string): void {
  const node = doc.getIn(["checks", check, "items", item], true);
  if (isMap(node)) {
    node.set("done", true);
  } else if (isScalar(node) || node === undefined) {
    doc.setIn(["checks", check, "items", item], doc.createNode({ text, done: true }));
  }
}

/** Ticks checklist items by their 1-based number (see `checklistItems`). */
export async function tickItems(store: Store, ref: string, numbers: readonly number[]): Promise<LoadedFollowup> {
  const target = await getFollowup(store, ref);
  const items = checklistItems(target.data);
  const picked = numbers.map((number) => {
    const item = items[number - 1];
    if (!item) throw new InvalidFollowupError([`There is no checklist item ${number} (it has ${items.length}).`]);
    return item;
  });
  const data = await editFollowup(target.path, (doc) => {
    for (const item of picked) tickItem(doc, item.check, item.item, item.text);
    const seq = doc.getIn(["checks"], true);
    if (isSeq(seq)) seq.flow = false;
  });
  return { ...target, data };
}

export interface ResultInput {
  /** The check's number, starting at 1. Optional when the follow-up has one agent check. */
  check?: number;
  values: Readonly<Record<string, number>>;
  evidence: string;
}

function pickAgentCheck(followup: LoadedFollowup, wanted: number | undefined): { index: number; pass: string } {
  const agentChecks = followup.data.checks.flatMap((check, index) => (check.source === "agent" ? [{ index, pass: check.pass }] : []));
  const numbers = agentChecks.map((check) => check.index + 1).join(", ");
  if (agentChecks.length === 0) throw new InvalidFollowupError([`${followup.id} has no agent check to record a reading for.`]);
  if (wanted === undefined && agentChecks.length > 1) throw new InvalidFollowupError([`check: Say which one: ${numbers}`]);
  const picked = wanted === undefined ? agentChecks[0] : agentChecks.find((check) => check.index === wanted - 1);
  if (!picked) throw new InvalidFollowupError([`check: ${wanted} is not an agent check. Agent checks here: ${numbers}`]);
  return picked;
}

/** Adds an agent's reading to its check. The pass rule, not the agent, decides what it means. */
export async function recordResult(
  store: Store,
  ref: string,
  input: ResultInput,
  now: Date,
): Promise<{ followup: LoadedFollowup; check: number }> {
  const target = await getFollowup(store, ref);
  if (target.data.status === "done") throw new InvalidFollowupError([`${target.id} is done. Reopen it with \`aftercheck snooze\` first.`]);
  const { index, pass } = pickAgentCheck(target, input.check);
  const needed = valuesNeeded(pass);
  const problems = [
    ...needed.filter((name) => !Number.isFinite(input.values[name])).map((name) => `values.${name}: A number is needed (pass rule: ${pass})`),
    ...Object.keys(input.values)
      .filter((name) => !needed.includes(name))
      .map((name) => `values.${name}: Not in the pass rule (${pass}). Put extra numbers in the evidence.`),
  ];
  if (!input.evidence.trim()) problems.push("evidence: Say where the numbers come from");
  if (problems.length > 0) throw new InvalidFollowupError(problems);
  const reading = readingSchema.parse({
    at: now.toISOString().replace(/\.\d{3}Z$/, "Z"),
    values: input.values,
    evidence: redact(input.evidence.trim()),
  });
  const data = await editFollowup(target.path, (doc) => {
    const at = ["checks", index, "results"];
    if (isSeq(doc.getIn(at, true))) doc.addIn(at, doc.createNode(reading));
    else doc.setIn(at, doc.createNode([reading]));
  });
  return { followup: { ...target, data }, check: index + 1 };
}

export async function snoozeFollowup(
  store: Store,
  ref: string,
  options: { until: string; today: string },
): Promise<LoadedFollowup> {
  const target = await getFollowup(store, ref);
  let due: string;
  try {
    due = resolveDate(options.until, options.today);
  } catch (error) {
    throw new InvalidFollowupError([errorMessage(error)]);
  }
  if (due <= options.today) throw new InvalidFollowupError([`Snooze to a day after today (${options.today}).`]);
  const data = await editFollowup(target.path, (doc) => {
    doc.set("due", due);
    if (target.data.status === "done") {
      doc.set("status", "open");
      doc.delete("result"); // It's being checked again.
    }
  });
  return { ...target, data };
}

/** Open follow-ups due on or before `today` (plus `withinDays` ahead), soonest first. */
export function dueFollowups(followups: readonly LoadedFollowup[], today: string, withinDays = 0): LoadedFollowup[] {
  const horizon = addDays(today, withinDays);
  return followups.filter((item) => item.data.status === "open" && item.data.due <= horizon);
}

export interface NotifyOutcome {
  id: string;
  notifier: string;
  ok: boolean;
  result?: NotifyResult;
  error?: string;
}

export interface NotifyOptions {
  fetch: typeof fetch;
  env: Readonly<Record<string, string | undefined>>;
  now: Date;
  /** Overrides each follow-up's own `notify:` list. */
  only?: readonly string[];
}

function notifierContext(
  name: string,
  options: NotifyOptions,
): { env: Record<string, string | undefined>; secrets: string[] } | undefined {
  const notifier = getNotifier(name);
  if (!notifier) return undefined;
  const env = Object.fromEntries(notifier.env.map((variable) => [variable.name, options.env[variable.name] || undefined]));
  const secrets = notifier.env
    .filter((variable) => variable.secret)
    .map((variable) => env[variable.name])
    .filter((value): value is string => typeof value === "string" && value.length > 0);
  return { env, secrets };
}

/** Sends each report to its follow-up's notifiers. One failure never stops the others. */
export async function notifyReports(
  reports: readonly FollowupReport[],
  followups: readonly LoadedFollowup[],
  options: NotifyOptions,
): Promise<NotifyOutcome[]> {
  const outcomes: NotifyOutcome[] = [];
  for (const report of reports) {
    const followup = followups.find((item) => item.id === report.id);
    for (const name of options.only ?? followup?.data.notify ?? []) {
      const notifier = getNotifier(name);
      const scoped = notifierContext(name, options);
      if (!notifier || !scoped) {
        outcomes.push({ id: report.id, notifier: name, ok: false, error: `Unknown notifier "${name}"` });
        continue;
      }
      try {
        const result = await notifier.notify(report, { fetch: options.fetch, now: options.now, ...scoped });
        outcomes.push({ id: report.id, notifier: name, ok: true, result });
      } catch (error) {
        outcomes.push({ id: report.id, notifier: name, ok: false, error: errorMessage(error, scoped.secrets) });
      }
    }
  }
  return outcomes;
}

/** Lets notifiers tidy up after follow-ups that are done (e.g. close their issue). */
export async function closeNotified(
  followups: readonly LoadedFollowup[],
  options: NotifyOptions,
): Promise<NotifyOutcome[]> {
  const outcomes: NotifyOutcome[] = [];
  for (const followup of followups) {
    const isDone = followup.data.status === "done";
    const last = followup.data.history.at(-1);
    if (!isDone && !last) continue;
    for (const name of options.only ?? followup.data.notify) {
      const notifier = getNotifier(name);
      const scoped = notifierContext(name, options);
      if (!notifier?.close || !scoped) continue;
      const closed: ClosedFollowup = {
        id: followup.id,
        title: followup.data.title,
        owner: followup.data.owner,
        note: isDone ? followup.data.note : last?.note,
        round: isDone ? roundOf(followup.data) : followup.data.history.length,
      };
      try {
        const result = await notifier.close(closed, { fetch: options.fetch, now: options.now, ...scoped });
        outcomes.push({ id: followup.id, notifier: name, ok: true, result });
      } catch (error) {
        outcomes.push({ id: followup.id, notifier: name, ok: false, error: errorMessage(error, scoped.secrets) });
      }
    }
  }
  return outcomes;
}
