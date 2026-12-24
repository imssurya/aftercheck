import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { createTools } from "../../src/mcp/tools.js";
import { runCli } from "../helpers/cli.js";
import type { CliOptions, CliRun } from "../helpers/cli.js";
import { tempFolder } from "../helpers/temp.js";

const NOW = new Date("2026-12-24T09:00:00Z");

let base = "";
let env: Record<string, string> = {};

async function cli(cwd: string, args: string[], options: Partial<CliOptions> = {}): Promise<CliRun> {
  return runCli(args, { cwd: path.join(base, cwd), env, now: NOW, ...options });
}

async function add(cwd: string, title: string, due: string, ...rest: string[]): Promise<void> {
  const run = await cli(cwd, ["add", title, "--due", due, "--expect", "fine", ...rest]);
  if (run.code !== 0) throw new Error(run.stderr);
}

beforeEach(async () => {
  base = await tempFolder({ "home/x": "", "web/x": "", "shop/.git/HEAD": "", "shop/.aftercheck/README.md": "" });
  env = { HOME: path.join(base, "home"), CLAUDE_CONFIG_DIR: path.join(base, "claude") };
});

/** The lines that aren't ids, notes or hints. */
function headings(text: string): string[] {
  return text.split("\n").filter((line) => line !== "" && !line.startsWith("  "));
}

describe("aftercheck next", () => {
  it("groups by project, or shows only one", async () => {
    await cli("web", ["init", "--private"]);
    await add("shop", "Bill", "2027-01-05");
    await add("web", "Prices", "2026-12-22");
    await add("web", "Reading", "2026-12-28");
    const input = JSON.stringify({ session_id: "s1", cwd: path.join(base, "shop"), last_assistant_message: "**Waiting on you:**\n- One.\n- Two.\n- Three.\n- Four.\n- Five.\n- Six." });
    await cli("shop", ["hook", "stop"], { stdin: input });
    const grouped = await cli("web", ["next", "--by-project"]);
    expect(headings(grouped.stdout)).toEqual([
      "web  1 check due",
      "Due",
      "- Prices  (2 days overdue)",
      "Later",
      "- Reading  (2026-12-28)",
      "shop  6 your turn",
      "Your turn",
      ...["One.", "Two.", "Three.", "Four.", "Five."].map((text) => `- ${text}  (Claude, today)`),
      "Later",
      "- Bill  (2027-01-05)",
      "Run one from any folder: npx aftercheck run <id>",
    ]);
    expect(grouped.stdout).toContain("  1 more: add --all to see them.");
    expect((await cli("web", ["next", "--by-project", "--all"])).stdout).toContain("- Six.");
    const only = await cli("web", ["next", "--project", "SHO"]);
    expect(only.stdout).toContain("- Bill  (shop, 2027-01-05)");
    expect(only.stdout).not.toContain("web");
    expect(await cli("web", ["next", "--project", "nope"])).toMatchObject({ code: 2, stderr: expect.stringContaining("There is something for: web, shop") });
    expect(JSON.parse((await cli("web", ["next", "--by-project", "--json"])).stdout).projects.map((group: { project: string }) => group.project)).toEqual(["web", "shop"]);
  });

  it("lists every project by when it's due, with what was closed", async () => {
    await cli("web", ["init", "--private"]);
    await add("web", "Prices", "2026-12-22");
    await add("shop", "Orders", "today");
    await add("web", "Reading", "2026-12-28", "--repeat", "7d", "--times", "3");
    await add("shop", "Bill", "2027-01-05");
    await add("web", "Ads", "today");
    await cli("web", ["done", "ads", "--result", "pass", "--note", "+3.7%"]);
    const lines = (await cli("shop", ["next"])).stdout.split("\n").filter((line) => !line.startsWith("  "));
    expect(lines).toEqual([
      "Overdue",
      "- Prices  (web, 2 days overdue)",
      "",
      "Today",
      "- Orders  (shop, due today)",
      "",
      "This week",
      "- Reading  (web, 2026-12-28, 1 of 3)",
      "",
      "Later",
      "- Bill  (shop, 2027-01-05)",
      "",
      "Recently closed",
      "- pass  Ads: +3.7%  (web, 2026-12-24)",
      "",
      "Run one from any folder: npx aftercheck run <id>",
      "",
    ]);
  });

  it("shortens a long closing note", async () => {
    await add("shop", "Orders", "today");
    await cli("shop", ["done", "orders", "--note", "Every order synced. ".repeat(20)]);
    const line = (await cli("shop", ["next"])).stdout.split("\n").find((text) => text.includes("Orders:"));
    expect(line).toBe(`- done  Orders: ${"Every order synced. ".repeat(4)}Every…  (shop, 2026-12-24)`);
  });

  it("knows only this repo without private follow-ups", async () => {
    expect((await cli("shop", ["next"])).stdout).toBe("No follow-ups are open.\n");
    await add("shop", "Orders", "today");
    expect(JSON.parse((await cli("shop", ["next", "--json"])).stdout)).toMatchObject({ dueToday: [{ project: "shop", title: "Orders" }] });
    expect((await cli("web", ["next"])).stdout).toBe("No follow-ups are open.\n");
  });

  it("is in the MCP server as list_due with all_projects", async () => {
    await cli("web", ["init", "--private"]);
    await add("web", "Prices", "2026-12-22");
    const tools = createTools({ cwd: path.join(base, "shop"), env, fetch: globalThis.fetch, now: () => NOW });
    const result = await tools.find((tool) => tool.name === "list_due")?.call({ all_projects: true });
    expect(result?.text).toBe("Today is 2026-12-24.\nOverdue:\n- [web] 2026-12-24-prices: Prices (2026-12-22)");
  });
});

