// Pure: the bridge's line stream (one JSON object per line) folded into the Run a card draws.
import type { Ev, Run } from '../types'

export const newRun = (toolUseId: string, worker: Run['worker'], readOnly: boolean, now: number, extra: Partial<Run> = {}): Run =>
  ({ toolUseId, worker, label: '', score: null, state: 'running', startedAt: now, events: [], answer: '', tokens: null, session: null, readOnly, ...extra })

const MAX_EVENTS = 400

/** A plan's share done: finished steps, half of the one in hand, over all of them. */
export const planPct = (items: Ev['items']): number | null => {
  if (!items || items.length === 0) return null
  const done = items.filter(i => i.status === 'done').length, doing = items.filter(i => i.status === 'doing').length
  return ((done + doing / 2) / items.length) * 100
}

/** Progress only moves forward, and stops short of 100 until the run is over. */
const lift = (run: Run, p: number | null | undefined, from: 'plan' | 'note'): Partial<Run> =>
  p === null || p === undefined || !(p > (run.pct ?? 0)) ? {} : { pct: Math.min(95, p), pctFrom: from }

export function applyLine(run: Run, line: string, now: number): Run {
  let m: { start?: { model?: string; effort?: string; name?: string; score?: number | null }; e?: Omit<Ev, 'at'>; done?: { ok: boolean; answer?: string; text?: string; session?: string | null; tokens?: number | null; commits?: number } }
  try { m = JSON.parse(line) } catch { return run }
  if (m.start) return { ...run, label: `${m.start.model || m.start.name || run.worker} ${m.start.effort ?? ''}`.trim(), score: m.start.score ?? null }
  if (m.e) {
    const ev: Ev = { ...m.e, at: now }
    if (ev.kind === 'progress') return { ...run, ...lift(run, ev.pct, 'note') } // it moves the bar; it is no row of its own
    const events = run.events.slice()
    if (ev.kind === 'command-done') {
      // A finished command settles the row its start made, matched by text; an unmatched one stands alone.
      const i = events.findLastIndex(x => (x.kind === 'command' || x.kind === 'edit') && !x.done && x.text === ev.text)
      if (i >= 0) { events[i] = { ...(events[i] as Ev), done: true, exit: ev.exit, output: ev.output }; return { ...run, events } }
    }
    if (ev.kind === 'plan') {
      const i = events.findLastIndex(x => x.kind === 'plan')
      if (i >= 0) events[i] = ev; else events.push(ev)
      return { ...run, events, ...lift(run, planPct(ev.items), 'plan') }
    }
    events.push(ev)
    return { ...run, events: events.length > MAX_EVENTS ? events.slice(-MAX_EVENTS) : events }
  }
  if (m.done) return { ...run, state: m.done.ok ? 'done' : 'failed', endedAt: now, answer: m.done.answer || m.done.text || '', tokens: m.done.tokens ?? null, session: m.done.session ?? null, commits: m.done.commits ?? 0, ...(m.done.ok ? { pct: 100 } : {}) }
  return run
}

/** The engine refuses a value over 4,194,304 characters of JSON. The runs stay a good way below. */
export const MAX_STORED = 3_000_000

const measured = new WeakMap<Ev, number>() // a step is never changed, only replaced
const stepSize = (e: Ev): number => { const n = measured.get(e) ?? JSON.stringify(e).length + 1; measured.set(e, n); return n }
/** What a run takes up as it is stored: its JSON, escapes and all, and the comma after it. */
export const sizeOf = (r: Run): number => JSON.stringify({ ...r, events: [] }).length + 1 + Math.max(0, r.events.reduce((n, e) => n + stepSize(e), 0) - 1)

const cut = (t: string, n: number): string => (t.length > n ? `${t.slice(0, n)}…` : t)
/** The run with every text of its steps cut to n characters. */
const brief = (r: Run, n: number): Run => ({ ...r, events: r.events.map(e => ({ ...e, text: cut(e.text, n), ...(e.output ? { output: cut(e.output, n) } : {}), ...(e.items ? { items: e.items.map(i => ({ ...i, step: cut(i.step, n) })) } : {}) })) })

/**
 * Keeps the list of runs small enough to be stored, whatever a long session adds. Finished runs give way first, the oldest before the
 * others: their long step texts, then their steps, then the run itself. A running one never leaves the list: at the very last it keeps
 * only its newest steps, then only the start of their texts, then none. The full story stays in each run's log file.
 */
export function fit(list: Run[], max = MAX_STORED): Run[] {
  const sizes = list.map(sizeOf)
  let total = sizes.reduce((n, s) => n + s, 1)
  if (total <= max) return list
  const out: (Run | null)[] = list.slice()
  const pass = (running: boolean, lean: (r: Run) => Run | null) => {
    for (let i = 0; i < out.length && total > max; i++) {
      const r = out[i] ?? null
      if (r === null || (r.state === 'running') !== running) continue
      const next = lean(r), size = next ? sizeOf(next) : 0
      total += size - (sizes[i] ?? 0); sizes[i] = size; out[i] = next
    }
  }
  pass(false, r => brief(r, 200))
  pass(false, r => ({ ...r, events: [] }))
  pass(false, () => null)
  for (let keep = MAX_EVENTS / 2; total > max && keep >= 1; keep = Math.floor(keep / 2)) pass(true, r => ({ ...r, events: r.events.slice(-keep) }))
  for (const n of [2000, 200]) pass(true, r => brief(r, n))
  pass(true, r => ({ ...r, events: [] }))
  return out.filter((r): r is Run => r !== null)
}

export const editsOf = (r: Run) => r.events.filter(e => e.kind === 'edit').length
