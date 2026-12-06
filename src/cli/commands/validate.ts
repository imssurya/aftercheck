import { stringify } from "yaml";
import { NOTIFIERS } from "../../notifiers/index.js";
import { SOURCES } from "../../sources/index.js";
import type { EnvVar } from "../../sources/source.js";
import { parseCommandArgs } from "../args.js";
import { createContext, relativePath } from "../context.js";
import type { CliIo, CommandContext } from "../context.js";
import { reportProblems } from "./list.js";

export async function validateCommand(args: string[], io: CliIo): Promise<number> {
  const { values } = parseCommandArgs(args, {});
  if (values.help) {
    io.stdout("aftercheck validate [--json]\n\n  Checks every follow-up file against the schema. Exits 1 if any is invalid.\n");
    return 0;
  }
  const context = await createContext(io, values);
  const { followups, problems } = await context.load();
  if (context.json) {
    context.printJson({ valid: followups.map((item) => item.id), problems });
    return problems.length > 0 ? 1 : 0;
  }
  reportProblems(context, problems);
  const where = relativePath(context, context.store.dir);
  if (problems.length === 0) context.out(`${followups.length} follow-up file(s) in ${where} are valid.`);
  return problems.length > 0 ? 1 : 0;
}

function envLines(context: CommandContext, env: readonly EnvVar[]): void {
  for (const variable of env) {
    const tags = [variable.required ? "required" : "optional", variable.secret ? "secret" : undefined].filter(Boolean).join(", ");
    context.out(`    ${variable.name} (${tags}): ${variable.description}`);
  }
}

export async function sourcesCommand(args: string[], io: CliIo): Promise<number> {
  const { values } = parseCommandArgs(args, {});
  if (values.help) {
    io.stdout("aftercheck sources [--json]\n\n  Lists the check sources and notifiers, their variables and an example.\n");
    return 0;
  }
  const context = await createContext(io, values);
  if (context.json) {
    context.printJson({
      sources: SOURCES.map(({ name, kind, description, env, defaultPass, values: sourceValues, example }) => ({
        name,
        kind,
        description,
        env,
        defaultPass,
        values: sourceValues,
        example,
      })),
      notifiers: NOTIFIERS.map(({ name, description, env }) => ({ name, description, env })),
    });
    return 0;
  }
  context.out(context.style("Sources (checks: source: <name>)", "bold"));
  for (const source of SOURCES) {
    context.out("");
    context.out(`  ${context.style(source.name, "cyan")} (${source.kind}): ${source.description}`);
    if (source.env.length > 0) {
      context.out("  Variables:");
      envLines(context, source.env);
    }
    const valueNames = Object.entries(source.values);
    if (valueNames.length > 0) {
      context.out("  Values for pass:");
      for (const [name, description] of valueNames) context.out(`    ${name}: ${description}`);
    }
    if (source.defaultPass) context.out(`  Default pass: ${source.defaultPass}`);
    context.out("  Example:");
    context.out(
      stringify({ checks: [source.example] }, { lineWidth: 0 })
        .trimEnd()
        .split("\n")
        .map((line) => `    ${line}`)
        .join("\n"),
    );
  }
  context.out("");
  context.out(context.style("Notifiers (notify: [<name>])", "bold"));
  for (const notifier of NOTIFIERS) {
    context.out("");
    context.out(`  ${context.style(notifier.name, "cyan")}: ${notifier.description}`);
    envLines(context, notifier.env);
  }
  return 0;
}
