import { MSD_SOURCE_NAMES, type MsdEdition } from "../schemas/reference.js";

export const MSD_ORIGIN = "https://www.msdmanuals.cn";

const BROWSER_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  "Accept-Language": "zh-CN,zh;q=0.9",
};

const DISALLOWED_PREFIXES = [
  "/sitecore/",
  "/custom/",
  "/home/monograph/",
  "/professional/monograph/",
  "/home/drug-names-generic-and-brand",
  "/professional/drug-names-generic-and-brand",
  "/home/drug-class-name",
  "/home/api/",
  "/professional/api/",
];

const DEFAULT_TIMEOUT_MS = 12_000;
const MAX_RESPONSE_BYTES = 3_000_000;
const MAX_REDIRECTS = 3;
const CACHE_TTL_MS = 10 * 60 * 1000;
const CACHE_MAX_ENTRIES = 50;

export type FetchLike = typeof fetch;

export interface SearchMatch {
  title: string;
  url: string;
  path: string;
  edition: MsdEdition;
  content_type: "topic" | "quick_facts";
  summary: string;
}

export interface SearchResult {
  status: "ok" | "no_results" | "error";
  source: string;
  edition: MsdEdition;
  matches: SearchMatch[];
  note?: string;
}

export interface ArticleResult {
  status: "ok" | "invalid_url" | "fetch_error" | "parse_error" | "heading_not_found";
  source: string;
  edition: MsdEdition | null;
  title: string | null;
  url: string | null;
  revision_date: string | null;
  headings: string[];
  matched_heading: string | null;
  content: string | null;
  total_chars: number;
  truncated: boolean;
  next_offset: number | null;
  note?: string;
}

interface ParsedArticle {
  title: string;
  url: string;
  edition: MsdEdition;
  revisionDate: string | null;
  headings: string[];
  markdown: string;
}

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

const articleCache = new Map<string, CacheEntry<ParsedArticle>>();

export function clearArticleCache(): void {
  articleCache.clear();
}

export function detectEdition(pathname: string): MsdEdition | null {
  const lower = pathname.toLowerCase();
  if (lower.startsWith("/home/") && lower !== "/home/") return "home";
  if (lower.startsWith("/professional/") && lower !== "/professional/") return "professional";
  return null;
}

/**
 * 校验并规范化默沙东中文站 URL，只允许 https://www.msdmanuals.cn/home/... 或 /professional/...，
 * 拦截任意外域地址、路径穿越及 robots.txt 禁止路径。
 */
export function normalizeMsdUrl(input: string): { url: URL; edition: MsdEdition } | null {
  const trimmed = input.trim();
  if (!trimmed) return null;

  let parsed: URL;
  try {
    parsed = trimmed.startsWith("/") ? new URL(trimmed, MSD_ORIGIN) : new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.origin !== MSD_ORIGIN) return null;
  if (parsed.username || parsed.password) return null;

  const lowerPath = parsed.pathname.toLowerCase();
  if (lowerPath.includes("..")) return null;
  if (DISALLOWED_PREFIXES.some((prefix) => lowerPath.startsWith(prefix))) return null;

  const edition = detectEdition(parsed.pathname);
  if (!edition) return null;

  return {
    url: new URL(parsed.pathname, MSD_ORIGIN),
    edition,
  };
}

async function readTextWithLimit(response: Response, maxBytes: number): Promise<string> {
  const contentLength = Number(response.headers.get("content-length") ?? "0");
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    throw new Error("响应体积超出限制");
  }

  if (!response.body) {
    const text = await response.text();
    if (Buffer.byteLength(text, "utf8") > maxBytes) {
      throw new Error("响应体积超出限制");
    }
    return text;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new Error("响应体积超出限制");
    }
    chunks.push(value);
  }

  return Buffer.concat(chunks).toString("utf8");
}

