import type { Link } from "../sources/source.js";
import type { Change, Followup, FollowupResult } from "./schema.js";

/** pass and fail come from a pass expression; pending waits for time or a person; error means the check couldn't run. */
export type CheckStatus = "pass" | "fail" | "pending" | "error";

/** Where a follow-up stands on a given day. */
export type FollowupState = "done" | "overdue" | "due" | "upcoming";

export interface LoadedFollowup {
  /** The file name without `.yml`, e.g. `2026-12-06-photos-still-load`. */
  id: string;
  path: string;
  data: Followup;
}

export interface WindowReport {
  after: { from: string; to: string };
  baseline: { from: string; to: string };
  complete: boolean;
}

export interface CheckReport {
  source: string;
  label: string;
  status: CheckStatus;
  summary: string;
  values: Record<string, number>;
  /** The pass expression that decided the status, if any. */
  expression?: string;
  details: string[];
  links: Link[];
  window?: WindowReport;
}

/** How an earlier round, or the follow-up before this one, turned out. */
export interface EarlierResult {
  id: string;
  due: string;
  result?: FollowupResult;
  note?: string;
}

export interface FollowupReport {
  id: string;
  path: string;
  title: string;
  due: string;
  expect: string;
  /** The follow-up's if_pass or if_fail, once its status is pass or fail. */
  next?: string;
  owner?: string;
  change?: Change;
  state: FollowupState;
  status: CheckStatus;
  ranAt: string;
  checks: CheckReport[];
  /** For a repeating follow-up: which round this is, and how that reads ("2 of 3"). */
  round?: { number: number; text: string };
  /** What came before, oldest first. */
  earlier?: EarlierResult[];
}
