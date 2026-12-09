// Pure: whether a spawn should run on another model, on which worker, model and effort. No engine calls in here.
import type { Catalog, Worker, WorkerCatalog } from './agents'
import { HEAVY, pickEffort, rung } from './models.ts'
import type { Tier } from './models.ts'

export type Config = { routing: 'auto' | 'nudge' | 'off'; codexCutoff: number; geminiCooldownMin: number; effortPolicy: 'top' | 'balanced'; minTaskChars: number; allowMax: boolean }
export const DEFAULTS: Config = { routing: 'auto', codexCutoff: 100, geminiCooldownMin: 60, effortPolicy: 'top', minTaskChars: 240, allowMax: false }

export type State = { last?: Worker; codex?: { usedPercent?: number; resetsAt?: number; limitReached?: boolean }; gemini?: { blockedUntil?: number } }
export type Spawn = { subagentType: string; prompt: string; background?: boolean; fork?: boolean; isTeammate?: boolean; tier?: Tier; model?: string; isolation?: string }
export type Variant = { model: string; effort: string; score: number | null }
export type Decision =
  | { route: false; why: string }
  | { route: true; worker: Worker; model: string; effort: string; score: number | null; header: string; label: string; why: string }

export function configFrom(o: Record<string, unknown>): Config {
  const pickOf = <T extends string>(v: unknown, ok: readonly T[], d: T): T => (ok.includes(v as T) ? (v as T) : d)
  const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d)
  return {
    routing: pickOf(o.routing, ['auto', 'nudge', 'off'] as const, DEFAULTS.routing),
    codexCutoff: num(o.codexCutoff, DEFAULTS.codexCutoff),
    geminiCooldownMin: num(o.geminiCooldownMin, DEFAULTS.geminiCooldownMin),
    effortPolicy: pickOf(o.effortPolicy, ['top', 'balanced'] as const, DEFAULTS.effortPolicy),
    minTaskChars: num(o.minTaskChars, DEFAULTS.minTaskChars),
    allowMax: o.allowMax === true,
  }
}

const ORDER = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']
const effortRank = (e: string) => { const i = ORDER.indexOf(e); return i < 0 ? 99 : i }
const LABEL: Record<Worker, string> = { codex: 'Codex', gemini: 'Gemini' }

export const variantsOf = (c: WorkerCatalog | undefined): Variant[] =>
  (c?.families ?? []).flatMap(f => f.efforts.map(e => ({ model: f.model, effort: e.effort, score: e.score })))


const byBest = (a: Variant, b: Variant) => (b.score ?? -1) - (a.score ?? -1) || effortRank(a.effort) - effortRank(b.effort)

/** Highest score wins, a tie to the lower effort. "balanced": the lowest effort within 5 points of the top. */
export function chooseVariant(vs: Variant[], policy: Config['effortPolicy']): Variant {
  const scored = vs.filter(v => v.score !== null).sort(byBest)
  const top = scored[0]
  if (!top) return { model: '', effort: '', score: null } // no scores: the CLI's own default
  if (policy === 'top') return top
  const topScore = top.score as number
  return scored.filter(v => (v.score as number) >= topScore - 5).sort((a, b) => effortRank(a.effort) - effortRank(b.effort) || byBest(a, b))[0] as Variant
}

const CONTEXT_BOUND = /\b(as (we )?discussed|see above|the above|earlier in this (conversation|session)|you just|previous (message|step|turn)|this conversation|we (just|were))\b/i
const QUICK_LOOKUP = /^\s*(find|where|which|list|what|show|look up|search|grep|locate|explain|trace|read)\b/i
const LOOKS_READ_ONLY = /\b(review|second opinion|audit|critique|assess)\b/i
const LOOKS_EDITING = /\b(fix|implement|write|add|change|edit|refactor|create|update|rename|migrate|build)\b/i

/** Is this spawn work that stands alone and is worth a worker? */
export function candidate(s: Spawn, cfg: Config): { ok: boolean; why: string; readOnly: boolean } {
  const readOnly = LOOKS_READ_ONLY.test(s.prompt) && !LOOKS_EDITING.test(s.prompt)
  if (s.subagentType !== 'general-purpose') return { ok: false, why: `${s.subagentType} is left alone`, readOnly }
  if (s.fork || s.isTeammate) return { ok: false, why: 'a fork or teammate needs this conversation', readOnly }
  if (s.prompt.length < cfg.minTaskChars) return { ok: false, why: 'the task is short; a lookup or small edit costs more handed off', readOnly }
  if (QUICK_LOOKUP.test(s.prompt) && s.prompt.length < cfg.minTaskChars * 3) return { ok: false, why: 'it reads as a lookup', readOnly }
  if (CONTEXT_BOUND.test(s.prompt)) return { ok: false, why: 'it leans on this conversation, which the worker never sees', readOnly }
  return { ok: true, why: 'it stands alone', readOnly }
}

