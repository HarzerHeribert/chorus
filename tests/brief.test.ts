import test from 'node:test'
import assert from 'node:assert/strict'
import { withoutSteps } from '../hooks/agents.ts'

const report = ['codex · GPT · 55s', '', 'The answer, whole.', 'Second line.', '', 'Steps:', '  · I will run it', '  ▸ sleep 45; echo x', '  ✓ sleep 45; echo x', '', 'Working tree after the run:', '?? a.py', ' M b.py', '', 'session: abc (pass it as resume)'].join('\n')

test('the steps go, the answer, changes and session stay', () => {
  const t = withoutSteps(report)
  assert.ok(!t.includes('Steps:') && !t.includes('sleep 45'))
  for (const keep of ['The answer, whole.', 'Second line.', 'Working tree after the run:', '?? a.py', ' M b.py', 'session: abc']) assert.ok(t.includes(keep), keep)
})
test('a report with no steps is left alone', () => {
  assert.equal(withoutSteps('head\n\nanswer'), 'head\n\nanswer')
})
