import type { McpServer } from "@modelcontextprotocol/server";
import { referenceInput, referenceOutput } from "../schemas/reference.js";
import { readMsdArticle, type FetchLike } from "../sources/msd.js";

export function registerReferenceTool(server: McpServer, fetchImpl: FetchLike = fetch): void {
  server.registerTool(
    "get_health_reference",
    {
      description: "读取指定《默沙东诊疗手册》中文大众版或专业版文章的完整 Markdown 正文（含对比表格、重点信息框、文内交叉链接与修订日期），支持按小标题定向读取或按偏移量续读。",
      inputSchema: referenceInput,
      outputSchema: referenceOutput,
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ url, heading, offset, max_chars }) => {
      const output = await readMsdArticle(url, { heading, offset, maxChars: max_chars }, fetchImpl);
      return {
        content: [{ type: "text", text: JSON.stringify(output) }],
        structuredContent: output,
      };
    },
  );
}