async function fetchSafeMsdPage(
  initialUrl: URL,
  fetchImpl: FetchLike,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<{ finalUrl: URL; edition: MsdEdition; body: string }> {
  let currentUrl = initialUrl;
  let currentEdition = detectEdition(initialUrl.pathname) ?? "home";

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const res = await fetchImpl(currentUrl.href, {
      headers: {
        ...BROWSER_HEADERS,
        Accept: "text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8",
      },
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      if (!location) throw new Error(`重定向缺少目标地址（HTTP ${res.status}）`);
      const next = normalizeMsdUrl(new URL(location, currentUrl).href);
      if (!next) throw new Error("重定向目标超出默沙东中文站允许范围");
      currentUrl = next.url;
      currentEdition = next.edition;
      continue;
    }

    if (!res.ok) {
      throw new Error(`请求失败（HTTP ${res.status}）`);
    }

    const body = await readTextWithLimit(res, MAX_RESPONSE_BYTES);
    return { finalUrl: currentUrl, edition: currentEdition, body };
  }

  throw new Error("重定向次数过多");
}

interface SolrDoc {
  titlecomputed_t?: string;
  title_t?: string;
  relativeurlcomputed_s?: string;
  summarycomputed_t?: string;
  summary_t?: string;
  contenttype_s?: string;
}

function cleanText(text: string): string {
  return text
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, " ")
    .trim();
}

