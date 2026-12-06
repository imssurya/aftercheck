/**
 * A minimal MCP server (JSON-RPC 2.0 over stdio, newline-delimited): just
 * initialize, ping, tools/list and tools/call. Small enough to read in one
 * sitting, and it keeps `npx aftercheck` free of heavy dependencies.
 */
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";

export const SUPPORTED_PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"] as const;

/**
 * Tools answer in plain text only: Claude Code shows structuredContent to the
 * model instead of the text when both are sent, and the text carries the
 * guidance ("commit the file").
 */
export interface ToolResult {
  text: string;
  isError?: boolean;
}

export interface ToolAnnotations {
  title?: string;
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

export interface McpTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: ToolAnnotations;
  call(args: Record<string, unknown>): Promise<ToolResult>;
}

export interface ServerInfo {
  name: string;
  version: string;
  instructions?: string;
}

type JsonRpcId = string | number | null;

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: JsonRpcId;
  result?: unknown;
  error?: { code: number; message: string };
}

const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function failure(id: JsonRpcId, code: number, message: string): JsonRpcResponse {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

function success(id: JsonRpcId, result: unknown): JsonRpcResponse {
  return { jsonrpc: "2.0", id, result };
}

function negotiateVersion(requested: unknown): string {
  const known: readonly string[] = SUPPORTED_PROTOCOL_VERSIONS;
  return typeof requested === "string" && known.includes(requested) ? requested : SUPPORTED_PROTOCOL_VERSIONS[0];
}

async function callTool(tools: readonly McpTool[], id: JsonRpcId, params: Record<string, unknown>): Promise<JsonRpcResponse> {
  const tool = tools.find((candidate) => candidate.name === params.name);
  if (!tool) return failure(id, INVALID_PARAMS, `Unknown tool: ${String(params.name)}`);
  const args = isRecord(params.arguments) ? params.arguments : {};
  let result: ToolResult;
  try {
    result = await tool.call(args);
  } catch (error) {
    result = { text: error instanceof Error ? error.message : String(error), isError: true };
  }
  return success(id, { content: [{ type: "text", text: result.text }], isError: result.isError ?? false });
}

export interface McpServer {
  handle(message: unknown): Promise<JsonRpcResponse | undefined>;
}

export function createMcpServer(info: ServerInfo, tools: readonly McpTool[]): McpServer {
  return {
    async handle(message) {
      if (!isRecord(message) || message.jsonrpc !== "2.0") {
        return failure(null, INVALID_REQUEST, "Expected a JSON-RPC 2.0 message");
      }
      const id: JsonRpcId = typeof message.id === "string" || typeof message.id === "number" ? message.id : null;
      const hasId = "id" in message;
      if (typeof message.method !== "string") {
        // A response to something we never send, or junk: nothing to answer.
        return hasId && !("result" in message || "error" in message) ? failure(id, INVALID_REQUEST, "Missing method") : undefined;
      }
      const params = isRecord(message.params) ? message.params : {};
      if (!hasId) return undefined; // notifications (initialized, cancelled, …) need no answer
      switch (message.method) {
        case "initialize":
          return success(id, {
            protocolVersion: negotiateVersion(params.protocolVersion),
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: info.name, version: info.version },
            ...(info.instructions ? { instructions: info.instructions } : {}),
          });
        case "ping":
          return success(id, {});
        case "tools/list":
          return success(id, {
            tools: tools.map(({ name, description, inputSchema, annotations }) => ({
              name,
              description,
              inputSchema,
              ...(annotations ? { annotations } : {}),
            })),
          });
        case "tools/call":
          return callTool(tools, id, params);
        default:
          return failure(id, METHOD_NOT_FOUND, `Method not found: ${message.method}`);
      }
    },
  };
}

/** Serves until `input` ends. Each line is one message; answers may arrive out of order. */
export async function serveStdio(server: McpServer, input: Readable, output: Writable): Promise<void> {
  const lines = createInterface({ input, crlfDelay: Infinity });
  const pending = new Set<Promise<void>>();
  const send = (response: JsonRpcResponse | undefined): void => {
    if (response) output.write(`${JSON.stringify(response)}\n`);
  };
  for await (const line of lines) {
    if (!line.trim()) continue;
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      send(failure(null, PARSE_ERROR, "Invalid JSON"));
      continue;
    }
    const messages = Array.isArray(message) ? message : [message];
    for (const item of messages) {
      const task = server.handle(item).then(send, (error: unknown) => {
        const id = isRecord(item) && (typeof item.id === "string" || typeof item.id === "number") ? item.id : null;
        send(failure(id, -32603, error instanceof Error ? error.message : String(error)));
      });
      pending.add(task);
      void task.finally(() => pending.delete(task));
    }
  }
  await Promise.all(pending);
}
