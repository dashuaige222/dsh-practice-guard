# dsh-practice-guard

给 [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness) 装的「纪律委员」插件：把 Claude 官方实践指南里「零例外的规则」做成确定性门禁，再附一份精简的最佳实践技能。

零依赖、纯 ESM JavaScript，适配 DSH 0.3.x。

## 它做什么

| 能力 | 挂载的 DSH 扩展点 | 说明 |
| --- | --- | --- |
| 禁止读写受保护文件 | `tools/pre-execute` | `read` / `read_image` / `edit` / `write` / `apply_patch` 命中规则时直接拒绝，并告诉模型原因 |
| 改完自动格式化 | `tools/post-execute` | 编辑成功后对改动文件执行 `format.command`（`{file}` 为占位符） |
| 结束前检查门禁 | `agent/turn-stopping` | 本轮改过文件时自动跑 `stopCheck.command`；不通过就把报错退回给模型继续修，有重试上限 |
| 最佳实践技能 `dsh-best-practices` | `ctx.skills` | 随插件分发的精简清单：`AGENTS.md` 写法、提示词写法、SPEC 流程、Claude Code → DSH 对照表 |

默认规则（可按需覆盖）：

- `readDeny`：`**/.env`、`**/.env.*`、`**/secrets/**`、`**/*.pem`、`**/*.key`
- `writeDeny`：`**/migrations/**`、`**/src/gen/**`
- `format`：默认关闭（`enabled: false`）
- `stopCheck`：默认开启，但 `command` 为空时不会运行——**配了命令才生效**

## 安装

发布到 npm 后：

```bash
dsh plugin --profile desktop add dsh-practice-guard
```

装完确认 `~/.dsh/profiles/desktop/package.json` 的 `dsh.profile.bundles` 里出现了 `dsh-practice-guard`；如果没有，手动加进数组再重启 DSH。

本地试用（不安装，直接叠加一个补丁文件）：

```bash
dsh web --patch ./local.patch.yml
```

`local.patch.yml` 用绝对路径指向插件入口，例如：

```yaml
- insert:
    - id: practice-guard
      name: C:/path/to/dsh-practice-guard/src/index.js
      config:
        stopCheck:
          command: "npm run typecheck"
```

## 配置

在 `~/.dsh/profiles/<profile>/cordis.patch.yml` 里按插件 id `practice-guard` 覆盖配置：

```yaml
- id: practice-guard
  config:
    enabled: true
    readDeny:
      - "**/.env"
      - "**/.env.*"
      - "**/secrets/**"
      - "**/*.pem"
      - "**/*.key"
    writeDeny:
      - "**/migrations/**"
      - "**/src/gen/**"
    format:
      enabled: true
      command: 'npx prettier --write {file}'
      timeoutMs: 15000
    stopCheck:
      enabled: true
      command: "npm run typecheck && npm test"
      timeoutMs: 120000
      maxRetries: 3
```

### 字段说明

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `enabled` | `true` | 总开关，`false` 时插件不挂任何钩子 |
| `readDeny` | 5 条（见上） | 禁止读取、也禁止写入的路径规则；`[]` 表示关闭 |
| `writeDeny` | 2 条（见上） | 禁止修改的路径规则；`[]` 表示关闭 |
| `format.enabled` / `format.command` | `false` / 空 | 编辑成功后执行的格式化命令，`{file}` 会替换为相对路径；命令为空时不生效 |
| `format.timeoutMs` | `15000` | 单次格式化超时 |
| `stopCheck.enabled` | `true` | 结束前检查开关 |
| `stopCheck.command` | 空 | 在 shell 里执行的检查命令（Windows 用 pwsh/powershell/cmd，其他系统用 sh）；**为空时不生效** |
| `stopCheck.timeoutMs` | `120000` | 检查超时，超时会按未通过处理 |
| `stopCheck.maxRetries` | `3` | 未通过时把报错退回给模型的最大次数；用完后再结束会要求模型如实向用户汇报 |

### 路径规则写法（gitignore 风格）

- 不带 `/` 的规则匹配文件名，例如 `*.pem` 匹配任意目录下的 `.pem` 文件
- 带 `/` 的规则从工作区根目录匹配，例如 `src/gen/**`
- `**` 匹配任意层目录（包括 0 层），`*`、`?` 不跨目录
- Windows 下默认不区分大小写，其他系统区分大小写

## 运行时行为

- **拦截时**：工具直接返回失败，模型会收到一条说明（命中了哪条规则、怎么让用户调整配置），不会真的读写文件。
- **结束前检查**：只在「本轮 turn 里至少有一次成功的 `edit` / `write` / `apply_patch`」时才跑，纯问答不会触发。检查命令通过子进程在会话当前工作目录执行，超时默认 2 分钟后终止。
- **退回机制**：`agent/turn-stopping` 里通过 `agent.steer(...)` 注入一条来源为 `practice-guard` 的消息，模型会看到报错并继续修复；达到 `maxRetries` 后不再重试，改为要求模型向用户如实报告失败。
- **内部报错策略（fail-open）**：插件自身抛异常时只记录警告并放行，不会把 DSH 的所有工具调用卡死；被规则命中的拒绝是确定性的。
- **兼容性提示**：如果某轮检查永远不会通过（例如项目本身类型检查就是红的），3 次后门禁会放弃并把问题交给模型/用户，不会无限循环；也可以直接把 `stopCheck.enabled` 设为 `false`。

## 已知限制（v0.1）

- 只约束文件工具 `read` / `read_image` / `edit` / `write` / `apply_patch`；**shell 命令（`pwsh` / `bash`）里用脚本读写文件不受 `readDeny` / `writeDeny` 限制**（Claude Code 的 deny 规则也有同样边界）。
- 路径规则只对会话工作区内的文件生效，工作区外的绝对路径不判断。
- 只识别上述工具名，MCP 工具、其他自定义文件工具暂不覆盖。
- 没有 UI 设置页，配置通过 profile 的 `cordis.patch.yml` 完成。

## 本地开发

```bash
node --test        # 运行单元测试（Node 22+，无需安装依赖）
```

目录结构：

```
src/index.js       插件入口：apply(ctx, config)、事件挂载
src/config.js      配置默认值与校验
src/glob.js        无依赖 glob 匹配
src/paths.js       工具调用路径提取、工作区相对路径
src/policy.js      纯函数：pre-execute 放行/拒绝判断
src/runner.js      命令执行（优先 ctx.subprocess，回退 child_process）
src/stop-check.js  turn 状态跟踪与结束前检查
src/skill.js       随包技能 provider
assets/dsh-best-practices.md  技能正文
```

## License

MIT