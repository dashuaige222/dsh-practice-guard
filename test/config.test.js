import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  ConfigError,
  DEFAULT_READ_DENY,
  DEFAULT_WRITE_DENY,
  resolveConfig,
} from '../src/config.js'

test('defaults are applied when no config is given', () => {
  const config = resolveConfig(undefined)
  assert.equal(config.enabled, true)
  assert.deepEqual(config.readDeny, [...DEFAULT_READ_DENY])
  assert.deepEqual(config.writeDeny, [...DEFAULT_WRITE_DENY])
  assert.equal(config.format.enabled, false)
  assert.equal(config.format.active, false)
  assert.equal(config.stopCheck.enabled, true)
  assert.equal(config.stopCheck.active, false)
  assert.equal(config.stopCheck.command, '')
  assert.equal(config.stopCheck.timeoutMs, 120000)
  assert.equal(config.stopCheck.maxRetries, 3)
})

test('stopCheck becomes active once a command is configured', () => {
  const config = resolveConfig({ stopCheck: { command: '  npm run typecheck  ', maxRetries: 5 } })
  assert.equal(config.stopCheck.active, true)
  assert.equal(config.stopCheck.command, 'npm run typecheck')
  assert.equal(config.stopCheck.maxRetries, 5)
})

test('empty arrays disable the matching rule set', () => {
  const config = resolveConfig({ readDeny: [], writeDeny: [] })
  assert.deepEqual(config.readDeny, [])
  assert.deepEqual(config.writeDeny, [])
})

test('format is active only when enabled and command are both set', () => {
  assert.equal(resolveConfig({ format: { command: 'prettier {file}' } }).format.active, false)
  assert.equal(resolveConfig({ format: { enabled: true } }).format.active, false)
  assert.equal(resolveConfig({ format: { enabled: true, command: 'prettier {file}' } }).format.active, true)
})

test('invalid values raise ConfigError with the field name', () => {
  assert.throws(() => resolveConfig({ readDeny: '**/.env' }), /readDeny/)
  assert.throws(() => resolveConfig({ readDeny: [1] }), /readDeny/)
  assert.throws(() => resolveConfig({ enabled: 'yes' }), /enabled/)
  assert.throws(() => resolveConfig({ stopCheck: { maxRetries: 0 } }), /maxRetries/)
  assert.throws(() => resolveConfig({ stopCheck: { timeoutMs: -1 } }), /timeoutMs/)
  assert.throws(() => resolveConfig({ format: { command: 42 } }), /format\.command/)
  assert.throws(() => resolveConfig('nope'), ConfigError)
})