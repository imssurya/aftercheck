/**
 * Keeps API keys out of output. Every error that may carry an upstream
 * message passes through `redact` before it is printed, posted or logged.
 */

const REPLACEMENT = "[redacted]";

/** Token shapes worth hiding even when we don't know the exact value. */
const TOKEN_PATTERNS: readonly RegExp[] = [
  /\bphx_[A-Za-z0-9_-]{8,}/g, // PostHog personal API key
  /\bphc_[A-Za-z0-9_-]{8,}/g, // PostHog project key
  /\bsntry[su]_[A-Za-z0-9_=+/-]{8,}/g, // Sentry auth tokens
  /\bgh[pousr]_[A-Za-z0-9]{16,}/g, // GitHub tokens
  /\bgithub_pat_[A-Za-z0-9_]{16,}/g,
  /\b(Bearer|Token)\s+[A-Za-z0-9._~+/=-]{8,}/gi,
];

export function redact(text: string, secrets: readonly string[] = []): string {
  let result = text;
  for (const secret of secrets) {
    if (secret.length >= 4) result = result.split(secret).join(REPLACEMENT);
  }
  for (const pattern of TOKEN_PATTERNS) {
    result = result.replace(pattern, (match) =>
      /^(bearer|token)\s/i.test(match) ? `${match.split(/\s+/)[0] ?? ""} ${REPLACEMENT}` : REPLACEMENT,
    );
  }
  return result;
}

export function errorMessage(error: unknown, secrets: readonly string[] = []): string {
  const message = error instanceof Error ? error.message : String(error);
  return redact(message, secrets);
}
