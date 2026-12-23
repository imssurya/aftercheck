/**
 * The library API, for scripts and other tools. The CLI (`aftercheck`) and
 * the MCP server (`aftercheck mcp`) are built on the same functions.
 */
export {
  addFollowup,
  checklistItems,
  closeFollowup,
  closeNotified,
  dueFollowups,
  notifyReports,
  recordResult,
  snoozeFollowup,
  tickItems,
} from "./core/actions.js";
export type { AddInput, NotifyOutcome, ResultInput } from "./core/actions.js";
export { evaluatePass, ExpressionError, parseExpression } from "./core/expression.js";
export { followupJsonSchema } from "./core/json-schema.js";
export { renderMarkdown, renderText } from "./core/report.js";
export { computeWindows, followupState, overallStatus, runCheck, runFollowup } from "./core/runner.js";
export type { RunOptions } from "./core/runner.js";
export { changeSchema, followupSchema } from "./core/schema.js";
export type { Change, Followup } from "./core/schema.js";
export { findFollowup, loadFollowups, resolveStore } from "./core/store.js";
export type { Store } from "./core/store.js";
export type * from "./core/types.js";
export { getNotifier, NOTIFIERS } from "./notifiers/index.js";
export { defineNotifier } from "./notifiers/notifier.js";
export type { Notifier, NotifierContext, NotifyResult } from "./notifiers/notifier.js";
export { checkSchema, getSource, SOURCES } from "./sources/index.js";
export type { CheckConfig } from "./sources/index.js";
export { defineSource, metricFields } from "./sources/source.js";
export type { CheckWindows, EnvVar, Source, SourceContext, SourceDefinition, SourceResult } from "./sources/source.js";
