import { test } from 'node:test'
import assert from 'node:assert/strict'
import { findMatch, matchesGlob } from '../src/glob.js'

const POSIX = { caseSensitive: true }

test('bare name matches the file name anywhere in the tree', () => {
  assert.equal(matchesGlob('.env', '.env', POSIX), true)
  assert.equal(matchesGlob('config/.env', '.env', POSIX), true)
  assert.equal(matchesGlob('a/b/.env', '.env', POSIX), true)
  assert.equal(matchesGlob('a/b/.env.example', '.env', POSIX), false)
  assert.equal(matchesGlob('a/b/env', '.env', POSIX), false)
})

test('leading **/ also matches root-level files', () => {
  assert.equal(matchesGlob('.env', '**/.env', POSIX), true)
  assert.equal(matchesGlob('config/.env', '**/.env', POSIX), true)
  assert.equal(matchesGlob('.env.local', '**/.env.*', POSIX), true)
  assert.equal(matchesGlob('apps/api/.env.production', '**/.env.*', POSIX), true)
  assert.equal(matchesGlob('apps/api/environment.js', '**/.env.*', POSIX), false)
})

test('**/dir/** matches the directory contents at any depth', () => {
  assert.equal(matchesGlob('secrets/keys.txt', '**/secrets/**', POSIX), true)
  assert.equal(matchesGlob('a/b/secrets/c/d.pem', '**/secrets/**', POSIX), true)
  assert.equal(matchesGlob('notsecrets/keys.txt', '**/secrets/**', POSIX), false)
  assert.equal(matchesGlob('migrations/0001_init.sql', '**/migrations/**', POSIX), true)
  assert.equal(matchesGlob('db/migrations/0001_init.sql', '**/migrations/**', POSIX), true)
  assert.equal(matchesGlob('src/migrations.ts', '**/migrations/**', POSIX), false)
})

test('* and ? stay inside one path segment', () => {
  assert.equal(matchesGlob('keys/server.pem', '**/*.pem', POSIX), true)
  assert.equal(matchesGlob('server.pem', '**/*.pem', POSIX), true)
  assert.equal(matchesGlob('server.pem.bak', '**/*.pem', POSIX), false)
  assert.equal(matchesGlob('a/b/c.txt', 'a/*/c.txt', POSIX), true)
  assert.equal(matchesGlob('a/b/d/c.txt', 'a/*/c.txt', POSIX), false)
  assert.equal(matchesGlob('src/a1.ts', 'src/a?.ts', POSIX), true)
  assert.equal(matchesGlob('src/a10.ts', 'src/a?.ts', POSIX), false)
})

test('trailing slash means everything inside, and ./ prefix is ignored', () => {
  assert.equal(matchesGlob('secrets/a.txt', 'secrets/', POSIX), true)
  assert.equal(matchesGlob('secrets/deep/a.txt', 'secrets/', POSIX), true)
  assert.equal(matchesGlob('src/a.ts', './src/**', POSIX), true)
})

test('case sensitivity follows the option', () => {
  assert.equal(matchesGlob('Secrets/a.txt', 'secrets/**', POSIX), false)
  assert.equal(matchesGlob('Secrets/a.txt', 'secrets/**', { caseSensitive: false }), true)
})

test('Windows separators in paths are accepted', () => {
  assert.equal(matchesGlob('config\\.env', '.env', POSIX), true)
  assert.equal(matchesGlob('.\\migrations\\001.sql', '**/migrations/**', POSIX), true)
})

test('findMatch returns the first matching rule', () => {
  const rules = ['**/.env', '**/.env.*', '**/secrets/**']
  assert.equal(findMatch('config/.env.local', rules, POSIX), '**/.env.*')
  assert.equal(findMatch('secrets/token.txt', rules, POSIX), '**/secrets/**')
  assert.equal(findMatch('src/index.js', rules, POSIX), undefined)
  assert.equal(findMatch('src/index.js', [], POSIX), undefined)
})

test('empty or malformed patterns never match', () => {
  assert.equal(matchesGlob('a.txt', '', POSIX), false)
  assert.equal(matchesGlob('', '*.txt', POSIX), false)
})