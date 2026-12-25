/**
 * Minimal, dependency-free glob matcher for workspace-relative POSIX paths.
 *
 * Supported syntax (gitignore-flavoured):
 *   - `*`       matches anything inside one path segment
 *   - `?`       matches one character inside one path segment
 *   - `**`      matches zero or more whole path segments
 *   - pattern without `/`  matches the file name (basename) anywhere in the tree
 *   - pattern with `/`     matches the full path relative to the workspace root
 *   - trailing `/`         is treated as `<pattern>/**`
 */

const segmentCache = new Map()

function escapeRegexChar(ch) {
  return ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function segmentMatches(segmentPattern, segment, caseSensitive) {
  const key = `${caseSensitive ? 's' : 'i'}:${segmentPattern}`
  let regex = segmentCache.get(key)
  if (regex === undefined) {
    let source = ''
    for (const ch of segmentPattern) {
      if (ch === '*') source += '[^/]*'
      else if (ch === '?') source += '[^/]'
      else source += escapeRegexChar(ch)
    }
    regex = new RegExp(`^${source}$`, caseSensitive ? '' : 'i')
    segmentCache.set(key, regex)
  }
  return regex.test(segment)
}

function matchSegments(patternSegments, pathSegments, caseSensitive) {
  const width = pathSegments.length + 1
  const memo = new Map()
  const go = (i, j) => {
    const key = i * width + j
    const cached = memo.get(key)
    if (cached !== undefined) return cached
    let result
    if (i === patternSegments.length) {
      result = j === pathSegments.length
    } else if (patternSegments[i] === '**') {
      result = go(i + 1, j) || (j < pathSegments.length && go(i, j + 1))
    } else if (j === pathSegments.length) {
      result = false
    } else {
      result = segmentMatches(patternSegments[i], pathSegments[j], caseSensitive) && go(i + 1, j + 1)
    }
    memo.set(key, result)
    return result
  }
  return go(0, 0)
}

function normalizePath(input) {
  return String(input).replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '')
}

function normalizePattern(input) {
  let pattern = String(input).trim().replace(/\\/g, '/')
  if (pattern === '') return ''
  if (pattern.endsWith('/')) pattern += '**'
  if (pattern.startsWith('./')) pattern = pattern.slice(2)
  pattern = pattern.replace(/^\/+/, '')
  return pattern
}

/**
 * Whether `relPath` matches one glob `pattern`.
 * @param {string} relPath - workspace-relative path (POSIX or Windows separators).
 * @param {string} pattern - glob pattern.
 * @param {{ caseSensitive?: boolean }} [options] - defaults to case-insensitive on win32.
 * @returns {boolean}
 */
export function matchesGlob(relPath, pattern, options = {}) {
  if (typeof relPath !== 'string' || typeof pattern !== 'string') return false
  const caseSensitive = options.caseSensitive ?? (process.platform !== 'win32')
  const normalizedPath = normalizePath(relPath)
  const normalizedPattern = normalizePattern(pattern)
  if (normalizedPattern === '' || normalizedPath === '') return false

  const pathSegments = normalizedPath.split('/').filter(segment => segment !== '' && segment !== '.')
  if (pathSegments.length === 0) return false

  if (!normalizedPattern.includes('/')) {
    return segmentMatches(normalizedPattern, pathSegments[pathSegments.length - 1], caseSensitive)
  }
  const patternSegments = normalizedPattern.split('/').filter(segment => segment !== '')
  return matchSegments(patternSegments, pathSegments, caseSensitive)
}

/**
 * Return the first pattern from `patterns` that matches `relPath`, or undefined.
 * @param {string} relPath - workspace-relative path.
 * @param {readonly string[]} patterns - glob patterns.
 * @param {{ caseSensitive?: boolean }} [options]
 * @returns {string | undefined}
 */
export function findMatch(relPath, patterns, options = {}) {
  for (const pattern of patterns) {
    if (matchesGlob(relPath, pattern, options)) return pattern
  }
  return undefined
}