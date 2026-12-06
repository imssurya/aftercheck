import { describe, expect, it } from "vitest";
import { idMarker, statusMarker } from "../../src/core/report.js";
import { githubIssueNotifier, issueTitle } from "../../src/notifiers/github-issue.js";
import type { NotifierContext } from "../../src/notifiers/notifier.js";
import { fixtureFetch } from "../helpers/fixture-fetch.js";
import { sampleReport } from "../helpers/report.js";

const TOKEN = "ghs_fixture_token_0123456789abcdef";
const API = "https://api.github.com/repos/example/app";

function context(fetchImpl: typeof fetch, env: Record<string, string> = {}): NotifierContext {
  return {
    fetch: fetchImpl,
    env: { GITHUB_TOKEN: TOKEN, GITHUB_REPOSITORY: "example/app", ...env },
    secrets: [TOKEN],
    now: new Date("2026-12-11T06:17:00Z"),
  };
}

const existing = (status: string, state = "open"): Record<string, unknown> => ({
  number: 12,
  state,
  title: "aftercheck: Photos still load after the resizer change (waiting)",
  body: `${idMarker("2026-12-04-photos-still-load")}\n<!-- aftercheck:status=${status} -->\nold body`,
  html_url: "https://github.com/example/app/issues/12",
});

describe("github-issue notifier", () => {
  it("opens an issue with a label, the owner mention and the numbers", async () => {
    const fake = fixtureFetch([
      { url: `${API}/issues`, fixture: "github/issues-empty.json" },
      { method: "POST", url: `${API}/issues`, fixture: "github/issue-created.json" },
    ]);
    const result = await githubIssueNotifier.notify(sampleReport(), context(fake.fetch));
    expect(result).toEqual({ action: "created", message: "opened issue #12", url: "https://github.com/example/app/issues/12" });
    const [list, create] = fake.requests;
    expect(list?.url.searchParams.get("labels")).toBe("aftercheck");
    expect(list?.url.searchParams.get("state")).toBe("all");
    expect(create?.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(create?.headers["user-agent"]).toBe("aftercheck");
    expect(create?.body).toMatchObject({ title: "aftercheck: Photos still load after the resizer change (FAIL)", labels: ["aftercheck"] });
    const body = JSON.stringify(create?.body);
    expect(body).toContain(idMarker("2026-12-04-photos-still-load"));
    expect(body).toContain("@octocat");
    expect(body).toContain("conversion 45.0%");
    expect(body).not.toContain(TOKEN);
  });

  it("updates its own issue and comments when the result changes", async () => {
    const fake = fixtureFetch([
      { url: `${API}/issues`, body: [{ number: 3, state: "open", title: "unrelated", body: "no marker" }, existing("pending")] },
      { method: "PATCH", url: `${API}/issues/12`, body: existing("fail") },
      { method: "POST", url: `${API}/issues/12/comments`, body: { id: 1 } },
    ]);
    const result = await githubIssueNotifier.notify(sampleReport(), context(fake.fetch));
    expect(result.message).toBe("updated issue #12 and commented (result changed)");
    expect(fake.requests.map((request) => request.method)).toEqual(["GET", "PATCH", "POST"]);
    expect(fake.requests[2]?.body).toEqual({ body: "Result changed: ⏳ waiting → ❌ FAIL. @octocat" });
  });

  it("updates quietly when the result is the same, and leaves closed issues closed", async () => {
    const same = fixtureFetch([
      { url: `${API}/issues`, body: [existing("fail")] },
      { method: "PATCH", url: `${API}/issues/12`, body: existing("fail") },
    ]);
    expect((await githubIssueNotifier.notify(sampleReport(), context(same.fetch))).message).toBe("updated issue #12");

    const closed = fixtureFetch([
      { url: `${API}/issues`, body: [existing("pending", "closed")] },
      { method: "PATCH", url: `${API}/issues/12`, body: existing("fail", "closed") },
    ]);
    expect((await githubIssueNotifier.notify(sampleReport(), context(closed.fetch))).message).toBe("updated issue #12 (issue is closed)");
    expect(closed.requests.map((request) => request.method)).toEqual(["GET", "PATCH"]);
  });

  it("skips pull requests and pages through issues", async () => {
    const page = Array.from({ length: 100 }, (_, index) => ({ number: 100 + index, state: "open", title: "x", body: "", pull_request: {} }));
    const fake = fixtureFetch([
      { url: `${API}/issues`, when: (request) => request.url.searchParams.get("page") === "1", body: page },
      { url: `${API}/issues`, when: (request) => request.url.searchParams.get("page") === "2", body: [existing("fail")] },
      { method: "PATCH", url: `${API}/issues/12`, body: existing("fail") },
    ]);
    expect((await githubIssueNotifier.notify(sampleReport(), context(fake.fetch))).action).toBe("updated");
  });

  it("closes the issue once the follow-up is done", async () => {
    const fake = fixtureFetch([
      { url: `${API}/issues`, body: [existing("pass")] },
      { method: "POST", url: `${API}/issues/12/comments`, body: { id: 2 } },
      { method: "PATCH", url: `${API}/issues/12`, body: existing("pass", "closed") },
    ]);
    const closer = githubIssueNotifier.close;
    if (!closer) throw new Error("close missing");
    const result = await closer({ id: "2026-12-04-photos-still-load", title: "t", note: "Held at 45%" }, context(fake.fetch));
    expect(result.action).toBe("closed");
    expect(fake.requests[1]?.body).toEqual({ body: "Closed in the repo with `aftercheck done`: Held at 45%" });
    expect(fake.requests[2]?.body).toEqual({ state: "closed", state_reason: "completed" });

    const none = fixtureFetch([{ url: `${API}/issues`, body: [] }]);
    expect((await closer({ id: "x", title: "t" }, context(none.fetch))).action).toBe("skipped");
  });

  it("uses GITHUB_API_URL (GitHub Enterprise) and checks its settings", async () => {
    const fake = fixtureFetch([
      { url: "https://ghe.example.com/api/v3/repos/example/app/issues", body: [] },
      { method: "POST", url: "https://ghe.example.com/api/v3/repos/example/app/issues", fixture: "github/issue-created.json" },
    ]);
    await githubIssueNotifier.notify(sampleReport(), context(fake.fetch, { GITHUB_API_URL: "https://ghe.example.com/api/v3/" }));
    expect(fake.requests).toHaveLength(2);
    await expect(githubIssueNotifier.notify(sampleReport(), { ...context(fake.fetch), env: {} })).rejects.toThrow("Set GITHUB_TOKEN");
    await expect(githubIssueNotifier.notify(sampleReport(), context(fake.fetch, { GITHUB_REPOSITORY: "nope" }))).rejects.toThrow(
      "GITHUB_REPOSITORY",
    );
  });

  it("puts the status in the title", () => {
    expect(issueTitle(sampleReport({ status: "pass" }))).toBe("aftercheck: Photos still load after the resizer change (pass)");
    expect(statusMarker("pass")).toBe("<!-- aftercheck:status=pass -->");
  });
});
