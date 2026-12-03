// Pure: turns each CLI's live model catalog plus Artificial Analysis scores into ranked variants.
// A variant is one (model, effort) pair, the unit AA scores. Highest score wins; ties go to the lower effort.

export const EFFORTS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']
const effortRank = (e) => { const i = EFFORTS.indexOf(String(e ?? '').toLowerCase()); return i < 0 ? 99 : i }

/** "GPT-6.2-Sol" and "GPT-6.2 Sol" meet: lower case, runs of anything but letters, digits and dots become one space. */
export const norm = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9.]+/g, ' ').trim()

/** "Gemini 4 Neon (High)" -> { base: "Gemini 4 Neon", label: "High" }. */
export function splitName(name) {
  const m = /^(.*?)\s*\(([^)]*)\)\s*$/.exec(String(name ?? ''))
  return m ? { base: m[1], label: m[2] } : { base: String(name ?? ''), label: '' }
}

export const keyOf = (base, effort) => `${norm(base)}|${norm(effort)}`

/** AA rows (models/free) -> Map of "base|effort" to { score, release, name }. Only rows with an intelligence index. */
export function scoreMap(rows) {
  const map = new Map()
  for (const r of rows ?? []) {
    const score = r?.evaluations?.artificial_analysis_intelligence_index
    if (typeof score !== 'number') continue
    const { base, label } = splitName(r.name)
    const pr = r.pricing ?? {}
    map.set(keyOf(base, label), { score, release: r.release_date ?? '', name: r.name, price: typeof pr.price_1m_input_tokens === 'number' ? { in: pr.price_1m_input_tokens, out: pr.price_1m_output_tokens } : null })
  }
  return map
}

/** Codex catalog (`codex debug models`) -> one variant per listed model and effort. */
export function codexVariants(catalog, scores) {
  const out = []
  for (const m of catalog?.models ?? []) {
    if (m.visibility && m.visibility !== 'list') continue
    const levels = (m.supported_reasoning_levels ?? []).map((l) => l.effort ?? l)
    for (const effort of levels.length ? levels : [m.default_reasoning_level ?? 'medium']) {
      const hit = scores?.get(keyOf(m.display_name ?? m.slug, effort))
      out.push({ worker: 'codex', model: m.slug, effort, name: m.display_name ?? m.slug, score: hit?.score ?? null, price: hit?.price ?? null, release: hit?.release ?? '', context: m.context_window ?? null })
    }
  }
  return out
}

/** `agy models` lines "<id>\t<Name (Effort)>" -> variants; the effort is part of the id there. */
export function agyVariants(lines, scores) {
  const out = []
  for (const line of lines ?? []) {
    const [id, display] = String(line).split('\t')
    if (!id || !display || /fetching/i.test(id)) continue
    const split = splitName(display)
    const isEffort = EFFORTS.includes(split.label.toLowerCase()) // "(High)" is an effort; "Orchestrator (Neon)" is a model
    const base = isEffort ? split.base : display, effort = isEffort ? split.label.toLowerCase() : ''
    const hit = scores?.get(keyOf(base, effort))
    out.push({ worker: 'gemini', model: effort ? id.trim().replace(new RegExp(`-${effort}$`), '') : id.trim(), id: id.trim(), effort, name: base, score: hit?.score ?? null, price: hit?.price ?? null, release: hit?.release ?? '' })
  }
  return out
}

export const byBest = (a, b) =>
  (b.score ?? -1) - (a.score ?? -1) || effortRank(a.effort) - effortRank(b.effort) || String(b.release).localeCompare(String(a.release))

/**
 * The variant to run. Nothing asked: the top score. A model asked: its top score. A model and effort: that pair.
 * A model the catalog does not know passes through as asked, so a model that shipped today works today.
 */
export function pick(variants, { model, effort } = {}) {
  const sorted = [...variants].sort(byBest)
  const want = model ? norm(model) : ''
  const pool = want ? sorted.filter((v) => [v.model, v.id, v.name, `${v.name} ${v.effort}`].some((x) => x && norm(x) === want)) : sorted
  if (want && pool.length === 0) return { worker: variants[0]?.worker, model, effort: effort ?? '', id: model, score: null, passthrough: true }
  const exact = effort ? pool.filter((v) => norm(v.effort) === norm(effort)) : pool
  if (effort && exact.length === 0) return { ...pool[0], effort, passthrough: true }
  return exact[0] ?? null
}

/** Models best first: one row per model with its efforts scored, for descriptions and /chorus. */
export function families(variants) {
  const by = new Map()
  for (const v of variants) {
    const f = by.get(v.model) ?? { model: v.model, name: v.name, top: -1, price: null, efforts: [] }
    f.price ??= v.price ?? null
    f.efforts.push({ effort: v.effort, score: v.score })
    f.top = Math.max(f.top, v.score ?? -1)
    by.set(v.model, f)
  }
  const rows = [...by.values()]
  for (const f of rows) f.efforts.sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || effortRank(a.effort) - effortRank(b.effort))
  return rows.sort((a, b) => b.top - a.top)
}
