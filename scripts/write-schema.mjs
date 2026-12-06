// Writes schema/followup.schema.json from the zod schemas (run by `npm run build`).
import { mkdir, writeFile } from "node:fs/promises";
import { followupJsonSchema } from "../dist/core/json-schema.js";

const target = new URL("../schema/followup.schema.json", import.meta.url);
await mkdir(new URL("../schema/", import.meta.url), { recursive: true });
await writeFile(target, `${JSON.stringify(followupJsonSchema(), null, 2)}\n`);
