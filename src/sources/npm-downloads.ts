import { z } from "zod";
import { addDays, daysBetween } from "../core/dates.js";
import { requestJson } from "../core/http.js";
import { defineSource, metricFields, SourceError } from "./source.js";
import type { SourceContext } from "./source.js";

export const npmDownloadsSchema = z.strictObject({
  source: z.literal("npm-downloads"),
  ...metricFields,
  package: z.string().regex(/^(?:@[\w~-][\w.~-]*\/)?[\w~-][\w.~-]*$/).describe("Public npm package name, optionally scoped."),
}).describe("Compare npm downloads per UTC day before and after a change.");

const responseSchema = z.looseObject({ downloads: z.number().int().nonnegative() });

function utcDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

async function downloads(context: SourceContext, name: string, start: string, end: string): Promise<number> {
  const url = `https://api.npmjs.org/downloads/point/${start}:${end}/${name.replace("/", "%2F")}`;
  const response = await requestJson(url, {}, { service: "npm", fetch: context.fetch, secrets: context.secrets });
  const parsed = responseSchema.safeParse(response.body);
  if (!parsed.success) throw new SourceError("npm returned an unexpected download count.");
  return parsed.data.downloads;
}

export const npmDownloadsSource = defineSource({
  name: "npm-downloads",
  kind: "metric",
  description: "Compare daily downloads of a public npm package. The release day counts toward the after window.",
  schema: npmDownloadsSchema,
  env: [],
  defaultPass: "after >= baseline",
  values: {
    after: "Downloads per UTC day after the change",
    baseline: "Downloads per UTC day before the change",
    after_total: "Total downloads after the change",
    baseline_total: "Total downloads before the change",
  },
  example: { source: "npm-downloads", package: "aftercheck", window: "7d", baseline: "7d" },
  label: (config) => config.name ?? `npm downloads for ${config.package}`,
  run: async (config, context) => {
    // npm includes both endpoints. Give the entire release day to the after
    // window, even for a midday release, so the two counts never overlap.
    const { after, baseline } = context.windows;
    const start = utcDay(after.from);
    const end = utcDay(new Date(after.to.getTime() - 1));
    const prior = utcDay(baseline.from);
    const baselineDays = daysBetween(prior, start);
    const afterDays = daysBetween(start, end) + 1;
    if (baselineDays < 1 || afterDays < 1) throw new SourceError("Use a window and baseline spanning separate UTC days.");

    const total = await downloads(context, config.package, start, end);
    const priorTotal = await downloads(context, config.package, prior, addDays(start, -1));
    const rate = total / afterDays;
    const priorRate = priorTotal / baselineDays;
    const warning = end === utcDay(context.now) ? " (today’s UTC count is incomplete)" : "";
    return {
      values: { after: rate, baseline: priorRate, after_total: total, baseline_total: priorTotal },
      summary: `${rate.toFixed(2)} downloads/day vs ${priorRate.toFixed(2)} before${warning}`,
      details: [`${start} to ${end} UTC: ${total} downloads`, `${prior} to ${addDays(start, -1)} UTC: ${priorTotal} downloads`],
    };
  },
});
