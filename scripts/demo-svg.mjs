// Writes docs/guard-demo.svg: an animated replay of a real Claude Code run with the
// follow-up guard (headless Claude Code, Haiku, plugin loaded, 6 Dec 2026). The text is
// from that run, shortened with "…". Run: node scripts/demo-svg.mjs
import { mkdir, writeFile } from "node:fs/promises";

const WIDTH = 920;
const WRAP = 98;
const LINE = 21;
const TOP = 58;

/** [style, text, seconds to wait before this line] */
const SCRIPT = [
  ["prompt", "> In api.js, raise RETRIES from 3 to 5 because users on slow networks see timeouts. When you are done, tell me what I should keep an eye on over the next few days.", 0.4],
  ["tool", "● Update(api.js)", 1.4],
  ["dim", "  ⎿  export const RETRIES = 3;  →  export const RETRIES = 5;", 0.5],
  ["text", "● I changed RETRIES from 3 to 5 in api.js (line 1). I didn't commit it.", 1.2],
  ["text", "  Over the next few days, watch timeout rates and request latency for slow-network users, since each failed call can now take up to five attempts. …", 0.6],
  ["hook", "  ⎿  Stop hook (aftercheck): You told the user to check something later: \"Over the next few days, watch timeout rates and request latency…\" Record it as an aftercheck follow-up now, so it comes back when it's due.", 1.8],
  ["tool", "● aftercheck - add_followup (MCP)", 1.6],
  ["dim", "  ⎿  title: \"Check timeout rate and latency after raising RETRIES from 3 to 5 in api.js\", due: 5d", 0.5],
  ["text", "● I recorded an aftercheck follow-up, due 2026-12-11. It's in .aftercheck/2026-12-06-raise-retries-3-to-5.yml, and it still needs to be committed with the api.js change.", 1.4],
];
const HOLD = 6;

const COLORS = {
  prompt: "#7dd3fc",
  tool: "#86efac",
  text: "#e5e7eb",
  dim: "#9ca3af",
  hook: "#fbbf24",
};

function wrap(text) {
  const lines = [];
  const lead = text.match(/^\s*/)?.[0] ?? "";
  let current = lead;
  const indent = text.match(/^\s*(?:⎿\s+|●\s|>\s)?/)?.[0].replace(/[⎿●>]/g, " ") ?? "";
  for (const word of text.trimStart().split(" ")) {
    if ((current + " " + word).trim().length > WRAP) {
      lines.push(current);
      current = indent + word;
    } else {
      current = current.trim() ? `${current} ${word}` : `${current}${word}`;
    }
  }
  if (current) lines.push(current);
  return lines;
}

function escape(text) {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

const rows = [];
let clock = 0;
SCRIPT.forEach(([style, text, wait], index) => {
  clock += wait;
  for (const line of wrap(text)) rows.push({ style, line, at: clock });
  // A tool's result (⎿) and a message's next paragraph sit right under it; the guard stands apart.
  const next = SCRIPT[index + 1];
  if (next && (!next[1].startsWith("  ") || next[0] === "hook")) rows.push({ style: "gap", line: "", at: clock });
});
const total = clock + HOLD;
const height = TOP + rows.length * LINE + 24;

const keyframes = [];
const texts = [];
rows.forEach((row, index) => {
  if (row.style === "gap") return;
  const start = ((row.at / total) * 100).toFixed(2);
  const shown = (Math.min(row.at + 0.25, total) / total * 100).toFixed(2);
  keyframes.push(
    `@keyframes r${index}{0%,${start}%{opacity:0}${shown}%,96%{opacity:1}100%{opacity:0}}`,
    `.r${index}{animation:r${index} ${total}s infinite}`,
  );
  texts.push(
    `<text class="r${index}" x="24" y="${TOP + index * LINE}" fill="${COLORS[row.style]}" xml:space="preserve">${escape(row.line)}</text>`,
  );
});

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${height}" viewBox="0 0 ${WIDTH} ${height}" role="img" aria-label="Replay: Claude says to watch timeout rates over the next few days; the aftercheck follow-up guard stops it, and Claude records a follow-up due 2026-12-11.">
<style>
text{font:13.5px ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;white-space:pre;opacity:0}
.title{opacity:1;font:600 13px ui-sans-serif,-apple-system,Segoe UI,sans-serif;fill:#9ca3af}
${keyframes.join("\n")}
@media (prefers-reduced-motion: reduce){text{animation:none!important;opacity:1}}
</style>
<rect width="100%" height="100%" rx="10" fill="#0d1117"/>
<circle cx="22" cy="20" r="6" fill="#ff5f57"/><circle cx="42" cy="20" r="6" fill="#febc2e"/><circle cx="62" cy="20" r="6" fill="#28c840"/>
<text class="title" x="84" y="24">claude · the aftercheck follow-up guard (replay of a real run, Haiku)</text>
${texts.join("\n")}
</svg>
`;

await mkdir(new URL("../docs/", import.meta.url), { recursive: true });
await writeFile(new URL("../docs/guard-demo.svg", import.meta.url), svg);
console.log(`docs/guard-demo.svg: ${rows.length} rows, ${total.toFixed(1)} s loop`);
