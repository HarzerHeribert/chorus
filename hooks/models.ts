// Pure: which models are switched off, the catalog without them, and the difficulty rungs of what is left.
import type { Catalog, Family, Worker, WorkerCatalog } from './agents'

const WORKER_NAMES: Worker[] = ['codex', 'gemini']

/** "gpt-6-luna, *-hydrogen:low, gemini/gemini-4-carbon, codex" as separate patterns; blanks and case dropped. */
export const parsePatterns = (text: unknown): string[] =>
  String(text ?? '').toLowerCase().split(/[\s,;]+/).map(s => s.trim()).filter(Boolean)

type Parsed = { worker?: Worker; whole?: boolean; model: RegExp; effort?: string; text: string }

function parse(p: string): Parsed {
  if ((WORKER_NAMES as string[]).includes(p)) return { worker: p as Worker, whole: true, model: /^/, text: p }
  let rest = p
  let worker: Worker | undefined
  const slash = rest.indexOf('/')
  if (slash > 0 && (WORKER_NAMES as string[]).includes(rest.slice(0, slash))) { worker = rest.slice(0, slash) as Worker; rest = rest.slice(slash + 1) }
  const colon = rest.lastIndexOf(':')
  const effort = colon > 0 ? rest.slice(colon + 1) : undefined
  const model = colon > 0 ? rest.slice(0, colon) : rest
  const glob = new RegExp(`^${model.split('*').map(s => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`)
  return { worker, model: glob, effort: effort === '*' ? undefined : effort, text: p }
}

/** Is this worker / model / effort switched off by any pattern? An effort left out asks about the model as a whole. */
export function isOff(patterns: string[], worker: Worker, model: string, effort?: string): boolean {
  const m = model.toLowerCase()
  return patterns.some(p => {
    const q = parse(p)
    if (q.whole) return q.worker === worker
    if (q.worker && q.worker !== worker) return false
    if (!q.model.test(m)) return false
    return q.effort === undefined || (effort !== undefined && effort.toLowerCase() === q.effort)
  })
}

/** Efforts from lightest to heaviest; a tie in score goes to the lighter one. An effort not listed ranks last. */
export const EFFORT_ORDER = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'persistent', 'ultra']
const eRank = (e: string) => { const i = EFFORT_ORDER.indexOf(e); return i < 0 ? 99 : i }

function bestOf(families: Family[], was: WorkerCatalog['best']): WorkerCatalog['best'] {
  let top: { f: Family; e: { effort: string; score: number | null } } | undefined
  for (const f of families) for (const e of f.efforts) {
    if (e.score === null) continue
    if (!top || e.score > (top.e.score as number) || (e.score === top.e.score && eRank(e.effort) < eRank(top.e.effort))) top = { f, e }
  }
  if (top) return { name: top.f.name, model: top.f.model, effort: top.e.effort, score: top.e.score }
  return was && families.some(f => f.model === was.model) ? was : null
}

/** The catalog as Claude and the router see it: switched-off models, efforts and workers removed. */
export function filterCatalog(c: Catalog, patterns: string[]): Catalog {
  if (patterns.length === 0) return c
  const out = { ...c, workers: { ...c.workers } }
  for (const w of WORKER_NAMES) {
    const wc = c.workers[w]
    if (!wc) continue
    if (isOff(patterns, w, '')) { out.workers[w] = { ...wc, best: null, families: [] }; continue }
    const families = wc.families
      .map(f => {
        const efforts = f.efforts.filter(e => !isOff(patterns, w, f.model, e.effort))
        return { ...f, efforts, top: efforts.reduce((m, e) => Math.max(m, e.score ?? -1), -1) }
      })
      .filter(f => f.efforts.length > 0)
      .sort((a, b) => b.top - a.top)
    out.workers[w] = { ...wc, best: bestOf(families, wc.best), families }
  }
  return out
}

/** Efforts that spend usage limits far faster than the score they add; automatic picks leave them out unless allowed. */
// Never picked unless allowed (allowMax): they spend usage limits far faster than they add score.
// ultra delegates inside the worker; persistent (GPT-6.3) keeps a worker going on long tasks, past a bounded subagent job.
export const HEAVY = ['max', 'ultra', 'persistent']

/**
 * The effort to run a model at when nobody named one. Heavy efforts are left out unless allowed (and kept if nothing else is scored).
 * "top": the highest score left, a tie to the lower effort. "balanced": the lowest effort within 5 points of that.
 */
export function pickEffort(efforts: { effort: string; score: number | null }[], policy: 'top' | 'balanced', allowMax: boolean): string | undefined {
  const scored = efforts.filter(e => e.score !== null)
  const light = scored.filter(e => !HEAVY.includes(e.effort))
  const pool = (allowMax || light.length === 0 ? scored : light).sort((a, b) => (b.score as number) - (a.score as number) || eRank(a.effort) - eRank(b.effort))
  const top = pool[0]
  if (!top) return undefined // nothing scored: the CLI's own default, never the lowest rung
  if (policy === 'top') return top.effort
  return pool.filter(e => (e.score as number) >= (top.score as number) - 5).sort((a, b) => eRank(a.effort) - eRank(b.effort))[0]?.effort
}

