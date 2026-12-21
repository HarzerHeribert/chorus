import { expect, test } from 'claude-code/testing'

const now = Date.now()
const plan = { kind: 'plan', text: '', at: now, items: [{ status: 'done', step: 'model' }, { status: 'done', step: 'store' }, { status: 'doing', step: 'tests' }, { status: 'todo', step: 'docs' }] }
const RUNS = [
  { toolUseId: 'toolu_01AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAplaces', worker: 'codex', label: 'gpt-6.3-astra xhigh', score: 62, state: 'running', startedAt: now - 8 * 60_000, events: [plan, { kind: 'command', text: 'cargo test -p core', at: now }, { kind: 'review', text: 'approved: chromium --headless', at: now }], answer: '', tokens: null, session: null, readOnly: false, title: 'pm-1-places', pct: 62.5, pctFrom: 'plan', background: true },
  { toolUseId: 'toolu_01BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBpublsh', worker: 'gemini', label: 'gemini-4-neon high', score: 60, state: 'running', startedAt: now - 3 * 60_000, events: [], answer: '', tokens: null, session: null, readOnly: false, title: 'pm-2-publish', expectedMs: 20 * 60_000, background: true },
]
const seed = (on: any) => { on('clock.now', () => ({ value: now })); on('state.get', (_: unknown, e: any) => ({ value: { value: e?.key === 'runs' ? RUNS : [], version: 1 } })) }
const texts = async (ui: any) => (await ui.findAll({ type: 'Text' })).map((t: any) => t.text).join(' | ')

test('the band names each running task with its bar, guess and step', async ($, on) => {
  seed(on)
  const ui = await $.ui.mount({ plugin: 'chorus', component: 'AbovePrompt', surface: 'terminal', props: { hasSurvey: false, isCollapsed: false, isWorking: false } } as never)
  const all = await texts(ui)
  console.log('BAND:', all)
  expect(all).toMatch(/pm-1-places/)
  expect(all).toMatch(/~63%/)
  expect(all).toMatch(/step 3\/4 tests/)
  expect(all).toMatch(/pm-2-publish/)
  await ui.unmount()
})

test('the status line and the meter beside the prompt carry the workers', async ($, on) => {
  seed(on)
  on('ui.render', ($: any, e: any) => { const { Text } = $.ui.resolve(e); return <Text>{e.props.text ?? ''}</Text> })
  const st = await $.ui.mount({ plugin: 'chorus', component: 'StatusLine', surface: 'terminal', props: { text: 'main · opus', isManaged: false, isWorking: false, maxRows: 3, columns: 120 } } as never)
  console.log('STATUS:', await texts(st))
  expect(await texts(st)).toMatch(/main · opus · chorus codex pm-1-places ~63%/)
  await st.unmount()
  const bp = await $.ui.mount({ plugin: 'chorus', component: 'BesidePrompt', surface: 'terminal', props: { maxColumns: 30, floatRows: 0, floatColumns: 0, isWorking: false, view: {} } } as never)
  console.log('METER:', await texts(bp))
  expect(await texts(bp)).toMatch(/◆2/)
  await bp.unmount()
})

test('the pane shows plan, steps and a steer box per running worker', async ($, on) => {
  seed(on)
  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ plugin: 'chorus', component: 'Pane', requestId: 'chorus-workers', surface, props: { title: 'chorus workers', isFocused: true, bodyColumns: 100, placement: 'dock', scroll: { offset: 0, bodyRows: 30 }, view: {} } } as never)
    const all = await texts(ui)
    console.log(`PANE ${surface}:`, all.slice(0, 400))
    expect(all).toMatch(/approved: chromium/)
    expect(await ui.find({ type: 'Input' } as never)).toBeTruthy()
    await ui.unmount()
  }
})