export async function searchMsd(
  query: string,
  edition: MsdEdition = "home",
  limit = 5,
  fetchImpl: FetchLike = fetch,
): Promise<SearchResult> {
  const normalizedQuery = query.trim();
  const rows = Math.min(Math.max(limit * 4, 20), 40);
  const solrEdition = edition === "professional" ? "Professional" : "Home";
  const endpoint = `${MSD_ORIGIN}/${edition}/api/search/search`;
  const fq = `languagelistcomputed_sm:zh-CN AND mmeditioncomputed_s:${solrEdition} AND _language:zh-CN AND _templatename:MMTopic AND -excludefrombrand_t:"MSD"`;

  const params = new URLSearchParams({
    q: normalizedQuery,
    language: "zh",
    model: "SearchResultZH",
    fq,
    rows: String(rows),
    start: "0",
  });

  const source = MSD_SOURCE_NAMES[edition];

  try {
    const res = await fetchImpl(`${endpoint}?${params.toString()}`, {
      headers: {
        ...BROWSER_HEADERS,
        Accept: "application/json",
      },
      redirect: "error",
      signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
    });

    if (!res.ok) {
      return {
        status: "error",
        source,
        edition,
        matches: [],
        note: `${source}站内搜索暂不可用（HTTP ${res.status}）。`,
      };
    }

    const rawText = await readTextWithLimit(res, MAX_RESPONSE_BYTES);
    const payload = JSON.parse(rawText) as {
      data?: { response?: { docs?: SolrDoc[] } };
    };
    const docs = payload?.data?.response?.docs ?? [];

    const seen = new Set<string>();
    const candidates: Array<{ match: SearchMatch; score: number; index: number }> = [];
    const qLower = normalizedQuery.normalize("NFKC").toLowerCase();

    for (let i = 0; i < docs.length; i++) {
      const doc = docs[i];
      const rawPath = doc.relativeurlcomputed_s;
      if (!rawPath) continue;

      const normalized = normalizeMsdUrl(rawPath);
      if (!normalized || normalized.edition !== edition) continue;
      if (seen.has(normalized.url.pathname)) continue;
      seen.add(normalized.url.pathname);

      const title = cleanText(doc.titlecomputed_t || doc.title_t || "");
      if (!title) continue;

      const contentType = doc.contenttype_s === "QuickFacts" ? "quick_facts" : "topic";
      const summary = cleanText(doc.summarycomputed_t || doc.summary_t || "").slice(0, 220);

      const titleLower = title.normalize("NFKC").toLowerCase();
      let score = 0;
      if (titleLower === qLower) score += 100;
      else if (titleLower.includes(qLower)) score += 60;
      else if (qLower.includes(titleLower) && titleLower.length >= 2) score += 40;
      if (contentType === "topic") score += 10;

      candidates.push({
        match: {
          title,
          url: normalized.url.href,
          path: normalized.url.pathname,
          edition: normalized.edition,
          content_type: contentType,
          summary,
        },
        score,
        index: i,
      });
    }

    candidates.sort((a, b) => b.score - a.score || a.index - b.index);
    const matches = candidates.slice(0, limit).map((c) => c.match);

    if (matches.length === 0) {
      return {
        status: "no_results",
        source,
        edition,
        matches: [],
        note: `${source}未检索到直接匹配的条目，建议将俗称换为规范医学词或拆成单个症状重试。`,
      };
    }

    return {
      status: "ok",
      source,
      edition,
      matches,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : "未知网络错误";
    return {
      status: "error",
      source,
      edition,
      matches: [],
      note: `检索${source}失败：${message}`,
    };
  }
}

interface VasontNode {
  tk?: string;
  it?: string;
  c?: VasontNode[];
  Url?: string;
  AlternativeTitle?: VasontNode;
  OriginalTitle?: VasontNode;
  tl?: VasontNode;
  THead?: VasontNode;
  TBody?: VasontNode;
  MultiMediaModel?: { Title?: string };
}

function collectInlineText(node: VasontNode | undefined): string {
  if (!node || typeof node !== "object") return "";
  if (typeof node.it === "string") return node.it;

  const children = Array.isArray(node.c) ? node.c : [];
  const inner = children.map(collectInlineText).join("");

  if (node.tk === "VasontBold" && inner.trim()) {
    return `**${inner.trim()}**`;
  }
  if (node.tk === "VasontItalic" && inner.trim()) {
    return `*${inner.trim()}*`;
  }
  if (node.tk === "VasontXLink" && inner.trim() && typeof node.Url === "string") {
    const target = normalizeMsdUrl(node.Url);
    if (target) {
      return `[${inner.trim()}](${target.url.pathname})`;
    }
  }
  return inner;
}

function collectCellText(cell: VasontNode): string {
  const parts: string[] = [];
  function walkCell(n: VasontNode | undefined): void {
    if (!n || typeof n !== "object") return;
    if (n.tk === "VasontPara") {
      const t = cleanText(collectInlineText(n));
      if (t) parts.push(t);
      return;
    }
    if (n.tk === "VasontList") {
      const items = (n.c ?? [])
        .map((item) => cleanText(collectInlineText(item)))
        .filter(Boolean);
      if (items.length > 0) parts.push(items.join("；"));
      return;
    }
    if (Array.isArray(n.c)) {
      for (const child of n.c) walkCell(child);
    } else if (typeof n.it === "string") {
      const t = cleanText(n.it);
      if (t) parts.push(t);
    }
  }
  walkCell(cell);
  return parts.join("；").replace(/\|/g, "\\|");
}

function extractTableRows(section: VasontNode | undefined): string[][] {
  if (!section || !Array.isArray(section.c)) return [];
  const rows: string[][] = [];
  for (const rowNode of section.c) {
    if (!rowNode || !Array.isArray(rowNode.c)) continue;
    const cells = rowNode.c.map(collectCellText);
    if (cells.some((c) => c.length > 0)) rows.push(cells);
  }
  return rows;
}

function renderTableBlock(node: VasontNode, asCallout: boolean): string | null {
  const title = cleanText(
    collectInlineText(node.tl) || node.MultiMediaModel?.Title || "",
  );

  const headRows: string[][] = [];
  const bodyRows: string[][] = [];

  function findGroups(n: VasontNode | undefined): void {
    if (!n || typeof n !== "object") return;
    if (n.THead) headRows.push(...extractTableRows(n.THead));
    if (n.TBody) bodyRows.push(...extractTableRows(n.TBody));
    if (Array.isArray(n.c)) {
      for (const child of n.c) findGroups(child);
    }
  }
  findGroups(node);

  if (asCallout) {
    const lines: string[] = [];
    if (title) lines.push(`> **${title}**`);
    for (const row of [...headRows, ...bodyRows]) {
      const text = row.filter(Boolean).join("：");
      if (text) lines.push(`> ${text}`);
    }
    return lines.length > 0 ? lines.join("\n") : null;
  }

  const allRows = [...headRows, ...bodyRows];
  if (allRows.length === 0) {
    return title ? `> [原文表格：${title}]` : null;
  }

  const colCount = Math.max(...allRows.map((r) => r.length));
  const padRow = (r: string[]) => {
    const padded = [...r];
    while (padded.length < colCount) padded.push("");
    return `| ${padded.join(" | ")} |`;
  };

  const header = headRows[0] ?? allRows[0];
  const dataRows = headRows.length > 0 ? [...headRows.slice(1), ...bodyRows] : allRows.slice(1);
  const separator = `| ${Array(colCount).fill("---").join(" | ")} |`;

  const lines: string[] = [];
  if (title) lines.push(`### 表格：${title}`, "");
  lines.push(padRow(header), separator, ...dataRows.map(padRow));
  return lines.join("\n");
}

export function renderViewModelToMarkdown(root: VasontNode): { markdown: string; headings: string[] } {
  const blocks: string[] = [];
  const headings: string[] = [];

  function walk(node: VasontNode | undefined): void {
    if (!node || typeof node !== "object") return;

    const tk = node.tk ?? "";

    if (tk.endsWith("_HeadViewModel") || node.AlternativeTitle || node.OriginalTitle) {
      const headingText = cleanText(
        collectInlineText(node.AlternativeTitle) || collectInlineText(node.OriginalTitle),
      );
      if (headingText) {
        const level = tk.startsWith("F_") ? "##" : "###";
        headings.push(headingText);
        blocks.push(`${level} ${headingText}`);
      }
      if (Array.isArray(node.c)) node.c.forEach(walk);
      return;
    }

    if (tk === "VasontPara") {
      const text = cleanText(collectInlineText(node));
      if (text) blocks.push(text);
      return;
    }

    if (tk === "VasontList") {
      const items = Array.isArray(node.c) ? node.c : [];
      const lines: string[] = [];
      for (const item of items) {
        const text = cleanText(collectInlineText(item));
        if (text) lines.push(`- ${text}`);
      }
      if (lines.length > 0) blocks.push(lines.join("\n"));
      return;
    }

    if (tk === "Table") {
      const rendered = renderTableBlock(node, false);
      if (rendered) blocks.push(rendered);
      return;
    }

    if (tk === "DidYouKnow") {
      const rendered = renderTableBlock(node, true);
      if (rendered) blocks.push(rendered);
      return;
    }

    if (Array.isArray(node.c)) {
      for (const child of node.c) walk(child);
    }
  }

  walk(root);
  return {
    markdown: blocks.join("\n\n").trim(),
    headings,
  };
}

export function extractHeadingSection(
  markdown: string,
  headings: string[],
  requestedHeading: string,
): { matchedHeading: string; text: string } | null {
  const targetLower = requestedHeading.trim().normalize("NFKC").toLowerCase();
  if (!targetLower) return null;

  const matchedHeading =
    headings.find((h) => h.normalize("NFKC").toLowerCase() === targetLower) ??
    headings.find((h) => h.normalize("NFKC").toLowerCase().includes(targetLower)) ??
    headings.find((h) => targetLower.includes(h.normalize("NFKC").toLowerCase()));

  if (!matchedHeading) return null;

  const lines = markdown.split("\n");
  let startIdx = -1;
  let startLevel = 2;

  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^(#{2,4})\s+(.+)$/);
    if (m && m[2].trim() === matchedHeading) {
      startIdx = i;
      startLevel = m[1].length;
      break;
    }
  }
  if (startIdx === -1) return null;

  let endIdx = lines.length;
  for (let i = startIdx + 1; i < lines.length; i++) {
    const m = lines[i].match(/^(#{2,4})\s+(.+)$/);
    if (m && m[1].length <= startLevel) {
      endIdx = i;
      break;
    }
  }

  return {
    matchedHeading,
    text: lines.slice(startIdx, endIdx).join("\n").trim(),
  };
}

export function parseMsdArticleHtml(
  html: string,
  canonicalUrl: string,
  edition: MsdEdition,
): ParsedArticle | null {
  const nextMatch = html.match(/<script id="__NEXT_DATA__" type="application\/json">([\s\S]*?)<\/script>/);
  if (!nextMatch?.[1]) return null;

  const nextData = JSON.parse(nextMatch[1]) as {
    props?: {
      pageProps?: {
        componentProps?: Record<string, {
          FinalResultforStandalone?: unknown;
          htmltotextTitle?: string;
          dates?: { modificationDate?: string; revisionDate?: string };
          props?: {
            datasource?: {
              datasource?: {
                Title?: { value?: string };
                datesToDisplay?: { modificationDate?: string; revisionDate?: string };
                ViewModel?: { jsonValue?: { value?: VasontNode } };
              };
            };
          };
        }>;
        layoutData?: {
          sitecore?: {
            route?: {
              fields?: {
                Title?: { value?: string };
                RevisionDate?: { value?: string };
              };
            };
          };
        };
      };
    };
  };

  const pageProps = nextData.props?.pageProps;
  const compProps = pageProps?.componentProps ?? {};
  const topicComp = Object.values(compProps).find((v) => v && v.FinalResultforStandalone);
  const ds = topicComp?.props?.datasource?.datasource;
  const routeFields = pageProps?.layoutData?.sitecore?.route?.fields;

  const title = cleanText(
    ds?.Title?.value || topicComp?.htmltotextTitle || routeFields?.Title?.value || "",
  );

  const revisionDate =
    ds?.datesToDisplay?.modificationDate ||
    ds?.datesToDisplay?.revisionDate ||
    topicComp?.dates?.modificationDate ||
    topicComp?.dates?.revisionDate ||
    (routeFields?.RevisionDate?.value ? routeFields.RevisionDate.value.slice(0, 10) : null) ||
    null;

  const viewModel = ds?.ViewModel?.jsonValue?.value;
  if (!viewModel || !title) return null;

  const { markdown, headings } = renderViewModelToMarkdown(viewModel);
  if (!markdown) return null;

  return {
    title,
    url: canonicalUrl,
    edition,
    revisionDate,
    headings,
    markdown,
  };
}

function getCachedArticle(key: string): ParsedArticle | null {
  const entry = articleCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    articleCache.delete(key);
    return null;
  }
  return entry.value;
}

function setCachedArticle(key: string, value: ParsedArticle): void {
  if (articleCache.size >= CACHE_MAX_ENTRIES) {
    const oldestKey = articleCache.keys().next().value;
    if (oldestKey) articleCache.delete(oldestKey);
  }
  articleCache.set(key, { value, expiresAt: Date.now() + CACHE_TTL_MS });
}

export async function readMsdArticle(
  urlOrPath: string,
  options: { heading?: string; offset?: number; maxChars?: number } = {},
  fetchImpl: FetchLike = fetch,
): Promise<ArticleResult> {
  const { heading, offset = 0, maxChars = 16_000 } = options;
  const normalized = normalizeMsdUrl(urlOrPath);
  if (!normalized) {
    return {
      status: "invalid_url",
      source: MSD_SOURCE_NAMES.home,
      edition: null,
      title: null,
      url: null,
      revision_date: null,
      headings: [],
      matched_heading: null,
      content: null,
      total_chars: 0,
      truncated: false,
      next_offset: null,
      note: "仅支持读取默沙东诊疗手册中文站（https://www.msdmanuals.cn/home/... 或 /professional/...）的文章链接。",
    };
  }

  let parsed = getCachedArticle(normalized.url.href);

  if (!parsed) {
    try {
      const { finalUrl, edition, body } = await fetchSafeMsdPage(normalized.url, fetchImpl);
      parsed = parseMsdArticleHtml(body, finalUrl.href, edition);
      if (!parsed) {
        return {
          status: "parse_error",
          source: MSD_SOURCE_NAMES[edition],
          edition,
          title: null,
          url: finalUrl.href,
          revision_date: null,
          headings: [],
          matched_heading: null,
          content: null,
          total_chars: 0,
          truncated: false,
          next_offset: null,
          note: "已访问页面但未能提取结构化正文，可直接参考原文链接。",
        };
      }
      setCachedArticle(normalized.url.href, parsed);
    } catch (error) {
      const message = error instanceof Error ? error.message : "未知网络错误";
      return {
        status: "fetch_error",
        source: MSD_SOURCE_NAMES[normalized.edition],
        edition: normalized.edition,
        title: null,
        url: normalized.url.href,
        revision_date: null,
        headings: [],
        matched_heading: null,
        content: null,
        total_chars: 0,
        truncated: false,
        next_offset: null,
        note: `读取文章失败：${message}。可稍后重试或直接打开原文链接。`,
      };
    }
  }

  let targetText = parsed.markdown;
  let matchedHeading: string | null = null;

  if (heading) {
    const section = extractHeadingSection(parsed.markdown, parsed.headings, heading);
    if (!section) {
      return {
        status: "heading_not_found",
        source: MSD_SOURCE_NAMES[parsed.edition],
        edition: parsed.edition,
        title: parsed.title,
        url: parsed.url,
        revision_date: parsed.revisionDate,
        headings: parsed.headings,
        matched_heading: null,
        content: null,
        total_chars: parsed.markdown.length,
        truncated: false,
        next_offset: null,
        note: `未找到与「${heading}」匹配的小标题，请从 headings 列表中选择或留空读取全文。`,
      };
    }
    targetText = section.text;
    matchedHeading = section.matchedHeading;
  }

  const safeOffset = Math.min(offset, targetText.length);
  const sliced = targetText.slice(safeOffset, safeOffset + maxChars);
  const endOffset = safeOffset + sliced.length;
  const truncated = endOffset < targetText.length;

  return {
    status: "ok",
    source: MSD_SOURCE_NAMES[parsed.edition],
    edition: parsed.edition,
    title: parsed.title,
    url: parsed.url,
    revision_date: parsed.revisionDate,
    headings: parsed.headings,
    matched_heading: matchedHeading,
    content: truncated
      ? `${sliced.trimEnd()}\n\n…（后续还有内容，可传 offset=${endOffset} 或指定 heading 续读）`
      : sliced,
    total_chars: targetText.length,
    truncated,
    next_offset: truncated ? endOffset : null,
  };
}
