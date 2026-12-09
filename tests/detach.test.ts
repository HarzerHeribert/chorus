import test from 'node:test'
import assert from 'node:assert/strict'
import { Holds, sentMidTurn } from '../hooks/detach.ts'

const never = new Promise<string>(() => undefined)

test('a finished run answers the wait', async () => {
  const holds = new Holds()
  assert.equal(await holds.wait('a', Promise.resolve('report'), () => 'failed'), 'report')
  assert.equal(holds.size, 0)
})

test('a message ends the wait while the run goes on', async () => {
  const holds = new Holds()
  let finish!: (s: string) => void
  const run = new Promise<string>(r => { finish = r })
  const waiting = holds.wait('a', run, () => 'failed')
  const other = holds.wait('b', never, () => 'failed')
  assert.equal(holds.size, 2)
  assert.equal(holds.release(), 2)
  assert.equal(await waiting, 'detached')
  assert.equal(await other, 'detached')
  assert.equal(holds.size, 0)
  finish('report') // the worker still ends, and its report is still there to send
  assert.equal(await run, 'report')
  assert.equal(holds.release(), 0)
})

test('a run that throws answers with the fallback', async () => {
  const holds = new Holds()
  assert.equal(await holds.wait('a', Promise.reject(new Error('x')), e => `failed: ${(e as Error).message}`), 'failed: x')
})

test('only the person\'s own message, sent to be read now, counts', () => {
  const base = { turnId: 't1', wait: false, origin: { kind: 'composer' } }
  assert.equal(sentMidTurn(base), true)
  assert.equal(sentMidTurn({ ...base, origin: { kind: 'bridge' } }), true) // from their phone
  assert.equal(sentMidTurn({ ...base, wait: true }), false) // ctrl+x enter: wait for the turn
  assert.equal(sentMidTurn({ ...base, turnId: undefined }), false) // starts its own turn
  assert.equal(sentMidTurn({ ...base, origin: { kind: 'plugin' } }), false) // a chorus report, say
  assert.equal(sentMidTurn({ ...base, isMeta: true }), false)
  assert.equal(sentMidTurn({ ...base, command: { name: 'model', args: '' } }), false)
})
