/**
 * Pure policy evaluation for a pending tool call (no I/O).
 */
import { findMatch } from './glob.js'
import { extractToolPaths, toWorkspacePath } from './paths.js'

function deny(reason) {
  return { kind: 'deny', reason }
}

function readDenyReason(rel, pattern) {
  return `practice-guard 已拦截：禁止读取 "${rel}"（命中 readDeny 规则 "${pattern}"）。`
    + '该文件被列为受保护文件，可能包含密钥或凭据。'
    + '如果用户确实需要访问它，请让用户调整 dsh-practice-guard 插件配置中的 readDeny 规则。'
}

function writeDenyReason(rel, pattern, key) {
  return `practice-guard 已拦截：禁止修改 "${rel}"（命中 ${key} 规则 "${pattern}"）。`
    + '该路径被插件门禁保护，不能通过 edit / write / apply_patch 改动。'
    + '如果用户确实需要修改它，请让用户调整 dsh-practice-guard 插件配置中的相关规则。'
}

/**
 * Evaluate one pending tool call against the deny rules.
 *
 * Enforcement scope:
 *   - read / read_image → checked against `config.readDeny`
 *   - edit / write / apply_patch → checked against `config.writeDeny`, then `config.readDeny`
 *     (a secret file is not writable either)
 *   - paths outside the session workspace and all other tools are not judged here
 *
 * @param {{ name?: string, arguments?: unknown }} exec - the pending tool call.
 * @param {{ config: ReturnType<import('./config.js').resolveConfig>, cwd?: string }} options
 * @returns {{ kind: 'deny', reason: string } | undefined} a deny decision, or undefined to pass through.
 */
export function evaluatePreToolCall(exec, { config, cwd }) {
  if (!exec || typeof exec.name !== 'string') return undefined
  const info = extractToolPaths(exec.name, exec.arguments)
  if (!info || !cwd) return undefined

  const isRead = info.mode === 'read'
  const rules = isRead ? config.readDeny : config.writeDeny
  if (rules.length === 0 && (isRead || config.readDeny.length === 0)) return undefined

  for (const rawPath of info.paths) {
    let resolved
    try {
      resolved = toWorkspacePath(cwd, rawPath)
    } catch {
      continue
    }
    if (resolved.outside || resolved.rel === undefined) continue

    const writeHit = isRead ? undefined : findMatch(resolved.rel, config.writeDeny)
    if (writeHit !== undefined) return deny(writeDenyReason(resolved.rel, writeHit, 'writeDeny'))

    const readHit = findMatch(resolved.rel, config.readDeny)
    if (readHit !== undefined) {
      return deny(isRead ? readDenyReason(resolved.rel, readHit) : writeDenyReason(resolved.rel, readHit, 'readDeny'))
    }
  }
  return undefined
}