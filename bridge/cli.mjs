#!/usr/bin/env node
// chorus-cli: one worker run, its conversation as one JSON object per line on stdout. stdin: { task, model?, effort?, edit?, resume?, cwd?, run?, log? }.
import { execute } from './run.mjs'

const worker = process.argv[process.argv.indexOf('--worker') + 1]
if (!['codex', 'gemini'].includes(worker)) { console.error('usage: cli.mjs --worker codex|gemini  (request as JSON on stdin)'); process.exit(2) }
let raw = ''; for await (const c of process.stdin) raw += c
const args = JSON.parse(raw || '{}')
const send = (o) => process.stdout.write(JSON.stringify(o) + '\n')
const ctl = new AbortController()
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { ctl.abort(); setTimeout(() => process.exit(0), 1500).unref() })
const out = await execute({ worker, args, signal: ctl.signal, onStart: ({ variant }) => send({ start: { worker, model: variant.model, effort: variant.effort, name: variant.name, score: variant.score } }), onEvent: (e) => send({ e }) })
send({ done: { ok: out.ok, text: out.text, answer: out.answer, session: out.result.session ?? null, tokens: out.result.usage?.total ?? null, ms: out.ms, changes: out.changes, commits: out.commits?.length ?? 0 } })
process.exit(0)
