// The runs in flight, so the main session can steer one: each run writes a record and watches a mailbox file.
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { dir } from './state.mjs'

const runsDir = () => path.join(dir(), 'runs')
const alive = (pid) => { try { process.kill(pid, 0); return true } catch { return false } }

/** info.id: the run's name, when the caller picked one ([a-z0-9], 3 to 16); otherwise a random one. */
export function registerRun({ id: wanted, ...info }) {
  fs.mkdirSync(runsDir(), { recursive: true })
  const free = typeof wanted === 'string' && /^[a-z0-9]{3,16}$/.test(wanted) && !fs.existsSync(path.join(runsDir(), `${wanted}.json`))
  const id = free ? wanted : crypto.randomBytes(3).toString('hex')
  const rec = path.join(runsDir(), `${id}.json`), box = path.join(runsDir(), `${id}.steer`)
  fs.writeFileSync(rec, JSON.stringify({ id, pid: process.pid, started: Date.now(), ...info })); fs.writeFileSync(box, '')
  return { id, box, done() { for (const f of [rec, box]) { try { fs.unlinkSync(f) } catch {} } } }
}

/** Polls the mailbox; every new line is one JSON-encoded note. Returns a stop function. */
export function watchSteer(box, onNote) {
  let seen = 0
  const t = setInterval(() => {
    let buf; try { buf = fs.readFileSync(box, 'utf8') } catch { return }
    if (buf.length <= seen) return
    const fresh = buf.slice(seen); const end = fresh.lastIndexOf('\n'); if (end < 0) return
    seen += end + 1
    for (const line of fresh.slice(0, end).split('\n')) { try { onNote(JSON.parse(line)) } catch {} }
  }, 400)
  return () => clearInterval(t)
}

export function listRuns() {
  let names = []; try { names = fs.readdirSync(runsDir()).filter((n) => n.endsWith('.json')) } catch { return [] }
  const out = []
  for (const n of names) {
    try { const r = JSON.parse(fs.readFileSync(path.join(runsDir(), n), 'utf8')); if (alive(r.pid)) out.push(r); else for (const e of ['.json', '.steer']) { try { fs.unlinkSync(path.join(runsDir(), n.replace('.json', e))) } catch {} } } catch {}
  }
  return out.sort((a, b) => b.started - a.started)
}

export function steerRun(which, text) {
  const runs = listRuns()
  // A run id, or a worker's name for the newest run of that worker, so an older worker can be reached without knowing its id.
  const name = String(which ?? '').toLowerCase()
  const hit = !name || name === 'latest' ? runs[0] : runs.find((r) => r.id === name || (name.length >= 3 && r.id.startsWith(name))) ?? runs.find((r) => r.worker === name)
  if (!hit) return { ok: false, text: runs.length ? `No run matches "${which}". Running: ${runs.map((r) => `${r.id} (${r.worker}${r.task ? `: ${r.task}` : ''})`).join('; ')}. Use a run id or codex or gemini.` : 'No chorus worker is running. If one just finished, a note cannot reach it any more: continue it with its session id as resume in a new ask_codex or ask_gemini call, which keeps its context.' }
  fs.appendFileSync(path.join(runsDir(), `${hit.id}.steer`), JSON.stringify(text) + '\n')
  return { ok: true, text: `Sent to ${hit.worker} run ${hit.id}${hit.task ? ` (${hit.task})` : ''}. It reads the note at its next step.` }
}

/** Ends a run by its id (a "chorus-" prefix allowed): its process gets SIGTERM, winds the worker down and reports as usual. */
export function stopRun(which) {
  const id = String(which ?? '').toLowerCase().replace(/^chorus-/, '')
  const hit = id ? listRuns().find((r) => r.id === id) : undefined
  if (!hit) return { ok: false, text: `No chorus run ${id || '(none named)'} is running: it may have finished already.` }
  try { process.kill(hit.pid, 'SIGTERM') } catch (e) { return { ok: false, text: `Could not stop run ${id}: ${e.message}` } }
  return { ok: true, text: `Stopping ${hit.worker} run ${id}${hit.task ? ` (${hit.task})` : ''}: it winds down now, and its report so far arrives as usual.` }
}

if (process.argv[1] && import.meta.url === new URL(`file://${fs.realpathSync(process.argv[1])}`).href) {
  const [cmd, a, ...rest] = process.argv.slice(2)
  if (cmd === 'list') process.stdout.write(JSON.stringify(listRuns()))
  if (cmd === 'steer') process.stdout.write(JSON.stringify(steerRun(a, rest.join(' '))))
  if (cmd === 'stop') process.stdout.write(JSON.stringify(stopRun(a)))
}
