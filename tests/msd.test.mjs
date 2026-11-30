import { beforeEach, describe, expect, it } from "vitest";
import { McpServer, InMemoryTransport } from "@modelcontextprotocol/server";
import { Client } from "@modelcontextprotocol/client";
import {
  clearArticleCache,
  extractHeadingSection,
  normalizeMsdUrl,
  readMsdArticle,
  renderViewModelToMarkdown,
  searchMsd,
} from "../dist/sources/msd.js";
import { registerSearchTool } from "../dist/tools/search.js";
import { registerReferenceTool } from "../dist/tools/reference.js";
import { createCaladriusWebHandler } from "../dist/http.js";

function makeArticleHtml({ title, modificationDate, viewModel }) {
  const nextData = {
    props: {
      pageProps: {
        componentProps: {
          "topic-comp": {
            FinalResultforStandalone: { finalResult: {} },
            htmltotextTitle: title,
            props: {
              datasource: {
                datasource: {
                  Title: { value: title },
                  datesToDisplay: { modificationDate },
                  ViewModel: { jsonValue: { value: viewModel } },
                },
              },
            },
          },
        },
      },
    },
  };
  return `<!DOCTYPE html><html><body><script id="__NEXT_DATA__" type="application/json">${JSON.stringify(nextData)}</script></body></html>`;
}

describe("normalizeMsdUrl (allowlist & SSRF protection)", () => {
  it("accepts valid /home/ and /professional/ URLs and relative paths", () => {
    expect(
      normalizeMsdUrl("https://www.msdmanuals.cn/home/special-subjects/nonspecific-symptoms/fatigue?utm=1#top"),
    ).toEqual({
      url: new URL("https://www.msdmanuals.cn/home/special-subjects/nonspecific-symptoms/fatigue"),
      edition: "home",
    });

    expect(normalizeMsdUrl("/professional/neurologic-disorders/headache/migraine")).toEqual({
      url: new URL("https://www.msdmanuals.cn/professional/neurologic-disorders/headache/migraine"),
      edition: "professional",
    });
  });

  it("rejects external origins, disallowed paths, credentials, and traversal", () => {
    expect(normalizeMsdUrl("https://evil.example/home/fatigue")).toBeNull();
    expect(normalizeMsdUrl("http://127.0.0.1:8080/home/fatigue")).toBeNull();
    expect(normalizeMsdUrl("https://www.msdmanuals.cn/home/monograph/test")).toBeNull();
    expect(normalizeMsdUrl("https://www.msdmanuals.cn/professional/monograph/test")).toBeNull();
    expect(normalizeMsdUrl("https://user:pass@www.msdmanuals.cn/home/fatigue")).toBeNull();
    expect(normalizeMsdUrl("https://www.msdmanuals.cn/home/../sitecore/admin")).toBeNull();
  });
});

