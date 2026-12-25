import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { extractToolPaths, parsePatchPaths, toWorkspacePath } from '../src/paths.js'

test('read tools report mode read', () => {
  assert.deepEqual(extractToolPaths('read', { file_path: '.env' }), { mode: 'read', paths: ['.env'] })
  assert.deepEqual(extractToolPaths('read_image', { file_path: 'a.png' }), { mode: 'read', paths: ['a.png'] })
  assert.equal(extractToolPaths('read', {}), undefined)
})

test('edit and write report mode write', () => {
  assert.deepEqual(extractToolPaths('edit', { file_path: 'migrations/001.sql', old_string: 'a', new_string: 'b' }), {
    mode: 'write',
    paths: ['migrations/001.sql'],
  })
  assert.deepEqual(extractToolPaths('write', { file_path: 'src/app.ts', content: 'x' }), {
    mode: 'write',
    paths: ['src/app.ts'],
  })
})

test('apply_patch lists every touched file', () => {
  const patch = [
    '*** Begin Patch',
    '*** Update File: src/a.ts',
    '@@',
    '- old',
    '+ new',
    '*** Add File: src/new file.ts',
    '+ hello',
    '*** Delete File: src/old.ts',
    '*** Update File: src/b.ts',
    '*** Move to: src/c.ts',
    '*** End Patch',
  ].join('\n')
  assert.deepEqual(parsePatchPaths(patch), ['src/a.ts', 'src/new file.ts', 'src/old.ts', 'src/b.ts', 'src/c.ts'])
  assert.deepEqual(extractToolPaths('apply_patch', { input: patch }), {
    mode: 'write',
    paths: ['src/a.ts', 'src/new file.ts', 'src/old.ts', 'src/b.ts', 'src/c.ts'],
  })
  assert.equal(extractToolPaths('apply_patch', { input: 'not a patch' }), undefined)
})

test('unrelated tools are ignored', () => {
  assert.equal(extractToolPaths('pwsh', { command: 'rm -rf /' }), undefined)
  assert.equal(extractToolPaths('grep', { pattern: 'x' }), undefined)
  assert.equal(extractToolPaths(undefined, {}), undefined)
})

test('toWorkspacePath normalises relative and absolute paths', () => {
  const cwd = path.resolve('/work/project')
  const relative = toWorkspacePath(cwd, 'config/.env')
  assert.equal(relative.outside, false)
  assert.equal(relative.rel, 'config/.env')

  const nested = toWorkspacePath(cwd, path.join(cwd, 'src', 'gen', 'a.ts'))
  assert.equal(nested.outside, false)
  assert.equal(nested.rel, 'src/gen/a.ts')

  const outside = toWorkspacePath(cwd, '../other/.env')
  assert.equal(outside.outside, true)
  assert.equal(outside.rel, undefined)

  const dot = toWorkspacePath(cwd, '.')
  assert.equal(dot.rel, '.')
  assert.equal(dot.outside, false)
})