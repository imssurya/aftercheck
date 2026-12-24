import { recordResult } from "../../core/actions.js";
import { fromPercent } from "../../core/expression.js";
import { storeWith } from "../../core/projects.js";
import { renderText } from "../../core/report.js";
import { runFollowup } from "../../core/runner.js";
import { parseCommandArgs } from "../args.js";
import { createContext, savedHint, UsageError } from "../context.js";
import type { CliIo } from "../context.js";

const USAGE = `aftercheck record <id> --value <name>=<number> [--value …] --evidence <text> [--check <n>]

  Saves an agent check's reading in its file, then applies the pass rule.
  \`aftercheck run <id>\` shows what to measure and the values needed.

  --value <name>=<n>   One for each name in the pass rule; 18% works too
  --evidence <text>    Where the numbers come from, so someone can check them
  --check <n>          Which check, when there is more than one agent check`;

/** Parses `after=69`, `after=0.18` or `after=18%`. */
export function parseValue(text: string): [string, number] {
  const match = /^\s*([A-Za-z_]\w*)\s*=\s*(-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s*(%?)\s*$/i.exec(text);
  if (!match?.[1] || !match[2]) throw new UsageError(`--value takes <name>=<number>, e.g. --value after=69 (got "${text}")`);
  return [match[1], match[3] ? fromPercent(Number(match[2])) : Number(match[2])];
}

export async function recordCommand(args: string[], io: CliIo): Promise<number> {
  const { values, positionals } = parseCommandArgs(args, {
    value: { type: "string", multiple: true },
    evidence: { type: "string" },
    check: { type: "string" },
  });
  if (values.help) {
    io.stdout(`${USAGE}\n`);
    return 0;
  }
  const [ref] = positionals;
  if (!ref || positionals.length > 1 || !values.value) throw new UsageError(USAGE);
  if (!values.evidence) throw new UsageError('Say where the numbers come from: --evidence "Dashboard X, 1–7 Dec"');
  const check = values.check === undefined ? undefined : Number(values.check);
  if (check !== undefined && (!Number.isInteger(check) || check < 1)) throw new UsageError("--check takes the check's number, starting at 1");
  const context = await createContext(io, values);
  const store = await storeWith(context.store, ref, io.env);
  const { followup } = await recordResult(
    store,
    ref,
    { check, values: Object.fromEntries(values.value.map(parseValue)), evidence: values.evidence },
    io.now,
  );
  const report = await runFollowup(followup, { fetch: io.fetch, env: io.env, now: io.now });
  if (context.json) {
    context.printJson(report);
    return 0;
  }
  context.out(renderText(report));
  context.out(context.style(`Recorded. ${savedHint(context, store, followup.path, "")}`, "dim"));
  return 0;
}
