import { getSource } from "../sources/index.js";
import type { CheckConfig } from "../sources/index.js";
import type { CheckWindows, Source, SourceContext } from "../sources/source.js";
import { endOfDay, localDate, MS, parseDuration, parseInstant } from "./dates.js";
import { evaluatePass } from "./expression.js";
import { errorMessage } from "./redact.js";
import { earlierResults, repeatText, roundOf } from "./repeat.js";
import type { Followup } from "./schema.js";
import { dateFromId } from "./store.js";
import type { CheckReport, CheckStatus, FollowupReport, FollowupState, LoadedFollowup } from "./types.js";

export interface RunOptions {
  fetch: typeof fetch;
  env: Readonly<Record<string, string | undefined>>;
  now: Date;
  /** Other follow-ups, to show the result of the one this `follows`. */
  others?: readonly LoadedFollowup[];
}

/** fail beats error beats pending beats pass. No checks at all is pending (a plain reminder). */
export function overallStatus(statuses: readonly CheckStatus[]): CheckStatus {
  for (const status of ["fail", "error", "pending"] as const) {
    if (statuses.includes(status)) return status;
  }
  return statuses.length > 0 ? "pass" : "pending";
}

export function followupState(followup: Followup, today: string): FollowupState {
  if (followup.status === "done") return "done";
  if (followup.due < today) return "overdue";
  if (followup.due === today) return "due";
  return "upcoming";
}

export function anchorOf(followup: Followup, id: string): Date {
  return parseInstant(followup.change?.shipped ?? followup.created ?? dateFromId(id) ?? followup.due);
}

export function computeWindows(
  followup: Followup,
  id: string,
  check: { window?: string; baseline?: string },
  now: Date,
): CheckWindows {
  const shipped = anchorOf(followup, id);
  const last = followup.history.at(-1);
  // A round starts where the one before it ended, and still compares with the time before the change.
  const roundStart = last ? parseInstant(last.closed < last.due ? last.closed : last.due) : shipped;
  const anchor = roundStart > shipped ? roundStart : shipped;
  let plannedEnd = check.window ? anchor.getTime() + parseDuration(check.window) : endOfDay(followup.due).getTime();
  if (plannedEnd <= anchor.getTime()) plannedEnd = anchor.getTime() + MS.day;
  const to = Math.max(anchor.getTime(), Math.min(plannedEnd, now.getTime()));
  const baselineLength = check.baseline ? parseDuration(check.baseline) : plannedEnd - anchor.getTime();
  return {
    anchor,
    after: { from: anchor, to: new Date(to) },
    baseline: { from: new Date(shipped.getTime() - baselineLength), to: shipped },
    plannedEnd: new Date(plannedEnd),
    isComplete: now.getTime() >= plannedEnd,
  };
}

interface MetricSettings {
  window?: string;
  baseline?: string;
  pass?: string;
}

function metricSettings(check: CheckConfig): MetricSettings {
  return {
    window: "window" in check ? check.window : undefined,
    baseline: "baseline" in check ? check.baseline : undefined,
    pass: "pass" in check ? check.pass : undefined,
  };
}

function pickEnv(source: Source, env: Readonly<Record<string, string | undefined>>): Record<string, string | undefined> {
  // An empty variable (e.g. an unset GitHub Actions secret) counts as unset.
  return Object.fromEntries(source.env.map((variable) => [variable.name, env[variable.name] || undefined]));
}