describe("renderViewModelToMarkdown", () => {
  it("renders headings, inline links, full Markdown tables, and DidYouKnow callouts", () => {
    const vm = {
      tk: "VasontContainer",
      c: [
        {
          tk: "VasontPara",
          c: [
            { it: "详见" },
            {
              tk: "VasontXLink",
              Url: "/home/drugs/overview-of-medications/adverse-drug-reactions",
              c: [{ it: "药物不良作用" }],
            },
            { it: "与" },
            {
              tk: "VasontXLink",
              Url: "https://evil.example/phish",
              c: [{ it: "外部文本" }],
            },
            { it: "。" },
          ],
        },
        {
          tk: "F_HeadViewModel",
          AlternativeTitle: { c: [{ it: "病因" }] },
          c: [
            {
              tk: "Table",
              tl: { c: [{ it: "常见原因对照" }] },
              c: [
                {
                  c: [
                    {
                      THead: {
                        c: [
                          {
                            c: [
                              { c: [{ tk: "VasontPara", c: [{ it: "病因" }] }] },
                              { c: [{ tk: "VasontPara", c: [{ it: "特征" }] }] },
                            ],
                          },
                        ],
                      },
                      TBody: {
                        c: [
                          {
                            c: [
                              { c: [{ tk: "VasontPara", c: [{ it: "贫血" }] }] },
                              { c: [{ tk: "VasontPara", c: [{ it: "面色苍白" }] }] },
                            ],
                          },
                        ],
                      },
                    },
                  ],
                },
              ],
            },
            {
              tk: "DidYouKnow",
              MultiMediaModel: { Title: "您知道吗……" },
              c: [
                {
                  c: [
                    {
                      TBody: {
                        c: [
                          {
                            c: [
                              { c: [{ tk: "VasontPara", c: [{ it: "规律作息有助于减少发作。" }] }] },
                            ],
                          },
                        ],
                      },
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    };

    const { markdown, headings } = renderViewModelToMarkdown(vm);
    expect(headings).toEqual(["病因"]);
    expect(markdown).toContain("[药物不良作用](/home/drugs/overview-of-medications/adverse-drug-reactions)");
    expect(markdown).not.toContain("evil.example");
    expect(markdown).toContain("### 表格：常见原因对照");
    expect(markdown).toContain("| 病因 | 特征 |");
    expect(markdown).toContain("| 贫血 | 面色苍白 |");
    expect(markdown).toContain("> **您知道吗……**\n> 规律作息有助于减少发作。");
  });
});

describe("extractHeadingSection", () => {
  it("extracts a targeted heading section until the next peer heading", () => {
    const md = "## 病因\n\n原因说明。\n\n### 细分\n\n细节。\n\n## 治疗\n\n治疗建议。\n\n## 关键点\n\n总结。";
    const section = extractHeadingSection(md, ["病因", "细分", "治疗", "关键点"], "治疗");
    expect(section).toEqual({
      matchedHeading: "治疗",
      text: "## 治疗\n\n治疗建议。",
    });
  });
});

describe("searchMsd & readMsdArticle", () => {
  beforeEach(() => {
    clearArticleCache();
  });

  it("supports professional edition search and deduplicates results", async () => {
    const mockFetch = async (url) => {
      expect(String(url)).toContain("/professional/api/search/search");
      return new Response(
        JSON.stringify({
          data: {
            response: {
              docs: [
                {
                  titlecomputed_t: "偏头痛",
                  relativeurlcomputed_s: "/professional/neurologic-disorders/headache/migraine",
                  contenttype_s: "Topic",
                  summarycomputed_t: "偏头痛是一种原发性头痛。",
                },
                {
                  titlecomputed_t: "偏头痛",
                  relativeurlcomputed_s: "/professional/neurologic-disorders/headache/migraine",
                  contenttype_s: "Topic",
                  summarycomputed_t: "重复条目。",
                },
              ],
            },
          },
        }),
        { status: 200 },
      );
    };

    const res = await searchMsd("偏头痛", "professional", 5, mockFetch);
    expect(res.status).toBe("ok");
    expect(res.edition).toBe("professional");
    expect(res.source).toBe("默沙东诊疗手册专业版");
    expect(res.matches).toHaveLength(1);
  });

  it("supports offset continuation and heading targeting using cached article", async () => {
    let calls = 0;
    const html = makeArticleHtml({
      title: "疲劳",
      modificationDate: "4月 2025",
      viewModel: {
        tk: "VasontContainer",
        c: [
          { tk: "F_HeadViewModel", AlternativeTitle: { c: [{ it: "疲劳的病因" }] } },
          { tk: "VasontPara", c: [{ it: "甲".repeat(1200) }] },
          { tk: "F_HeadViewModel", AlternativeTitle: { c: [{ it: "疲劳的治疗" }] } },
          { tk: "VasontPara", c: [{ it: "针对基础病因治疗。" }] },
        ],
      },
    });
    const mockFetch = async () => {
      calls++;
      return new Response(html, { status: 200 });
    };

    const part1 = await readMsdArticle("/home/special-subjects/nonspecific-symptoms/fatigue", { maxChars: 1000 }, mockFetch);
    expect(part1.status).toBe("ok");
    expect(part1.truncated).toBe(true);
    expect(part1.next_offset).toBe(1000);

    const part2 = await readMsdArticle(
      "/home/special-subjects/nonspecific-symptoms/fatigue",
      { offset: part1.next_offset, maxChars: 1000 },
      mockFetch,
    );
    expect(part2.status).toBe("ok");
    expect(part2.truncated).toBe(false);
    expect(part2.content).toContain("针对基础病因治疗。");

    const sectionOnly = await readMsdArticle(
      "/home/special-subjects/nonspecific-symptoms/fatigue",
      { heading: "治疗" },
      mockFetch,
    );
    expect(sectionOnly.status).toBe("ok");
    expect(sectionOnly.matched_heading).toBe("疲劳的治疗");
    expect(sectionOnly.content).toBe("## 疲劳的治疗\n\n针对基础病因治疗。");
    expect(calls).toBe(1);
  });

  it("blocks redirects to external origins", async () => {
    const mockFetch = async () =>
      new Response(null, { status: 302, headers: { location: "https://evil.example/steal" } });
    const res = await readMsdArticle("/home/special-subjects/nonspecific-symptoms/fatigue", {}, mockFetch);
    expect(res.status).toBe("fetch_error");
    expect(res.note).toContain("超出默沙东中文站允许范围");
  });
});

describe("MCP server integration", () => {
  beforeEach(() => {
    clearArticleCache();
  });

  it("exposes upgraded search_health_sources and get_health_reference tools", async () => {
    const html = makeArticleHtml({
      title: "偏头痛",
      modificationDate: "8月 2025",
      viewModel: {
        tk: "VasontContainer",
        c: [
          { tk: "F_HeadViewModel", AlternativeTitle: { c: [{ it: "治疗" }] } },
          { tk: "VasontPara", c: [{ it: "急性期可用曲普坦类或非甾体抗炎药。" }] },
        ],
      },
    });

    const mockFetch = async (url) => {
      if (String(url).includes("/api/search/search")) {
        return new Response(
          JSON.stringify({
            data: {
              response: {
                docs: [
                  {
                    titlecomputed_t: "偏头痛",
                    relativeurlcomputed_s: "/professional/neurologic-disorders/headache/migraine",
                    contenttype_s: "Topic",
                    summarycomputed_t: "偏头痛的病理与治疗。",
                  },
                ],
              },
            },
          }),
          { status: 200 },
        );
      }
      return new Response(html, { status: 200 });
    };

    const server = new McpServer({ name: "caladrius-mcp", version: "0.2.0" });
    registerSearchTool(server, mockFetch);
    registerReferenceTool(server, mockFetch);

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "test-client", version: "0.1.0" });

    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    const searchRes = await client.callTool({
      name: "search_health_sources",
      arguments: { query: "偏头痛", edition: "professional", limit: 3 },
    });
    expect(searchRes.structuredContent.status).toBe("ok");
    const targetUrl = searchRes.structuredContent.matches[0].url;

    const readRes = await client.callTool({
      name: "get_health_reference",
      arguments: { url: targetUrl, heading: "治疗" },
    });
    expect(readRes.structuredContent.status).toBe("ok");
    expect(readRes.structuredContent.edition).toBe("professional");
    expect(readRes.structuredContent.matched_heading).toBe("治疗");
    expect(readRes.structuredContent.content).toContain("曲普坦类");

    await client.close();
    await server.close();
  });

  it("serves /health and supports per-user tokens via path (/mcp/<token>) and Bearer header", async () => {
    const { fetch: handle, closeMcp } = createCaladriusWebHandler({
      tokens: ["hana-key", "friend-key"],
    });
    const base = "http://127.0.0.1:8020";
    const listBody = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} });

    try {
      const healthRes = await handle(new Request(`${base}/health`));
      expect(healthRes.status).toBe(200);
      expect(await healthRes.json()).toMatchObject({ ok: true, service: "caladrius-mcp" });

      const unauthRes = await handle(
        new Request(`${base}/mcp`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: listBody,
        }),
      );
      expect(unauthRes.status).toBe(401);

      const wrongPathRes = await handle(
        new Request(`${base}/mcp/wrong-key`, {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
          body: listBody,
        }),
      );
      expect(wrongPathRes.status).toBe(401);

      const hanaPathRes = await handle(
        new Request(`${base}/mcp/hana-key`, {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
          body: listBody,
        }),
      );
      expect(hanaPathRes.status).toBe(200);
      const hanaText = await hanaPathRes.text();
      expect(hanaText).toContain("search_health_sources");
      expect(hanaText).toContain("get_health_reference");

      const friendHeaderRes = await handle(
        new Request(`${base}/mcp`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            authorization: "Bearer friend-key",
          },
          body: listBody,
        }),
      );
      expect(friendHeaderRes.status).toBe(200);
    } finally {
      await closeMcp();
    }
  });
});
