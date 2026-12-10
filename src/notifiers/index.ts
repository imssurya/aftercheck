/**
 * The notifier registry. To add a notifier: create `src/notifiers/<name>.ts`
 * (copy `template.ts`), then add it to NOTIFIERS below.
 */
import { githubIssueNotifier } from "./github-issue.js";
import { telegramNotifier } from "./telegram.js";
import type { Notifier } from "./notifier.js";

export const NOTIFIERS: readonly Notifier[] = [githubIssueNotifier, telegramNotifier];

export function getNotifier(name: string): Notifier | undefined {
  return NOTIFIERS.find((notifier) => notifier.name === name);
}
