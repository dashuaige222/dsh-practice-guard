import { test } from 'node:test'
import assert from 'node:assert/strict'
import { resolveConfig } from '../src/config.js'
import {
  GUARD_SOURCE_KIND,
  TurnTracker,
  createGuardMessage,
  handleTurnStopping,
  tailText,
} from '../src/stop-check.js'

const CWD = '/work/project'

function makeAgent() {
  const session = { header: { cwd: CWD } }
  const steered = []
  const agent = {
    session,
    steer(message) { steered.push(message) },
  }
  return { agent, session, steered }
}

function failingRun(exitCode = 1, output = 'src/a.ts(3,5): error TS2322: Type string is not assignable to type number.') {
  const calls = []
  const run = async (_ctx, command, options) => {
    calls.push({ command, options })
    return { exitCode, signal: null, timedOut: false, output }
  }
  run.calls = calls
  return run
}

test('createGuardMessage matches the UserMessage shape and is immutable', () => {
  const message = createGuardMessage('hello')
  assert.equal(message.role, 'user')
  assert.equal(typeof message.id, 'string')
  assert.ok(message.id.length > 0)
  assert.deepEqual(message.source, { kind: GUARD_SOURCE_KIND })
  assert.deepEqual(message.content, [{ type: 'text', text: 'hello' }])
  assert.equal(Object.isFrozen(message), true)
  assert.equal(Object.isFrozen(message.content), true)
})

test('tailText keeps the end of long output', () => {
  assert.equal(tailText('short', 10), 'short')
  const long = 'x'.repeat(50)
  const tail = tailText(long, 10)
  assert.ok(tail.endsWith('x'.repeat(10)))
  assert.ok(tail.length < long.length + 20)
})

test('skips when disabled, unconfigured, no changes, or no turn state', async () => {
  const { agent, session } = makeAgent()
  const run = failingRun()
  const tracker = new TurnTracker()
  tracker.startTurn(session, 1)

  const disabled = resolveConfig({ stopCheck: { enabled: false, command: 'npm test' } })
  assert.equal((await handleTurnStopping({ agent, turn: 1 }, undefined, { tracker, config: disabled, run, cwdOf: () => CWD })).action, 'disabled')

  const unconfigured = resolveConfig({})
  assert.equal((await handleTurnStopping({ agent, turn: 1 }, undefined, { tracker, config: unconfigured, run, cwdOf: () => CWD })).action, 'disabled')

  const config = resolveConfig({ stopCheck: { command: 'npm test' } })
  assert.equal((await handleTurnStopping({ agent, turn: 1 }, undefined, { tracker, config, run, cwdOf: () => CWD })).action, 'no-changes')

  tracker.noteToolResult(session, 'edit', false)
  assert.equal((await handleTurnStopping({ agent, turn: 2 }, undefined, { tracker, config, run, cwdOf: () => CWD })).action, 'no-turn-state')
  assert.equal(run.calls.length, 0)
})

test('a failing check steers the agent back with the error output', async () => {
  const { agent, session, steered } = makeAgent()
  const tracker = new TurnTracker()
  tracker.startTurn(session, 1)
  tracker.noteToolResult(session, 'edit', false)
  const config = resolveConfig({ stopCheck: { command: 'npm run typecheck' } })
  const run = failingRun(2, 'error TS2322')

  const outcome = await handleTurnStopping({ agent, turn: 1 }, undefined, { tracker, config, run, cwdOf: () => CWD })
  assert.equal(outcome.action, 'steer')
  assert.equal(outcome.attempt, 1)
  assert.equal(outcome.exitCode, 2)
  assert.equal(run.calls[0].command, 'npm run typecheck')
  assert.equal(run.calls[0].options.cwd, CWD)

  assert.equal(steered.length, 1)
  const text = steered[0].content[0].text
  assert.match(text, /未通过/)
  assert.match(text, /1\/3/)
  assert.match(text, /npm run typecheck/)
  assert.match(text, /退出码 2/)
  assert.match(text, /error TS2322/)
  assert.equal(steered[0].source.kind, GUARD_SOURCE_KIND)
})

