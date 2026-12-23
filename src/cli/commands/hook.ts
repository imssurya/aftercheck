import { dueFollowups } from "../../core/actions.js";
import { hookOutput, parseInput, stopGuard } from "../../guard/stop-guard.js";
import { parseCommandArgs } from "../args.js";
import { createContext, UsageError } from "../context.js";
import type { CliIo, CommandContext } from "../context.js";
import { whenText } from "../../core/dates.js";
import { summarize } from "./list.js";
import type { FollowupSummary } from "./list.js";

export interface SessionStartMessage {
  /** One line for the person. */
  banner: string;
  /** Fuller text for the agent's context. */
  context: string;
}

export function sessionStartMessage(
  due: readonly FollowupSummary[],
  today: string,
  cli: string,
  invalidFiles: number,
): SessionStartMessage {
  const count = `${due.length} follow-up${due.length === 1 ? " is" : "s are"} due`;
  const titles = due.map((item) => `"${item.title}" (${whenText(item.due, today)})`).join("; ");
  const lines = [`aftercheck: ${count} in this repo (today is ${today}):`];
  for (const item of due) {
    const checks = item.checks.length > 0 ? `checks: ${item.checks.join(", ")}` : "no checks (a reminder)";
    lines.push(`- ${item.id}: "${item.title}", ${whenText(item.due, today)}; ${checks}${item.owner ? `; owner ${item.owner}` : ""}`);
    lines.push(`  Expected: ${item.expect}`);
    if (item.if_pass) lines.push(`  If it passes: ${item.if_pass}`);
    if (item.if_fail) lines.push(`  If it fails: ${item.if_fail}`);
  }
  if (invalidFiles > 0) lines.push(`(${invalidFiles} follow-up file(s) are invalid; \`${cli} validate\` shows why.)`);
  lines.push(
    "",
    "Tell the user about these early in the session, in a sentence or two.",
    `If they want, run the checks (\`${cli} run <id>\`, or the run_check MCP tool) and report the numbers and pass/fail.`,
    "For an agent check, measure what it asks for with your tools and save it with record_result (or `record`), with the evidence; never a guess.",
    `Close one only when the user agrees it is settled: \`${cli} done <id> --note "what happened"\` (or close_followup), then commit the file.`,
    `To push one back: \`${cli} snooze <id> 3d\`.`,
  );
  return { banner: `aftercheck: ${count}: ${titles}`, context: lines.join("\n") };
}

async function dueMessage(context: CommandContext): Promise<SessionStartMessage | undefined> {
  if (!context.store.exists) return undefined;
  const { followups, problems } = await context.load();
  const due = dueFollowups(followups, context.today).map((item) => summarize(item, context.today));
  if (due.length === 0) return undefined;
  return sessionStartMessage(due, context.today, context.cli, problems.length);
}

/**
 * `aftercheck hook session-start`: prints due follow-ups for an agent's
 * session start. Silent when nothing is due, and it never fails the session.
 */
export async function hookCommand(args: string[], io: CliIo): Promise<number> {
  const { values, positionals } = parseCommandArgs(args, { format: { type: "string" }, verbose: { type: "boolean" } });
  if (values.help) {
    io.stdout(
      [
        "aftercheck hook session-start [--format claude|text]",
        "aftercheck hook stop [--verbose]",
        "",
        "  session-start: for an agent's SessionStart hook. Prints nothing when nothing is due.",
        "    claude (default): JSON with systemMessage (shown to the person) and additionalContext (for the agent).",
        "    text: plain text, for agents whose hooks add stdout to the context.",
        "  stop: the follow-up guard, for Claude Code's Stop hook (reads the hook's JSON on stdin). When Claude's",
        "    last message defers a check (\"watch the error rate for a few days\") and no follow-up was recorded in",
        "    that turn, it asks Claude to record one. Only in repos with .aftercheck/; AFTERCHECK_GUARD=off turns it off.",
        "    --verbose says why it did or didn't step in (on stderr).",
        "",
      ].join("\n"),
    );
    return 0;
  }
  const event = positionals[0] ?? "session-start";
  if (event === "stop") {
    try {
      const decision = stopGuard(parseInput(await io.readStdin()), io.env, { cwd: io.cwd, now: io.now });
      io.stdout(hookOutput(decision));
      if (values.verbose) io.stderr(`aftercheck guard: ${decision.block ? `asked Claude to record "${decision.sentence}"` : decision.why}\n`);
    } catch (error) {
      io.stderr(`aftercheck hook: ${error instanceof Error ? error.message : String(error)}\n`);
    }
    return 0;
  }
  if (event !== "session-start") throw new UsageError(`Unknown hook "${event}". Supported: session-start, stop`);
  const format = values.format ?? "claude";
  if (format !== "claude" && format !== "text") throw new UsageError("--format is claude or text");
  try {
    const context = await createContext(io, { dir: values.dir, cwd: io.env.CLAUDE_PROJECT_DIR ?? io.cwd });
    const message = await dueMessage(context);
    if (!message) return 0;
    if (format === "text") {
      io.stdout(`${message.context}\n`);
    } else {
      io.stdout(
        `${JSON.stringify({
          systemMessage: message.banner,
          hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: message.context },
        })}\n`,
      );
    }
  } catch (error) {
    // A broken follow-up folder must never break someone's session.
    io.stderr(`aftercheck hook: ${error instanceof Error ? error.message : String(error)}\n`);
  }
  return 0;
}
