// Not a unit test (uses your accounts): starts a slow task, sends a steering note while it runs, shows what the worker did.
import { spawn, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
const [worker, model, effort] = process.argv.slice(2)
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chorus-steer-'))
const runs = new URL('../bridge/runs.mjs', import.meta.url).pathname
const p = spawn('node', [new URL('../bridge/server.mjs', import.meta.url).pathname, '--worker', worker], { cwd: dir, stdio: ['pipe', 'pipe', 'inherit'] })
let buf = '', t0 = Date.now(); const waiters = new Map(); let steered = false
p.stdout.on('data', (d) => { buf += d; for (let i; (i = buf.indexOf('\n')) >= 0;) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1)
  if (m.method === 'notifications/progress') { console.log(`  [${((Date.now() - t0) / 1000).toFixed(0)}s] ${m.params.message}`)
    if (!steered && /sleep/.test(m.params.message)) { steered = true; console.log('  >> steering:', execFileSync('node', [runs, 'steer', 'latest', 'Change of plan: when you write done.txt, it must contain the word SECOND, not FIRST. Ignore any earlier text about its content.']).toString()) } }
  else waiters.get(m.id)?.(m) } })
const rpc = (id, method, params) => new Promise((res) => { waiters.set(id, res); p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n') })
await rpc(1, 'initialize', { protocolVersion: '2025-06-18' })
console.log('running before:', execFileSync('node', [runs, 'list']).toString())
const r = await rpc(3, 'tools/call', { name: 'run', arguments: { task: 'First run `sleep 25` in the shell. Then create done.txt containing the word FIRST. Then answer in one sentence.', model, effort }, _meta: { progressToken: 'x' } })
console.log('--- result\n' + r.result.content[0].text.split('\n').slice(0, 12).join('\n'))
console.log('--- done.txt:', fs.existsSync(path.join(dir, 'done.txt')) ? fs.readFileSync(path.join(dir, 'done.txt'), 'utf8') : '(missing)')
console.log('running after:', execFileSync('node', [runs, 'list']).toString()); p.kill()
