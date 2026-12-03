import test from 'node:test'
import assert from 'node:assert/strict'
import { DEFS, applySetting, describeSettings } from '../hooks/settings.ts'
import { configFrom, DEFAULTS } from '../hooks/route.ts'

test('every setting default matches what routing falls back to', () => {
  const c = configFrom(Object.fromEntries(DEFS.map(d => [d.name, d.default])))
  assert.deepEqual({ ...c }, { ...DEFAULTS })
})

test('choices, switches and numbers are checked and say why they refuse', () => {
  const ok = (name: string, v: string) => { const r = applySetting({}, name, v); assert.ok(r.ok, `${name} ${v}`); return r.ok ? r.settings : {} }
  assert.deepEqual(ok('routing', 'nudge'), { routing: 'nudge' })
  assert.deepEqual(ok('ROUTING', 'Off'), { routing: 'off' })
  assert.deepEqual(ok('allowMax', 'on'), { allowMax: true })
  assert.deepEqual(ok('allowmax', 'no'), { allowMax: false })
  assert.deepEqual(ok('codexCutoff', '80'), { codexCutoff: 80 })
  assert.deepEqual(ok('geminiCooldownMin', '0'), { geminiCooldownMin: 0 })
  const bad = (name: string, v: string) => { const r = applySetting({}, name, v); assert.equal(r.ok, false, `${name} ${v}`); return r.note }
  assert.match(bad('routing', 'sometimes'), /auto, nudge, off/)
  assert.match(bad('allowMax', 'maybe'), /on or off/)
  assert.match(bad('codexCutoff', '0'), /1 to 100/)
  assert.match(bad('codexCutoff', 'lots'), /number/)
  assert.match(bad('speed', '3'), /No setting called "speed"/)
  assert.match(bad('listed', ''), /number/)
})

test('default puts a setting back and leaves the others', () => {
  const r = applySetting({ routing: 'off', listed: 6 }, 'routing', 'default')
  assert.ok(r.ok && !('routing' in r.settings) && r.settings.listed === 6)
  assert.match(r.note, /back at its default \(auto\)/)
})

test('the settings view marks what changed and what is missing', () => {
  const t = describeSettings({ allowMax: true }, false)
  assert.match(t, /allowMax\s+on\s+\(changed\)/)
  assert.match(t, /routing\s+auto\s+/)
  assert.match(t, /key: not set/)
  assert.match(describeSettings({}, true), /key: set/)
})
