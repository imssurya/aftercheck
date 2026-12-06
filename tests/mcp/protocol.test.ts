import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { createMcpServer, serveStdio } from "../../src/mcp/protocol.js";
import type { McpTool } from "../../src/mcp/protocol.js";

const echo: McpTool = {
  name: "echo",
  description: "Echoes",
  inputSchema: { type: "object", properties: { text: { type: "string" } } },
  annotations: { readOnlyHint: true },
  call: (args) => Promise.resolve({ text: String(args.text) }),
};
const broken: McpTool = {
  name: "broken",
  description: "Throws",
  inputSchema: { type: "object" },
  call: () => Promise.reject(new Error("kaput")),
};

const server = createMcpServer({ name: "aftercheck", version: "9.9.9", instructions: "Be useful." }, [echo, broken]);

describe("MCP protocol", () => {
  it("initializes with the client's version when supported, else its latest", async () => {
    const supported = await server.handle({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } });
    expect(supported).toEqual({
      jsonrpc: "2.0",
      id: 1,
      result: {
        protocolVersion: "2025-06-18",
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "aftercheck", version: "9.9.9" },
        instructions: "Be useful.",
      },
    });
    const future = await server.handle({ jsonrpc: "2.0", id: 2, method: "initialize", params: { protocolVersion: "2099-01-01" } });
    expect(future?.result).toMatchObject({ protocolVersion: "2025-11-25" });
  });

  it("lists tools and calls them", async () => {
    const list = await server.handle({ jsonrpc: "2.0", id: 3, method: "tools/list" });
    expect(list?.result).toEqual({
      tools: [
        { name: "echo", description: "Echoes", inputSchema: echo.inputSchema, annotations: { readOnlyHint: true } },
        { name: "broken", description: "Throws", inputSchema: { type: "object" } },
      ],
    });
    const call = await server.handle({ jsonrpc: "2.0", id: "a", method: "tools/call", params: { name: "echo", arguments: { text: "hi" } } });
    expect(call?.result).toEqual({ content: [{ type: "text", text: "hi" }], isError: false });
  });

  it("reports tool failures as tool errors, and unknown tools/methods as protocol errors", async () => {
    const failed = await server.handle({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "broken" } });
    expect(failed?.result).toEqual({ content: [{ type: "text", text: "kaput" }], isError: true });
    const unknownTool = await server.handle({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "nope" } });
    expect(unknownTool?.error).toEqual({ code: -32602, message: "Unknown tool: nope" });
    const unknownMethod = await server.handle({ jsonrpc: "2.0", id: 6, method: "resources/list" });
    expect(unknownMethod?.error?.code).toBe(-32601);
  });

  it("answers pings, ignores notifications and stray responses", async () => {
    expect(await server.handle({ jsonrpc: "2.0", id: 7, method: "ping" })).toEqual({ jsonrpc: "2.0", id: 7, result: {} });
    expect(await server.handle({ jsonrpc: "2.0", method: "notifications/initialized" })).toBeUndefined();
    expect(await server.handle({ jsonrpc: "2.0", id: 8, result: {} })).toBeUndefined();
    expect((await server.handle({ hello: "world" }))?.error?.code).toBe(-32600);
  });

  it("speaks newline-delimited JSON over stdio", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    let written = "";
    output.on("data", (chunk: Buffer) => {
      written += chunk.toString();
    });
    const done = serveStdio(server, input, output);
    input.write('{"jsonrpc":"2.0","id":1,"method":"ping"}\n');
    input.write("not json\n");
    input.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n\n');
    input.end('{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"echo","arguments":{"text":"yo"}}}\n');
    await done;
    const messages = written.trim().split("\n").map((line) => JSON.parse(line));
    expect(messages).toHaveLength(3);
    expect(messages).toContainEqual({ jsonrpc: "2.0", id: 1, result: {} });
    expect(messages).toContainEqual({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Invalid JSON" } });
    expect(messages.find((message) => message.id === 2)?.result.content[0].text).toBe("yo");
  });
});
