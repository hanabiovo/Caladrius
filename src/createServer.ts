import { McpServer } from "@modelcontextprotocol/server";
import type { FetchLike } from "./sources/msd.js";
import { registerReferenceTool } from "./tools/reference.js";
import { registerSearchTool } from "./tools/search.js";

export function createCaladriusServer(fetchImpl: FetchLike = fetch): McpServer {
  const server = new McpServer({ name: "caladrius-mcp", version: "0.2.0" });
  registerSearchTool(server, fetchImpl);
  registerReferenceTool(server, fetchImpl);
  return server;
}
