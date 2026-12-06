import { z } from "zod";
import { NOTIFIERS } from "../notifiers/index.js";
import { checkSchema } from "../sources/index.js";
import { followupSchema } from "./schema.js";
import { SCHEMA_URL } from "./store.js";

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The JSON Schema for follow-up files (draft-07, which YAML editors read).
 * Written to `schema/followup.schema.json` by `npm run build`.
 */
export function followupJsonSchema(): JsonObject {
  const schema: JsonObject = z.toJSONSchema(followupSchema, { target: "draft-07", io: "input", unrepresentable: "any" });
  const properties = schema.properties;
  if (isObject(properties) && isObject(properties.notify) && isObject(properties.notify.items)) {
    properties.notify.items.enum = NOTIFIERS.map((notifier) => notifier.name);
  }
  return {
    $schema: "http://json-schema.org/draft-07/schema#",
    $id: SCHEMA_URL,
    title: "aftercheck follow-up",
    ...schema,
  };
}

/** The JSON Schema of one check, for MCP tool inputs. */
export function checkJsonSchema(): JsonObject {
  const schema: JsonObject = z.toJSONSchema(checkSchema, { target: "draft-2020-12", io: "input", unrepresentable: "any" });
  delete schema.$schema;
  return schema;
}
