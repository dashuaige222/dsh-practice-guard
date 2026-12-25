import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { resolveConfig } from '../src/config.js'
import { evaluatePreToolCall } from '../src/policy.js'

const cwd = path.resolve('/work/project')
const config = resolveConfig({})

function call(name, args) {
  return { name, arguments: args }
}

test('reading a .env file is denied with an actionable reason', () => {
  const verdict = evaluatePreToolCall(call('read', { file_path: '.env' }), { config, cwd })
  assert.equal(verdict?.kind, 'deny')
  assert.match(verdict.reason, /禁止读取/)
  assert.match(verdict.reason, /\.env/)
  assert.match(verdict.reason, /readDeny/)
  assert.match(verdict.reason, /\*\*\/\.env/)
})

test('nested secret files are denied for read and read_image', () => {
  assert.equal(evaluatePreToolCall(call('read', { file_path: 'config/.env.local' }), { config, cwd })?.kind, 'deny')
  assert.equal(evaluatePreToolCall(call('read', { file_path: 'secrets/token.txt' }), { config, cwd })?.kind, 'deny')
  assert.equal(evaluatePreToolCall(call('read_image', { file_path: 'certs/server.key' }), { config, cwd })?.kind, 'deny')
})

test('editing migration and generated paths is denied', () => {
  const verdict = evaluatePreToolCall(call('edit', { file_path: 'migrations/0001_init.sql' }), { config, cwd })
  assert.equal(verdict?.kind, 'deny')
  assert.match(verdict.reason, /禁止修改/)
  assert.match(verdict.reason, /writeDeny/)
  assert.equal(evaluatePreToolCall(call('write', { file_path: 'src/gen/api.ts', content: '' }), { config, cwd })?.kind, 'deny')
})

test('writing a secret file is denied too', () => {
  const verdict = evaluatePreToolCall(call('write', { file_path: '.env', content: 'KEY=1' }), { config, cwd })
  assert.equal(verdict?.kind, 'deny')
  assert.match(verdict.reason, /readDeny/)
})

test('apply_patch is denied when any touched file is protected', () => {
  const patch = '*** Begin Patch\n*** Update File: src/a.ts\n@@\n+1\n*** Update File: migrations/0002.sql\n@@\n+1\n*** End Patch'
  const verdict = evaluatePreToolCall(call('apply_patch', { input: patch }), { config, cwd })
  assert.equal(verdict?.kind, 'deny')
  assert.match(verdict.reason, /migrations\/0002\.sql/)
})

test('absolute paths inside the workspace are resolved', () => {
  const verdict = evaluatePreToolCall(call('read', { file_path: path.join(cwd, 'secrets', 'a.txt') }), { config, cwd })
  assert.equal(verdict?.kind, 'deny')
})

test('ordinary files and other tools pass through', () => {
  assert.equal(evaluatePreToolCall(call('read', { file_path: 'src/index.js' }), { config, cwd }), undefined)
  assert.equal(evaluatePreToolCall(call('edit', { file_path: 'src/app.ts' }), { config, cwd }), undefined)
  assert.equal(evaluatePreToolCall(call('write', { file_path: 'README.md' }), { config, cwd }), undefined)
  assert.equal(evaluatePreToolCall(call('pwsh', { command: 'Get-ChildItem' }), { config, cwd }), undefined)
  assert.equal(evaluatePreToolCall(call('grep', { pattern: 'SECRET' }), { config, cwd }), undefined)
})

test('paths outside the workspace and missing cwd are not judged', () => {
  assert.equal(evaluatePreToolCall(call('read', { file_path: '../other/.env' }), { config, cwd }), undefined)
  assert.equal(evaluatePreToolCall(call('read', { file_path: '.env' }), { config, cwd: undefined }), undefined)
})

test('emptying a rule list disables that rule set', () => {
  const relaxed = resolveConfig({ readDeny: [], writeDeny: [] })
  assert.equal(evaluatePreToolCall(call('read', { file_path: '.env' }), { config: relaxed, cwd }), undefined)
  assert.equal(evaluatePreToolCall(call('edit', { file_path: 'migrations/1.sql' }), { config: relaxed, cwd }), undefined)
})