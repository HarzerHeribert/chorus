import test from 'node:test'
import assert from 'node:assert/strict'
import { applyLine, newRun, planPct } from '../hooks/live.ts'
import { bar, progressText, shown } from '../hooks/progress.ts'

const plan = (s: ('done' | 'doing' | 'todo')[]) => JSON.stringify({ e: { kind: 'plan', text: '', items: s.map((status, i) => ({ status, step: `s${i}` })) } })

test('a plan gives done plus half the step in hand', () => {
  assert.equal(planPct([{ status: 'done', step: 'a' }, { status: 'doing', step: 'b' }, { status: 'todo', step: 'c' }, { status: 'todo', step: 'd' }]), 37.5)
  assert.equal(planPct([]), null)
})

test('progress only moves forward and waits at 95 until the run ends', () => {
  let r = newRun('t1', 'codex', false, 0)
  r = applyLine(r, plan(['done', 'done', 'doing', 'todo']), 1000)
  assert.equal(r.pct, 62.5)
  r = applyLine(r, plan(['done', 'done', 'doing', 'todo', 'todo', 'todo', 'todo']), 2000) // the plan grew: no step back
  assert.equal(r.pct, 62.5)
  r = applyLine(r, JSON.stringify({ e: { kind: 'progress', text: '100%', pct: 100 } }), 3000)
  assert.equal(r.pct, 95)
  assert.equal(r.events.filter(e => e.kind === 'progress').length, 0)
  r = applyLine(r, JSON.stringify({ done: { ok: true, text: 'x', commits: 2 } }), 4000)
  assert.equal(r.pct, 100)
  assert.equal(r.commits, 2)
})

test('before any plan, time against the expected time, at most 60%; the time left comes from the rate', () => {
  const r = { ...newRun('t2', 'gemini', false, 0), expectedMs: 20 * 60_000 }
  assert.equal(shown(r, 60_000)?.pct, 5)
  assert.equal(shown(r, 40 * 60_000)?.pct, 60)
  assert.equal(shown(newRun('t3', 'codex', false, 0), 60_000), null) // nothing known: no bar
  const p = shown({ ...newRun('t4', 'codex', false, 0), pct: 50, pctFrom: 'plan' }, 10 * 60_000)
  assert.deepEqual(p, { pct: 50, leftMs: 10 * 60_000 })
  assert.equal(progressText(p), '~50% · ~10m left')
  assert.equal(bar(50), '▰▰▰▰▱▱▱▱')
})
