#!/usr/bin/env node
// chorus-bridge: an MCP server (stdio) that gives one relay agent one tool, `run`, backed by a full Codex or Gemini worker.
import { execute } from './run.mjs'
import { progressLine } from './report.mjs'

const worker = process.argv[process.argv.indexOf('--worker') + 1]
if (!['codex', 'gemini'].includes(worker)) { console.error('usage: server.mjs --worker codex|gemini'); process.exit(2) }

const TOOL = {
  name: 'run',
  description: `Runs the task on a full ${worker === 'codex' ? 'Codex' : 'Gemini (Antigravity)'} agent that reads, edits files and runs commands in the working directory, and returns its answer, steps and the working tree afterwards. Leave model and effort out for the best-scored one.`,
  inputSchema: {
    type: 'object', required: ['task'],
    properties: {
      task: { type: 'string', description: 'The whole task, verbatim.' },
      model: { type: 'string', description: 'A model id or name; absent: the best scored.' },
      effort: { type: 'string', description: 'Reasoning effort; absent: the best scored for the model.' },
      edit: { type: 'boolean', description: 'false: the worker may only look. Default true.' },
      resume: { type: 'string', description: 'A session id from an earlier run, to continue that worker.' },
      cwd: { type: 'string', description: 'Working directory; default the session\'s.' },
    },
  },
}

const out = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n')
const running = new Map()

async function call(id, args, progressToken) {
  const ctl = new AbortController(); running.set(id, ctl)
  let n = 0
  const onEvent = (e) => { if (progressToken !== undefined) out({ method: 'notifications/progress', params: { progressToken, progress: ++n, message: progressLine(e) } }) }
  try {
    const r = await execute({ worker, args, onEvent, signal: ctl.signal })
    return { content: [{ type: 'text', text: r.text }], isError: !r.ok }
  } finally { running.delete(id) }
}

// Stopped from outside (the row's stop, a closed pipe, a signal): interrupt the workers, give them a moment, leave.
const stop = () => { for (const c of running.values()) c.abort(); setTimeout(() => process.exit(0), 1500).unref() }
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, stop)
process.stdin.on('end', stop)

let buf = ''
process.stdin.on('data', (d) => {
  buf += d
  for (let i; (i = buf.indexOf('\n')) >= 0;) { const line = buf.slice(0, i); buf = buf.slice(i + 1); if (line.trim()) void handle(JSON.parse(line)) }
})
async function handle(m) {
  if (m.method === 'initialize') return out({ id: m.id, result: { protocolVersion: m.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: `chorus-${worker}`, version: '0.1.0' } } })
  if (m.method === 'ping') return out({ id: m.id, result: {} })
  if (m.method === 'tools/list') return out({ id: m.id, result: { tools: [TOOL] } })
  if (m.method === 'notifications/cancelled') return void running.get(m.params?.requestId)?.abort()
  if (m.method === 'tools/call') return out({ id: m.id, result: await call(m.id, m.params?.arguments ?? {}, m.params?._meta?.progressToken) })
  if (m.id !== undefined) out({ id: m.id, error: { code: -32601, message: `no method ${m.method}` } })
}
