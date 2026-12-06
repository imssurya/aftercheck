import { z } from "zod";
import { requestJson } from "../core/http.js";
import { defineSource, metricFields, requireEnv, SourceError } from "./source.js";
import type { Link, SourceContext } from "./source.js";

export const sentrySchema = z
  .strictObject({
    source: z.literal("sentry"),
    ...metricFields,
    org: z.string().min(1).optional().describe("Organisation slug. Default: the SENTRY_ORG variable."),
    project: z
      .union([z.string().min(1), z.array(z.string().min(1)).min(1)])
      .optional()
      .describe("Project slug(s). Default: the SENTRY_PROJECT variable."),
    environment: z.string().min(1).optional().describe("Only this environment, e.g. production."),
    release: z.string().min(1).optional().describe("Only events from this release, e.g. 1.5.0."),
    query: z
      .string()
      .optional()
      .describe("Sentry search terms for the issues to look at. Default: is:unresolved."),
  })
  .describe("New or regressed Sentry issues since the change shipped.");

export type SentryCheck = z.output<typeof sentrySchema>;

/** The fields of Sentry's issue list we use. Everything else is ignored. */
const issueSchema = z.looseObject({
  id: z.string(),
  shortId: z.string().optional(),
  title: z.string().default(""),
  permalink: z.string().optional(),
  count: z.union([z.string(), z.number()]).optional(),
  userCount: z.number().optional(),
  firstSeen: z.string().nullable().optional(),
  substatus: z.string().nullable().optional(),
  /** With start/end, the top-level firstSeen and count cover only the window; lifetime has the real first sighting. */
  lifetime: z.looseObject({ firstSeen: z.string().nullable().optional() }).nullable().optional(),
});

type SentryIssue = z.output<typeof issueSchema>;

const MAX_PAGES = 10;
const MAX_DETAILS = 10;

/** Sentry takes naive ISO datetimes as UTC. */
function sentryTime(date: Date): string {
  return date.toISOString().slice(0, 19);
}

/** Reads `<url>; rel="next"; results="true"` from a Link header. */
export function nextPageUrl(linkHeader: string | null): string | undefined {
  if (!linkHeader) return undefined;
  for (const part of linkHeader.split(",")) {
    if (/rel="next"/.test(part) && /results="true"/.test(part)) {
      return /<([^>]+)>/.exec(part)?.[1];
    }
  }
  return undefined;
}

async function fetchIssues(url: string, context: SourceContext, token: string): Promise<SentryIssue[]> {
  const issues: SentryIssue[] = [];
  let next: string | undefined = url;
  for (let page = 0; next && page < MAX_PAGES; page += 1) {
    const response = await requestJson(
      next,
      { headers: { authorization: `Bearer ${token}` } },
      { service: "Sentry", fetch: context.fetch, secrets: context.secrets },
    );
    const parsed = z.array(issueSchema).safeParse(response.body);
    if (!parsed.success) throw new SourceError("Sentry's issue list had an unexpected shape.");
    issues.push(...parsed.data);
    next = nextPageUrl(response.headers.get("link"));
  }
  return issues;
}

function firstSeenOf(issue: SentryIssue): string | null | undefined {
  return issue.lifetime?.firstSeen ?? issue.firstSeen;
}

function issueLine(kind: string, issue: SentryIssue): string {
  const events = Number(issue.count ?? 0);
  const users = issue.userCount ?? 0;
  return `${kind} ${issue.shortId ?? issue.id}: ${issue.title} (${events} events, ${users} users)`;
}

export const sentrySource = defineSource({
  name: "sentry",
  kind: "metric",
  description:
    "Counts Sentry issues that are new (first seen after the change shipped) or regressed, among issues with events in the window.",
  schema: sentrySchema,
  env: [
    { name: "SENTRY_AUTH_TOKEN", description: "Sentry auth token with event:read", secret: true, required: true },
    { name: "SENTRY_ORG", description: "Default organisation slug", secret: false, required: false },
    { name: "SENTRY_PROJECT", description: "Default project slug", secret: false, required: false },
    { name: "SENTRY_URL", description: "Default https://sentry.io (or your region / self-hosted URL)", secret: false, required: false },
  ],
  defaultPass: "new_issues == 0 and regressed_issues == 0",
  values: {
    new_issues: "Issues first seen after the change shipped",
    regressed_issues: "Older issues that came back (regressed) in the window",
    issues: "All matching issues with events in the window",
    events: "Events of the new and regressed issues in the window",
    users: "Users hit by the new and regressed issues",
  },
  example: {
    source: "sentry",
    project: "mobile-app",
    environment: "production",
    window: "7d",
    pass: "new_issues == 0 and regressed_issues == 0",
  },
  label: (config) => config.name ?? "Sentry: new or regressed issues",
  run: async (config, context) => {
    const token = requireEnv(context, "SENTRY_AUTH_TOKEN", "a Sentry auth token with event:read");
    const org = config.org ?? context.env.SENTRY_ORG;
    if (!org) throw new SourceError("Set org: in the check, or the SENTRY_ORG variable.");
    const projectSetting = config.project ?? context.env.SENTRY_PROJECT;
    const projects = projectSetting === undefined ? [] : [projectSetting].flat();
    const base = (context.env.SENTRY_URL ?? "https://sentry.io").replace(/\/+$/, "");

    const url = new URL(`${base}/api/0/organizations/${encodeURIComponent(org)}/issues/`);
    for (const project of projects) url.searchParams.append("project", project);
    if (config.environment) url.searchParams.set("environment", config.environment);
    url.searchParams.set("start", sentryTime(context.windows.after.from));
    url.searchParams.set("end", sentryTime(context.windows.after.to));
    const terms = [config.query ?? "is:unresolved"];
    if (config.release) terms.push(`release:"${config.release}"`);
    url.searchParams.set("query", terms.join(" ").trim());
    url.searchParams.set("sort", "new");
    url.searchParams.set("limit", "100");

    const issues = await fetchIssues(url.toString(), context, token);
    const anchor = context.windows.anchor.getTime();
    const fresh = issues.filter((issue) => {
      const firstSeen = firstSeenOf(issue);
      return Boolean(firstSeen) && new Date(firstSeen ?? "").getTime() >= anchor;
    });
    const regressed = issues.filter((issue) => !fresh.includes(issue) && issue.substatus === "regressed");
    const flagged = [...fresh, ...regressed];
    const events = flagged.reduce((sum, issue) => sum + Number(issue.count ?? 0), 0);
    const users = flagged.reduce((sum, issue) => sum + (issue.userCount ?? 0), 0);

    const details = [
      ...fresh.map((issue) => issueLine("new", issue)),
      ...regressed.map((issue) => issueLine("regressed", issue)),
    ];
    const links: Link[] = flagged
      .filter((issue) => issue.permalink)
      .slice(0, MAX_DETAILS)
      .map((issue) => ({ title: issue.shortId ?? issue.id, url: issue.permalink ?? "" }));
    return {
      values: {
        new_issues: fresh.length,
        regressed_issues: regressed.length,
        issues: issues.length,
        events,
        users,
      },
      summary: `${fresh.length} new, ${regressed.length} regressed (${issues.length} issues with events in the window)`,
      details: details.length > MAX_DETAILS ? [...details.slice(0, MAX_DETAILS), `…and ${details.length - MAX_DETAILS} more`] : details,
      links,
    };
  },
});
