import { moveStore } from "../../core/projects.js";
import { FOLLOWUP_DIR, projectStores } from "../../core/store.js";
import { parseCommandArgs } from "../args.js";
import { createContext, relativePath, UsageError } from "../context.js";
import type { CliIo } from "../context.js";

const USAGE = `aftercheck move --private | --repo

  Moves all of this project's follow-ups.

  --private   out of the repo's ${FOLLOWUP_DIR}/, into ~/${FOLLOWUP_DIR} (only on this machine)
  --repo      from ~/${FOLLOWUP_DIR} into the repo's ${FOLLOWUP_DIR}/, to commit them`;

export async function moveCommand(args: string[], io: CliIo): Promise<number> {
  const { values, positionals } = parseCommandArgs(args, { private: { type: "boolean" }, repo: { type: "boolean" } });
  if (values.help) {
    io.stdout(`${USAGE}\n`);
    return 0;
  }
  if (positionals.length > 0 || Boolean(values.private) === Boolean(values.repo)) throw new UsageError(USAGE);
  const context = await createContext(io, values);
  const stores = await projectStores(io.cwd, io.env);
  if (!stores) throw new UsageError(`Set up private follow-ups first: ${context.cli} init --private`);
  const [from, to] = values.private ? [stores.repo, stores.private] : [stores.private, stores.repo];
  if (!from.exists) throw new UsageError(`There are no follow-ups in ${relativePath(context, from.dir)} to move.`);
  const moved = await moveStore(from, to);
  if (context.json) {
    context.printJson({ from: from.dir, to: to.dir, moved });
    return 0;
  }
  context.out(`Moved ${moved.length} follow-up${moved.length === 1 ? "" : "s"} to ${relativePath(context, to.dir)}.`);
  if (values.repo) context.out(context.style("Commit the folder so everyone sees them.", "dim"));
  return 0;
}
