import { expect, mock, test } from 'claude-code/testing'

const run = (toolUseId: string, worker: 'codex' | 'gemini', label: string) =>
  ({ toolUseId, worker, label, score: 60, state: 'done', startedAt: 0, endedAt: 64_000, events: [], answer: 'ok', tokens: 12_900, session: null, readOnly: false })
const RUNS = [run('toolu_a', 'gemini', 'gemini-4-neon xhigh'), run('toolu_b', 'codex', 'gpt-6.2-astra high')]
const agent = (id: string) => ({ tool_name: 'Agent', tool_input: {}, tool_use_id: id })

test('Agent calls made together get one row with the cards of the chorus ones', async ($, on) => {
  on('state.get', (_, e) => ({ value: { value: e.key === 'runs' ? RUNS : [], version: 1 } }))
  on('classic.PostToolBatch', () => ({})) // the engine beneath
  const session = mock.session(on)
  await $.classic.PostToolBatch({ tool_calls: [agent('toolu_a'), agent('toolu_b'), agent('toolu_c'), { tool_name: 'Read', tool_input: {}, tool_use_id: 'toolu_d' }] })
  const rows = session.appended()
  expect(rows.length).toBe(1)
  const row = rows[0]!.message as unknown as { type: string; name?: string; data?: { ids: string[] }; content: { text: string }[] }
  expect(row.type).toBe('system')
  expect(row.name).toBe('chorus.cards')
  expect(row.data?.ids).toEqual(['toolu_a', 'toolu_b'])
  expect(row.content[0].text).toBe('chorus ran 2 of these 3 agents: Gemini gemini-4-neon xhigh, Codex gpt-6.2-astra high')

  // How the row draws (the same card as under a single call) is left to a live session: the kit mounts only the engine's components.
})

test('one Agent call, or none of chorus\'s, adds no row', async ($, on) => {
  on('state.get', (_, e) => ({ value: { value: e.key === 'runs' ? RUNS : [], version: 1 } }))
  on('classic.PostToolBatch', () => ({}))
  const session = mock.session(on)
  await $.classic.PostToolBatch({ tool_calls: [agent('toolu_a')] })
  await $.classic.PostToolBatch({ tool_calls: [agent('toolu_x'), agent('toolu_y')] })
  expect(session.appended().length).toBe(0)
})
