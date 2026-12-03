import test from 'node:test'
import assert from 'node:assert/strict'
import { applyLine, editsOf, newRun } from '../hooks/live.ts'

const feed = (lines: object[]) => lines.reduce((r, l, i) => applyLine(r, JSON.stringify(l), 1000 + i), newRun('t1', 'codex', false, 1000))

test('the bridge stream folds into one card state', () => {
  const r = feed([
    { start: { model: 'gpt-6.2-astra', effort: 'xhigh', score: 62 } },
    { e: { kind: 'say', text: 'I will write the file.' } },
    { e: { kind: 'command', text: 'ls' } },
    { e: { kind: 'command-done', text: 'ls', exit: 0, output: 'a b' } },
    { e: { kind: 'edit', text: 'a.txt' } },
    { e: { kind: 'plan', text: '', items: [{ status: 'doing', step: 'x' }] } },
    { e: { kind: 'plan', text: '', items: [{ status: 'done', step: 'x' }] } },
    { done: { ok: true, answer: 'all done', session: 's1', tokens: 5000 } },
  ])
  assert.equal(r.label, 'gpt-6.2-astra xhigh'); assert.equal(r.score, 62)
  assert.equal(r.state, 'done'); assert.equal(r.answer, 'all done'); assert.equal(r.tokens, 5000); assert.equal(r.session, 's1')
  assert.deepEqual(r.events.map(e => e.kind), ['say', 'command', 'edit', 'plan'])   // done settles the start row; the plan is replaced in place
  assert.equal(r.events[1]?.done, true); assert.equal(r.events[1]?.output, 'a b')
  assert.equal(r.events[3]?.items?.[0]?.status, 'done'); assert.equal(editsOf(r), 1)
})
test('a failed run and a garbled line', () => {
  const r = feed([{ e: { kind: 'say', text: 'x' } }, { done: { ok: false, text: 'boom' } }])
  assert.equal(r.state, 'failed'); assert.equal(r.answer, 'boom')
  assert.equal(applyLine(r, 'not json', 5), r)
})
test('an unmatched finish stands alone and the event list is capped', () => {
  const r = feed(Array.from({ length: 450 }, (_, i) => ({ e: { kind: 'command-done', text: `c${i}`, exit: 0 } })))
  assert.equal(r.events.length, 400)
})
