// Scores: Artificial Analysis (https://artificialanalysis.ai/), free API, trimmed fixture.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { scoreMap, codexVariants, agyVariants, pick, families, norm, splitName } from '../bridge/rank.mjs'
import { decide } from '../bridge/policy.mjs'
import { report } from '../bridge/report.mjs'

const read = (f) => fs.readFileSync(new URL(`./fixtures/${f}`, import.meta.url), 'utf8')
const scores = scoreMap(JSON.parse(read('aa-free.json')))
const codex = codexVariants(JSON.parse(read('codex-models.json')), scores)
const gemini = agyVariants(read('agy-models.txt').split('\n').filter(Boolean), scores)

test('names meet across spellings', () => {
  assert.equal(norm('GPT-6.2-Sol'), norm('GPT-6.2 Sol'))
  assert.deepEqual(splitName('Gemini 4 Neon (XHigh)'), { base: 'Gemini 4 Neon', label: 'XHigh' })
})
test('codex variants take the AA score of their model and effort', () => {
  const v = (m, e) => codex.find((x) => x.model === m && x.effort === e)
  assert.equal(v('gpt-6.2-astra', 'xhigh').score, 62)
  assert.equal(v('gpt-6.2-sol', 'low').score, 41)
  assert.equal(v('gpt-6.2-astra', 'ultra').score, null)
})
test('hidden models are not offered', () => assert.ok(!codex.some((v) => v.model === 'gpt-reserve')))
test('agy variants carry the id, the family and the score', () => {
  const v = gemini.find((x) => x.id === 'gemini-4-neon-high')
  assert.equal(v.model, 'gemini-4-neon'); assert.equal(v.effort, 'high'); assert.equal(v.score, 60)
  assert.equal(gemini.find((x) => x.id === 'gemini-pro-orchestrator').score, null)
})
test('highest score wins; a tie goes to the lower effort', () => {
  const best = pick(codex)
  assert.equal(best.score, 62); assert.equal(best.model, 'gpt-6.2-astra'); assert.equal(best.effort, 'xhigh') // max ties at 62
  assert.equal(pick(gemini).score, 62)
})
test('a model asked picks its own best effort; effort asked is honoured', () => {
  assert.equal(pick(codex, { model: 'gpt-6.2-sol' }).effort, 'max')
  assert.equal(pick(codex, { model: 'GPT-6.2 Sol', effort: 'low' }).score, 41)
  assert.equal(pick(gemini, { model: 'gemini-4-carbon', effort: 'low' }).id, 'gemini-4-carbon-low')
})
test('a model the catalog does not know passes through', () => {
  const p = pick(codex, { model: 'gpt-7-nova', effort: 'high' })
  assert.deepEqual([p.model, p.effort, p.passthrough], ['gpt-7-nova', 'high', true])
})
test('families rank best first', () => {
  const f = families(codex); assert.equal(f[0].model, 'gpt-6.2-astra'); assert.ok(f[0].top >= f[1].top)
})
test('policy: edits stay inside the workspace, read workers only look', () => {
  const cwd = '/work/p'
  assert.ok(decide({ access: 'edit', cwd, toolCall: { kind: 'edit', args: { Path: '/work/p/a.txt' } } }).allow)
  assert.ok(!decide({ access: 'edit', cwd, toolCall: { kind: 'edit', args: { Path: '/etc/hosts' } } }).allow)
  assert.ok(!decide({ access: 'edit', cwd, toolCall: { kind: 'edit', locations: [{ path: '/work/p/../x' }] } }).allow)
  assert.ok(!decide({ access: 'read', cwd, toolCall: { kind: 'execute' } }).allow)
  assert.ok(decide({ access: 'read', cwd, toolCall: { kind: 'read' } }).allow)
})
test('report names who ran, what it cost and how to continue', () => {
  const r = report({ worker: 'codex', variant: pick(codex), result: { text: 'done', usage: { total: 27531 }, session: 's1' }, steps: [{ kind: 'command', text: 'ls' }], ms: 72000, changes: ' M a.txt' })
  for (const s of ['codex · GPT-6.2-Astra (xhigh) · AA 62', '1:12', '28k tok', '▸ ls', 'resume']) assert.ok(r.includes(s), s)
})
