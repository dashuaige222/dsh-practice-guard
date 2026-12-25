/**
 * Run one shell command with a timeout and bounded output.
 *
 * Prefers DSH's `ctx.subprocess` service (managed child processes, scrubbed
 * environment, cancellation); falls back to Node's `child_process.exec` when
 * the service is unavailable (e.g. minimal hosts or unit tests).
 */

import { exec } from 'node:child_process'

const MAX_STREAM_BYTES = 64 * 1024

class ShellUnavailableError extends Error {}

function composeOutput(stdout, stderr) {
  const out = String(stdout ?? '').replace(/\s+$/, '')
  const err = String(stderr ?? '').replace(/\s+$/, '')
  if (out !== '' && err !== '') return `${out}\n${err}`
  return out !== '' ? out : err
}

function shellCandidates(platform) {
  if (platform === 'win32') {
    return [
      ['pwsh', ['-NoLogo', '-NoProfile', '-Command']],
      ['powershell', ['-NoLogo', '-NoProfile', '-Command']],
      ['cmd.exe', ['/d', '/s', '/c']],
    ]
  }
  return [
    ['sh', ['-c']],
    ['bash', ['-c']],
  ]
}

async function resolveShell(subprocess, platform, signal) {
  for (const [executable, prefix] of shellCandidates(platform)) {
    try {
      const resolved = await subprocess.resolveExecutable(executable, undefined, signal)
      if (typeof resolved === 'string' && resolved !== '') return { executable: resolved, prefix }
    } catch {
      // try the next shell candidate
    }
  }
  return undefined
}

async function runThroughDsh(subprocess, command, { cwd, timeoutMs, signal, platform }) {
  const shell = await resolveShell(subprocess, platform, signal)
  if (shell === undefined) throw new ShellUnavailableError('no shell executable could be resolved')

  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)
  const onOuterAbort = () => controller.abort()
  if (signal !== undefined) {
    if (signal.aborted) controller.abort()
    else signal.addEventListener('abort', onOuterAbort, { once: true })
  }

  try {
    const handle = subprocess.spawn({
      argv: [shell.executable, ...shell.prefix, command],
      cwd,
      stdio: {
        stdin: 'ignore',
        stdout: { maxBytes: MAX_STREAM_BYTES },
        stderr: { maxBytes: MAX_STREAM_BYTES },
      },
      graceMs: 2_000,
      signal: controller.signal,
    })
    let outcome
    let spawnError
    try {
      outcome = await handle.done
    } catch (error) {
      spawnError = error
    }
    const stdout = handle.collected?.stdout?.readFrom(0)?.text ?? ''
    const stderr = handle.collected?.stderr?.readFrom(0)?.text ?? ''
    const result = {
      exitCode: outcome?.exitCode ?? null,
      signal: outcome?.signal ?? null,
      timedOut,
      output: composeOutput(stdout, stderr),
    }
    if (spawnError !== undefined) result.error = spawnError
    return result
  } finally {
    clearTimeout(timer)
    if (signal !== undefined) signal.removeEventListener('abort', onOuterAbort)
  }
}

function runThroughNode(command, { cwd, timeoutMs, signal, platform }) {
  return new Promise((resolve) => {
    let timedOut = false
    const child = exec(command, {
      cwd,
      timeout: 0,
      maxBuffer: 1024 * 1024,
      windowsHide: true,
      shell: platform === 'win32' ? (process.env.ComSpec || 'cmd.exe') : '/bin/sh',
    }, (error, stdout, stderr) => {
      clearTimeout(timer)
      if (signal !== undefined) signal.removeEventListener('abort', onOuterAbort)
      const result = {
        exitCode: error ? (typeof error.code === 'number' ? error.code : null) : 0,
        signal: timedOut ? 'SIGTERM' : null,
        timedOut,
        output: composeOutput(stdout, stderr),
      }
      if (error && !timedOut && !(signal?.aborted)) result.error = error
      resolve(result)
    })
    const kill = () => { try { child.kill() } catch { /* already gone */ } }
    const timer = setTimeout(() => { timedOut = true; kill() }, timeoutMs)
    const onOuterAbort = () => kill()
    if (signal !== undefined) {
      if (signal.aborted) kill()
      else signal.addEventListener('abort', onOuterAbort, { once: true })
    }
    child.on('error', () => { /* handled by the exec callback */ })
  })
}

/**
 * Run one shell command line and return its exit facts plus captured output.
 * Never throws for ordinary command failures.
 *
 * @param {any} ctx - Cordis context (may expose a `subprocess` service).
 * @param {string} command - shell command line, interpreted by the platform shell.
 * @param {{ cwd: string, timeoutMs: number, signal?: AbortSignal, platform?: NodeJS.Platform }} options
 * @returns {Promise<{ exitCode: number | null, signal: string | null, timedOut: boolean, output: string, error?: unknown }>}
 */
export async function runShellCommand(ctx, command, options) {
  const { cwd, timeoutMs, signal, platform = process.platform } = options
  const subprocess = (typeof ctx?.get === 'function' ? ctx.get('subprocess') : undefined) ?? ctx?.subprocess
  if (subprocess && typeof subprocess.spawn === 'function' && typeof subprocess.resolveExecutable === 'function') {
    try {
      return await runThroughDsh(subprocess, command, { cwd, timeoutMs, signal, platform })
    } catch (error) {
      if (!(error instanceof ShellUnavailableError)) {
        return { exitCode: null, signal: null, timedOut: false, output: '', error }
      }
    }
  }
  return runThroughNode(command, { cwd, timeoutMs, signal, platform })
}

/**
 * Quote one value for the platform shell (used to fill the `{file}` placeholder).
 * @param {string} value
 * @param {NodeJS.Platform} [platform]
 * @returns {string}
 */
export function quoteForShell(value, platform = process.platform) {
  if (platform === 'win32') return `"${String(value).replace(/"/g, '\\"')}"`
  return `'${String(value).replace(/'/g, `'\\''`)}'`
}