import { z } from "zod";
import { isDuration } from "../core/dates.js";
import { ExpressionError, parseExpression } from "../core/expression.js";

/** An environment variable a source or notifier reads. Secrets are never printed. */
export interface EnvVar {
  name: string;
  description: string;
  secret: boolean;
  required: boolean;
}

export interface TimeRange {
  from: Date;
  to: Date;
}

/** The time ranges a metric check compares, worked out by the runner. */
export interface CheckWindows {
  /** When the change went live (`change.shipped`, else the follow-up's creation date), or when this round of a repeating one began. */
  anchor: Date;
  /** From the anchor to the end of `window` (or the due date), cut off at "now". */
  after: TimeRange;
  /** The same length again (or `baseline` long), just before the change. Every round compares with it. */
  baseline: TimeRange;
  /** When the after-window ends as planned (it may still be in the future). */
  plannedEnd: Date;
  /** False while the after-window is still running. */
  isComplete: boolean;
}

export interface Link {
  title: string;
  url: string;
}

export interface FollowupRef {
  id: string;
  title: string;
  /** The due day, YYYY-MM-DD. */
  due: string;
  release?: string;
}

export interface SourceContext {
  fetch: typeof fetch;
  /** Only the variables the source declared in `env`. */
  env: Readonly<Record<string, string | undefined>>;
  now: Date;
  windows: CheckWindows;
  followup: FollowupRef;
  /** This check's number in the follow-up, starting at 1. */
  checkNumber: number;
  /** Secret values, for `requestJson`'s redaction. */
  secrets: readonly string[];
}

export interface SourceResult {
  /** Numbers the `pass` expression can use, e.g. `{ after: 0.19, baseline: 0.18 }`. */
  values: Record<string, number>;
  /** Set to decide without the pass expression: the manual checklist, or an agent check with no reading yet. */
  status?: "pass" | "fail" | "pending";
  /** One line for people. Defaults to the values. */
  summary?: string;
  details?: string[];
  links?: Link[];
}

/**
 * metric: numbers over the after and baseline windows, judged by `pass`.
 * snapshot: numbers as they are now, judged by `pass`.
 * agent: numbers an agent measures and records, judged by `pass`.
 * checklist: decided by a person.
 */
export type SourceKind = "metric" | "snapshot" | "agent" | "checklist";

export interface SourceDefinition<S extends z.ZodType> {
  /** The `source:` value in a check, e.g. "sentry". */
  name: string;
  description: string;
  kind: SourceKind;
  /** Validates one check of this source. Must have `source: z.literal(name)`. */
  schema: S;
  env: readonly EnvVar[];
  /** Used when a check has no `pass:`. Leave out to require one. */
  defaultPass?: string;
  /** The values `run` returns, with a description each (shown by `aftercheck sources`). */
  values: Readonly<Record<string, string>>;
  /** A working check, shown in docs and by `aftercheck sources`. */
  example: z.input<S>;
  /** A short human label, e.g. "Sentry: new or regressed issues". */
  label(config: z.output<S>): string;
  run(config: z.output<S>, context: SourceContext): Promise<SourceResult>;
}

/** A registered source. `raw` is validated with the source's schema first. */
export interface Source {
  name: string;
  description: string;
  kind: SourceKind;
  env: readonly EnvVar[];
  defaultPass?: string;
  values: Readonly<Record<string, string>>;
  example: unknown;
  label(raw: unknown): string;
  execute(raw: unknown, context: SourceContext): Promise<SourceResult>;
}

/** A thrown SourceError becomes an "error" result with this message. */
export class SourceError extends Error {
  override readonly name = "SourceError";
}

export function defineSource<S extends z.ZodType>(definition: SourceDefinition<S>): Source & { schema: S } {
  return {
    name: definition.name,
    description: definition.description,
    kind: definition.kind,
    schema: definition.schema,
    env: definition.env,
    defaultPass: definition.defaultPass,
    values: definition.values,
    example: definition.example,
    label: (raw) => definition.label(definition.schema.parse(raw)),
    execute: (raw, context) => definition.run(definition.schema.parse(raw), context),
  };
}

export const durationSchema = z
  .string()
  .refine(isDuration, { message: "Use a duration like 12h, 5d or 2w" })
  .meta({ pattern: "^\\d+\\s*(h|d|w)$", examples: ["5d", "7d", "2w"] });

export const passSchema = z
  .string()
  .superRefine((value, ctx) => {
    try {
      parseExpression(value);
    } catch (error) {
      ctx.addIssue({
        code: "custom",
        message: error instanceof ExpressionError ? `Invalid pass expression: ${error.message}` : "Invalid pass expression",
      });
    }
  })
  .describe(
    "When the check passes, using the source's values. Example: `after >= baseline - 0.01`. Supports + - * /, < <= > >= == !=, and/or/not, abs/min/max, and percentages like 18%.",
  );

/** Fields every metric check shares. Spread into a source's `z.strictObject`. */
export const metricFields = {
  name: z.string().min(1).optional().describe("A short label for this check."),
  window: durationSchema
    .optional()
    .describe("How long after the change to measure, e.g. 5d. Default: from the change to the due date."),
  baseline: durationSchema
    .optional()
    .describe("How long before the change to compare with, e.g. 7d. Default: the same length as the window."),
  pass: passSchema.optional(),
};

export function requireEnv(context: SourceContext, name: string, hint: string): string {
  const value = context.env[name];
  if (!value) throw new SourceError(`Set ${name} (${hint}).`);
  return value;
}

export function formatRate(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}
