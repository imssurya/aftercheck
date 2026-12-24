import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { createTools } from "../../src/mcp/tools.js";
import type { McpTool } from "../../src/mcp/protocol.js";
import { fixtureFetch } from "../helpers/fixture-fetch.js";
import { tempRepo } from "../helpers/temp.js";

const NOW = new Date("2026-12-06T09:00:00Z");

async function tools(files: Record<string, string> = {}, env: Record<string, string> = {}): Promise<{ repo: string; byName: (name: string) => McpTool }> {
  const repo = await tempRepo(files);
  const fake = fixtureFetch([{ url: "https://sentry.io/api/0/organizations/acme/issues/", fixture: "sentry/issues-empty.json" }]);
  const list = createTools({ cwd: repo, env, fetch: fake.fetch, now: () => NOW });
  return {
    repo,
    byName: (name) => {
      const tool = list.find((candidate) => candidate.name === name);
      if (!tool) throw new Error(`no tool ${name}`);
      return tool;
    },
  };
}

describe("MCP tools", () => {
  it("offers exactly the six tools, with JSON Schemas", async () => {
    const { repo } = await tools();
    const list = createTools({ cwd: repo, env: {}, fetch: fixtureFetch([]).fetch, now: () => NOW });
    expect(list.map((tool) => tool.name)).toEqual(["add_followup", "list_due", "run_check", "record_result", "close_followup", "past_results"]);
    const add = list[0];
    expect(add?.inputSchema).toMatchObject({ type: "object", required: ["title", "due", "expect"] });
    expect(JSON.stringify(add?.inputSchema)).toContain('"const":"posthog"');
    expect(add?.inputSchema.$schema).toBeUndefined();
  });

  it("add_followup writes the file; list_due, run_check and close_followup use it", async () => {
    const { repo, byName } = await tools({}, { SENTRY_AUTH_TOKEN: "sntrys_mcp_token_0123456789" });
    const added = await byName("add_followup").call({
      title: "Photos still load",
      due: "today",
      expect: "No new image crashes",
      change: { pr: 412, shipped: "2026-12-04" },
      checks: [{ source: "sentry", org: "acme", window: "7d" }],
      checklist: ["Open Home on a small phone"],
    });
    expect(added.isError).toBeUndefined();
    expect(added.text).toContain("id 2026-12-06-photos-still-load, due 2026-12-06");
    const file = await readFile(`${repo}/.aftercheck/2026-12-06-photos-still-load.yml`, "utf8");
    expect(file).not.toContain("math:");

    const due = await byName("list_due").call({});
    expect(due.text).toContain(
      "- 2026-12-06-photos-still-load: Photos still load (due today, 2026-12-06). Expected: No new image crashes. Checks: sentry, manual",
    );

    const run = await byName("run_check").call({ id: "photos" });
    expect(run.text).toContain("Sentry: new or regressed issues: 0 new (0.0/day vs 0.0/day before), 0 regressed");
    expect(run.text).toMatch(/^⏳ Photos still load \(waiting\)/);

    const closed = await byName("close_followup").call({ id: "photos", note: "Fine" });
    expect(closed.text).toContain("Closed 2026-12-06-photos-still-load");
    expect((await byName("list_due").call({})).text).toBe("Nothing is due (today is 2026-12-06).");
  });

  it("record_result saves a reading and answers with the pass rule's verdict", async () => {
    const { byName } = await tools();
    await byName("add_followup").call({
      title: "Resizes stay low",
      due: "today",
      expect: "Under 50 a day",
      checks: [{ source: "agent", measure: "Dashboard: resizes per day", pass: "per_day < 50" }],
    });
    expect((await byName("run_check").call({ id: "resizes" })).text).toContain("then record check 1 with evidence and: per_day");
    const bad = await byName("record_result").call({ id: "resizes", values: { per_day: 900 }, evidence: "Dashboard, 6 Dec" });
    expect(bad.text).toMatch(/^❌ Resizes stay low \(FAIL\)/);
    const good = await byName("record_result").call({ id: "resizes", check: null, values: { per_day: 12 }, evidence: "Dashboard, 6 Dec" });
    expect(good.text).toMatch(/^✅ Resizes stay low \(pass\)/);
    const wrong = await byName("record_result").call({ id: "resizes", values: { perDay: 12 }, evidence: "x" });
    expect(wrong).toMatchObject({ isError: true });
  });

  it("treats null as not set, as agents often send it", async () => {
    const { byName } = await tools();
    const result = await byName("add_followup").call({
      title: "Retries",
      due: "3d",
      expect: "Fewer timeouts",
      owner: null,
      change: { summary: "Raise RETRIES", pr: null, shipped: null },
      checks: [{ source: "sentry", org: "acme", window: null }],
    });
    expect(result.isError).toBeUndefined();
    expect(result.text).toContain("Created");
  });

  it("returns readable tool errors for bad input", async () => {
    const { byName } = await tools();
    const bad = await byName("add_followup").call({ title: "x", due: "1d" });
    expect(bad).toMatchObject({ isError: true });
    expect(bad.text).toContain("expect:");
    const badPr = await byName("add_followup").call({ title: "x", due: "1d", expect: "e", change: { pr: true } });
    expect(badPr.text).toContain("change.pr: Expected number or string");
    const badCheck = await byName("add_followup").call({ title: "x", due: "1d", expect: "e", checks: [{ source: "posthog" }] });
    expect(badCheck.text).toContain("A PostHog check needs either funnel");
    const missing = await byName("run_check").call({ id: "nope" });
    expect(missing).toEqual({ text: 'No follow-up "nope". Run `aftercheck list --all` to see them.', isError: true });
    const unknownField = await byName("list_due").call({ everything: true });
    expect(unknownField.isError).toBe(true);
  });
});
