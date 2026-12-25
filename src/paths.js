/**
 * Tool-call path extraction and workspace-relative path helpers.
 */
import path from 'node:path'

/** Tools whose arguments name a file to read. */
export const READ_TOOLS = new Set(['read', 'read_image'])
/** Tools whose arguments name a file to create or modify. */
export const WRITE_TOOLS = new Set(['edit', 'write'])
/** Patch tool (one call may touch several files). */
export const PATCH_TOOLS = new Set(['apply_patch'])
/** Tools that can change workspace files (used to decide whether a stop check runs). */
export const MUTATING_TOOLS = new Set([...WRITE_TOOLS, ...PATCH_TOOLS])

function pickSinglePath(args) {
  if (!args || typeof args !== 'object') return undefined
  for (const key of ['file_path', 'filePath', 'path']) {
    const value = args[key]
    if (typeof value === 'string' && value.trim() !== '') return value.trim()
  }
  return undefined
}

/**
 * Extract the file paths named by one `apply_patch` call.
 * The patch format marks each file with `*** Add File: <path>`,
 * `*** Update File: <path>`, `*** Delete File: <path>` or `*** Move to: <path>`.
 * @param {unknown} input - the patch text.
 * @returns {string[]} unique paths in the order they appear.
 */
export function parsePatchPaths(input) {
  if (typeof input !== 'string') return []
  const paths = []
  const seen = new Set()
  for (const line of input.split(/\r?\n/)) {
    const match = /^\*\*\*\s+(?:Add File|Update File|Delete File|Move to):\s*(.+?)\s*$/.exec(line)
    if (!match) continue
    let target = match[1]
    // Some tools wrap the path in backticks or quotes; strip a matching pair.
    if (target.length >= 2 && ((target.startsWith('`') && target.endsWith('`')) || (target.startsWith('"') && target.endsWith('"')))) {
      target = target.slice(1, -1).trim()
    }
    if (target === '' || seen.has(target)) continue
    seen.add(target)
    paths.push(target)
  }
  return paths
}

/**
 * Classify a tool call and list the paths it touches.
 * @param {string} toolName - DSH tool name (e.g. `read`, `edit`, `write`, `apply_patch`).
 * @param {unknown} args - parsed tool arguments.
 * @returns {{ mode: 'read' | 'write', paths: string[] } | undefined}
 */
export function extractToolPaths(toolName, args) {
  if (typeof toolName !== 'string') return undefined
  if (READ_TOOLS.has(toolName)) {
    const file = pickSinglePath(args)
    return file === undefined ? undefined : { mode: 'read', paths: [file] }
  }
  if (WRITE_TOOLS.has(toolName)) {
    const file = pickSinglePath(args)
    return file === undefined ? undefined : { mode: 'write', paths: [file] }
  }
  if (PATCH_TOOLS.has(toolName)) {
    const input = args && typeof args === 'object' ? args.input : undefined
    const paths = parsePatchPaths(input)
    return paths.length === 0 ? undefined : { mode: 'write', paths }
  }
  return undefined
}

/**
 * Resolve a tool-supplied path against the session working directory.
 * @param {string} cwd - absolute workspace directory.
 * @param {string} filePath - path from the tool arguments (relative or absolute).
 * @returns {{ rel: string | undefined, outside: boolean, abs: string }}
 */
export function toWorkspacePath(cwd, filePath) {
  const abs = path.isAbsolute(filePath) ? path.normalize(filePath) : path.resolve(cwd, filePath)
  const rel = path.relative(cwd, abs)
  if (rel === '') return { rel: '.', outside: false, abs }
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    return { rel: undefined, outside: true, abs }
  }
  return { rel: rel.split(path.sep).join('/'), outside: false, abs }
}

/**
 * Current working directory for one agent: the live working directory service
 * when present, otherwise the session header's original cwd.
 * @param {any} ctx - Cordis context.
 * @param {any} agent - DSH agent (may be undefined for non-agent calls).
 * @returns {string | undefined}
 */
export function cwdOfAgent(ctx, agent) {
  const session = agent?.session
  if (!session) return undefined
  try {
    const service = ctx?.workingDirectory
      ?? (typeof ctx?.get === 'function' ? ctx.get('workingDirectory') : undefined)
    const current = service?.get?.(session)
    if (typeof current === 'string' && current !== '') return current
  } catch {
    // fall back to the session header below
  }
  const headerCwd = session.header?.cwd
  return typeof headerCwd === 'string' && headerCwd !== '' ? headerCwd : undefined
}