function daysText(from: Date, to: Date): string {
  const value = (to.getTime() - from.getTime()) / MS.day;
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

function windowProgress(windows: CheckWindows): string {
  return `window still running: ${daysText(windows.anchor, windows.after.to)} of ${daysText(windows.anchor, windows.plannedEnd)} days`;
}

function windowReport(windows: CheckWindows): CheckReport["window"] {
  return {
    after: { from: windows.after.from.toISOString(), to: windows.after.to.toISOString() },
    baseline: { from: windows.baseline.from.toISOString(), to: windows.baseline.to.toISOString() },
    complete: windows.isComplete,
  };
}

export async function runCheck(
  loaded: LoadedFollowup,
  check: CheckConfig,
  options: RunOptions,
): Promise<CheckReport> {
  const source = getSource(check.source);
  if (!source) {
    return { source: check.source, label: check.source, status: "error", summary: `Unknown source "${check.source}"`, values: {}, details: [], links: [] };
  }
  const label = source.label(check);
  const judged = source.kind === "checklist" ? undefined : metricSettings(check);
  const windowed = source.kind === "metric" || source.kind === "agent";
  const windows = computeWindows(loaded.data, loaded.id, judged ?? {}, options.now);
  const base = { source: source.name, label, values: {}, details: [], links: [] };
  if (judged && options.now.getTime() <= windows.anchor.getTime()) {
    const what = loaded.data.history.length > 0 ? "this round starts" : "the change ships";
    return { ...base, status: "pending", summary: `Waits until ${what} (${windows.anchor.toISOString()})` };
  }
  const env = pickEnv(source, options.env);
  const secrets = source.env
    .filter((variable) => variable.secret)
    .map((variable) => env[variable.name])
    .filter((value): value is string => typeof value === "string" && value.length > 0);
  const context: SourceContext = {
    fetch: options.fetch,
    env,
    now: options.now,
    windows,
    secrets,
    followup: { id: loaded.id, title: loaded.data.title, due: loaded.data.due, release: loaded.data.change?.release },
    checkNumber: loaded.data.checks.indexOf(check) + 1,
  };
  const window = windowed ? windowReport(windows) : undefined;
  try {
    const result = await source.execute(check, context);
    const details = result.details ?? [];
    const links = result.links ?? [];
    const valuesText = Object.entries(result.values)
      .map(([key, value]) => `${key} ${Number.isInteger(value) ? value : value.toFixed(3)}`)
      .join(", ");
    let summary = result.summary ?? valuesText;
    if (source.kind === "metric" && !windows.isComplete) summary += ` (${windowProgress(windows)})`;
    const expression = judged?.pass ?? source.defaultPass;
    if (result.status) return { ...base, status: result.status, summary, values: result.values, expression, details, links, window };
    if (!expression) {
      return { ...base, status: "error", summary: "This check needs a pass: expression", values: result.values, details, links, window };
    }
    try {
      const passed = evaluatePass(expression, result.values);
      return { ...base, status: passed ? "pass" : "fail", summary, values: result.values, expression, details, links, window };
    } catch (error) {
      return { ...base, status: "error", summary: `pass: ${errorMessage(error)}`, values: result.values, expression, details, links, window };
    }
  } catch (error) {
    return { ...base, status: "error", summary: errorMessage(error, secrets), window };
  }
}

export async function runFollowup(loaded: LoadedFollowup, options: RunOptions): Promise<FollowupReport> {
  const checks: CheckReport[] = [];
  for (const check of loaded.data.checks) {
    checks.push(await runCheck(loaded, check, options));
  }
  const status = overallStatus(checks.map((check) => check.status));
  const repeats = repeatText(loaded.data);
  const earlier = earlierResults(loaded, options.others ?? []);
  return {
    id: loaded.id,
    path: loaded.path,
    title: loaded.data.title,
    due: loaded.data.due,
    expect: loaded.data.expect,
    owner: loaded.data.owner,
    change: loaded.data.change,
    state: followupState(loaded.data, localDate(options.now)),
    status,
    next: status === "pass" ? loaded.data.if_pass : status === "fail" ? loaded.data.if_fail : undefined,
    ranAt: options.now.toISOString(),
    checks,
    ...(repeats === undefined ? {} : { round: { number: roundOf(loaded.data), text: repeats } }),
    ...(earlier.length === 0 ? {} : { earlier }),
  };
}

const LOCAL_CHECKS = new Set(["agent", "manual"]);

function offline(): Promise<Response> {
  return Promise.reject(new Error("No network here"));
}

/**
 * The result the pass rules give, from what's already recorded. Undefined without a measured check, while something is
 * missing, or when a check would have to be fetched. A ticked checklist alone isn't a pass: only a person knows.
 */
export async function recordedResult(loaded: LoadedFollowup, now: Date): Promise<"pass" | "fail" | undefined> {
  const { checks } = loaded.data;
  if (!checks.some((check) => check.source === "agent") || !checks.every((check) => LOCAL_CHECKS.has(check.source))) return undefined;
  const { status } = await runFollowup(loaded, { fetch: offline, env: {}, now });
  return status === "pass" || status === "fail" ? status : undefined;
}
