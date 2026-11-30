import type { McpServer } from "@modelcontextprotocol/server";
import { searchInput, searchOutput } from "../schemas/reference.js";
import { searchMsd, type FetchLike } from "../sources/msd.js";

export function registerSearchTool(server: McpServer, fetchImpl: FetchLike = fetch): void {
  server.registerTool(
    "search_health_sources",
    {
      description: "在《默沙东诊疗手册》（中文）中检索症状、疾病或健康主题，默认搜大众版（home），需要更深入的机制、指标或临床鉴别时可切专业版（professional）。",
      inputSchema: searchInput,
      outputSchema: searchOutput,
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ query, edition, limit }) => {
      const output = await searchMsd(query, edition, limit, fetchImpl);
      return {
        content: [{ type: "text", text: JSON.stringify(output) }],
        structuredContent: output,
      };
    },
  );
}
