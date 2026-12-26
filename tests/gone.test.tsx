import { expect, mock, test } from 'claude-code/testing'

const T = 1_800_000_000_000
const ID = 'toolu_01AAAAAAAAAAAAAAAAghost001', FILE = '/cache/runs/ghost001.json'
const step = { kind: 'command', text: 'npm test', at: T - 60_000, done: true, exit: 0 }
const row = (startedAt: number) => ({ toolUseId: ID, worker: 'codex', label: 'gpt-6.3-astra xhigh', score: 62, state: 'running', startedAt, events: [step], answer: '', tokens: null, session: null, readOnly: false, title: 'port the parser', background: true })
const INIT = '    1 02-02:34:10 /sbin/init\n', ALIVE = `${INIT} 4242 10:00 node /x/bridge/cli.mjs --worker codex\n`

/** The engine beneath: the state it keeps over a reload, a clock, the run files and what ps says. Every command run is noted. */
const world = (on: any, at: { rows: any[]; files?: Record<string, string>; ps?: string }) => {
  const w = { rows: at.rows, files: at.files ?? {}, ps: at.ps ?? INIT, ran: [] as string[][], version: 1 }
  mock.store(on); mock.env(on, { CHORUS_CACHE: '/cache', HOME: '/home' })
  on('state.get', (_: unknown, e: any) => ({ value: { value: e.key === 'runs' ? w.rows : [], version: w.version } }))
  on('state.set', (_: unknown, e: any) => { if (e.key === 'runs') w.rows = e.value; return { value: { isSet: true, version: ++w.version } } })
  on('fs.read', (_: unknown, e: any) => { const f = w.files[e.path]; if (f === undefined) throw new Error('ENOENT'); return { value: f } })
  on('process.run', (_: unknown, e: any) => { w.ran.push(e.argv); return { value: { exitCode: e.argv[0] === 'node' ? 1 : 0, stdout: e.argv[0] === 'ps' ? w.ps : '', stderr: '' } } })
  on('session.start', () => ({ cwd: '/work' }) as never); on('session.cwd', () => ({ value: '/work' }))
  on('command.register', () => ({ value: undefined })); on('tool.register', () => ({ value: undefined }))
  on('ui.toast', () => ({ value: undefined })); on('ui.invalidate', () => ({ value: undefined }))
  return Object.assign(w, { clock: mock.clock(on, { now: T }), looks: () => w.ran.filter(a => a[0] === 'ps').length })
}
const start = ($: any) => $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
const file = (started: number) => JSON.stringify({ id: 'ghost001', pid: 4242, started, worker: 'codex' })

test('a row whose worker went with a reload of the mod ends within seconds, its steps kept, and leaves the band', async ($, on) => {
  const w = world(on, { rows: [row(T - 600_000)] })
  on('ui.render', ($: any, e: any) => { const { Text } = $.ui.resolve(e); return <Text>nothing</Text> })
  await start($)
  await w.clock.advance(10_000)
  expect(w.rows[0].state).toBe('stopped')
  expect(w.rows[0].events).toEqual([step])
  const band = async () => {
    const ui = await $.ui.mount({ plugin: 'chorus', component: 'AbovePrompt', surface: 'terminal', props: { hasSurvey: false, isCollapsed: false, isWorking: false } } as never)
    const all = (await ui.findAll({ type: 'Text' })).map((t: any) => t.text).join(' | ')
    await ui.unmount()
    return all
  }
  expect(await band()).toMatch(/port the parser \| ✕ .*\| stopped/)
  await w.clock.advance(31_000)
  expect(await band()).not.toMatch(/port the parser/)
})

test('a killed worker whose file is still there ends too, and nothing is ever killed', async ($, on) => {
  const w = world(on, { rows: [row(T - 600_000)], files: { [FILE]: file(T - 599_000) }, ps: ALIVE })
  await start($)
  await w.clock.advance(60_000)
  expect(w.rows[0].state).toBe('running')
  expect(w.looks() <= 15).toBe(true) // one look every few seconds, however long it runs
  w.ps = INIT
  await w.clock.advance(5_000)
  expect(w.rows[0].state).toBe('running') // one look alone does not end it: its last message may be on the way
  await w.clock.advance(5_000)
  expect(w.rows[0].state).toBe('stopped')
  const looks = w.looks()
  await w.clock.advance(600_000)
  expect(w.looks()).toBe(looks) // nothing runs, nothing is asked
  expect(w.ran.flat().some(a => /kill/.test(a))).toBe(false)
})

test('a run that has only just started, with no file or half of one, is left alone', async ($, on) => {
  const w = world(on, { rows: [row(T - 1_000)] })
  await start($)
  await w.clock.advance(9_000)
  expect(w.rows[0].state).toBe('running')
  w.files[FILE] = file(T).slice(0, 25)
  await w.clock.advance(4_000)
  expect(w.rows[0].state).toBe('running')
  w.files[FILE] = file(T); w.ps = ALIVE.replace('10:00', '00:12')
  await w.clock.advance(60_000)
  expect(w.rows[0].state).toBe('running')
})

test('a worker this session still listens to is not ended for want of a file', async ($, on) => {
  const w = world(on, { rows: [] })
  let end = () => undefined as void
  on('process.spawn', async function* () {
    yield { stream: 'stdout', text: `${JSON.stringify({ e: { kind: 'command', text: 'npm test' } })}\n` }
    await new Promise<void>(r => { end = r })
    yield { stream: 'stdout', text: `${JSON.stringify({ done: { ok: true, text: 'report', answer: 'all green' } })}\n` }
    return { value: { code: 0, signal: null } }
  })
  on('prompt.submit', (_: unknown, e: any) => ({ text: e.text }))
  await start($)
  await $.tool.call({ tool: 'mcp__chorus__ask_codex', task: 'a task', description: 'port the parser', background: true, tool_use_id: ID } as never)
  await w.clock.advance(120_000)
  expect(w.rows.map(r => r.state)).toEqual(['running'])
  end()
  await w.clock.advance(1_000)
  expect(w.rows.map(r => [r.state, r.answer])).toEqual([['done', 'all green']])
})
