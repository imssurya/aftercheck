import { closeNotified, dueFollowups, notifyReports } from "../../core/actions.js";
import type { NotifyOutcome } from "../../core/actions.js";
import { renderMarkdown, renderText, STATUS_ICON } from "../../core/report.js";
import { runFollowup } from "../../core/runner.js";
import { storeWith } from "../../core/projects.js";
import { findFollowup, loadFollowups } from "../../core/store.js";
import type { FollowupReport, LoadedFollowup } from "../../core/types.js";
import { parseCommandArgs } from "../args.js";
import { createContext } from "../context.js";
import type { CliIo, CommandContext } from "../context.js";
import { reportProblems } from "./list.js";

async function selectAndRun(
  context: CommandContext,
  ids: readonly string[],
): Promise<{ followups: LoadedFollowup[]; selected: LoadedFollowup[]; reports: FollowupReport[] }> {
  const { followups, problems } = await context.load();
  reportProblems(context, problems);
  const selected: LoadedFollowup[] = ids.length > 0 ? [] : dueFollowups(followups, context.today);
  const others = [...followups];
  for (const id of ids) {
    const store = await storeWith(context.store, id, context.io.env);
    const loaded = store === context.store ? followups : (await loadFollowups(store)).followups;
    if (loaded !== followups) others.push(...loaded);
    selected.push(findFollowup(loaded, id));
  }
  const reports: FollowupReport[] = [];
  for (const followup of selected) {
    reports.push(await runFollowup(followup, { fetch: context.io.fetch, env: context.io.env, now: context.io.now, others }));
  }
  return { followups, selected, reports };
}

export async function runCommand(args: string[], io: CliIo): Promise<number> {
  const { values, positionals } = parseCommandArgs(args, {});
  if (values.help) {
    io.stdout("aftercheck run [id…] [--json]\n\n  Runs the checks of the given follow-ups, or of every due one. Changes nothing.\n");
    return 0;
  }
  const context = await createContext(io, values);
  const { reports } = await selectAndRun(context, positionals);
  if (context.json) {
    context.printJson(reports);
    return 0;
  }
  if (reports.length === 0) {
    context.out(`Nothing is due. Run one early: ${context.cli} run <id>  (ids: ${context.cli} list)`);
    return 0;
  }
  context.out(reports.map(renderText).join("\n\n"));
  return 0;
}

function printOutcome(context: CommandContext, outcome: NotifyOutcome): void {
  const text = outcome.ok
    ? `${outcome.notifier}: ${outcome.result?.message ?? "done"}${outcome.result?.url ? ` ${outcome.result.url}` : ""}`
    : context.style(`${outcome.notifier}: failed: ${outcome.error ?? "unknown error"}`, "red");
  context.err(`${outcome.id} → ${text}`);
}

export async function reportCommand(args: string[], io: CliIo): Promise<number> {
  const { values, positionals } = parseCommandArgs(args, {
    notify: { type: "boolean" },
    notifier: { type: "string", multiple: true },
  });
  if (values.help) {
    io.stdout(
      [
        "aftercheck report [id…] [--notify] [--notifier <name>…] [--json]",
        "",
        "  Runs due follow-ups (or the given ones) and prints a Markdown report.",
        "  --notify sends each report to the follow-up's notify: list (e.g. a GitHub issue)",
        "  and lets notifiers tidy up after follow-ups that are done (close their issue).",
        "  --notifier overrides the notify: list. Exits 1 if a notification fails.",
        "",
      ].join("\n"),
    );
    return 0;
  }
  const context = await createContext(io, values);
  const { followups, reports } = await selectAndRun(context, positionals);
  let notifications: NotifyOutcome[] = [];
  if (values.notify) {
    const options = { fetch: io.fetch, env: io.env, now: io.now, only: values.notifier };
    notifications = [...(await notifyReports(reports, followups, options)), ...(await closeNotified(followups, options))];
  }
  if (context.json) {
    context.printJson({ reports, notifications });
  } else if (reports.length === 0) {
    context.out("Nothing is due.");
  } else {
    context.out(reports.map((report) => renderMarkdown(report, { cli: context.cli })).join("\n---\n\n"));
  }
  for (const outcome of notifications) printOutcome(context, outcome);
  if (!context.json && reports.length > 0) {
    context.err(reports.map((report) => `${STATUS_ICON[report.status]} ${report.id}`).join("\n"));
  }
  return notifications.some((outcome) => !outcome.ok) ? 1 : 0;
}
