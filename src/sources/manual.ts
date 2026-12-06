import { z } from "zod";
import { defineSource } from "./source.js";

const itemSchema = z.union([
  z.string().min(1),
  z.strictObject({
    text: z.string().min(1),
    done: z.boolean().default(false).describe("Set to true once a person has checked it."),
  }),
]);

export const manualSchema = z
  .strictObject({
    source: z.literal("manual"),
    name: z.string().min(1).optional().describe("A short label for this checklist."),
    items: z
      .array(itemSchema)
      .min(1)
      .describe("Things a person checks by hand. Tick one with `aftercheck done <id> --item <n>`."),
  })
  .describe("A checklist for a person, when there is nothing to query.");

export type ManualCheck = z.output<typeof manualSchema>;

export function itemText(item: ManualCheck["items"][number]): string {
  return typeof item === "string" ? item : item.text;
}

export function isItemDone(item: ManualCheck["items"][number]): boolean {
  return typeof item !== "string" && item.done;
}

export const manualSource = defineSource({
  name: "manual",
  kind: "checklist",
  description: "A checklist a person ticks off. Passes when every item is done; until then it waits for a person.",
  schema: manualSchema,
  env: [],
  values: {
    done: "Items ticked off",
    total: "Items in the checklist",
  },
  example: {
    source: "manual",
    items: ["Open the app on a small Android phone and check the new badge", "Read the new Sentry issues"],
  },
  label: (config) => config.name ?? "Checklist",
  run: async (config) => {
    const total = config.items.length;
    const done = config.items.filter(isItemDone).length;
    return {
      values: { done, total },
      status: done === total ? "pass" : "pending",
      summary: done === total ? `All ${total} items done` : `${done} of ${total} done; needs a person`,
      details: config.items.map((item) => `${isItemDone(item) ? "[x]" : "[ ]"} ${itemText(item)}`),
    };
  },
});
