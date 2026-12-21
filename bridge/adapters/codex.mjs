// A full Codex worker over `codex app-server` (JSON-RPC): thread/start or resume, turn/start, events until turn/completed.
import { Rpc } from '../rpc.mjs'
import { commandText, progressOf, PROGRESS_NOTE } from '../report.mjs'

// An edit worker runs in its sandbox with the network on and its worktree's git folder writable; anything else it needs
// (a browser, a write elsewhere) it asks for, and Codex's own reviewer decides: the same as `codex exec --approve-for-me`.
export async function runCodex({ cwd, model, effort, access = 'edit', task, resume, onEvent, signal, control = {}, roots = [] }) {
  const rpc = new Rpc('codex', ['app-server'], { cwd })
  const edit = access !== 'read'
  const state = { text: '', usage: null, limits: null, before: null, diff: '', plan: null, session: null, error: null, reviewDenied: [] }
  let turnId = null
  const abort = () => { if (state.session && turnId) rpc.request('turn/interrupt', { threadId: state.session, turnId }).catch(() => {}) }
  signal?.addEventListener('abort', abort)
  // A note sent before the first turn exists is kept and delivered the moment it does, never refused.
  const early = []
  const sendNote = (text) => rpc.request('turn/steer', { threadId: state.session, expectedTurnId: turnId, input: [{ type: 'text', text }] })
  control.steer = async (text) => { if (!state.session || !turnId) { early.push(text); return } await sendNote(text) }
  rpc.requestHandler = async (method) => { throw new Error(`chorus answers no ${method}: Codex's reviewer decides what leaves the sandbox`) }
  const done = new Promise((resolve) => rpc.on('turn/completed', resolve))
  rpc.on('item/started', ({ item }) => { if (item.type === 'commandExecution') onEvent({ kind: 'command', text: oneLine(item.command) }) })
  rpc.on('item/completed', ({ item }) => {
    if (item.type === 'commandExecution') onEvent({ kind: 'command-done', text: oneLine(item.command), exit: item.exitCode, output: tail(item.aggregatedOutput) })
    else if (item.type === 'fileChange') onEvent({ kind: 'edit', text: (item.changes ?? []).map((c) => c.path).join(', ') })
    else if (item.type === 'agentMessage') {
      if (item.phase === 'final_answer' || !state.text) state.text = item.text
      if (item.phase === 'commentary' && item.text) { onEvent({ kind: 'say', text: item.text }); const p = progressOf(item.text); if (p !== null) onEvent({ kind: 'progress', text: `${p}%`, pct: p }) }
    }
  })
  // What Codex's reviewer let out of the sandbox, or kept in: a line on the card each, and the refusals in the report.
  rpc.on('item/autoApprovalReview/completed', (p) => {
    const a = p?.action ?? {}, status = p?.review?.status
    const what = commandText(a.command ?? [a.program, ...(a.argv ?? []).slice(1)].filter(Boolean).join(' ')) || a.type || 'an action'
    if (status === 'approved') onEvent({ kind: 'review', text: `approved: ${what}` })
    else if (status) { const why = p.review?.rationale ? ` (${String(p.review.rationale).slice(0, 160)})` : ''; state.reviewDenied.push(`${what}${why}`); onEvent({ kind: 'denied', text: `reviewer ${status}: ${what}${why}` }) }
  })
  rpc.on('turn/diff/updated', (p) => { state.diff = p.diff })
  rpc.on('turn/plan/updated', (p) => { state.plan = p.plan; onEvent({ kind: 'plan', text: (p.plan ?? []).map((s) => `${s.status === 'completed' ? '✓' : s.status === 'inProgress' ? '▸' : '·'} ${s.step}`).join(' | '), items: (p.plan ?? []).map((s) => ({ status: s.status === 'completed' ? 'done' : s.status === 'inProgress' ? 'doing' : 'todo', step: s.step })) }) })
  rpc.on('thread/tokenUsage/updated', (p) => { state.usage = p.tokenUsage })
  rpc.on('account/rateLimits/updated', (p) => { if (!p.rateLimits?.limitId || p.rateLimits.limitId === 'codex') state.limits = p.rateLimits })
  const limitsNow = async () => (await rpc.request('account/rateLimits/read', {}).catch(() => null))?.rateLimits ?? null
  rpc.on('error', (p) => { state.error = p?.error?.message ?? JSON.stringify(p) })
  try {
    await rpc.request('initialize', { clientInfo: { name: 'chorus', version: '0.1.0' }, capabilities: {} })
    rpc.notify('initialized')
    state.before = await limitsNow()
    const settings = { model: model || null, cwd, sandbox: edit ? 'workspace-write' : 'read-only', approvalPolicy: edit ? 'on-request' : 'never', ...(edit ? { approvalsReviewer: 'auto_review' } : {}), developerInstructions: PROGRESS_NOTE }
    const t = resume ? await rpc.request('thread/resume', { threadId: resume, ...settings }) : await rpc.request('thread/start', { ...settings, ephemeral: false })
    state.session = t.thread.id
    const sandboxPolicy = edit ? { type: 'workspaceWrite', writableRoots: [cwd, ...roots], networkAccess: true } : undefined
    const started = rpc.request('turn/start', { threadId: state.session, effort: effort || null, input: [{ type: 'text', text: task }], ...(sandboxPolicy ? { sandboxPolicy } : {}) })
    turnId = (await started).turn?.id ?? null
    for (const note of early.splice(0)) await sendNote(note).catch((e) => onEvent({ kind: 'denied', text: `steer failed: ${e.message}` }))
    const end = await Promise.race([done, rpc.closed.then(() => { throw new Error(`codex exited: ${rpc.stderr.slice(-2).join('').trim()}`) })])
    const status = end?.turn?.status
    if (status && status !== 'completed') state.error ??= `turn ${status}`
    state.limits = (await limitsNow()) ?? state.limits
    return {
      text: state.text, session: state.session, diff: state.diff, error: state.error,
      usage: state.usage && { input: state.usage.total.inputTokens, cached: state.usage.total.cachedInputTokens, output: state.usage.total.outputTokens, total: state.usage.total.totalTokens },
      limits: state.limits, limitsBefore: state.before, reviewDenied: state.reviewDenied,
    }
  } finally { signal?.removeEventListener('abort', abort); rpc.close() }
}
const tail = (s) => { const t = String(s ?? '').trim(); return t.length > 600 ? '…' + t.slice(-600) : t }
const oneLine = (s) => commandText(s).slice(0, 160)