/** Which worker has room: Codex unless its window is at the cutoff, Gemini unless it refused for quota lately. */
export function pickWorker(state: State, catalog: Catalog, cfg: Config, now: number, tier: Tier = 'top'): { worker: Worker; why: string } | { worker: null; why: string } {
  const has = (w: Worker) => (catalog.workers[w]?.families.length ?? 0) > 0
  const best = (w: Worker) => Math.max(-1, ...variantsOf(catalog.workers[w]).filter(v => cfg.allowMax || !HEAVY.includes(v.effort)).map(v => v.score ?? -1))
  const c = state.codex
  const codexFull = !!c && (c.limitReached === true || ((c.usedPercent ?? 0) >= cfg.codexCutoff && (c.resetsAt ?? Infinity) * 1000 > now))
  const geminiOff = (state.gemini?.blockedUntil ?? 0) > now
  const ok: Worker[] = (['codex', 'gemini'] as Worker[]).filter(w => has(w) && !(w === 'codex' ? codexFull : geminiOff))
  if (ok.length === 0) return { worker: null, why: 'no worker has room (Codex full or missing, Gemini cooling down or missing)' }
  if (ok.length === 1) return { worker: ok[0] as Worker, why: `${LABEL[ok[0] as Worker]} is the one with room` }
  const [a, b] = [best('codex'), best('gemini')]
  // Only the hardest work goes to whoever scores higher; lighter work alternates, since either worker has a model for it.
  if (tier === 'top' && a !== b) { const w: Worker = a > b ? 'codex' : 'gemini'; return { worker: w, why: `${LABEL[w]} has the higher score (${Math.max(a, b)} against ${Math.min(a, b)})` } }
  const w: Worker = state.last === 'codex' ? 'gemini' : 'codex'
  const because = tier === 'top' ? `the best scores tie at ${a}` : `the task is ${tier === 'mid' ? 'routine' : 'light'}, so score does not decide`
  return { worker: w, why: `${because}, so it goes to ${LABEL[w]}, which did not take the last task` }
}

export function decide(spawn: Spawn, cfg: Config, state: State, catalog: Catalog | undefined, now: number): Decision {
  if (cfg.routing !== 'auto') return { route: false, why: `routing is ${cfg.routing}` }
  if (!catalog) return { route: false, why: 'the catalog is not loaded' }
  if (spawn.model) return { route: false, why: `Claude asked for ${spawn.model} by name` } // a choice, not a difficulty
  if (spawn.isolation) return { route: false, why: `Claude asked for isolation: ${spawn.isolation}` } // the worker would edit the main checkout
  const cand = candidate(spawn, cfg)
  if (!cand.ok) return { route: false, why: cand.why }
  const tier = spawn.tier ?? 'top'
  const w = pickWorker(state, catalog, cfg, now, tier)
  if (w.worker === null) return { route: false, why: w.why }
  const wc = catalog.workers[w.worker]
  // The rung's model; the best effort of the best model at the top, the lowest effort near its best below.
  const family = rung(wc, tier)
  const effort = family ? pickEffort(family.efforts, tier === 'top' ? cfg.effortPolicy : 'balanced', cfg.allowMax) : undefined
  const v = family
    ? { model: family.model, effort: effort ?? '', score: family.efforts.find(e => e.effort === effort)?.score ?? null }
    : chooseVariant(variantsOf(wc), cfg.effortPolicy)
  const header = [v.model && `model: ${v.model}`, v.effort && `effort: ${v.effort}`, cand.readOnly && 'read-only: yes'].filter(Boolean).join('\n')
  const label = `${LABEL[w.worker]}${v.model ? ` · ${v.model}${v.effort ? ` ${v.effort}` : ''}` : ''}`
  return { route: true, worker: w.worker, model: v.model, effort: v.effort, score: v.score, header, label, why: `${cand.why}${tier === 'top' ? '' : `, it is ${tier === 'mid' ? 'routine' : 'light'} work`}, and ${w.why}` }
}
