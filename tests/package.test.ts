import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { describe, expect, it } from "vitest";
import { parseFollowup } from "../src/core/store.js";

function read(file: string): string {
  return readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
}

function json(file: string): Record<string, unknown> {
  return JSON.parse(read(file));
}

describe("package and integration files", () => {
  it("ships the CLI, the schema, the snippet and the workflow", () => {
    const pkg = json("package.json");
    expect(pkg.type).toBe("module");
    expect(pkg.bin).toEqual({ aftercheck: "dist/cli.js" });
    expect(pkg.files).toEqual(expect.arrayContaining(["dist", "schema", "snippets", "examples"]));
    expect(pkg.exports).toMatchObject({ "./schema.json": "./schema/followup.schema.json" });
    expect(Object.keys(pkg.dependencies ?? {})).toEqual(["yaml", "zod"]);
    expect(read("src/cli.ts").startsWith("#!/usr/bin/env node\n")).toBe(true);
  });

  it("keeps package.json, the plugin and the MCP registry entry in step", () => {
    const pkg = json("package.json");
    const server = json("server.json");
    expect(server.name).toBe(pkg.mcpName);
    expect(server.version).toBe(pkg.version);
    expect(server.packages).toMatchObject([{ registryType: "npm", identifier: pkg.name, version: pkg.version, packageArguments: [{ type: "positional", value: "mcp" }] }]);
    expect(String(server.description).length).toBeLessThanOrEqual(100);
    expect(json("claude-plugin/.claude-plugin/plugin.json").version).toBe(pkg.version);
    expect(json("claude-plugin/.claude-plugin/plugin.json").icon).toBe("assets/icon.png");
  });

  it("uses one logo everywhere", () => {
    const logo = read("docs/icon.svg");
    expect(read("board/icon.svg")).toBe(logo);
    // The moving copies have extra parts, but every shape of the logo is in them.
    const shapes = [...logo.matchAll(/(?: d| cx| rx| x)="[^"]+"/g)].map(([shape]) => shape);
    expect(shapes.length).toBeGreaterThan(4);
    for (const file of ["docs/icon-animated.svg", "board/index.html"]) {
      for (const shape of shapes) expect(read(file)).toContain(shape);
    }
    for (const file of ["claude-plugin/assets/icon.png", "menubar/app-icon.png"]) {
      const png = readFileSync(new URL(`../${file}`, import.meta.url));
      // Width, height and colour type 6, which has transparency.
      expect([file, png.readUInt32BE(16), png.readUInt32BE(20), png[25]]).toEqual([file, 1024, 1024, 6]);
    }
  });

  it("has a valid Claude Code plugin and marketplace", () => {
    expect(json("claude-plugin/.claude-plugin/plugin.json")).toMatchObject({ name: "aftercheck" });
    const hooks = JSON.stringify(json("claude-plugin/hooks/hooks.json"));
    // The plugin directory wants hooks that don't run through a shell, and exact package versions.
    expect(hooks).not.toMatch(/\[ -d|\|\||&&/);
    expect(json("claude-plugin/hooks/hooks.json")).toMatchObject({
      hooks: {
        SessionStart: [{ hooks: [{ type: "command", command: "node", args: ["${CLAUDE_PLUGIN_ROOT}/scripts/session-start.mjs"] }] }],
        Stop: [{ hooks: [{ type: "command", command: "node", args: ["${CLAUDE_PLUGIN_ROOT}/scripts/stop-guard.mjs"] }] }],
      },
    });
    const version = String(json("package.json").version);
    expect(json("claude-plugin/.mcp.json")).toEqual({ mcpServers: { aftercheck: { command: "npx", args: ["--yes", `aftercheck@${version}`, "mcp"] } } });
    expect(read("claude-plugin/scripts/session-start.mjs")).toContain(`"aftercheck@${version}", "hook", "session-start"`);
    expect(read("claude-plugin/README.md").split(/\s+/).length).toBeGreaterThanOrEqual(40);
    expect(json(".claude-plugin/marketplace.json")).toMatchObject({ plugins: [{ name: "aftercheck", source: "./claude-plugin" }] });
    expect(read("claude-plugin/skills/aftercheck/SKILL.md")).toMatch(/^---\nname: aftercheck\ndescription: /);
  });

  it("keeps the directory plugin content-only, as unverified accounts need", () => {
    // The Claude plugin directory accepts hooks, MCP servers and scripts only from Verified organizations.
    const files = readdirSync(new URL("../directory-plugin/", import.meta.url), { recursive: true }).map((file) => String(file).replaceAll("\\", "/"));
    const allowed = /\.(md|json|png)$|^\.DS_Store$/; // Finder leaves .DS_Store behind; git ignores it.
    expect(files.filter((file) => !allowed.test(file) && !/^(\.claude-plugin|skills|commands|skills\/aftercheck)$/.test(file))).toEqual([]);
    expect(files).not.toContain(".mcp.json");
    expect(files.some((file) => file.startsWith("hooks"))).toBe(false);
    const manifest = json("directory-plugin/.claude-plugin/plugin.json");
    expect(manifest).toMatchObject({ name: "aftercheck-follow-ups", icon: ".claude-plugin/icon.png" });
    expect(Object.keys(manifest)).not.toContain("network");
    // It has its own version (scripts/build-plugin.mjs leaves it alone), and every command pins that CLI release.
    const commands = files
      .filter((file) => file.endsWith(".md"))
      .flatMap((file) => read(`directory-plugin/${file}`).match(/npx aftercheck(?:@[\w.-]*\w)?/g) ?? []);
    expect(commands.length).toBeGreaterThan(0);
    expect(new Set(commands)).toEqual(new Set([`npx aftercheck@${String(manifest.version)}`]));
  });

  it("ships a self-contained guard script in the plugin (rebuilt by npm run build)", () => {
    const script = fileURLToPath(new URL("../claude-plugin/scripts/stop-guard.mjs", import.meta.url));
    const imports = readFileSync(script, "utf8").match(/^import .+ from "([^"]+)";$/gm) ?? [];
    expect(imports.every((line) => /from "node:/.test(line))).toBe(true);
    // tmpdir() is behind a symlink on macOS (/var → /private/var): the script must still run.
    const repo = mkdtempSync(path.join(tmpdir(), "aftercheck-guard-"));
    try {
      mkdirSync(path.join(repo, ".aftercheck"));
      const run = (message: string): string =>
        spawnSync(process.execPath, [script], {
          cwd: repo,
          input: JSON.stringify({ last_assistant_message: message, cwd: repo }),
          encoding: "utf8",
          env: { PATH: process.env.PATH ?? "" },
        }).stdout;
      expect(JSON.parse(run("Watch the crash rate over the next few days."))).toMatchObject({ decision: "block" });
      const copy = path.join(repo, "guard.mjs");
      writeFileSync(copy, readFileSync(script));
      const viaCopy = spawnSync(process.execPath, [copy], {
        cwd: repo,
        input: JSON.stringify({ last_assistant_message: "Check it in 5 days.", cwd: repo }),
        encoding: "utf8",
        env: { PATH: process.env.PATH ?? "" }, // Not the follow-ups of whoever runs the tests.
      }).stdout;
      expect(viaCopy).toContain('"decision":"block"');
      expect(run("All done.")).toBe("");
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it("has a daily workflow that can write issues", () => {
    const workflow = parse(read("examples/github-workflow.yml"));
    expect(workflow.on.schedule[0].cron).toMatch(/^\d+ \d+ \* \* \*$/);
    expect(workflow.permissions).toEqual({ contents: "read", issues: "write", actions: "read" });
    const steps = workflow.jobs.aftercheck.steps;
    expect(steps.at(-1).run).toBe("npx --yes aftercheck@0 report --notify");
    expect(steps.at(-1).env.GITHUB_TOKEN).toBe("${{ secrets.GITHUB_TOKEN }}");
  });

  it("has a composite action that passes arguments through env, not the script", () => {
    const action = parse(read("action.yml"));
    expect(action.runs.using).toBe("composite");
    const step = action.runs.steps[0];
    expect(step.run).not.toContain("${{");
    expect(step.env.AFTERCHECK_ARGS).toBe("${{ inputs.args }}");
  });

  it("has the agent snippet between markers", () => {
    const snippet = read("snippets/agents.md");
    expect(snippet.startsWith("<!-- aftercheck:start -->\n")).toBe(true);
    expect(snippet.trimEnd().endsWith("<!-- aftercheck:end -->")).toBe(true);
    expect(snippet).toContain("add_followup");
  });

  it("ships example follow-ups that are valid", () => {
    const names = readdirSync(new URL("../examples/followups/", import.meta.url)).filter((name) => name.endsWith(".yml"));
    expect(names.length).toBeGreaterThanOrEqual(3);
    for (const name of names) {
      expect({ name, problems: parseFollowup(read(`examples/followups/${name}`), name).problems }).toEqual({ name, problems: [] });
    }
  });
});
