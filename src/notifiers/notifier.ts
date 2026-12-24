import type { FollowupReport } from "../core/types.js";
import type { EnvVar } from "../sources/source.js";

export interface NotifierContext {
  fetch: typeof fetch;
  /** Only the variables the notifier declared in `env`. */
  env: Readonly<Record<string, string | undefined>>;
  /** Secret values, for `requestJson`'s redaction. */
  secrets: readonly string[];
  now: Date;
}

export interface NotifyResult {
  action: "created" | "updated" | "unchanged" | "closed" | "sent" | "skipped";
  message: string;
  url?: string;
}

/** What a notifier gets when a follow-up was closed with `aftercheck done`. */
export interface ClosedFollowup {
  id: string;
  title: string;
  owner?: string;
  note?: string;
  /** Which round of a repeating follow-up was closed, starting at 1. */
  round?: number;
}

export interface Notifier {
  /** The name used in a follow-up's `notify:` list, e.g. "github-issue". */
  name: string;
  description: string;
  env: readonly EnvVar[];
  /** Tell someone about a due follow-up's results. Must be safe to repeat daily. */
  notify(report: FollowupReport, context: NotifierContext): Promise<NotifyResult>;
  /** Optional: tidy up once the follow-up is done (e.g. close the issue). Must be safe to repeat. */
  close?(followup: ClosedFollowup, context: NotifierContext): Promise<NotifyResult>;
}

export function defineNotifier(notifier: Notifier): Notifier {
  return notifier;
}
