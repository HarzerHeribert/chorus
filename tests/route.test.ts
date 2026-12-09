import test from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULTS, chooseVariant, configFrom, decide, pickWorker, variantsOf } from '../hooks/route.ts'
import type { Catalog } from '../hooks/agents.ts'

const fam = (model: string, e: Record<string, number>) => ({ model, name: model, top: Math.max(...Object.values(e)), efforts: Object.entries(e).map(([effort, score]) => ({ effort, score })) })
const catalog: Catalog = {
  source: 'test',
  workers: {
    codex: { best: null, families: [fam('gpt-6.2-astra', { low: 46, medium: 57, high: 60, xhigh: 62, max: 62 }), fam('gpt-6.2-sol', { low: 41, medium: 52, high: 55, xhigh: 56, max: 57 })] },
    gemini: { best: null, families: [fam('gemini-4-neon', { low: 44, medium: 55, high: 60, xhigh: 62 }), fam('gemini-4-carbon', { low: 54, medium: 58, high: 60 })] },
  },
}
const BIG = 'Implement the retry module from the spec below. '.repeat(8)
const spawn = (o = {}) => ({ subagentType: 'general-purpose', prompt: BIG, ...o })
const NOW = 1_800_000_000_000

test('config falls back to the defaults for anything odd', () => {
  assert.deepEqual(configFrom({}), DEFAULTS)
  assert.equal(configFrom({ routing: 'sometimes', codexCutoff: 'x' }).routing, 'auto')
  assert.equal(configFrom({ codexCutoff: 80 }).codexCutoff, 80)
})
test('highest score wins; a tie goes to the lower effort', () => {
  const v = chooseVariant(variantsOf(catalog.workers.codex), 'top')
  assert.deepEqual([v.model, v.effort, v.score], ['gpt-6.2-astra', 'xhigh', 62])
})
test('balanced takes the lowest effort within 5 of the top', () => {
  assert.deepEqual(chooseVariant(variantsOf(catalog.workers.codex), 'balanced').effort, 'medium')
  const g = chooseVariant(variantsOf(catalog.workers.gemini), 'balanced')
  assert.deepEqual([g.model, g.effort], ['gemini-4-carbon', 'medium'])
})
test('a worker without scores runs the CLI default', () => {
  assert.deepEqual(chooseVariant([{ model: 'x', effort: 'low', score: null }], 'top'), { model: '', effort: '', score: null })
})
test('an Agent call that asks for a worktree stays on Claude', () => {
  const d = decide({ ...spawn(), isolation: 'worktree' }, DEFAULTS, {}, catalog, NOW)
  assert.ok(!d.route && d.why === 'Claude asked for isolation: worktree')
})

test('a model Claude names stays on Claude: only an Agent call with none is routed', () => {
  for (const model of ['opus', 'sonnet', 'haiku']) {
    const d = decide({ ...spawn(), model }, DEFAULTS, {}, catalog, NOW)
    assert.ok(!d.route && d.why === `Claude asked for ${model} by name`)
  }
  assert.ok(decide({ ...spawn(), model: '' }, DEFAULTS, {}, catalog, NOW).route)
})

test('a self-contained general-purpose spawn is routed, the tie alternating from the last task', () => {
  const a = decide(spawn(), DEFAULTS, { last: 'gemini' }, catalog, NOW)
  assert.ok(a.route && a.worker === 'codex' && a.model === 'gpt-6.2-astra' && a.header.includes('effort: xhigh'))
  const b = decide(spawn(), DEFAULTS, { last: 'codex' }, catalog, NOW)
  assert.ok(b.route && b.worker === 'gemini')
})
test('no cutoff by default: Codex at 95% is still used; a cutoff of 90 moves work to Gemini', () => {
  const state = { last: 'gemini' as const, codex: { usedPercent: 95, resetsAt: NOW / 1000 + 3600 } }
  const a = decide(spawn(), DEFAULTS, state, catalog, NOW); assert.ok(a.route && a.worker === 'codex')
  const b = decide(spawn(), { ...DEFAULTS, codexCutoff: 90 }, state, catalog, NOW); assert.ok(b.route && b.worker === 'gemini')
})
test('a window that has reset no longer blocks; a limit Codex reported does', () => {
  const past = { codex: { usedPercent: 100, resetsAt: NOW / 1000 - 10 } }
  assert.equal(pickWorker(past, catalog, DEFAULTS, NOW).worker !== null, true)
  assert.ok(pickWorker({ codex: { limitReached: true } }, catalog, DEFAULTS, NOW).why.includes('Gemini'))
})
test('Gemini cooling down moves work to Codex; both out means the spawn stays', () => {
  const cool = { last: 'codex' as const, gemini: { blockedUntil: NOW + 60000 } }
  const a = decide(spawn(), DEFAULTS, cool, catalog, NOW); assert.ok(a.route && a.worker === 'codex')
  const none = decide(spawn(), DEFAULTS, { ...cool, codex: { limitReached: true } }, catalog, NOW); assert.equal(none.route, false)
})
test('what stays on Claude', () => {
  for (const s of [spawn({ subagentType: 'Explore' }), spawn({ prompt: 'Find where retries are configured.' }), spawn({ fork: true }), spawn({ prompt: 'As we discussed above, ' + BIG }), spawn({ prompt: 'Where is the config loaded? ' + 'x'.repeat(300) })]) {
    assert.equal(decide(s, DEFAULTS, {}, catalog, NOW).route, false, s.prompt.slice(0, 40))
  }
})
test('off and nudge never reroute', () => {
  for (const routing of ['off', 'nudge'] as const) assert.equal(decide(spawn(), { ...DEFAULTS, routing }, {}, catalog, NOW).route, false)
})
test('a review is read-only; a build is not', () => {
  const r = decide(spawn({ prompt: 'Review the design in docs/ and give a critique of its weak spots. ' + BIG.replace(/Implement/g, 'Study') }), DEFAULTS, {}, catalog, NOW)
  assert.ok(r.route && r.header.includes('read-only: yes'))
  const b = decide(spawn(), DEFAULTS, {}, catalog, NOW); assert.ok(b.route && !b.header.includes('read-only'))
})
