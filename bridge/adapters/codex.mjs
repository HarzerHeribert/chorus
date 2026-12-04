// A full Codex worker over `codex app-server` (JSON-RPC): thread/start or resume, turn/start, events until turn/completed.
import { Rpc } from '../rpc.mjs'

export async function runCodex({ cwd, model, effort, access = 'edit', task, resume, onEvent, signal, control = {} }) {
  const rpc = new Rpc('codex', ['app-server'], { cwd })
  const state = { text: '', usage: null, limits: null, diff: '', plan: null, session: null, error: null }
  let turnId = null
  const abort = () => { if (state.session && turnId) rpc.request('turn/interrupt', { threadId: state.session, turnId }).catch(() => {}) }
  signal?.addEventListener('abort', abort)
  // A note sent before the first turn exists is kept and delivered the moment it does, never refused.
  const early = []
  const sendNote = (text) => rpc.request('turn/steer', { threadId: state.session, expectedTurnId: turnId, input: [{ type: 'text', text }] })
  control.steer = async (text) => { if (!state.session || !turnId) { early.push(text); return } await sendNote(text) }
  rpc.requestHandler = async (method) => { throw new Error(`chorus does not answer ${method}; the worker runs with approvals off inside its sandbox`) }
  const done = new Promise((resolve) => rpc.on('turn/completed', resolve))
  rpc.on('item/started', ({ item }) => { if (item.type === 'commandExecution') onEvent({ kind: 'command', text: oneLine(item.command) }) })
  rpc.on('item/completed', ({ item }) => {
    if (item.type === 'commandExecution') onEvent({ kind: 'command-done', text: oneLine(item.command), exit: item.exitCode, output: tail(item.aggregatedOutput) })
    else if (item.type === 'fileChange') onEvent({ kind: 'edit', text: (item.changes ?? []).map((c) => c.path).join(', ') })
    else if (item.type === 'agentMessage') { if (item.phase === 'final_answer' || !state.text) state.text = item.text; if (item.phase === 'commentary' && item.text) onEvent({ kind: 'say', text: item.text }) }
  })
  rpc.on('turn/diff/updated', (p) => { state.diff = p.diff })
  rpc.on('turn/plan/updated', (p) => { state.plan = p.plan; onEvent({ kind: 'plan', text: (p.plan ?? []).map((s) => `${s.status === 'completed' ? '✓' : s.status === 'inProgress' ? '▸' : '·'} ${s.step}`).join(' | '), items: (p.plan ?? []).map((s) => ({ status: s.status === 'completed' ? 'done' : s.status === 'inProgress' ? 'doing' : 'todo', step: s.step })) }) })
  rpc.on('thread/tokenUsage/updated', (p) => { state.usage = p.tokenUsage })
  rpc.on('account/rateLimits/updated', (p) => { state.limits = p.rateLimits })
  rpc.on('error', (p) => { state.error = p?.error?.message ?? JSON.stringify(p) })
  try {
    await rpc.request('initialize', { clientInfo: { name: 'chorus', version: '0.1.0' }, capabilities: {} })
    rpc.notify('initialized')
    const settings = { model: model || null, cwd, sandbox: access === 'read' ? 'read-only' : 'workspace-write', approvalPolicy: 'never' }
    const t = resume ? await rpc.request('thread/resume', { threadId: resume, ...settings }) : await rpc.request('thread/start', { ...settings, ephemeral: false })
    state.session = t.thread.id
    const started = rpc.request('turn/start', { threadId: state.session, effort: effort || null, input: [{ type: 'text', text: task }] })
    turnId = (await started).turn?.id ?? null
    for (const note of early.splice(0)) await sendNote(note).catch((e) => onEvent({ kind: 'denied', text: `steer failed: ${e.message}` }))
    const end = await Promise.race([done, rpc.closed.then(() => { throw new Error(`codex exited: ${rpc.stderr.slice(-2).join('').trim()}`) })])
    const status = end?.turn?.status
    if (status && status !== 'completed') state.error ??= `turn ${status}`
    return {
      text: state.text, session: state.session, diff: state.diff, error: state.error,
      usage: state.usage && { input: state.usage.total.inputTokens, cached: state.usage.total.cachedInputTokens, output: state.usage.total.outputTokens, total: state.usage.total.totalTokens },
      limits: state.limits,
      limit: state.limits?.primary && `${state.limits.primary.usedPercent}% of the ${Math.round(state.limits.primary.windowDurationMins / 60 / 24)}-day window`,
    }
  } finally { signal?.removeEventListener('abort', abort); rpc.close() }
}
const tail = (s) => { const t = String(s ?? '').trim(); return t.length > 600 ? '…' + t.slice(-600) : t }
const unwrap = (s) => { const t = String(s ?? '').replace(/^\/bin\/\w+ -l?c /, '').trim(); return /^(["']).*\1$/s.test(t) ? t.slice(1, -1) : t }
const oneLine = (s) => unwrap(s).replace(/\s*\n\s*/g, '; ').replace(/\s+/g, ' ').slice(0, 160)
