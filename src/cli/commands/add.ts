import { readFile } from "node:fs/promises";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import { addFollowup } from "../../core/actions.js";
import type { AddInput } from "../../core/actions.js";
import { fullId, rememberRepo } from "../../core/projects.js";
import { parseCommandArgs } from "../args.js";
import { createContext, relativePath, UsageError } from "../context.js";
import type { CliIo } from "../context.js";

export const ADD_USAGE = `aftercheck add <title> --due <when> --expect <text> [options]

  --due <when>         YYYY-MM-DD, today, tomorrow, or from today: 5d, 2w, 1mo
  --repeat <interval>  Do it again: 7d, 2w, 1mo       --times <n>   how many rounds in all
  --follows <id>       The follow-up before this one, e.g. week 1 of the same change
  --expect <text>      What should be true if the change worked
  --if-pass <text>     What to do if it passes, decided now   --if-fail <text>
  --owner <@handle>    Who to tell
  --summary <text>     The change, in a few words      --pr <number|url>
  --commit <sha>       --release <version>              --shipped <date|datetime>
  --item <text>        A checklist item (repeat for more)
  --check <yaml>       A check as YAML/JSON, e.g. '{source: sentry, window: 7d}' (repeatable)
  --notify <name>      e.g. github-issue (repeatable)
  --slug <text>        File name part (default: from the title)
  --from <file|->      Read the whole follow-up as YAML/JSON (flags override it)`;

function parseStructured(text: string, label: string): unknown {
  try {
    return parseYaml(text);
  } catch (error) {
    throw new UsageError(`${label} is not valid YAML/JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function asRecord(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new UsageError(`${label} must be a mapping`);
  return Object.fromEntries(Object.entries(value));
}

function stringOf(value: unknown): string | undefined {
  return typeof value === "string" ? value : typeof value === "number" ? String(value) : undefined;
}

function stringList(value: unknown): string[] | undefined {
  return Array.isArray(value) ? value.map(String) : undefined;
}

export async function addCommand(args: string[], io: CliIo): Promise<number> {
  const { values, positionals } = parseCommandArgs(args, {
    due: { type: "string" },
    repeat: { type: "string" },
    times: { type: "string" },
    follows: { type: "string" },
    expect: { type: "string" },
    "if-pass": { type: "string" },
    "if-fail": { type: "string" },
    owner: { type: "string" },
    summary: { type: "string" },
    pr: { type: "string" },
    commit: { type: "string" },
    release: { type: "string" },
    shipped: { type: "string" },
    item: { type: "string", multiple: true },
    check: { type: "string", multiple: true },
    notify: { type: "string", multiple: true },
    slug: { type: "string" },
    from: { type: "string" },
  });
  if (values.help) {
    io.stdout(`${ADD_USAGE}\n`);
    return 0;
  }
  const context = await createContext(io, values);

  let base: Record<string, unknown> = {};
  if (values.from) {
    const text = values.from === "-" ? await io.readStdin() : await readFile(path.resolve(io.cwd, values.from), "utf8");
    base = asRecord(parseStructured(text, "--from"), "--from");
  }
  const change = { ...(base.change === undefined ? {} : asRecord(base.change, "change")) };
  if (values.summary) change.summary = values.summary;
  if (values.pr) change.pr = /^\d+$/.test(values.pr) ? Number(values.pr) : values.pr;
  if (values.commit) change.commit = values.commit;
  if (values.release) change.release = values.release;
  if (values.shipped) change.shipped = values.shipped;

  const title = positionals.join(" ").trim() || stringOf(base.title);
  const due = values.due ?? stringOf(base.due);
  const expect = values.expect ?? stringOf(base.expect);
  if (!title) throw new UsageError(`Give the follow-up a title.\n\n${ADD_USAGE}`);
  if (!due) throw new UsageError("Say when it's due: --due 2026-12-11 or --due 5d");
  if (!expect) throw new UsageError('Say what should be true: --expect "sign-ups stay at 18% or better"');

  const times = values.times ?? stringOf(base.times);
  if (times !== undefined && !/^\d+$/.test(times)) throw new UsageError("--times takes a whole number, e.g. --times 3");
  const follows = values.follows ?? stringOf(base.follows);
  const baseChecks = Array.isArray(base.checks) ? base.checks : [];
  const input: AddInput = {
    title,
    due,
    repeat: values.repeat ?? stringOf(base.repeat),
    times: times === undefined ? undefined : Number(times),
    follows: follows === undefined ? undefined : await fullId(context.store, follows, io.env),
    expect,
    if_pass: values["if-pass"] ?? stringOf(base.if_pass),
    if_fail: values["if-fail"] ?? stringOf(base.if_fail),
    owner: values.owner ?? stringOf(base.owner),
    change: Object.keys(change).length > 0 ? change : undefined,
    checks: [...baseChecks, ...(values.check ?? []).map((text) => parseStructured(text, "--check"))],
    checklist: [...(stringList(base.checklist) ?? []), ...(values.item ?? [])],
    notify: values.notify ?? stringList(base.notify),
    slug: values.slug ?? stringOf(base.slug),
  };
  const store = await context.storeForNew();
  const created = await addFollowup(store, input, context.today);
  await rememberRepo({ ...store, exists: true }, io.env).catch(() => undefined);
  if (context.json) {
    context.printJson({ id: created.id, path: created.path, followup: created.data });
    return 0;
  }
  context.out(`${context.style("Created", "green")} ${relativePath(context, created.path)} (due ${created.data.due})`);
  const saved = store.isPrivate ? "Kept privately, only on this machine." : "Commit it with the change.";
  context.out(context.style(`${saved} Run it early: ${context.cli} run ${created.id}`, "dim"));
  return 0;
}
