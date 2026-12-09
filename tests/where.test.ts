import test from 'node:test'
import assert from 'node:assert/strict'
import { folderOf, runIdOf } from '../hooks/where.ts'

test('a run id comes from its tool call: short, lower case, letters and digits', () => {
  assert.equal(runIdOf('toolu_01AbCdEf9XyZ'), 'cdef9xyz')
  assert.match(runIdOf('toolu_01-x_y'), /^[a-z0-9]{3,16}$/)
})

test('the worker works in the session folder, or the cwd it was given', () => {
  assert.equal(folderOf('/repo', undefined), '/repo')
  assert.equal(folderOf('/repo', '  '), '/repo')
  assert.equal(folderOf('/repo', '/wt/window/'), '/wt/window')
  assert.equal(folderOf('/repo/', './wt/r1'), '/repo/wt/r1')
  assert.equal(folderOf('/repo', '../align52-wt'), '/repo/../align52-wt')
  assert.equal(folderOf('/repo', '/'), '/')
})
