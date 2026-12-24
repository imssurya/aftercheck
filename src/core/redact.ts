/**
 * Keeps API keys out of output. Every error that may carry an upstream
 * message passes through `redact` before it is printed, posted or logged.
 */
import { redact } from "../guard/stop-guard.js";

// It lives with the hook, which has to work as one file.
export { redact };

export function errorMessage(error: unknown, secrets: readonly string[] = []): string {
  const message = error instanceof Error ? error.message : String(error);
  return redact(message, secrets);
}
