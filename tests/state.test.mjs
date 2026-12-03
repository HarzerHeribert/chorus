import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
process.env.CHORUS_CACHE = fs.mkdtempSync(path.join(os.tmpdir(), 'chorus-test-'))
const { readState, noteCodexLimits, noteGeminiRefusal, noteRun, isQuotaError } = await import('../bridge/state.mjs')
const { registerRun, listRuns, steerRun, watchSteer } = await import('../bridge/runs.mjs')

test('state keeps the last worker, Codex window and Gemini cooldown', () => {
  noteRun('gemini'); noteCodexLimits({ primary: { usedPercent: 31, resetsAt: 1796893948 }, rateLimitReachedType: null }); noteGeminiRefusal(60, 'quota exceeded')
  const s = readState()
  assert.equal(s.last, 'gemini'); assert.equal(s.codex.usedPercent, 31); assert.equal(s.codex.limitReached, false); assert.ok(s.gemini.blockedUntil > Date.now())
})
test('quota errors are recognised', () => {
  for (const m of ['429 Too Many Requests', 'RESOURCE_EXHAUSTED', 'You have hit your usage limit', 'rate limit reached']) assert.ok(isQuotaError(m), m)
  assert.ok(!isQuotaError('file not found'))
})
test('a run registers, takes a steering note through its mailbox, and goes away', async () => {
  const run = registerRun({ worker: 'codex', task: 'demo' })
  const got = []; const stop = watchSteer(run.box, (t) => got.push(t))
  assert.equal(listRuns().length, 1)
  assert.ok(steerRun('latest', 'use the other file').ok); assert.ok(steerRun(run.id, 'and add a test').ok)
  await new Promise((r) => setTimeout(r, 1000)); stop()
  assert.deepEqual(got, ['use the other file', 'and add a test'])
  run.done(); assert.equal(listRuns().length, 0); assert.equal(steerRun('latest', 'x').ok, false)
})
