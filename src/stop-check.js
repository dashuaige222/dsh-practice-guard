/**
 * Stop-time check gate: the DSH counterpart of a Claude Code `Stop` hook.
 *
 * When a turn that changed files is about to close, the configured check
 * command runs. A non-zero exit steers the agent back to work with the
 * failure output; the number of consecutive steers is capped by
 * `stopCheck.maxRetries`.
 */
import { randomUUID } from 'node:crypto'
import { runShellCommand } from './runner.js'
import { MUTATING_TOOLS, cwdOfAgent } from './paths.js'

/** Message source kind for guard-authored steering messages (extensible per dsh-llm). */
export const GUARD_SOURCE_KIND = 'practice-guard'
/** How many trailing characters of check output are sent back to the model. */
export const MAX_OUTPUT_TAIL_CHARS = 3_500

/**
 * Build an immutable user-role steering message without importing dsh-llm.
 * Shape matches `createUserMessage({ content, source })`: `{ role, id, content, source }`.
 * @param {string} text
 */
export function createGuardMessage(text) {
  return Object.freeze({
    role: 'user',
    id: randomUUID(),
    content: Object.freeze([Object.freeze({ type: 'text', text })]),
    source: Object.freeze({ kind: GUARD_SOURCE_KIND }),
  })
}

/** Keep the tail of a long string (the part closest to the failure). */
export function tailText(text, limit = MAX_OUTPUT_TAIL_CHARS) {
  const value = String(text ?? '')
  if (value.length <= limit) return value
  return `…(前文已截断)\n${value.slice(-limit)}`
}

/**
 * Per-session progress for the current turn.
 * Keyed by the Session object (WeakMap: no cleanup needed when a session goes away).
 */
export class TurnTracker {
  constructor() {
    this.sessions = new WeakMap()
  }

  /** Reset attempts/change flag when a new turn starts. */
  startTurn(session, turn) {
    this.sessions.set(session, {
      turn,
      attempts: 0,
      mutated: false,
      exhaustedNotified: false,
      lastOutput: '',
      lastExitCode: null,
    })
  }

  /** Drop state when a turn ends. */
  endTurn(session) {
    this.sessions.delete(session)
  }

  /** Remember that the turn changed at least one file via a mutating tool. */
  noteToolResult(session, toolName, isError) {
    const state = this.sessions.get(session)
    if (state === undefined) return
    if (!isError && MUTATING_TOOLS.has(toolName)) state.mutated = true
  }

  /** @returns {ReturnType<TurnTracker['startTurn']> | undefined} */
  get(session) {
    return this.sessions.get(session)
  }
}

function exitSummary(result, timeoutMs) {
  if (result.timedOut === true) return `超时（超过 ${timeoutMs}ms 被终止）`
  if (typeof result.exitCode === 'number') return `退出码 ${result.exitCode}`
  if (result.error !== undefined) {
    const message = result.error instanceof Error ? result.error.message : String(result.error)
    return `命令无法运行：${message}`
  }
  return '进程被信号终止'
}

export function buildFailureMessage({ command, result, outputTail, attempt, maxRetries, timeoutMs }) {
  return [
    `[practice-guard] 停止前检查未通过（第 ${attempt}/${maxRetries} 次）。`,
    `命令：\`${command}\``,
    `结果：${exitSummary(result, timeoutMs)}`,
    '输出（末尾节选）：',
    outputTail === '' ? '(无输出)' : outputTail,
    '请根据上面的报错继续修复，修完再结束；不要只描述问题而不动手修复。',
  ].join('\n')
}

export function buildExhaustedMessage({ command, maxRetries, lastOutput, lastExitCode }) {
  const lines = [
    `[practice-guard] 检查 \`${command}\` 已连续 ${maxRetries} 次未通过，门禁不再自动重试。`,
    '请停止修改，直接向用户如实报告：检查仍未通过' + (typeof lastExitCode === 'number' ? `（退出码 ${lastExitCode}）` : '') + '，并附上下面的报错摘要：',
    lastOutput === '' ? '(无输出)' : lastOutput,
  ]
  return lines.join('\n')
}

/**
 * Decide what to do when an agent is about to stop.
 *
 * @param {{ agent?: any, turn?: number, signal?: AbortSignal }} payload - `agent/turn-stopping` payload.
 * @param {any} ctx - Cordis context.
 * @param {{
 *   tracker: TurnTracker,
 *   config: ReturnType<import('./config.js').resolveConfig>,
 *   run?: typeof runShellCommand,
 *   cwdOf?: (agent: any) => string | undefined,
 * }} options
 * @returns {Promise<{ action: string, attempt?: number, exitCode?: number | null }>}
 */
export async function handleTurnStopping(payload, ctx, options) {
  const { agent, turn, signal } = payload ?? {}
  const { tracker, config } = options
  const run = options.run ?? runShellCommand
  const resolveCwd = options.cwdOf ?? (target => cwdOfAgent(ctx, target))

  const stop = config.stopCheck
  if (!stop.enabled || !stop.active) return { action: 'disabled' }

  const session = agent?.session
  const state = session === undefined ? undefined : tracker.get(session)
  if (state === undefined || state.turn !== turn) return { action: 'no-turn-state' }
  if (!state.mutated) return { action: 'no-changes' }

  const cwd = resolveCwd(agent)
  if (typeof cwd !== 'string' || cwd === '') return { action: 'no-cwd' }

  const steerAvailable = typeof agent?.steer === 'function'

  if (state.attempts >= stop.maxRetries) {
    if (!state.exhaustedNotified && steerAvailable) {
      state.exhaustedNotified = true
      agent.steer(createGuardMessage(buildExhaustedMessage({
        command: stop.command,
        maxRetries: stop.maxRetries,
        lastOutput: state.lastOutput,
        lastExitCode: state.lastExitCode,
      })))
      return { action: 'exhausted-steer' }
    }
    return { action: 'exhausted' }
  }

  const result = await run(ctx, stop.command, { cwd, timeoutMs: stop.timeoutMs, signal })
  if (result.exitCode === 0) return { action: 'pass', exitCode: 0 }

  state.attempts += 1
  state.lastOutput = tailText(result.output)
  state.lastExitCode = result.exitCode
  if (!steerAvailable) return { action: 'failed-no-steer', attempt: state.attempts, exitCode: result.exitCode }

  agent.steer(createGuardMessage(buildFailureMessage({
    command: stop.command,
    result,
    outputTail: state.lastOutput,
    attempt: state.attempts,
    maxRetries: stop.maxRetries,
    timeoutMs: stop.timeoutMs,
  })))
  return { action: 'steer', attempt: state.attempts, exitCode: result.exitCode }
}