/** How close to the best score a model must be to stand for routine and for light work. */
export const BANDS = { top: 1, mid: 0.9, light: 0.75 } as const
export type Tier = keyof typeof BANDS

/** The cheapest model within a band of the best score; a tie goes to the higher score. Unknown prices rank last. */
export function rung(wc: WorkerCatalog | undefined, tier: Tier): Family | undefined {
  const scored = (wc?.families ?? []).filter(f => f.top >= 0)
  const top = scored[0]
  if (!top) return undefined
  if (tier === 'top') return top
  const floor = top.top * BANDS[tier]
  const price = (f: Family) => f.price?.in ?? Infinity
  return scored.filter(f => f.top >= floor).sort((a, b) => price(a) - price(b) || (price(a) === Infinity ? a.top - b.top : b.top - a.top))[0]
}

/** What a hint on the Agent call stands for: haiku is light work, sonnet routine, anything else the best. */
export const tierOf = (hint: unknown): Tier => (hint === 'haiku' ? 'light' : hint === 'sonnet' ? 'mid' : 'top')

/** One line for Claude: which model fits which weight of task, from the live scores and prices. */
export function ladderLine(wc: WorkerCatalog | undefined): string {
  const [t, m, l] = (['top', 'mid', 'light'] as Tier[]).map(x => rung(wc, x))
  if (!t) return ''
  const parts = [`hardest work on ${t.model} (the default)`]
  if (m && m.model !== t.model) parts.push(`routine work on ${m.model}`)
  if (l && l.model !== t.model && l.model !== m?.model) parts.push(`light work on ${l.model}`)
  return parts.length > 1 ? `Match the model to the task: ${parts.join(', ')}.` : ''
}

/** The /chorus models view: every model of the live catalog, numbered, with its on/off mark. */
export function listing(full: Catalog, patterns: string[]): { text: string; rows: { worker: Worker; model: string }[] } {
  const rows: { worker: Worker; model: string }[] = []
  const lines: string[] = []
  for (const w of WORKER_NAMES) {
    const wc = full.workers[w]
    lines.push('', `${w === 'codex' ? 'Codex' : 'Gemini'}${isOff(patterns, w, '') ? '  (switched off)' : ''}`)
    for (const f of wc?.families ?? []) {
      rows.push({ worker: w, model: f.model })
      const off = isOff(patterns, w, f.model)
      const some = !off && f.efforts.some(e => isOff(patterns, w, f.model, e.effort))
      const dis = f.efforts.filter(e => isOff(patterns, w, f.model, e.effort)).map(e => e.effort)
      const price = f.price ? `$${f.price.in}/$${f.price.out}` : ''
      lines.push(`  ${String(rows.length).padStart(2)}  ${off ? '○' : '●'} ${f.model.padEnd(28)} ${f.top >= 0 ? String(f.top).padStart(3) : '  –'}  ${price.padEnd(9)}${some ? `  off at: ${dis.join(', ')}` : ''}`)
    }
  }
  return { text: lines.join('\n'), rows }
}

/** `on`/`off` with a target: a number from the listing, a pattern, or "all" for on. Answers the new patterns and what changed. */
export function toggle(patterns: string[], op: 'on' | 'off', target: string, rows: { worker: Worker; model: string }[]): { patterns: string[]; note: string } {
  const t = target.trim().toLowerCase()
  if (!t) return { patterns, note: `${op} what? A number from the list, a model, or ${op === 'on' ? '"all"' : 'a pattern like *-luna'}.` }
  if (op === 'on' && t === 'all') return { patterns: [], note: 'Every model is on.' }
  const picked = t.split(/[\s,]+/).filter(Boolean).flatMap(x => (/^\d+$/.test(x) ? [rows[Number(x) - 1] ? rows[Number(x) - 1]!.model : ''] : [x])).filter(Boolean)
  if (picked.length === 0) return { patterns, note: `No model with that number.` }
  let next = [...patterns]
  const freed: string[] = []
  for (const p of picked) {
    if (op === 'off') { if (!next.includes(p)) next.push(p); continue }
    const covers = (x: string) => x === p || (!parse(x).whole && parse(x).model.test(p))
    freed.push(...next.filter(covers).filter(x => x !== p))
    next = next.filter(x => !covers(x))
  }
  const also = freed.length ? ` (that also switched on what ${freed.join(', ')} covered)` : ''
  return { patterns: next, note: `${op === 'off' ? 'Off' : 'On'}: ${picked.join(', ')}${op === 'on' ? also : ''}.` }
}
