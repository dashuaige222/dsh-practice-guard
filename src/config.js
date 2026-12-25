/**
 * Plugin configuration: defaults, validation, and normalization.
 *
 * The plugin deliberately has no runtime dependency on `@deepseek-ai/*`
 * packages: DSH profiles install third-party packages with pnpm
 * (`autoInstallPeers: false`, hoisted linker), so an unresolvable peer import
 * would prevent the whole plugin from loading. Plain objects keep the package
 * self-contained across DSH 0.3.x releases.
 */

export class ConfigError extends Error {
  constructor(message) {
    super(message)
    this.name = 'ConfigError'
  }
}

export const DEFAULT_READ_DENY = Object.freeze([
  '**/.env',
  '**/.env.*',
  '**/secrets/**',
  '**/*.pem',
  '**/*.key',
])

export const DEFAULT_WRITE_DENY = Object.freeze([
  '**/migrations/**',
  '**/src/gen/**',
])

export const DEFAULT_FORMAT_TIMEOUT_MS = 15_000
export const DEFAULT_STOP_CHECK_TIMEOUT_MS = 120_000
export const DEFAULT_STOP_CHECK_MAX_RETRIES = 3

function expectBoolean(value, field) {
  if (typeof value !== 'boolean') throw new ConfigError(`配置项 ${field} 必须是 true 或 false`)
  return value
}

function expectStringArray(value, field) {
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) {
    throw new ConfigError(`配置项 ${field} 必须是字符串数组，例如 ["**/.env"]`)
  }
  return value.map(item => item.trim()).filter(item => item !== '')
}

function expectPositiveInteger(value, field, { min = 1, max = Number.MAX_SAFE_INTEGER } = {}) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new ConfigError(`配置项 ${field} 必须是 >= ${min} 的整数`)
  }
  return value
}

function expectObject(value, field) {
  if (value === undefined || value === null) return {}
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new ConfigError(`配置项 ${field} 必须是一个对象`)
  }
  return value
}

/**
 * Resolve user-supplied config into a complete, validated shape.
 * @param {unknown} raw - config object from the profile patch (may be undefined).
 * @returns {{
 *   enabled: boolean,
 *   readDeny: string[],
 *   writeDeny: string[],
 *   format: { enabled: boolean, active: boolean, command: string, timeoutMs: number },
 *   stopCheck: { enabled: boolean, active: boolean, command: string, timeoutMs: number, maxRetries: number },
 * }}
 */
export function resolveConfig(raw) {
  if (raw === undefined || raw === null) raw = {}
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ConfigError('dsh-practice-guard 的配置必须是一个对象')
  }
  const config = /** @type {Record<string, unknown>} */ (raw)

  const enabled = config.enabled === undefined ? true : expectBoolean(config.enabled, 'enabled')
  const readDeny = config.readDeny === undefined ? [...DEFAULT_READ_DENY] : expectStringArray(config.readDeny, 'readDeny')
  const writeDeny = config.writeDeny === undefined ? [...DEFAULT_WRITE_DENY] : expectStringArray(config.writeDeny, 'writeDeny')

  const formatRaw = expectObject(config.format, 'format')
  const formatEnabled = formatRaw.enabled === undefined ? false : expectBoolean(formatRaw.enabled, 'format.enabled')
  if (formatRaw.command !== undefined && typeof formatRaw.command !== 'string') {
    throw new ConfigError('配置项 format.command 必须是字符串，可用 {file} 代表被修改的文件')
  }
  const formatCommand = (formatRaw.command ?? '').trim()
  const formatTimeoutMs = formatRaw.timeoutMs === undefined
    ? DEFAULT_FORMAT_TIMEOUT_MS
    : expectPositiveInteger(formatRaw.timeoutMs, 'format.timeoutMs', { max: 600_000 })

  const stopRaw = expectObject(config.stopCheck, 'stopCheck')
  const stopEnabled = stopRaw.enabled === undefined ? true : expectBoolean(stopRaw.enabled, 'stopCheck.enabled')
  if (stopRaw.command !== undefined && typeof stopRaw.command !== 'string') {
    throw new ConfigError('配置项 stopCheck.command 必须是字符串（在 shell 里执行的检查命令）')
  }
  const stopCommand = (stopRaw.command ?? '').trim()
  const stopTimeoutMs = stopRaw.timeoutMs === undefined
    ? DEFAULT_STOP_CHECK_TIMEOUT_MS
    : expectPositiveInteger(stopRaw.timeoutMs, 'stopCheck.timeoutMs', { max: 3_600_000 })
  const maxRetries = stopRaw.maxRetries === undefined
    ? DEFAULT_STOP_CHECK_MAX_RETRIES
    : expectPositiveInteger(stopRaw.maxRetries, 'stopCheck.maxRetries', { max: 20 })

  return {
    enabled,
    readDeny,
    writeDeny,
    format: {
      enabled: formatEnabled,
      active: formatEnabled && formatCommand !== '',
      command: formatCommand,
      timeoutMs: formatTimeoutMs,
    },
    stopCheck: {
      enabled: stopEnabled,
      active: stopEnabled && stopCommand !== '',
      command: stopCommand,
      timeoutMs: stopTimeoutMs,
      maxRetries,
    },
  }
}