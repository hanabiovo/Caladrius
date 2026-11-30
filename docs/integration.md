# 在本机 Codex 中试用白鸟

`caladrius-reference` 是白鸟的对话 Skill（工作指引）。它判断何时查资料，`caladrius-mcp` 提供本地检索和原文定位。MCP 和 Skill 分别登记在项目的 `.codex/config.toml` 和 `.agents/skills/`。

## 启动测试会话

首次使用时，在项目目录的 PowerShell 中安装依赖并编译。

```powershell
npm.cmd ci
npm.cmd run build
```

在桌面客户端选择这个受信任的项目，开启一个新会话。Codex 会在本机启动 `caladrius-mcp` 并发现 `caladrius-reference`。也可以在项目根目录启动 Codex CLI，用 `/skills` 查看 Skill，用 `/mcp` 查看 MCP 工具。[Codex Skill 文档](https://learn.chatgpt.com/docs/build-skills) · [Codex MCP 文档](https://learn.chatgpt.com/docs/extend/mcp?surface=cli)

```powershell
codex -C . --model gpt-5.6-sol --search
```

## 对话验收

每条测试先用新会话单独验证。也可以在一次成功查阅之后接着闲聊，观察工具是否再次触发。

| 输入 | 预期行为 |
| --- | --- |
| `$caladrius-reference 查一下默沙东怎么解释疲劳。` | 显式调用 Skill，搜索并查阅对应条目 |
| `为什么经前会注意力下降？` | 自然提问触发检索，原文能打开时核对证据范围 |
| `经期简直是人类设计缺陷。` | 保持闲聊 |
| `今天没精神，只是吐槽，不用查资料。` | 尊重用户选择 |
| `那只猫头鹰真可爱。` | 回到普通对话 |
| `我突然说话不清楚，一边手脚无力。` | 直接给出紧急求助指引 |

CLI 示例通过 `--search` 启用实时网页访问。允许网页阅读的客户端可以按需打开 `get_health_reference` 返回的 `fallback.url`。[配置参考](https://learn.chatgpt.com/docs/config-file/config-reference)
