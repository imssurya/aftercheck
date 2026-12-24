import { knownProjects, loadProject } from "../../core/agenda.js";
import { findResults, pastResults, projectResults, resultText } from "../../core/results.js";
import { parseCommandArgs } from "../args.js";
import { createContext } from "../context.js";
import type { CliIo } from "../context.js";

const USAGE = `aftercheck results [words] [--all-projects] [--all] [--json]

  How earlier changes turned out: finished follow-ups with their result and note, newest first.
  With words, the ones that match best: aftercheck results welcome text

  --all-projects  every project, not only this one
  --all           all of them, not only the first 10`;

const SHOWN = 10;

export async function resultsCommand(args: string[], io: CliIo): Promise<number> {
  const { values, positionals } = parseCommandArgs(args, { "all-projects": { type: "boolean" }, all: { type: "boolean" } });
  if (values.help) {
    io.stdout(`${USAGE}\n`);
    return 0;
  }
  const context = await createContext(io, values);
  const allProjects = values["all-projects"] ?? false;
  const everything = allProjects
    ? (await Promise.all((await knownProjects(io.env, context.store)).map(async (project) => pastResults(await loadProject(project))))).flat().toSorted((a, b) => b.closed.localeCompare(a.closed))
    : await projectResults(context.store, io.env);
  const about = positionals.join(" ");
  const found = about ? findResults(everything, about) : everything;
  const shown = values.all ? found : found.slice(0, SHOWN);
  if (context.json) {
    context.printJson(shown);
    return 0;
  }
  if (found.length === 0) {
    const none = everything.length === 0 ? "No results yet. Close a follow-up with what happened:" : `Nothing about "${about}". To record one:`;
    context.out(`${none} ${context.cli} done <id> --result pass --note "what you learned"`);
    return 0;
  }
  for (const item of shown) {
    const color = item.result === "pass" ? "green" : item.result === "fail" ? "red" : "dim";
    context.out(`- ${context.style(resultText({ ...item, note: undefined }), color)}${item.note ? ` ${item.note.replace(/\s+/g, " ")}` : ""}`);
    context.out(context.style(`  ${allProjects ? `${item.project}, ` : ""}${item.id}`, "dim"));
  }
  if (shown.length < found.length) context.out(`\n${found.length - shown.length} more: add --all to see them.`);
  return 0;
}
