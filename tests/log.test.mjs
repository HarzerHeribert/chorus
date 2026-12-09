import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { lineOf, openLog } from '../bridge/log.mjs'

test('each step reads as one line', () => {
  assert.equal(lineOf({ kind: 'command', text: 'npm test' }), '$ npm test')
  assert.equal(lineOf({ kind: 'command-done', text: 'npm test', exit: 0, output: 'ok' }), '✓ exit 0  npm test')
  assert.equal(lineOf({ kind: 'command-done', text: 'npm test', exit: 1, output: 'a\nb' }), '✗ exit 1  npm test\n    a\n    b')
  assert.equal(lineOf({ kind: 'edit', text: 'src/a.ts' }), 'edit: src/a.ts')
  assert.equal(lineOf({ kind: 'plan', items: [{ status: 'done', step: 'read' }, { status: 'doing', step: 'dial' }, { status: 'todo', step: 'test' }] }), 'plan: ✓ read  ▸ dial  · test')
  assert.equal(lineOf({ kind: 'say', text: 'x'.repeat(500) }).length, 'says: '.length + 400)
})

test('the log holds its head, every step as it comes, and the report at the end', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chorus-log-'))
  const old = path.join(dir, 'old.log'); fs.writeFileSync(old, 'x'); fs.utimesSync(old, new Date(0), new Date(0))
  const file = path.join(dir, 'logs-a', 'r1.log')
  const log = openLog(file, 'chorus run r1 · codex')
  log.write({ kind: 'command', text: 'ls' })
  assert.match(fs.readFileSync(file, 'utf8'), /^chorus run r1 · codex\n\[\d\d:\d\d:\d\d\] \$ ls\n$/)
  log.end('the report')
  assert.match(fs.readFileSync(file, 'utf8'), /── done ──.*\n\nthe report\n$/)
  openLog(path.join(dir, 'r2.log'), 'head')
  assert.equal(fs.existsSync(old), false) // older than a week: dropped
  assert.equal(openLog('/dev/null/no/such', 'head'), null)
})
