import { z } from "zod";
import { localDate } from "../core/dates.js";
import { ExpressionError, parseExpression, variablesIn } from "../core/expression.js";
import { defineSource, metricFields, passSchema } from "./source.js";
import type { SourceContext, TimeRange } from "./source.js";

export const readingSchema = z.strictObject({
  at: z.iso.datetime({ offset: true }).describe("When it was measured."),
  values: z.record(z.string(), z.number()).describe("The numbers the pass rule reads."),
  evidence: z.string().min(1).describe("Where the numbers come from, so someone can check them."),
});

export type Reading = z.output<typeof readingSchema>;

/** The names an agent has to measure: every variable in the pass rule. */
export function valuesNeeded(pass: string): string[] {
  try {
    return variablesIn(parseExpression(pass));
  } catch (error) {
    if (error instanceof ExpressionError) return [];
    throw error;
  }
}

export const agentSchema = z
  .strictObject({
    source: z.literal("agent"),
    name: metricFields.name,
    measure: z
      .string()
      .min(1)
      .describe(
        "What to measure and where, for an agent that hasn't seen this session: the tool or page, the filters, and what each value in `pass` means.",
      ),
    run: z
      .string()
      .min(1)
      .optional()
      .describe("The command that prints the numbers, e.g. ./measure.sh. Shown to the agent, which runs it under the user's normal permissions; aftercheck never runs it."),
    window: metricFields.window,
    baseline: metricFields.baseline,
    pass: passSchema.describe(
      "When the check passes. You choose the value names, and the agent records a number for each: `after >= baseline * 0.9`, `resizes_per_day < 50`.",
    ),
    results: z
      .array(readingSchema)
      .optional()
      .describe("Readings, oldest first. Written by record_result or `aftercheck record`; the newest one decides."),
  })
  .refine((config) => valuesNeeded(config.pass).length > 0, {
    path: ["pass"],
    message: "Name at least one value to measure, e.g. `after >= baseline * 0.9`",
  })
  .describe("A number an agent measures with the tools it has (a dashboard, a database, an MCP server). aftercheck applies the pass rule.");

export type AgentCheck = z.output<typeof agentSchema>;

function toMinute(date: Date): string {
  return date.toISOString().slice(0, 16).replace("T", " ");
}

function rangeText(range: TimeRange): string {
  return `${toMinute(range.from)} → ${toMinute(range.to)} UTC`;
}

function instructions(config: AgentCheck, context: SourceContext): string[] {
  const needed = valuesNeeded(config.pass);
  const { anchor, plannedEnd, baseline } = context.windows;
  const lines = [`measure: ${config.measure}`];
  if (config.run) lines.push(`command: ${config.run} (for you to run in the project's folder, after a look at what it does)`);
  lines.push(`after: ${rangeText({ from: anchor, to: plannedEnd })}`);
  // Agents name values freely: timeouts_baseline, views_before.
  if (config.baseline !== undefined || needed.some((name) => /baseline|before/i.test(name))) lines.push(`baseline: ${rangeText(baseline)}`);
  lines.push(`then record check ${context.checkNumber} with evidence and: ${needed.join(", ")}`);
  return lines;
}

/** A reading counts once the window has ended, or from the due day on: the author chose that day. */
function isEarly(reading: Reading, context: SourceContext): boolean {
  const at = new Date(reading.at);
  return at < context.windows.plannedEnd && localDate(at) < context.followup.due;
}

export const agentSource = defineSource({
  name: "agent",
  kind: "agent",
  description:
    "Any number an agent can get with the tools it has: a dashboard, a database, an MCP server. The agent records the reading with its evidence; aftercheck applies the pass rule. No keys needed here.",
  schema: agentSchema,
  env: [],
  values: {
    "<your names>": "Whatever the pass rule names, e.g. after and baseline. The agent records each one.",
  },
  example: {
    source: "agent",
    name: "Image resizes per day",
    measure: "Cloudflare dashboard → Images → Transformations → Analytics: average per day since the change (resizes_per_day)",
    pass: "resizes_per_day < 50",
  },
  label: (config) => config.name ?? config.measure,
  run: async (config, context) => {
    const reading = config.results?.at(-1);
    if (!reading) {
      return { values: {}, status: "pending", summary: "waiting for an agent to measure it", details: instructions(config, context) };
    }
    const numbers = Object.entries(reading.values)
      .map(([name, value]) => `${name} ${value}`)
      .join(", ");
    const day = reading.at.slice(0, 10);
    const details = [`evidence: ${reading.evidence}`];
    if (isEarly(reading, context)) {
      return {
        values: reading.values,
        status: "pending",
        summary: `${numbers} (an early reading, ${day}); measure again when it's due`,
        details: [...details, ...instructions(config, context)],
      };
    }
    return { values: reading.values, summary: `${numbers} (measured ${day})`, details };
  },
});
