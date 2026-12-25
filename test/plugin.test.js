import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { apply, inject, name } from '../src/index.js'

function createFakeCtx() {
  const listeners = new Map()
  const providers = []
  const logs = { info: [], warn: [] }
  const ctx = {
    logger: {
      info: (message) => logs.info.push(String(message)),
      warn: (message) => logs.warn.push(String(message)),
    },
    on(event, fn) {
      if (!listeners.has(event)) listeners.set(event, [])
      listeners.get(event).push(fn)
    },
    get() { return undefined },
    skills: {
      registerProvider(create) {
        providers.push(create({ signal: new AbortController().signal, invalidate() {} }))
        return () => {}
      },
    },
  }
  return { ctx, listeners, providers, logs }
}

function firstListener(listeners, event) {
  const list = listeners.get(event) ?? []
  assert.equal(list.length, 1, `expected exactly one listener for ${event}`)
  return list[0]
}

test('plugin exports its Cordis identity', () => {
  assert.equal(name, 'practice-guard')
  assert.deepEqual(inject, ['skills', 'subprocess', 'workingDirectory'])
})

test('apply registers the bundled best-practices skill', async () => {
  const { ctx, providers } = createFakeCtx()
  apply(ctx, undefined)
  assert.equal(providers.length, 1)

  const candidates = await providers[0].list({})
  assert.equal(candidates.length, 1)
  assert.equal(candidates[0].name, 'dsh-best-practices')
  assert.equal(candidates[0].source, 'bundled')
  assert.match(candidates[0].description, /AGENTS\.md/)

  const definition = await providers[0].get(candidates[0], {})
  assert.equal(definition.name, 'dsh-best-practices')
  assert.match(definition.content, /DSH 最佳实践/)
  assert.match(definition.content, /stopCheck/)
})

test('disabled config wires nothing and registers no skill', () => {
  const { ctx, listeners, providers } = createFakeCtx()
  apply(ctx, { enabled: false })
  assert.equal(listeners.size, 0)
  assert.equal(providers.length, 0)
})

test('pre-execute denies protected reads and defers ordinary calls', async () => {
  const { ctx, listeners } = createFakeCtx()
  apply(ctx, undefined)
  const pre = firstListener(listeners, 'tools/pre-execute')

  const cwd = path.resolve(os.tmpdir(), 'guard-workspace')
  const agent = { session: { header: { cwd } } }

  let nextCalled = false
  const next = async () => { nextCalled = true; return { kind: 'allow' } }

  const denied = await pre({ name: 'read', arguments: { file_path: '.env' }, agent }, next)
  assert.equal(denied.kind, 'deny')
  assert.match(denied.reason, /readDeny/)
  assert.equal(nextCalled, false)

  const allowed = await pre({ name: 'read', arguments: { file_path: 'src/index.js' }, agent }, next)
  assert.deepEqual(allowed, { kind: 'allow' })
  assert.equal(nextCalled, true)
})

test('turn-stopping wiring runs the check command and steers the agent', async () => {
  const { ctx, listeners, logs } = createFakeCtx()
  apply(ctx, { stopCheck: { command: 'node -e "process.exit(1)"', maxRetries: 2 } })

  const session = { header: { cwd: process.cwd() } }
  const steered = []
  const agent = { session, steer: (message) => steered.push(message) }

  firstListener(listeners, 'session/event')(session, { type: 'turn/start', data: { turn: 1 } })
  firstListener(listeners, 'tools/result')({ name: 'edit', agent }, { isError: false })

  const stopping = firstListener(listeners, 'agent/turn-stopping')
  await stopping({ agent, turn: 1, signal: AbortSignal.timeout(15000) })

  assert.equal(steered.length, 1)
  assert.equal(steered[0].role, 'user')
  assert.equal(steered[0].source.kind, 'practice-guard')
  assert.match(steered[0].content[0].text, /停止前检查未通过/)
  assert.match(steered[0].content[0].text, /1\/2/)
  assert.ok(logs.info.some(line => line.includes('检查未通过')))
  assert.equal(logs.warn.length, 0)
})

test('post-execute formatter substitutes {file} with the quoted workspace path', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-format-'))
  try {
    const { ctx, listeners } = createFakeCtx()
    const command = 'node -e "require(\'fs\').writeFileSync(\'formatted.txt\', process.argv[1])" {file}'
    apply(ctx, { format: { enabled: true, command } })

    const session = { header: { cwd: dir } }
    const agent = { session }
    const post = firstListener(listeners, 'tools/post-execute')
    const decision = await post(
      { name: 'write', arguments: { file_path: 'src/a.ts' }, agent },
      { isError: false },
      async () => ({ kind: 'accept' }),
    )
    assert.equal(decision.kind, 'accept')
    const written = fs.readFileSync(path.join(dir, 'formatted.txt'), 'utf8')
    assert.equal(written, 'src/a.ts')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})