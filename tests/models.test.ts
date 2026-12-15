import test from 'node:test'
import assert from 'node:assert/strict'
import { filterCatalog, isOff, ladderLine, listing, parsePatterns, rung, tierOf, toggle } from '../hooks/models.ts'
import { decide, DEFAULTS, pickWorker } from '../hooks/route.ts'
import { modelList } from '../hooks/agents.ts'
import type { Catalog, Family } from '../hooks/agents.ts'

const fam = (model: string, price: number | null, efforts: Record<string, number>): Family => ({
  model, name: model, top: Math.max(...Object.values(efforts)), price: price === null ? null : { in: price, out: price * 5 },
  efforts: Object.entries(efforts).map(([effort, score]) => ({ effort, score })).sort((a, b) => b.score - a.score),
})
// the live numbers of 2026-12-03
const catalog = (): Catalog => ({
  source: 'test',
  workers: {
    codex: { best: { name: 'astra', model: 'gpt-6.2-astra', effort: 'xhigh', score: 62 }, families: [
      fam('gpt-6.2-astra', 8, { xhigh: 62, max: 62, high: 60, low: 46 }), fam('gpt-6.2-sol', 2, { max: 57, high: 55, low: 41 }),
      fam('gpt-6.1-sol', 2, { max: 55, high: 50 }), fam('gpt-6.1-terra', 1, { max: 51, high: 43 }), fam('gpt-6-luna', 0.1, { max: 28, low: 10 }),
    ] },
    gemini: { best: { name: 'neon', model: 'gemini-4-neon', effort: 'xhigh', score: 62 }, families: [
      fam('gemini-4-neon', 3, { xhigh: 62, high: 60 }), fam('gemini-4-carbon', 4, { high: 60, low: 54 }), fam('gemini-4-hydrogen', 1.5, { xhigh: 54, low: 27 }),
    ] },
  },
})

test('patterns: comma, space and case', () => assert.deepEqual(parsePatterns('GPT-6-Luna, *-hydrogen:low  codex'), ['gpt-6-luna', '*-hydrogen:low', 'codex']))

test('isOff: model, glob, effort, worker, worker-prefixed', () => {
  assert.equal(isOff(['gpt-6-luna'], 'codex', 'gpt-6-luna'), true)
  assert.equal(isOff(['gpt-6-luna'], 'codex', 'gpt-5.6-luna'), false)
  assert.equal(isOff(['*-luna'], 'codex', 'gpt-5.6-luna'), true)
  assert.equal(isOff(['gemini-4-hydrogen:low'], 'gemini', 'gemini-4-hydrogen', 'low'), true)
  assert.equal(isOff(['gemini-4-hydrogen:low'], 'gemini', 'gemini-4-hydrogen', 'high'), false)
  assert.equal(isOff(['gemini-4-hydrogen:low'], 'gemini', 'gemini-4-hydrogen'), false) // one effort off is not the model off
  assert.equal(isOff(['codex'], 'codex', 'anything'), true)
  assert.equal(isOff(['codex'], 'gemini', 'gemini-4-neon'), false)
  assert.equal(isOff(['gemini/gpt-6-luna'], 'codex', 'gpt-6-luna'), false)
})

test('filterCatalog: no patterns leaves the catalog as it is; efforts, models, workers go; best is recomputed', () => {
  const c = catalog()
  assert.equal(filterCatalog(c, []), c)
  const f = filterCatalog(c, ['gpt-6.2-astra:xhigh', 'gpt-6.2-astra:max', 'gpt-6-luna', 'gemini'])
  assert.deepEqual(f.workers.codex.families.map(x => x.model), ['gpt-6.2-astra', 'gpt-6.2-sol', 'gpt-6.1-sol', 'gpt-6.1-terra'])
  assert.deepEqual(f.workers.codex.families[0]!.efforts.map(e => e.effort), ['high', 'low'])
  assert.equal(f.workers.codex.families[0]!.top, 60)
  assert.deepEqual(f.workers.codex.best && [f.workers.codex.best.model, f.workers.codex.best.effort], ['gpt-6.2-astra', 'high'])
  assert.equal(f.workers.gemini.families.length, 0)
  assert.equal(f.workers.gemini.best, null)
  assert.equal(c.workers.codex.families.length, 5) // the original is untouched
})

