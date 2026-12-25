/**
 * dsh-practice-guard — deterministic guardrails for DeepSeek Harness.
 *
 * Wires three enforcement points plus one bundled skill:
 *   1. `tools/pre-execute`     — deny reads/writes on protected paths
 *   2. `tools/post-execute`    — format edited files (optional command)
 *   3. `agent/turn-stopping`   — run the check command; steer back on failure
 *   4. `ctx.skills` provider   — bundled `dsh-best-practices` skill
 *
 * Extension points verified against DSH 0.3.0-rc.4.
 */
import { resolveConfig } from './config.js'
import { evaluatePreToolCall } from './policy.js'
import { cwdOfAgent, extractToolPaths, toWorkspacePath } from './paths.js'
import { quoteForShell, runShellCommand } from './runner.js'
import { TurnTracker, handleTurnStopping } from './stop-check.js'
import { registerBestPracticesSkill } from './skill.js'

/** Cordis plugin name. */
export const name = 'practice-guard'

/**
 * Services required before `apply()` runs. Cordis throws when a plugin reads
 * a service it did not inject, so every service this plugin touches is listed:
 *   - `skills`            — bundled skill provider registration
 *   - `subprocess`        — run the check / formatter commands
 *   - `workingDirectory`  — live session working directory for path matching
 */
export const inject = ['skills', 'subprocess', 'workingDirectory']

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Run the optional formatter for every file a successful edit/write/patch touched.
 * Failures are logged, never turned into tool failures.
 */
async function formatTouchedFiles(ctx, exec, config) {
  const info = extractToolPaths(exec.name, exec.arguments)
  if (!info || info.mode !== 'write') return
  const cwd = cwdOfAgent(ctx, exec.agent)
  if (cwd === undefined) return

  for (const rawPath of info.paths) {
    const resolved = toWorkspacePath(cwd, rawPath)
    if (resolved.outside || resolved.rel === undefined) continue
    const quoted = quoteForShell(resolved.rel)
    const command = config.format.command.includes('{file}')
      ? config.format.command.replaceAll('{file}', quoted)
      : `${config.format.command} ${quoted}`
    const result = await runShellCommand(ctx, command, {
      cwd,
      timeoutMs: config.format.timeoutMs,
      signal: exec.signal,
    })
    if (result.exitCode !== 0 || result.timedOut) {
      ctx.logger?.warn?.(`practice-guard: 格式化 ${resolved.rel} 失败（退出码 ${String(result.exitCode)}）。命令：${command}`)
    }
  }
}

/**
 * Mount the plugin.
 * @param {any} ctx - Cordis context (events, logger, get(), skills).
 * @param {unknown} rawConfig - user config from the profile patch.
 */
export function apply(ctx, rawConfig) {
  const config = resolveConfig(rawConfig)
  if (!config.enabled) {
    ctx.logger?.info?.('practice-guard: 已在配置中停用（enabled: false）')
    return
  }

  registerBestPracticesSkill(ctx)

  const tracker = new TurnTracker()

  // 1) Hard gate before dispatch: protected reads/writes are denied outright.
  ctx.on('tools/pre-execute', async (exec, next) => {
    try {
      const cwd = cwdOfAgent(ctx, exec.agent)
      const verdict = evaluatePreToolCall(exec, { config, cwd })
      if (verdict !== undefined) {
        ctx.logger?.info?.(`practice-guard: 已拦截 ${exec.name}，原因：${verdict.reason}`)
        return verdict
      }
    } catch (error) {
      // Fail open on internal errors: a bug in the guard must not brick every tool call.
      ctx.logger?.warn?.(`practice-guard: pre-execute 检查出错，已放行：${errorMessage(error)}`)
    }
    return next()
  })

  // 2) After a successful write, optionally run the configured formatter.
  if (config.format.active) {
    ctx.on('tools/post-execute', async (exec, result, next) => {
      const decision = await next()
      if (decision.kind === 'accept' && result?.isError !== true) {
        try {
          await formatTouchedFiles(ctx, exec, config)
        } catch (error) {
          ctx.logger?.warn?.(`practice-guard: 格式化失败：${errorMessage(error)}`)
        }
      }
      return decision
    })
  }

  // 3) Track turns and which turns changed files.
  ctx.on('session/event', (session, event) => {
    if (event?.type === 'turn/start') tracker.startTurn(session, event.data?.turn)
    else if (event?.type === 'turn/end') tracker.endTurn(session)
  })
  ctx.on('session/disposed', (session) => {
    tracker.endTurn(session)
  })
  ctx.on('tools/result', (exec, result) => {
    const session = exec?.agent?.session
    if (session === undefined) return
    tracker.noteToolResult(session, exec.name, result?.isError === true)
  })

  // 4) Stop gate: run the check command before the turn closes; steer on failure.
  ctx.on('agent/turn-stopping', async (payload) => {
    try {
      const outcome = await handleTurnStopping(payload, ctx, { tracker, config })
      if (outcome.action === 'steer') {
        ctx.logger?.info?.(`practice-guard: 检查未通过（退出码 ${String(outcome.exitCode)}），已把报错退回给模型继续修复（第 ${outcome.attempt}/${config.stopCheck.maxRetries} 次）`)
      } else if (outcome.action === 'exhausted-steer') {
        ctx.logger?.warn?.(`practice-guard: 检查已连续 ${config.stopCheck.maxRetries} 次未通过，已停止自动重试，让模型向用户汇报`)
      }
    } catch (error) {
      ctx.logger?.warn?.(`practice-guard: turn-stopping 检查出错，已放行结束：${errorMessage(error)}`)
    }
  })

  const summary = [
    `readDeny ${config.readDeny.length} 条`,
    `writeDeny ${config.writeDeny.length} 条`,
    config.format.active ? '改后格式化 开' : '改后格式化 关',
    config.stopCheck.active ? `结束前检查 开（最多 ${config.stopCheck.maxRetries} 次）` : '结束前检查 关（未配置 stopCheck.command）',
  ].join('，')
  ctx.logger?.info?.(`practice-guard: 已启用（${summary}）`)
}