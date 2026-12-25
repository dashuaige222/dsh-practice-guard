# DSH 最佳实践：让 AI 少犯错的四层防线

这份清单把 Claude 官方实践指南里可迁移的部分，翻译成了 DeepSeek Harness（DSH）里能直接用的做法。
核心只有一句话：**能用工具强制的，别只写在提示词里。**

- 提示词、`AGENTS.md`、Skill 是「建议」——模型大部分时候会听，但会忘、会偷懒。
- 插件钩子、拒绝规则、检查命令是「门禁」——不想让它干的事，工具层直接拦下来，没有例外。

## 1. 项目规则写进 `AGENTS.md`，但要短

位置：项目根目录 `AGENTS.md`（DSH 也兼容读取 `CLAUDE.md`），全局规则放 `~/.dsh/AGENTS.md`。

只写模型「看不到」的东西：

- 怎么构建、怎么跑测试、怎么起本地服务
- 团队约定与项目特有的坑（比如「改完 schema 必须跑 codegen」）
- 目录结构和关键入口在哪

不要写：

- 通用编程常识（「写整洁的代码」「注意边界情况」）
- 能用一条命令检查的格式规则（交给 linter / 格式化工具）
- 超过 200 行的长篇大论——越长越容易被忽略

路径相关的注意事项，放到一个 Skill 里按需加载，比塞进 `AGENTS.md` 更省上下文。

## 2. 给 AI 一个「能跑的检查」，并规定做完 = 检查通过

- 把任务完成标准写成可执行的东西：类型检查、单元测试、lint。
- 用 `dsh-practice-guard` 的 `stopCheck.command`（相当于 Claude Code 的 Stop hook）：
  AI 想结束回合时自动跑这条命令；不通过就把报错原文退回给它继续修，默认最多 3 次。
- 要求 AI「拿证据说话」：贴出命令输出，而不是嘴上说「已通过」。
- 没有检查命令的项目，先补一个；这比任何提示词技巧都值钱。

## 3. 零例外的规则交给插件强制

在 DSH 的 profile 补丁里配置（`~/.dsh/profiles/<profile>/cordis.patch.yml`）：

```yaml
- id: practice-guard
  config:
    readDeny: ["**/.env", "**/.env.*", "**/secrets/**", "**/*.pem", "**/*.key"]
    writeDeny: ["**/migrations/**", "**/src/gen/**"]
    format:
      enabled: true
      command: 'npx prettier --write {file}'
    stopCheck:
      enabled: true
      command: "npm run typecheck && npm test"
      timeoutMs: 120000
      maxRetries: 3
```

- `readDeny`：AI 想读这些文件时直接被 `tools/pre-execute` 拒绝（`.env` 这类密钥文件）。
- `writeDeny`：AI 想改这些目录时直接被拒绝（数据库迁移、自动生成的代码）。
- `format.command`：每次 edit / write / apply_patch 成功后自动格式化被改的文件。
- 规则写法是 gitignore 风格：不带 `/` 的匹配文件名，带 `/` 的从项目根匹配，`**` 匹配任意层目录，`*` 和 `?` 不跨目录。
- 边界：这些规则只拦文件工具（read / read_image / edit / write / apply_patch），**不拦 shell 命令**（`pwsh` / `bash` 里用脚本改文件不受约束）；只对会话工作区内的路径生效。

## 4. 提示词写法

- **具体**：说清目标、约束、边界条件，别让模型猜。「加个校验」不如「给 email 字段加格式校验，不合法时返回 400 和错误信息」。
- **给例子**：特别是输出格式、命名风格，给 2～3 个正反例最有效。
- **长资料放前面，问题放最后**：长文档先贴，指令和问题放结尾；用标签包起来，例如 `<docs>…</docs>`、`<task>…</task>`。
- **显式约定输出格式**：需要 JSON 就给出结构；需要文档就给出模板。
- **先想后做**：复杂改动先让它列计划（DSH 计划模式），确认思路再动手。

## 5. 复杂任务：先采访，再写 SPEC，再动手

直接让 AI 从一句话需求写代码，返工最多。推荐流程：

1. 让 AI 先只问不清的地方（预算 5 个问题），一次问完。
2. 让它输出 `SPEC.md`：目标、非目标、验收标准、数据结构、边界情况。
3. 你确认或修改 SPEC 后，再开始实现。
4. 大任务拆成子代理或分阶段做：先探索、再实现、最后审查。

## 6. 自动化 / 无人值守前先设边界

- 权限选最小：只需要看代码就给只读；没必要不开「全自动」。
- 可验证：检查命令 + 重试上限 + 失败要说清楚，不能悄悄当成功。
- 控制上下文成本：长会话及时压缩或开新会话；大输出只保留尾部或摘要。

## 7. 速查对照：Claude Code → DSH

| Claude Code 里的东西 | DSH 里的对应物 |
| --- | --- |
| `CLAUDE.md` | `AGENTS.md`（同时兼容 `CLAUDE.md`） |
| `.claude/skills/` | `.dsh/skills/` 或 `~/.dsh/skills/` |
| `PreToolUse` hook / `deny` 规则 | `dsh-practice-guard` 的 `readDeny` / `writeDeny` |
| `Stop` hook（退出码 2 弹回重做） | `dsh-practice-guard` 的 `stopCheck.command` |
| 改完自动格式化 hook | `dsh-practice-guard` 的 `format.command` |
| `/doctor prompt-audit` 提示词体检 | 暂无对应命令，按上面第 1、4、5 节自查 |

## 8. 上线前自查清单

- [ ] `AGENTS.md` 少于 200 行，只写了模型猜不到的构建/测试/约定信息
- [ ] 项目有一条能跑的检查命令，并且配进了 `stopCheck.command`
- [ ] `.env`、密钥文件、迁移目录、生成目录已配进 `readDeny` / `writeDeny`
- [ ] 高风险操作（部署、推送、删数据）仍需人工确认
- [ ] 关键任务有明确的验收标准，而不是只看 AI 的口头总结