test('a passing check does not steer', async () => {
  const { agent, session, steered } = makeAgent()
  const tracker = new TurnTracker()
  tracker.startTurn(session, 1)
  tracker.noteToolResult(session, 'write', false)
  const config = resolveConfig({ stopCheck: { command: 'npm test' } })
  const run = failingRun(0, 'ok')
  const outcome = await handleTurnStopping({ agent, turn: 1 }, undefined, { tracker, config, run, cwdOf: () => CWD })
  assert.equal(outcome.action, 'pass')
  assert.equal(steered.length, 0)
})

test('failed non-mutating tool calls or errored edits do not mark the turn as changed', async () => {
  const { agent, session, steered } = makeAgent()
  const tracker = new TurnTracker()
  tracker.startTurn(session, 1)
  tracker.noteToolResult(session, 'edit', true) // failed edit
  tracker.noteToolResult(session, 'read', false)
  const config = resolveConfig({ stopCheck: { command: 'npm test' } })
  const run = failingRun()
  const outcome = await handleTurnStopping({ agent, turn: 1 }, undefined, { tracker, config, run, cwdOf: () => CWD })
  assert.equal(outcome.action, 'no-changes')
  assert.equal(steered.length, 0)
})

test('retries stop at maxRetries and then ask the model to report honestly', async () => {
  const { agent, session, steered } = makeAgent()
  const tracker = new TurnTracker()
  tracker.startTurn(session, 1)
  tracker.noteToolResult(session, 'edit', false)
  const config = resolveConfig({ stopCheck: { command: 'npm test', maxRetries: 2 } })
  const run = failingRun(1, '2 tests failed')

  const first = await handleTurnStopping({ agent, turn: 1 }, undefined, { tracker, config, run, cwdOf: () => CWD })
  const second = await handleTurnStopping({ agent, turn: 1 }, undefined, { tracker, config, run, cwdOf: () => CWD })
  const third = await handleTurnStopping({ agent, turn: 1 }, undefined, { tracker, config, run, cwdOf: () => CWD })
  const fourth = await handleTurnStopping({ agent, turn: 1 }, undefined, { tracker, config, run, cwdOf: () => CWD })

  assert.equal(first.action, 'steer')
  assert.equal(second.action, 'steer')
  assert.equal(third.action, 'exhausted-steer')
  assert.equal(fourth.action, 'exhausted')
  assert.equal(run.calls.length, 2)
  assert.equal(steered.length, 3)
  assert.match(steered[2].content[0].text, /如实报告/)
  assert.match(steered[2].content[0].text, /2 tests failed/)
})

test('timeout is reported as a failure with a timeout reason', async () => {
  const { agent, session, steered } = makeAgent()
  const tracker = new TurnTracker()
  tracker.startTurn(session, 1)
  tracker.noteToolResult(session, 'apply_patch', false)
  const config = resolveConfig({ stopCheck: { command: 'npm test', timeoutMs: 5000 } })
  const run = async () => ({ exitCode: null, signal: 'SIGTERM', timedOut: true, output: '' })
  const outcome = await handleTurnStopping({ agent, turn: 1 }, undefined, { tracker, config, run, cwdOf: () => CWD })
  assert.equal(outcome.action, 'steer')
  assert.match(steered[0].content[0].text, /超时/)
  assert.match(steered[0].content[0].text, /5000ms/)
})

test('a new turn resets attempts', async () => {
  const { agent, session } = makeAgent()
  const tracker = new TurnTracker()
  tracker.startTurn(session, 1)
  tracker.noteToolResult(session, 'edit', false)
  const config = resolveConfig({ stopCheck: { command: 'npm test', maxRetries: 1 } })
  const run = failingRun()
  await handleTurnStopping({ agent, turn: 1 }, undefined, { tracker, config, run, cwdOf: () => CWD })
  tracker.startTurn(session, 2)
  tracker.noteToolResult(session, 'edit', false)
  const outcome = await handleTurnStopping({ agent, turn: 2 }, undefined, { tracker, config, run, cwdOf: () => CWD })
  assert.equal(outcome.action, 'steer')
  assert.equal(outcome.attempt, 1)
})