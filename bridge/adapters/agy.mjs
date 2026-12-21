// A full Gemini worker over `agy acp` (Agent Client Protocol): session/new or resume, set_model, prompt, updates.
import { Rpc } from '../rpc.mjs'
import { decide } from '../policy.mjs'
import { commandText, progressOf, PROGRESS_NOTE } from '../report.mjs'

// Every command and edit comes to chorus's policy as an ask: an edit worker's commands run, and its edits may land in its
// folder, its git folder and the temp folders. Not Antigravity's auto mode: what that mode approves itself runs in a sandbox
// that refuses local connections and browsers (tried 2026-12-21), while what chorus allows runs as the person's own command.
export async function runAgy({ cwd, id, access = 'edit', task, resume, onEvent, signal, control = {}, roots = [] }) {
  const rpc = new Rpc('agy', ['acp', '--disable-telemetry'], { cwd })
  const state = { text: '', usage: null, session: null, denied: [], tools: new Map(), pending: null, seg: '' }
  // ACP has no mid-turn steer: cancel the turn, then prompt again in the same session with the note.
  control.steer = async (text) => { if (!state.session) throw new Error('the worker has no session yet'); state.pending = text; rpc.notify('session/cancel', { sessionId: state.session }) }
  const abort = () => { if (state.session) rpc.notify('session/cancel', { sessionId: state.session }) }
  signal?.addEventListener('abort', abort)
  rpc.requestHandler = async (method, p) => {
    if (method !== 'session/request_permission') throw new Error(`unsupported: ${method}`)
    const review = p._meta?.antigravity?.autoReview ?? p.toolCall?._meta?.antigravity?.autoReview
    const verdict = decide({ access, cwd, roots, toolCall: p.toolCall })
    if (review && verdict.allow) onEvent({ kind: 'review', text: `approved: ${label(p.toolCall ?? {})}` })
    const opts = p.options ?? []
    const want = opts.find((o) => (verdict.allow ? /allow/ : /reject|deny/).test(o.kind ?? o.optionId ?? ''))
    if (!verdict.allow) { state.denied.push(`${p.toolCall?.name}: ${verdict.why}`); onEvent({ kind: 'denied', text: `${p.toolCall?.name} · ${verdict.why}` }) }
    return want ? { outcome: { outcome: 'selected', optionId: want.optionId } } : { outcome: { outcome: 'cancelled' } }
  }
  // What the worker said between two tool calls, as one card line; a "progress: NN%" in it moves the bar.
  const flush = () => { const t = state.seg.trim(); state.seg = ''; if (!t) return; onEvent({ kind: 'say', text: t }); const p = progressOf(t); if (p !== null) onEvent({ kind: 'progress', text: `${p}%`, pct: p }) }
  rpc.on('session/update', ({ update }) => {
    switch (update.sessionUpdate) {
      case 'tool_call': case 'tool_call_update': {
        if (INTERNAL.has(update.name)) break // Antigravity's own bookkeeping, not work the person asked for
        const seen = state.tools.get(update.toolCallId)
        if (update.status === 'in_progress' && !seen) { state.tools.set(update.toolCallId, 1); flush(); onEvent({ kind: update.kind === 'edit' ? 'edit' : 'command', text: label(update) }) }
        if (update.status === 'completed' && seen !== 2) { state.tools.set(update.toolCallId, 2); onEvent({ kind: 'command-done', text: label(update), exit: 0, output: toolOutput(update) }) }
        if (update.status === 'failed') onEvent({ kind: 'command-done', text: label(update), exit: 1 })
        break
      }
      case 'agent_message_chunk': state.text += update.content?.text ?? ''; state.seg += update.content?.text ?? ''; break
      case 'plan': onEvent({ kind: 'plan', text: (update.entries ?? []).map((e) => `${e.status === 'completed' ? '✓' : e.status === 'in_progress' ? '▸' : '·'} ${e.content}`).join(' | '), items: (update.entries ?? []).map((e) => ({ status: e.status === 'completed' ? 'done' : e.status === 'in_progress' ? 'doing' : 'todo', step: e.content })) }); break
    }
  })
  try {
    await rpc.request('initialize', { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false } }, clientInfo: { name: 'chorus', version: '0.1.0' } })
    let sessionId = resume
    if (resume) { try { await rpc.request('session/resume', { sessionId, cwd, mcpServers: [] }) } catch { await rpc.request('session/load', { sessionId, cwd, mcpServers: [] }); state.text = '' } }
    else sessionId = (await rpc.request('session/new', { cwd, mcpServers: [], additionalDirectories: roots, _meta: { antigravity: { systemPrompt: { append: PROGRESS_NOTE } } } })).sessionId
    state.session = sessionId
    if (id) await rpc.request('session/set_model', { sessionId, modelId: id })
    let prompt = task, answer = '', res
    for (;;) {
      state.text = ''
      res = await rpc.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: prompt }] })
      const last = state.seg.trim() // the answer is what it wrote after its last step, not its narration along the way
      flush()
      const said = last || state.text.trim()
      answer += (answer && said ? '\n' : '') + said
      if (res.stopReason === 'cancelled' && state.pending) { prompt = `A note from the person directing you; apply it and carry on with the task: ${state.pending}`; state.pending = null; continue }
      break
    }
    const u = res.usage
    return {
      text: answer.trim(), session: sessionId, diff: '', error: res.stopReason && res.stopReason !== 'end_turn' ? `stopped: ${res.stopReason}` : null,
      usage: u && { input: u.inputTokens, cached: u.cachedReadTokens, output: u.outputTokens, total: u.totalTokens }, denied: state.denied,
    }
  } finally { signal?.removeEventListener('abort', abort); rpc.close() }
}
const INTERNAL = new Set(['update_steps', 'manage_task'])
const toolOutput = (u) => { const t = (u.content ?? []).map((c) => c?.content?.text ?? c?.text ?? '').join('\n').trim(); return t.length > 600 ? '…' + t.slice(-600) : t }
const label = (u) => (u.args?.CommandLine ? commandText(u.args.CommandLine) : String(u.title ?? u.name ?? '')).replace(/\s+/g, ' ').slice(0, 140)