test('rungs follow the live scores and prices', () => {
  const c = catalog()
  assert.equal(rung(c.workers.codex, 'top')?.model, 'gpt-6.2-astra')
  assert.equal(rung(c.workers.codex, 'mid')?.model, 'gpt-6.2-sol') // 57 is within 90% of 62, at $2
  assert.equal(rung(c.workers.codex, 'light')?.model, 'gpt-6.1-terra') // 51 is within 75%, at $1; luna's 28 is not
  assert.equal(rung(c.workers.gemini, 'mid')?.model, 'gemini-4-neon')
  assert.equal(rung(c.workers.gemini, 'light')?.model, 'gemini-4-hydrogen')
  assert.equal(rung({ best: null, families: [] }, 'light'), undefined)
})

test('rungs adapt when models are switched off', () => {
  const f = filterCatalog(catalog(), ['gpt-6.2-sol', 'gpt-6.1-terra', 'gpt-6.1-sol'])
  assert.equal(rung(f.workers.codex, 'light')?.model, 'gpt-6.2-astra') // nothing cheaper is within the band
  assert.equal(ladderLine(f.workers.codex), '')
})

test('ladder line and the hint on an Agent call', () => {
  assert.equal(ladderLine(catalog().workers.codex), 'Match the model to the task: hardest work on gpt-6.2-astra (the default), routine work on gpt-6.2-sol, light work on gpt-6.1-terra.')
  assert.equal(tierOf('haiku'), 'light')
  assert.equal(tierOf('sonnet'), 'mid')
  assert.equal(tierOf('opus'), 'top')
  assert.equal(tierOf(undefined), 'top')
  assert.match(modelList(catalog().workers.codex, 4), /gpt-6\.2-astra \(xhigh 62/)
})

test('toggle: numbers, patterns, on frees what covered it, all clears', () => {
  const { rows } = listing(catalog(), [])
  assert.equal(rows[4]?.model, 'gpt-6-luna')
  assert.deepEqual(toggle([], 'off', '5', rows).patterns, ['gpt-6-luna'])
  assert.deepEqual(toggle([], 'off', '*-luna, 2', rows).patterns, ['*-luna', 'gpt-6.2-sol'])
  const on = toggle(['*-luna', 'gemini-4-hydrogen:low'], 'on', 'gpt-6-luna', rows)
  assert.deepEqual(on.patterns, ['gemini-4-hydrogen:low'])
  assert.match(on.note, /also switched on what \*-luna covered/)
  assert.deepEqual(toggle(['a', 'b'], 'on', 'all', rows).patterns, [])
  assert.match(toggle([], 'off', '', rows).note, /off what/)
  assert.match(toggle([], 'off', '99', rows).note, /No model with that number/)
})

test('listing marks what is off', () => {
  const t = listing(catalog(), ['gpt-6-luna', 'gemini-4-hydrogen:low']).text
  assert.match(t, /○ gpt-6-luna/)
  assert.match(t, /● gemini-4-hydrogen .*off at: low/)
})

test('routing by hint: light work goes to a cheaper rung and alternates, hardest work to the best score', () => {
  const task = { subagentType: 'general-purpose', prompt: 'Implement the feature described in the spec. '.repeat(10) }
  const top = decide({ ...task }, DEFAULTS, {}, catalog(), 0)
  assert.ok(top.route && top.model === 'gpt-6.2-astra' || top.route && top.model === 'gemini-4-neon')
  const light = decide({ ...task, tier: 'light' }, DEFAULTS, { last: 'gemini' }, catalog(), 0)
  assert.ok(light.route)
  if (light.route) { assert.equal(light.worker, 'codex'); assert.equal(light.model, 'gpt-6.1-terra'); assert.match(light.why, /light work/) }
  const other = decide({ ...task, tier: 'light' }, DEFAULTS, { last: 'codex' }, catalog(), 0)
  if (other.route) { assert.equal(other.worker, 'gemini'); assert.equal(other.model, 'gemini-4-hydrogen') }
  const mid = decide({ ...task, tier: 'mid' }, DEFAULTS, { last: 'gemini' }, catalog(), 0)
  if (mid.route) assert.equal(mid.model, 'gpt-6.2-sol')
})

test('routing never lands on what is switched off', () => {
  const f = filterCatalog(catalog(), ['gpt-6.1-terra', 'gemini-4-hydrogen'])
  const task = { subagentType: 'general-purpose', prompt: 'Implement the feature described in the spec. '.repeat(10), tier: 'light' as const }
  const d = decide(task, DEFAULTS, { last: 'gemini' }, f, 0)
  assert.ok(d.route)
  if (d.route) assert.notEqual(d.model, 'gpt-6.1-terra')
  assert.equal(pickWorker({}, filterCatalog(catalog(), ['codex']), DEFAULTS, 0).worker, 'gemini')
  assert.equal(pickWorker({}, filterCatalog(catalog(), ['codex', 'gemini']), DEFAULTS, 0).worker, null)
})

import { pickEffort } from '../hooks/models.ts'
test('GPT-6.3\'s persistent and ultra efforts count as heavy: xhigh is picked, not persistent', () => {
  const e = [{ effort: 'max', score: 64 }, { effort: 'persistent', score: 63 }, { effort: 'xhigh', score: 62 }, { effort: 'high', score: 61 }, { effort: 'medium', score: 57 }, { effort: 'ultra', score: null }]
  assert.equal(pickEffort(e, 'top', false), 'xhigh')
  assert.equal(pickEffort(e, 'balanced', false), 'medium') // the lightest within 5 of xhigh's 62
  assert.equal(pickEffort(e, 'top', true), 'max')
})

test('pickEffort leaves max out unless allowed', () => {
  const e = [{ effort: 'max', score: 62 }, { effort: 'xhigh', score: 62 }, { effort: 'high', score: 60 }, { effort: 'medium', score: 57 }, { effort: 'low', score: 46 }]
  assert.equal(pickEffort(e, 'top', false), 'xhigh')
  assert.equal(pickEffort(e, 'top', true), 'xhigh') // a tie goes to the lower effort
  assert.equal(pickEffort([{ effort: 'max', score: 57 }, { effort: 'xhigh', score: 56 }, { effort: 'high', score: 55 }], 'top', false), 'xhigh')
  assert.equal(pickEffort([{ effort: 'max', score: 57 }, { effort: 'xhigh', score: 56 }, { effort: 'high', score: 55 }], 'top', true), 'max')
  assert.equal(pickEffort(e, 'balanced', false), 'medium') // lowest effort within 5 points of 62
  assert.equal(pickEffort([{ effort: 'max', score: 28 }], 'top', false), 'max') // nothing else scored: it is all there is
  assert.equal(pickEffort([{ effort: 'ultra', score: null }, { effort: 'high', score: null }], 'top', false), undefined) // unscored: leave it to the CLI
})
test('the effort in a routing decision avoids max by default', () => {
  const c = catalog()
  c.workers.codex.families[1] = fam('gpt-6.2-sol', 2, { max: 57, xhigh: 56, high: 55, low: 41 })
  const d = decide({ subagentType: 'general-purpose', prompt: 'Implement the feature described in the spec. '.repeat(10) }, DEFAULTS, { last: 'gemini' }, filterCatalog({ ...c, workers: { ...c.workers, gemini: { best: null, families: [] } } }, ['gpt-6.2-astra']), 0)
  assert.ok(d.route)
  if (d.route) { assert.equal(d.model, 'gpt-6.2-sol'); assert.equal(d.effort, 'xhigh') }
  const m = decide({ subagentType: 'general-purpose', prompt: 'Implement the feature described in the spec. '.repeat(10) }, { ...DEFAULTS, allowMax: true }, { last: 'gemini' }, filterCatalog({ ...c, workers: { ...c.workers, gemini: { best: null, families: [] } } }, ['gpt-6.2-astra']), 0)
  if (m.route) assert.equal(m.effort, 'max')
})
test('a CLI that is not there is not usable and its status shows in the table', async () => {
  const { usable, table } = await import('../hooks/agents.ts')
  assert.equal(usable(undefined), true)
  assert.equal(usable({ best: null, families: [], status: { state: 'missing', detail: 'agy was not found on PATH' } }), false)
  assert.equal(usable({ best: null, families: [], status: { state: 'not-signed-in', detail: 'x' } }), false)
  assert.equal(usable({ best: null, families: [], status: { state: 'unreadable', detail: 'x' } }), true)
  const c = catalog(); c.workers.gemini = { best: null, families: [], status: { state: 'missing', detail: 'agy was not found on PATH' } }
  c.workers.codex.status = { state: 'ready', detail: 'ok', version: '0.173.0' }
  assert.match(table(c), /Codex — default .*ready \(0\.173\.0\)/)
  assert.match(table(c), /Gemini \(Antigravity\) — agy was not found on PATH/)
})

test('filtering keeps each worker status, so a missing CLI stays missing', () => {
  const c = catalog()
  c.workers.gemini = { best: null, families: [], status: { state: 'missing', detail: 'agy was not found on PATH' } }
  c.workers.codex.status = { state: 'ready', detail: 'ok' }
  const f = filterCatalog(c, ['gpt-6-luna'])
  assert.equal(f.workers.gemini.status?.state, 'missing')
  assert.equal(f.workers.codex.status?.state, 'ready')
  assert.equal(filterCatalog(c, ['codex']).workers.codex.status?.state, 'ready')
})
