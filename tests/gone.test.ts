import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { isGone, procOf, psOf } from '../hooks/gone.ts'

const T = 1_800_000_000_000
const INIT = '    1 02-02:34:10 /sbin/init\n'
const p = { pid: 4242, started: T }

test('a run file gives its process, unless it is missing, half written or from an earlier run', () => {
  const file = JSON.stringify({ id: 'abc12345', pid: 4242, started: T + 300, worker: 'codex' })
  assert.deepEqual(procOf(file, T), { pid: 4242, started: T + 300 })
  assert.equal(procOf(undefined, T), undefined)
  assert.equal(procOf('', T), undefined)
  assert.equal(procOf(file.slice(0, 30), T), undefined)
  assert.equal(procOf('{"id":"abc12345"}', T), undefined)
  assert.equal(procOf(file, T + 3_600_000), undefined) // the file is an hour older than the row
})
test('a worker is gone when its pid is, or belongs to another program by now', () => {
  const now = T + 90_061_000 // a day, an hour, a minute and a second later
  assert.equal(isGone(`${INIT} 4242 01-01:01:01 node /x/bridge/cli.mjs --worker codex\n`, p, now), false)
  assert.equal(isGone(INIT, p, now), true)
  assert.equal(isGone(`${INIT} 4242 01-01:01:01 /usr/bin/ssh-agent -l\n`, p, now), true) // another command
  assert.equal(isGone(`${INIT} 4242       05:00 node /x/bridge/cli.mjs --worker gemini\n`, p, now), true) // another worker, started a day later
  assert.equal(isGone(`${INIT} 4242 01-01:01:01 (node)\n`, p, now), true) // dead, not yet collected
})
test('no answer from ps, or one in another form, ends nothing', () => {
  assert.equal(isGone('', p, T), false)
  assert.equal(isGone('ps: unknown option', p, T), false)
  assert.equal(isGone(`${INIT} 4242 1h5m node /x/bridge/cli.mjs --worker codex\n`, p, T), false)
})
test('the real ps: a dummy worker lives, is killed, and is gone', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chorus-gone-')), cli = path.join(dir, 'cli.mjs')
  fs.writeFileSync(cli, 'setInterval(() => {}, 1000); console.log("up")')
  const child = spawn(process.execPath, [cli, '--worker', 'codex'], { stdio: ['ignore', 'pipe', 'inherit'] })
  try {
    await once(child.stdout, 'data')
    const me = { pid: child.pid as number, started: Date.now() }
    const look = () => { const [cmd = '', ...args] = psOf([me.pid]); return isGone(execFileSync(cmd, args, { encoding: 'utf8' }), me, Date.now()) }
    assert.equal(look(), false)
    child.kill('SIGKILL'); await once(child, 'exit')
    assert.equal(look(), true)
  } finally { child.kill('SIGKILL'); fs.rmSync(dir, { recursive: true, force: true }) }
})
