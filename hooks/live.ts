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

export const editsOf = (r: Run) => r.events.filter(e => e.kind === 'edit').length
