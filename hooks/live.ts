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

/** What the engine keeps for a plugin is limited (4,194,304 characters of JSON for all of it). Quotes and line breaks double in JSON, so the runs stay far below. */
export const MAX_WEIGHT = 1_500_000

const evWeight = (e: Ev): number => 120 + e.text.length + (e.output?.length ?? 0) + (e.items?.reduce((n, i) => n + 40 + i.step.length, 0) ?? 0)
export const weightOf = (r: Run): number => 600 + r.answer.length + r.events.reduce((n, e) => n + evWeight(e), 0)

/**
 * Keeps the list of runs small enough to be stored, whatever a long session adds: first the oldest finished runs lose their steps,
 * then they go, and at the very last the running ones keep only their newest steps. The full story stays in each run's log file.
 */
export function fit(list: Run[], max = MAX_WEIGHT): Run[] {
  let total = list.reduce((n, r) => n + weightOf(r), 0)
  if (total <= max) return list
  const out: (Run | null)[] = list.slice()
  const over = (r: Run | null): r is Run => total > max && r !== null
  for (let i = 0; i < out.length; i++) {
    const r = out[i] ?? null
    if (!over(r) || r.state === 'running' || r.events.length === 0) continue
    const lean = { ...r, events: [] }
    total -= weightOf(r) - weightOf(lean); out[i] = lean
  }
  for (let i = 0; i < out.length; i++) {
    const r = out[i] ?? null
    if (!over(r) || r.state === 'running') continue
    total -= weightOf(r); out[i] = null
  }
  for (let keep = MAX_EVENTS / 2; total > max && keep >= 1; keep = Math.floor(keep / 2)) {
    for (let i = 0; i < out.length; i++) {
      const r = out[i] ?? null
      if (!over(r) || r.events.length <= keep) continue
      const lean = { ...r, events: r.events.slice(-keep) }
      total -= weightOf(r) - weightOf(lean); out[i] = lean
    }
  }
  return out.filter((r): r is Run => r !== null)
}

export const editsOf = (r: Run) => r.events.filter(e => e.kind === 'edit').length
