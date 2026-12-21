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
test('report names who ran and for how long, then only facts to act on', () => {
  const r = report({ worker: 'codex', variant: pick(codex), result: { text: 'done', usage: { total: 27531 }, session: 's1' }, ms: 72000, changes: ['M a.txt'], commits: ['a1b2c3 Add a'] })
  for (const s of ['Codex · gpt-6.2-astra xhigh · 1 min', 'Commits: 1 new · a1b2c3 Add a', 'Uncommitted: 1 file · M a.txt', 'Resume: s1']) assert.ok(r.includes(s), s)
  for (const s of ['AA', 'tok', 'Steps', 'pass it as resume']) assert.ok(!r.includes(s), s)
})

import { readOnlyCommand } from '../bridge/policy.mjs'
test('a read-only worker may look the way a reviewer does, and nothing more', () => {
  for (const ok of ['git diff d1f07651..HEAD', 'git log --oneline -n 35', 'git show HEAD:src/a.ts', 'git status --short', 'ls -la', 'cat a.txt | head -50', 'grep -rn "foo" src | wc -l', 'rg TODO 2>/dev/null', 'find . -name "*.rs" -not -path "./target/*"', 'git diff --stat && git log -3', 'git branch --list', 'git tag -l'])
    assert.ok(readOnlyCommand(ok), ok)
  for (const bad of ['rm -rf x', 'git commit -am x', 'git push', 'git checkout main', 'git reset --hard', 'git diff --output=out.txt', 'git -c core.pager=sh log', 'git branch -D x', 'git tag -d v1', 'git remote add a b', 'find . -delete', 'find . -exec rm {} ;', 'cat a > b', 'echo hi >> a', 'ls $(rm x)', 'ls `id`', 'ls & rm x', 'cat a; rm b', 'curl http://x', 'sed -i s/a/b/ f', 'python3 -c "print(1)"', 'ls\nrm x', ''])
    assert.ok(!readOnlyCommand(bad), bad)
  const cwd = '/work/p'
  assert.ok(decide({ access: 'read', cwd, toolCall: { kind: 'execute', args: { CommandLine: 'git diff main..HEAD' } } }).allow)
  assert.ok(!decide({ access: 'read', cwd, toolCall: { kind: 'execute', args: { CommandLine: 'git commit -am x' } } }).allow)
  assert.ok(!decide({ access: 'read', cwd, toolCall: { kind: 'execute' } }).allow)
  assert.ok(decide({ access: 'edit', cwd, toolCall: { kind: 'execute', args: { CommandLine: 'make test' } } }).allow)
})

import { aaRows } from '../bridge/catalog.mjs'
test('with no key and no cache the scores that ship with the mod are used', async () => {
  const dir = (await import('node:fs')).mkdtempSync((await import('node:os')).tmpdir() + '/chorus-')
  const saved = { c: process.env.CHORUS_CACHE, a: process.env.AA_KEY, b: process.env.CHORUS_AA_KEY, h: process.env.HOME }
  process.env.CHORUS_CACHE = dir; delete process.env.AA_KEY; delete process.env.CHORUS_AA_KEY; process.env.HOME = dir
  try {
    const r = await aaRows()
    assert.match(r.source, /^bundled \d{4}-\d\d-\d\d$/)
    assert.ok(scoreMap(r.rows).size > 50)
  } finally { for (const [k, v] of [['CHORUS_CACHE', saved.c], ['AA_KEY', saved.a], ['CHORUS_AA_KEY', saved.b], ['HOME', saved.h]]) v === undefined ? delete process.env[k] : (process.env[k] = v) }
})
