// Pure: how far a running worker is, as the bar, the band and the status line show it: a guess, so always with a "~".
import type { Run } from '../types'

export type Shown = { pct: number; leftMs: number | null }

/** The worker's plan or its own note when it gave one; before that, the time it has had against the time expected (at most 60%). */
export function shown(r: Run, now: number): Shown | null {
  if (r.state !== 'running') return r.state === 'done' ? { pct: 100, leftMs: 0 } : null
  const elapsed = Math.max(0, now - r.startedAt)
  const pct = r.pctFrom ? (r.pct ?? 0) : r.expectedMs ? Math.min(60, (elapsed / r.expectedMs) * 100) : 0
  if (!(pct >= 1)) return null
  const byRate = pct >= 5 && elapsed > 20_000 ? (elapsed * (100 - pct)) / pct : null
  const leftMs = byRate ?? (r.expectedMs ? Math.max(0, r.expectedMs - elapsed) : null)
  return { pct: Math.round(pct), leftMs }
}

export const bar = (pct: number, cells = 8): string => { const n = Math.max(0, Math.min(cells, Math.round((pct / 100) * cells))); return '▰'.repeat(n) + '▱'.repeat(cells - n) }

export const left = (ms: number | null): string => (ms === null ? '' : ms < 60_000 ? '<1m left' : ms < 5_400_000 ? `~${Math.round(ms / 60_000)}m left` : `~${(ms / 3_600_000).toFixed(1)}h left`)

/** "~47% · ~9m left", or '' while nothing is known. */
export const progressText = (s: Shown | null): string => (s === null || s.pct >= 100 ? '' : [`~${s.pct}%`, left(s.leftMs)].filter(Boolean).join(' · '))

/** The median of a model's past run times, the expectation for its next run. */
export const median = (xs: number[]): number | undefined => { if (xs.length === 0) return undefined; const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)] }
