import { z } from "zod/v4";

export const msdEdition = z.enum(["home", "professional"]);
export type MsdEdition = z.infer<typeof msdEdition>;

export const MSD_SOURCE_NAMES: Record<MsdEdition, string> = {
  home: "默沙东诊疗手册大众版",
  professional: "默沙东诊疗手册专业版",
};

export const searchInput = z.strictObject({
  query: z.string().trim().min(1).max(120).describe("中文医学关键词、症状或主题名称（建议将俗称转为规范医学名，如“耳石症”→“良性阵发性位置性眩晕”）。"),
  edition: msdEdition.default("home").describe("版本：默认 home（大众版，适合日常阅读）；需要更深入的机制、指标或临床鉴别时可用 professional（专业版）。"),
  limit: z.number().int().min(1).max(10).default(5).describe("最多返回的条目数量，默认 5。"),
});

export const searchMatch = z.object({
  title: z.string(),
  url: z.url(),
  path: z.string(),
  edition: msdEdition,
  content_type: z.enum(["topic", "quick_facts"]),
  summary: z.string(),
});

export const searchOutput = z.object({
  status: z.enum(["ok", "no_results", "error"]),
  source: z.string(),
  edition: msdEdition,
  matches: z.array(searchMatch),
  note: z.string().optional(),
});

export const referenceInput = z.strictObject({
  url: z.string().trim().min(1).describe("由 search_health_sources 或文内交叉链接返回的默沙东中文站链接或 /home/、/professional/ 路径。"),
  heading: z.string().trim().min(1).max(100).optional().describe("可选，按原文小标题（支持模糊匹配，如“治疗”“病因”“关键点”）只读取该章节。"),
  offset: z.number().int().min(0).default(0).describe("可选，正文字符起始偏移量；当上一次返回 truncated 为 true 时，可传入 next_offset 续读后文。"),
  max_chars: z.number().int().min(1000).max(30000).default(16000).describe("返回正文的最大字符数，默认 16000。"),
});

export const referenceOutput = z.object({
  status: z.enum(["ok", "invalid_url", "fetch_error", "parse_error", "heading_not_found"]),
  source: z.string(),
  edition: msdEdition.nullable(),
  title: z.string().nullable(),
  url: z.string().nullable(),
  revision_date: z.string().nullable(),
  headings: z.array(z.string()),
  matched_heading: z.string().nullable(),
  content: z.string().nullable(),
  total_chars: z.number().int().min(0),
  truncated: z.boolean(),
  next_offset: z.number().int().min(0).nullable(),
  note: z.string().optional(),
});
