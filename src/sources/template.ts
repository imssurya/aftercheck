/**
 * TEMPLATE for a new source. Copy this file to `src/sources/<name>.ts`,
 * rename everything that says "template", then register it in
 * `src/sources/index.ts`. Its test template is `tests/sources/template.test.ts`.
 *
 * This file is compiled and tested like the real sources, so it never goes
 * stale, but it is not registered: `source: template` is not a valid check.
 *
 * The example calls a made-up API that counts events between two times:
 *   GET https://api.example.com/v1/count?event=signup&from=<iso>&to=<iso>
 *   → { "count": 42 }
 */
import { z } from "zod";
import { requestJson } from "../core/http.js";
import { defineSource, metricFields, requireEnv, SourceError } from "./source.js";
import type { SourceContext, TimeRange } from "./source.js";

// 1. The check's fields. Keep `source: z.literal(...)` and `...metricFields`
//    (name, window, baseline, pass). Describe every field: the descriptions
//    become editor hints in the JSON Schema.
export const templateSchema = z
  .strictObject({
    source: z.literal("template"),
    ...metricFields,
    event: z.string().min(1).describe("The event to count."),
  })
  .describe("Counts one event after the change vs before it (template).");

export type TemplateCheck = z.output<typeof templateSchema>;

// 2. Validate the API's answer instead of trusting it.
const countResponseSchema = z.looseObject({ count: z.number() });

async function countBetween(context: SourceContext, token: string, event: string, range: TimeRange): Promise<number> {
  const url = new URL("https://api.example.com/v1/count");
  url.searchParams.set("event", event);
  url.searchParams.set("from", range.from.toISOString());
  url.searchParams.set("to", range.to.toISOString());
  // requestJson redacts secrets from errors and never prints headers.
  const response = await requestJson(
    url.toString(),
    { headers: { authorization: `Bearer ${token}` } },
    { service: "Example", fetch: context.fetch, secrets: context.secrets },
  );
  const parsed = countResponseSchema.safeParse(response.body);
  if (!parsed.success) throw new SourceError("Example's answer had an unexpected shape.");
  return parsed.data.count;
}

// 3. The source itself.
export const templateSource = defineSource({
  name: "template",
  kind: "metric",
  description: "Counts one event after the change vs before it, from a made-up API. Copy me.",
  schema: templateSchema,
  // Secrets come only from environment variables. Mark them secret: true.
  env: [{ name: "EXAMPLE_TOKEN", description: "API token for Example", secret: true, required: true }],
  defaultPass: "after >= baseline",
  values: {
    after: "Events after the change",
    baseline: "Events in the baseline window",
  },
  example: { source: "template", event: "signup", window: "7d" },
  label: (config) => config.name ?? `Example: ${config.event}`,
  run: async (config, context) => {
    const token = requireEnv(context, "EXAMPLE_TOKEN", "an Example API token");
    // The runner works out the windows from window/baseline and change.shipped.
    const after = await countBetween(context, token, config.event, context.windows.after);
    const baseline = await countBetween(context, token, config.event, context.windows.baseline);
    // Return numbers; the runner evaluates `pass` against them.
    return { values: { after, baseline }, summary: `${after} after vs ${baseline} before` };
  },
});
