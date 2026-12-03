// Not a unit test: drives the bridge over MCP stdio against the real CLIs (uses your accounts). node tests/live.mjs codex|gemini [model] [effort]
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
const [worker, model, effort] = process.argv.slice(2)
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chorus-live-'))
const p = spawn('node', [new URL('../bridge/server.mjs', import.meta.url).pathname, '--worker', worker], { cwd: dir, stdio: ['pipe', 'pipe', 'inherit'] })
let buf = ''; const waiters = new Map()
p.stdout.on('data', (d) => { buf += d; for (let i; (i = buf.indexOf('\n')) >= 0;) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); if (m.method === 'notifications/progress') console.log('  progress:', m.params.message); else waiters.get(m.id)?.(m) } })
const rpc = (id, method, params) => new Promise((res) => { waiters.set(id, res); p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n') })
console.log('init', (await rpc(1, 'initialize', { protocolVersion: '2025-06-18' })).result.serverInfo)
console.log('tools', (await rpc(2, 'tools/list')).result.tools.map((t) => t.name))
const r = await rpc(3, 'tools/call', { name: 'run', arguments: { task: `Create notes.txt containing exactly "from ${worker}", run cat notes.txt, and answer in one sentence.`, model, effort }, _meta: { progressToken: 't1' } })
console.log('--- result (isError=%s)\n%s', r.result.isError, r.result.content[0].text)
console.log('--- file:', fs.readFileSync(path.join(dir, 'notes.txt'), 'utf8'))
p.kill()
