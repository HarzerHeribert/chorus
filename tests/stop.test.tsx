import { expect, test } from 'claude-code/testing'

const run = (toolUseId: string, state: 'running' | 'done') =>
  ({ toolUseId, worker: 'gemini', label: 'gemini-4-neon xhigh', score: 62, state, startedAt: 0, events: [], answer: '', tokens: null, session: null, readOnly: false })

test('TaskStop ends a chorus run by its id, and leaves any other task to Claude Code', async ($, on) => {
  on('state.get', (_, e) => ({ value: { value: e.key === 'runs' ? [run('toolu_01AAAAdone0001', 'done'), run('toolu_01BBBBlive0002', 'running')] : [], version: 1 } }))
  on('process.run', () => ({ value: { exitCode: 0, stdout: JSON.stringify({ ok: true, text: 'Stopping gemini run live0002' }), stderr: '' } }))
  on('tool.call', () => ({ result: { message: 'engine', task_id: 'b1', task_type: 'local_bash' } }))
  const done = await $.tool.call({ tool: 'TaskStop', task_id: 'chorus-done0001' })
  expect(JSON.stringify(done)).toContain('has already finished')
  const live = await $.tool.call({ tool: 'TaskStop', task_id: 'live0002' })
  expect(JSON.stringify(live)).toContain('Stopping gemini run live0002')
  const other = await $.tool.call({ tool: 'TaskStop', task_id: 'b1' })
  expect(JSON.stringify(other)).toContain('engine')
})
