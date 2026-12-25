import { test } from 'node:test'
import assert from 'node:assert/strict'
import { quoteForShell, runShellCommand } from '../src/runner.js'

function fakeCollect(text) {
  return { readFrom: () => ({ text, nextOffset: text.length, lossy: false }) }
}

test('uses ctx.subprocess when available and builds a shell argv', async () => {
  const spawned = []
  let resolved = []
  const subprocess = {
    async resolveExecutable(name) {
      resolved.push(name)
      if (name === 'pwsh') return 'C:/Program Files/PowerShell/7/pwsh.exe'
      throw new Error('not found')
    },
    spawn(spec) {
      spawned.push(spec)
      return {
        done: Promise.resolve({ exitCode: 3, signal: null }),
        collected: { stdout: fakeCollect('stdout tail'), stderr: fakeCollect('stderr tail') },
      }
    },
  }
  const ctx = { get: (name) => (name === 'subprocess' ? subprocess : undefined) }

  const result = await runShellCommand(ctx, 'npm test', { cwd: 'C:/proj', timeoutMs: 5000, platform: 'win32' })

  assert.equal(result.exitCode, 3)
  assert.equal(result.signal, null)
  assert.equal(result.timedOut, false)
  assert.equal(result.output, 'stdout tail\nstderr tail')
  assert.deepEqual(resolved, ['pwsh'])
  assert.equal(spawned.length, 1)
  assert.deepEqual(spawned[0].argv, ['C:/Program Files/PowerShell/7/pwsh.exe', '-NoLogo', '-NoProfile', '-Command', 'npm test'])
  assert.equal(spawned[0].cwd, 'C:/proj')
  assert.deepEqual(spawned[0].stdio, {
    stdin: 'ignore',
    stdout: { maxBytes: 65536 },
    stderr: { maxBytes: 65536 },
  })
  assert.equal(spawned[0].graceMs, 2000)
  assert.ok(spawned[0].signal instanceof AbortSignal)
})

test('falls through shell candidates on posix', async () => {
  const tried = []
  const subprocess = {
    async resolveExecutable(name) {
      tried.push(name)
      if (name === 'sh') throw new Error('missing')
      return '/bin/bash'
    },
    spawn(spec) {
      return {
        done: Promise.resolve({ exitCode: 0, signal: null }),
        collected: { stdout: fakeCollect('ok'), stderr: fakeCollect('') },
      }
    },
  }
  const ctx = { get: () => subprocess }
  const result = await runShellCommand(ctx, 'npm test', { cwd: '/proj', timeoutMs: 5000, platform: 'linux' })
  assert.equal(result.exitCode, 0)
  assert.deepEqual(tried, ['sh', 'bash'])
})

test('aborts the subprocess and reports timedOut', async () => {
  let sawAbort = false
  const subprocess = {
    async resolveExecutable() { return '/bin/sh' },
    spawn(spec) {
      return {
        done: new Promise((resolve) => {
          spec.signal.addEventListener('abort', () => {
            sawAbort = true
            resolve({ exitCode: null, signal: 'SIGTERM' })
          })
        }),
        collected: { stdout: fakeCollect(''), stderr: fakeCollect('') },
      }
    },
  }
  const ctx = { get: () => subprocess }
  const started = Date.now()
  const result = await runShellCommand(ctx, 'sleep 100', { cwd: '/proj', timeoutMs: 60, platform: 'linux' })
  assert.equal(result.timedOut, true)
  assert.equal(sawAbort, true)
  assert.equal(result.exitCode, null)
  assert.ok(Date.now() - started < 2000)
})

test('falls back to node child_process when no subprocess service exists', async () => {
  const ok = await runShellCommand({}, 'node -e "process.exit(0)"', { cwd: process.cwd(), timeoutMs: 15000 })
  assert.equal(ok.exitCode, 0)
  assert.equal(ok.timedOut, false)

  const bad = await runShellCommand({}, 'node -e "process.exit(4)"', { cwd: process.cwd(), timeoutMs: 15000 })
  assert.equal(bad.exitCode, 4)
})

test('fallback also runs when no shell executable can be resolved', async () => {
  const subprocess = {
    async resolveExecutable() { throw new Error('no shells here') },
    spawn() { throw new Error('should not be called') },
  }
  const result = await runShellCommand({ get: () => subprocess }, 'node -e "process.exit(0)"', { cwd: process.cwd(), timeoutMs: 15000 })
  assert.equal(result.exitCode, 0)
})

test('quoteForShell quotes per platform', () => {
  assert.equal(quoteForShell('src/a.ts', 'win32'), '"src/a.ts"')
  assert.equal(quoteForShell('src/a.ts', 'linux'), "'src/a.ts'")
  assert.equal(quoteForShell("it's.ts", 'linux'), "'it'\\''s.ts'")
})