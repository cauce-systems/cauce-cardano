import type { CallToolResult } from "@modelcontextprotocol/server";

/** A successful answer: the same data as text for the model and as structured content for the client. */
export const ok = (body: Record<string, unknown>): CallToolResult => ({
  content: [{ type: "text", text: JSON.stringify(body) }],
  structuredContent: body,
});

export const fail = (text: string): CallToolResult => ({ content: [{ type: "text", text }], isError: true });
