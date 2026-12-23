import { redact } from "./redact.js";

export class HttpError extends Error {
  override readonly name = "HttpError";

  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export interface JsonRequest {
  method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  headers?: Readonly<Record<string, string>>;
  body?: unknown;
}

export interface JsonResponse {
  status: number;
  headers: Headers;
  body: unknown;
}

export interface HttpOptions {
  /** Shown in errors, e.g. "Sentry". */
  service: string;
  fetch: typeof fetch;
  /** Values to scrub from any error text (API keys). */
  secrets: readonly string[];
  timeoutMs?: number;
}

const SNIPPET_LENGTH = 300;

function hintFor(status: number): string {
  if (status === 401) return " Check that the token is set and still valid.";
  if (status === 403) return " The token may be missing a scope or access to this project.";
  if (status === 404) return " Check the organisation, project or repository name.";
  if (status === 429) return " Rate limited; try again later.";
  return "";
}

/**
 * Sends a JSON request and returns the parsed body. Errors never include
 * request headers, and their text is redacted, so tokens can't leak.
 */
export async function requestJson(url: string, request: JsonRequest, options: HttpOptions): Promise<JsonResponse> {
  const method = request.method ?? "GET";
  const headers: Record<string, string> = { accept: "application/json", ...request.headers };
  if (request.body !== undefined) headers["content-type"] = "application/json";
  const where = `${method} ${new URL(url).pathname}`;
  let response: Response;
  try {
    response = await options.fetch(url, {
      method,
      headers,
      body: request.body === undefined ? undefined : JSON.stringify(request.body),
      signal: AbortSignal.timeout(options.timeoutMs ?? 30_000),
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new HttpError(redact(`${options.service} could not be reached (${where}): ${reason}`, options.secrets), 0);
  }
  const text = await response.text();
  if (!response.ok) {
    const snippet = text.length > SNIPPET_LENGTH ? `${text.slice(0, SNIPPET_LENGTH)}…` : text;
    const message = `${options.service} answered ${response.status} for ${where}.${hintFor(response.status)}${snippet ? ` Response: ${snippet}` : ""}`;
    throw new HttpError(redact(message, options.secrets), response.status);
  }
  let body: unknown = null;
  if (text.length > 0) {
    try {
      body = JSON.parse(text);
    } catch {
      throw new HttpError(redact(`${options.service} sent a response that isn't JSON (${where})`, options.secrets), response.status);
    }
  }
  return { status: response.status, headers: response.headers, body };
}

export interface TextResponse {
  status: number;
  text: string;
}

const MAX_TEXT_BYTES = 5_000_000;

/** GETs a public address and returns its text, whatever the status. Sends no credentials. */
export async function requestText(url: string, options: HttpOptions): Promise<TextResponse> {
  const where = `GET ${new URL(url).pathname}`;
  try {
    const response = await options.fetch(url, {
      headers: { accept: "*/*", "user-agent": "aftercheck" },
      signal: AbortSignal.timeout(options.timeoutMs ?? 30_000),
    });
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of response.body ?? []) {
      size += chunk.byteLength;
      if (size > MAX_TEXT_BYTES) throw new Error(`the response is over ${MAX_TEXT_BYTES / 1_000_000} MB`);
      chunks.push(chunk);
    }
    return { status: response.status, text: Buffer.concat(chunks).toString("utf8") };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new HttpError(redact(`${options.service} could not be read (${where}): ${reason}`, options.secrets), 0);
  }
}
