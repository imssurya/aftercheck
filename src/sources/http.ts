import { z } from "zod";
import { requestText } from "../core/http.js";
import type { TextResponse } from "../core/http.js";
import { defineSource, metricFields, SourceError } from "./source.js";
import type { SourceContext } from "./source.js";

const MAX_URLS = 50;
const PARALLEL = 5;

const urlSchema = z
  .url({ protocol: /^https?$/, error: "Use a full http(s) address" })
  .refine((value) => !URL.canParse(value) || (new URL(value).username === "" && new URL(value).password === ""), {
    message: "Leave the user name and password out of the address",
  });

export const httpSchema = z
  .strictObject({
    source: z.literal("http"),
    name: metricFields.name,
    url: urlSchema.optional().describe("One public address."),
    urls: z.array(urlSchema).min(1).max(MAX_URLS).optional().describe("Several addresses; each must match."),
    status: z.number().int().min(100).max(599).default(200).describe("The status each must answer with, after redirects."),
    contains: z.string().min(1).optional().describe("Text each response must contain. Ignores case and line breaks."),
    not_contains: z
      .string()
      .min(1)
      .optional()
      .describe("Text no response may contain. It reads what the server sends, so text added by JavaScript isn't seen."),
    json: z.string().min(1).optional().describe("Path to a number in a JSON response, e.g. `data.0.count`. Needs `url` and a pass rule on `value`."),
    pass: metricFields.pass,
  })
  .refine((config) => (config.url === undefined) !== (config.urls === undefined), { message: "An http check needs either url: or urls:, not both." })
  .refine((config) => config.json === undefined || config.url !== undefined, { path: ["json"], message: "json: reads one address; use url:" })
  .refine((config) => config.json === undefined || config.pass !== undefined, { path: ["pass"], message: "Say when the number is good, e.g. `value < 5000`" })
  .describe("A public page or API: does it answer, does it (not) contain a text, or what number is in its JSON. No key needed.");

export type HttpCheck = z.output<typeof httpSchema>;

function plain(text: string): string {
  return text.replace(/\s+/g, " ").toLowerCase();
}

/** The address without its query string, which may hold something private. */
function shown(url: string): string {
  const { origin, pathname } = new URL(url);
  return `${origin}${pathname}`;
}

/** What is wrong with a response, or undefined when it matches. */
function problemWith(config: HttpCheck, response: TextResponse): string | undefined {
  if (response.status !== config.status) return `answered ${response.status}, not ${config.status}`;
  if (config.contains !== undefined && !plain(response.text).includes(plain(config.contains))) return `doesn't contain "${config.contains}"`;
  if (config.not_contains !== undefined && plain(response.text).includes(plain(config.not_contains))) return `still contains "${config.not_contains}"`;
  return undefined;
}

/** Reads a number at a dotted path such as `data.0.count`. */
export function numberAt(text: string, path: string): number {
  let current: unknown;
  try {
    current = JSON.parse(text);
  } catch {
    throw new SourceError("The response isn't JSON.");
  }
  for (const key of path.split(".")) {
    if (typeof current !== "object" || current === null || !Object.hasOwn(current, key)) throw new SourceError(`The JSON has nothing at "${path}" (stopped at "${key}").`);
    current = Object.entries(current).find(([name]) => name === key)?.[1];
  }
  const value = typeof current === "string" && current.trim() !== "" ? Number(current) : current;
  if (typeof value !== "number" || !Number.isFinite(value)) throw new SourceError(`"${path}" in the JSON isn't a number.`);
  return value;
}

async function fetchAll(urls: readonly string[], context: SourceContext): Promise<TextResponse[]> {
  const responses: TextResponse[] = [];
  for (let start = 0; start < urls.length; start += PARALLEL) {
    const batch = urls.slice(start, start + PARALLEL);
    responses.push(...(await Promise.all(batch.map((url) => requestText(url, { service: new URL(url).host, fetch: context.fetch, secrets: context.secrets })))));
  }
  return responses;
}

export const httpSource = defineSource({
  name: "http",
  kind: "snapshot",
  description: "Public pages and JSON APIs, as they are now: the status, a text that must (or must not) be there, or a number. No key needed.",
  schema: httpSchema,
  env: [],
  defaultPass: "failed == 0",
  values: {
    ok: "Addresses that matched",
    failed: "Addresses that didn't",
    total: "Addresses checked",
    value: "The number at `json:`",
  },
  example: {
    source: "http",
    name: "The offer is gone from the site",
    urls: ["https://example.com/en/offers", "https://example.com/ta/offers"],
    not_contains: "open until 17 December",
  },
  label: (config) => config.name ?? (config.url ? shown(config.url) : `${config.urls?.length ?? 0} pages`),
  run: async (config, context) => {
    const urls = config.urls ?? (config.url ? [config.url] : []);
    const responses = await fetchAll(urls, context);
    const problems = responses.flatMap((response, index) => {
      const problem = problemWith(config, response);
      return problem ? [`${shown(urls[index] ?? "")}: ${problem}`] : [];
    });
    const values = { ok: urls.length - problems.length, failed: problems.length, total: urls.length };
    if (config.json !== undefined) {
      // A number from the wrong page would be worse than none.
      if (problems[0]) throw new SourceError(problems[0]);
      const value = numberAt(responses[0]?.text ?? "", config.json);
      return { values: { ...values, value }, summary: `${config.json} is ${value}` };
    }
    return { values, summary: `${values.ok} of ${values.total} as expected`, details: problems };
  },
});
