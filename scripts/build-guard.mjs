// Copies the compiled follow-up guard into the Claude Code plugin (run by `npm run build`).
// The guard has no dependencies, so the plugin runs it with plain `node`, without npx.
import { mkdir, readFile, writeFile } from "node:fs/promises";

const code = await readFile(new URL("../dist/guard/stop-guard.js", import.meta.url), "utf8");
await mkdir(new URL("../claude-plugin/scripts/", import.meta.url), { recursive: true });
await writeFile(
  new URL("../claude-plugin/scripts/stop-guard.mjs", import.meta.url),
  `// Generated from src/guard/stop-guard.ts by \`npm run build\`. Do not edit.\n${code}`,
);
