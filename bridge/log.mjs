// A worker run's live log: one readable line per step, written as it happens, the report at the end.
// Claude reads it while the worker runs (Read, tail); for a routed background Agent call it is the outputFile.
import fs from 'node:fs'
import path from 'node:path'

const KEEP_DAYS = 7
const clock = (t = new Date()) => t.toTimeString().slice(0, 8)
const one = (s, n = 400) => { const f = String(s ?? '').replace(/\s+/g, ' ').trim(); return f.length > n ? `${f.slice(0, n - 1)}…` : f }
const tail = (s, n = 6) => String(s ?? '').trimEnd().split('\n').slice(-n).map((l) => `    ${l.slice(0, 200)}`).join('\n')

/** One event as the log shows it. */
export function lineOf(e) {
  switch (e.kind) {
    case 'command': return `$ ${one(e.text, 300)}`
    case 'command-done': return `${e.exit === 0 ? '✓' : '✗'} exit ${e.exit ?? '?'}  ${one(e.text, 200)}${e.output && e.exit !== 0 ? `\n${tail(e.output)}` : ''}`
    case 'edit': return `edit: ${one(e.text, 300)}`
    case 'say': return `says: ${one(e.text)}`
    case 'plan': return `plan: ${(e.items ?? []).map((i) => `${i.status === 'done' ? '✓' : i.status === 'doing' ? '▸' : '·'} ${one(i.step, 80)}`).join('  ')}`
    case 'steer': return `note from Claude: ${one(e.text)}`
    case 'denied': return `denied: ${one(e.text)}`
    default: return `${e.kind}: ${one(e.text)}`
  }
}

/** Starts the log at `file` (and drops logs older than a week beside it); null when it cannot be written. */
export function openLog(file, head) {
  try {
    const dir = path.dirname(file)
    fs.mkdirSync(dir, { recursive: true })
    const cutoff = Date.now() - KEEP_DAYS * 86_400_000
    for (const n of fs.readdirSync(dir)) { const p = path.join(dir, n); try { if (n.endsWith('.log') && fs.statSync(p).mtimeMs < cutoff) fs.unlinkSync(p) } catch {} }
    fs.writeFileSync(file, `${head}\n`)
  } catch { return null }
  const add = (text) => { try { fs.appendFileSync(file, text) } catch {} }
  return {
    note: (text) => add(`${text}\n`),
    write: (e) => add(`[${clock()}] ${lineOf(e)}\n`),
    end: (report) => add(`[${clock()}] ── done ── (the worker's report follows)\n\n${report}\n`),
  }
}
