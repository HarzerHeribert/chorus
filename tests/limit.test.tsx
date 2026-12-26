import { expect, mock, test } from 'claude-code/testing'

const ID = 'toolu_01AAAAAAAAAAAAAAAAlimit001'
/** What a worker that prints a binary leaves as a step's output: every character is six in JSON. */
const BINARY = '\u0000'.repeat(600)
const old = (n: number) => ({ toolUseId: `toolu_old${n}`, worker: 'gemini', label: 'gemini-4-neon high', score: 60, state: 'done', startedAt: 0, endedAt: 1, events: Array.from({ length: 100 }, (_, i) => ({ kind: 'command', text: `step ${i}`, at: i, done: true, exit: 0, output: BINARY })), answer: 'kept', tokens: null, session: null, readOnly: false })

/** The state as the engine keeps it: a value over the limit is refused with an error. */
const run = (name: string, limit: number, before: any[], output: string, check: (runs: any[], results: string) => void) => test(name, async ($, on) => {
  let runs = before, version = 1
  mock.store(on); mock.env(on, { CHORUS_CACHE: '/cache' }); mock.clock(on, { now: 1_800_000_000_000 })
  on('state.get', (_: unknown, e: any) => ({ value: { value: e.key === 'runs' ? runs : [], version } }))
  on('state.set', (_: unknown, e: any) => {
    const n = JSON.stringify(e.value).length
    if (n > limit) throw new Error(`$.state.set: the value is ${n} characters, over the ${limit} limit`)
    if (e.key === 'runs') runs = e.value
    return { value: { isSet: true, version: ++version } }
  })
  on('process.run', () => ({ value: { exitCode: 0, stdout: '', stderr: '' } }))
  on('session.cwd', () => ({ value: '/work' })); on('ui.invalidate', () => ({ value: undefined }))
  on('process.spawn', async function* () {
    for (let i = 0; i < 200; i++) yield { stream: 'stdout', text: `${JSON.stringify({ e: { kind: 'command-done', text: `c${i}`, exit: 0, output } })}\n` }
    yield { stream: 'stdout', text: `${JSON.stringify({ done: { ok: true, text: 'the report', answer: 'all green' } })}\n` }
    return { value: { code: 0, signal: null } }
  })
  const r = await $.tool.call({ tool: 'mcp__chorus__ask_codex', task: 'a task', description: 'read a binary', tool_use_id: ID } as never)
  check(runs, JSON.stringify(r))
})

run('steps full of control characters are stored within the limit of the engine', 4_194_304, Array.from({ length: 10 }, (_, n) => old(n)), BINARY, (runs, result) => {
  const mine = runs.find(r => r.toolUseId === ID)
  expect(result).toContain('the report')
  expect([mine.state, mine.answer, mine.events.at(-1).text]).toEqual(['done', 'all green', 'c199'])
})
run('a list the engine refuses all the same is trimmed harder, and the row still ends', 400_000, [], 'x'.repeat(5_000), (runs, result) => {
  const mine = runs.find(r => r.toolUseId === ID)
  expect(result).toContain('the report')
  expect([mine.state, mine.answer]).toEqual(['done', 'all green'])
})
