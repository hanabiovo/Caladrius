# Caladrius · 白鸟保健部

面向中文 AI 对话的《默沙东诊疗手册》实时检索与阅读 MCP Server + Agent Skill。

| 用途 | 名称 |
| --- | --- |
| 仓库 | `Caladrius` |
| MCP 服务 | `caladrius-mcp` |
| Skill | `caladrius-reference`（位于 `.agents/skills/caladrius-reference/SKILL.md`） |

## 功能亮点

- **全站实时检索**：直连《默沙东诊疗手册》中文站检索接口，默认查大众版（`home`），需要深挖生理机制、指标或临床鉴别时可按需切到专业版（`professional`）。
- **结构化完整正文**：按需实时读取单页内容并转为干净 Markdown，完整保留对比表格、重点信息框（「您知道吗……」）、文内交叉引用链接与修订日期；支持按原文小标题（`heading`）定向读取或按偏移量（`offset`）续读长文。
- **轻量与安全**：零数据库、不落盘、不收集用户健康信息；严格白名单限制仅访问 `https://www.msdmanuals.cn/home/...` 与 `/professional/...`，防 SSRF 与外域重定向。
- **双模式运行**：支持本地 `stdio` 模式和远程 `Streamable HTTP` 模式（支持多用户独立 Token，兼容 `/mcp/<token>` 路径鉴权与 `Authorization: Bearer <token>` 请求头）。

## 本地运行与测试

需要 Node.js 22 LTS 或更高版本：

```sh
npm ci
npm test
```

- 启动本地 `stdio` MCP 服务：`npm start`
- 启动远程 `Streamable HTTP` 服务：

```sh
HOST=127.0.0.1 PORT=8020 CALADRIUS_TOKENS=user1-token,user2-token npm run start:http
```

## MCP 工具

1. `search_health_sources`
   - 参数：`query`（中文医学关键词）、`edition`（`"home"` | `"professional"`，默认 `"home"`）、`limit`（1～10，默认 5）
2. `get_health_reference`
   - 参数：`url`（默沙东中文站链接或 `/home/`、`/professional/` 路径）、`heading`（可选，按原文小标题定向读取）、`offset`（可选，长文续读偏移）、`max_chars`（可选，默认 16000）