describe("done and drop", () => {
  it("say which round was saved, and how to stop", async () => {
    await add("shop", "Bill", "today", "--repeat", "1mo");
    const round = await cli("shop", ["done", "bill", "--result", "pass", "--note", "$12"]);
    expect(round.stdout).toContain("Saved round 1 of 2026-12-24-bill: pass, $12\nNext: 2027-01-24. To stop repeating it: npx aftercheck drop 2026-12-24-bill");
    expect((await cli("shop", ["list"])).stdout).toContain("Bill (every month)");
    expect((await cli("shop", ["drop", "bill", "--note", "Moved host"])).stdout).toContain("Dropped 2026-12-24-bill: Moved host");
    expect((await cli("shop", ["done", "bill", "--result", "great"])).stderr).toContain("--result takes pass, fail or dropped");
  });

  it("follows needs a follow-up that exists", async () => {
    await add("shop", "Week one", "today");
    await add("shop", "Week two", "7d", "--follows", "week-one");
    expect(await readFile(path.join(base, "shop/.aftercheck/2026-12-24-week-two.yml"), "utf8")).toContain("follows: 2026-12-24-week-one");
    expect((await cli("shop", ["add", "X", "--due", "7d", "--expect", "e", "--follows", "nope"])).stderr).toContain('No follow-up "nope"');
  });
});

/** Answers the questions in order, and keeps what was asked. */
function person(answers: string[]): { ask: (question: string) => Promise<string>; asked: string[] } {
  const asked: string[] = [];
  return { asked, ask: (question) => Promise.resolve((asked.push(question), answers.shift() ?? "q")) };
}

describe("scan --pick", () => {
  const says = ["Merged. I'll re-check the prices on 4 January.", "Pushed. I'll keep an eye on the error rate."];

  beforeEach(async () => {
    const folder = path.join(base, "claude/projects/web");
    await mkdir(folder, { recursive: true });
    for (const [index, text] of says.entries()) {
      const time = `2026-12-2${2 - index}T09:00:00Z`;
      const entries = [
        { type: "user", timestamp: time, cwd: "/work/gone", message: { content: "Go" } },
        { type: "assistant", message: { content: [{ type: "text", text }] } },
      ];
      await writeFile(path.join(folder, `s${index}.jsonl`), entries.map((entry) => JSON.stringify(entry)).join("\n"));
    }
  });

  it("records the ones that matter with the date filled in, and doesn't ask again", async () => {
    await cli("web", ["init", "--private"]);
    const { ask, asked } = person(["y", "Prices are current", "", "Same as the official page", "n"]);
    const run = await cli("web", ["scan", "--pick", "--all-projects"], { ask });
    expect(run.stdout).toContain("Recorded 1.");
    expect(asked[2]).toContain("When [2027-01-04]");
    expect(JSON.parse((await cli("web", ["next", "--json"])).stdout).later).toMatchObject([
      { title: "Prices are current", due: "2027-01-04", expect: "Same as the official page" },
    ]);
    expect((await cli("web", ["scan", "--pick", "--all-projects"], { ask })).stdout).toBe("Nothing left to go through.\n");
    // The older one is folded, so it only comes up with --all. After a no, it's off the list too.
    expect((await cli("web", ["scan", "--pick", "--all-projects", "--all"], { ask: person(["n"]).ask })).stdout).toContain("Recorded 0.");
    expect(JSON.parse((await cli("web", ["scan", "--all-projects", "--json"])).stdout)).toMatchObject({ forgotten: [], waiting: [], earlier: [] });
    expect(await readFile(path.join(base, "home/.aftercheck/picked.json"), "utf8")).not.toContain("prices");
  });

  it("asks again after a date it can't read, and q stops", async () => {
    await cli("web", ["init", "--private"]);
    const run = await cli("web", ["scan", "--pick", "--all-projects"], { ask: person(["y", "", "soon", "3d", "", "q"]).ask });
    expect(run.stdout).toContain('"soon" is not a date');
    expect(run.stdout).toContain("(due 2026-12-27)");
  });

  it("won't write into other repos unless private follow-ups are set up", async () => {
    const run = await cli("web", ["scan", "--pick", "--all-projects"], { ask: person(["y"]).ask });
    expect([run.code, run.stderr]).toEqual([2, expect.stringContaining("init --private")]);
    expect(await readdir(path.join(base, "web"))).toEqual(["x"]);
  });
});
