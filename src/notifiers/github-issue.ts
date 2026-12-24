import { z } from "zod";
import { requestJson } from "../core/http.js";
import { idMarker, readStatusMarker, renderMarkdown, STATUS_ICON, STATUS_LABEL } from "../core/report.js";
import type { FollowupReport } from "../core/types.js";
import { defineNotifier } from "./notifier.js";
import type { NotifierContext, NotifyResult } from "./notifier.js";

export const ISSUE_LABEL = "aftercheck";
const MAX_PAGES = 5;

const issueSchema = z.looseObject({
  number: z.number(),
  state: z.string(),
  title: z.string().default(""),
  body: z.string().nullable().optional(),
  html_url: z.string().optional(),
  pull_request: z.unknown().optional(),
});

type Issue = z.output<typeof issueSchema>;

interface GitHubApi {
  base: string;
  repo: string;
  headers: Record<string, string>;
  context: NotifierContext;
}

function api(context: NotifierContext): GitHubApi {
  const token = context.env.GITHUB_TOKEN;
  const repo = context.env.GITHUB_REPOSITORY;
  if (!token) throw new Error("Set GITHUB_TOKEN (a token that can write issues; in Actions use secrets.GITHUB_TOKEN).");
  if (!repo || !/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error("Set GITHUB_REPOSITORY to owner/repo.");
  return {
    base: (context.env.GITHUB_API_URL ?? "https://api.github.com").replace(/\/+$/, ""),
    repo,
    headers: {
      authorization: `Bearer ${token}`,
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
      "user-agent": "aftercheck",
    },
    context,
  };
}

async function call(github: GitHubApi, method: "GET" | "POST" | "PATCH", route: string, body?: unknown): Promise<unknown> {
  const response = await requestJson(
    `${github.base}/repos/${github.repo}${route}`,
    { method, headers: github.headers, body },
    { service: "GitHub", fetch: github.context.fetch, secrets: github.context.secrets },
  );
  return response.body;
}

/** Finds the issue this follow-up opened before, by the hidden id marker. */
async function findIssue(github: GitHubApi, id: string, round: number | undefined): Promise<Issue | undefined> {
  const marker = idMarker(id, round);
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const body = await call(github, "GET", `/issues?labels=${ISSUE_LABEL}&state=all&per_page=100&page=${page}`);
    const issues = z.array(issueSchema).parse(body);
    const found = issues.find((issue) => !issue.pull_request && (issue.body ?? "").includes(marker));
    if (found) return found;
    if (issues.length < 100) return undefined;
  }
  return undefined;
}

export function issueTitle(report: FollowupReport): string {
  return `aftercheck: ${report.title} (${STATUS_LABEL[report.status]})`;
}

function parseIssue(body: unknown): Issue {
  return issueSchema.parse(body);
}

export const githubIssueNotifier = defineNotifier({
  name: "github-issue",
  description:
    "Opens one GitHub issue per due follow-up, or per round of a repeating one (label: aftercheck), mentions the owner, and updates it on later runs. Comments when the result changes; closes it once the follow-up is done.",
  env: [
    { name: "GITHUB_TOKEN", description: "Token that can write issues", secret: true, required: true },
    { name: "GITHUB_REPOSITORY", description: "owner/repo (set by GitHub Actions)", secret: false, required: true },
    { name: "GITHUB_API_URL", description: "Default https://api.github.com (set by Actions; GHES too)", secret: false, required: false },
  ],
  notify: async (report, context): Promise<NotifyResult> => {
    const github = api(context);
    const body = renderMarkdown(report);
    const title = issueTitle(report);
    const existing = await findIssue(github, report.id, report.round?.number);
    if (!existing) {
      const created = parseIssue(await call(github, "POST", "/issues", { title, body, labels: [ISSUE_LABEL] }));
      return { action: "created", message: `opened issue #${created.number}`, url: created.html_url };
    }
    const previous = readStatusMarker(existing.body ?? "");
    if (existing.title === title && existing.body === body) {
      return { action: "unchanged", message: `issue #${existing.number} is up to date`, url: existing.html_url };
    }
    await call(github, "PATCH", `/issues/${existing.number}`, { title, body });
    const changed = previous !== undefined && previous !== report.status;
    if (changed && existing.state === "open") {
      const mention = report.owner ? ` ${report.owner}` : "";
      const note = `Result changed: ${STATUS_ICON[previous]} ${STATUS_LABEL[previous]} → ${STATUS_ICON[report.status]} ${STATUS_LABEL[report.status]}.${mention}`;
      await call(github, "POST", `/issues/${existing.number}/comments`, { body: note });
    }
    const suffix = existing.state === "open" ? (changed ? " and commented (result changed)" : "") : " (issue is closed)";
    return { action: "updated", message: `updated issue #${existing.number}${suffix}`, url: existing.html_url };
  },
  close: async (followup, context): Promise<NotifyResult> => {
    const github = api(context);
    const existing = await findIssue(github, followup.id, followup.round);
    if (!existing || existing.state !== "open") {
      return { action: "skipped", message: "no open issue to close" };
    }
    const note = followup.note ? `: ${followup.note}` : ".";
    await call(github, "POST", `/issues/${existing.number}/comments`, { body: `Closed in the repo with \`aftercheck done\`${note}` });
    await call(github, "PATCH", `/issues/${existing.number}`, { state: "closed", state_reason: "completed" });
    return { action: "closed", message: `closed issue #${existing.number}`, url: existing.html_url };
  },
});
