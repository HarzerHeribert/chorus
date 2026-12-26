import test from 'node:test'
import assert from 'node:assert/strict'
import { applyLine, editsOf, fit, MAX_STORED, newRun, sizeOf } from '../hooks/live.ts'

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
test('a long session of heavy workers stays far below what the engine stores, and no running worker is lost', () => {
  const heavy = '"\\n\\t'.repeat(150) // 600 characters that double in JSON, as the tail of a command's output may
  let list = [] as ReturnType<typeof newRun>[]
  for (let n = 0; n < 40; n++) {
    list = fit([...list, newRun(`t${n}`, 'codex', false, n)])
    for (let i = 0; i < 400; i++) list = fit(list.map(r => (r.toolUseId === `t${n}` ? applyLine(r, JSON.stringify({ e: { kind: 'command-done', text: `c${i}`, exit: 0, output: heavy } }), i) : r)))
    if (n < 30) list = fit(list.map(r => (r.toolUseId === `t${n}` ? applyLine(r, JSON.stringify({ done: { ok: true, answer: `answer ${n}` } }), n) : r)))
    assert.ok(JSON.stringify(list).length < 4_194_304, `run ${n}: ${JSON.stringify(list).length}`)
  }
  assert.equal(list.filter(r => r.state === 'running').length, 10)
  assert.ok(list.filter(r => r.state === 'running').every(r => r.events.length > 0 && r.events.at(-1)?.text === 'c399'))
})
test('a light list is left alone, and old finished runs give way before running ones', () => {
  const step = { e: { kind: 'say', text: 'x'.repeat(1000) } }, done = { done: { ok: true, answer: 'kept' } }
  const old = applyLine(feed(Array.from({ length: 50 }, () => step)), JSON.stringify(done), 1), now = { ...feed(Array.from({ length: 50 }, () => step)), toolUseId: 't2' }
  const list = [old, now]
  assert.equal(fit(list), list); assert.equal(sizeOf(old) + sizeOf(now) + 1, JSON.stringify(list).length); assert.ok(JSON.stringify(list).length < MAX_STORED)
  const out = fit(list, 60_000)
  assert.equal(out.length, 2); assert.equal(out[0]?.events.length, 0); assert.equal(out[0]?.answer, 'kept'); assert.equal(out[1]?.events.length, 50)
})
test('what is stored is measured as it is stored: a binary printed to the terminal weighs six characters for each one', () => {
  const binary = '\u0000\u0001'.repeat(300), LIMIT = 4_194_304
  let list = [] as ReturnType<typeof newRun>[]
  for (let n = 0; n < 12; n++) {
    list = fit([...list, newRun(`t${n}`, 'codex', false, n)])
    for (let i = 0; i < 400; i++) list = fit(list.map(r => (r.toolUseId === `t${n}` ? applyLine(r, JSON.stringify({ e: { kind: 'command-done', text: `c${i}`, exit: 1, output: binary } }), i) : r)))
    assert.ok(JSON.stringify(list).length < LIMIT, `run ${n}: ${JSON.stringify(list).length}`)
  }
  assert.equal(list.filter(r => r.state === 'running').length, 12)
})
test('one running worker whose single step is larger than all there is room for is cut, not lost', () => {
  const huge = feed([{ e: { kind: 'plan', text: 'p'.repeat(3_000_000), items: Array.from({ length: 50 }, () => ({ status: 'todo', step: '"'.repeat(50_000) })) } }, { e: { kind: 'say', text: '\u0007'.repeat(900_000) } }])
  const out = fit([huge])
  assert.ok(JSON.stringify(out).length < 4_194_304, `${JSON.stringify(out).length}`)
  assert.equal(out[0]?.state, 'running'); assert.ok(out[0]?.events.at(-1)?.text.startsWith('\u0007'))
})
