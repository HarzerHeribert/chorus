// One worker run, whichever door it came through (MCP relay, command line): pick the variant, run, note state.
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { loadCatalog } from './catalog.mjs'
import { pick } from './rank.mjs'
import { runCodex } from './adapters/codex.mjs'
import { runAgy } from './adapters/agy.mjs'
import { report } from './report.mjs'
import { registerRun, watchSteer } from './runs.mjs'
import { isQuotaError, noteCodexLimits, noteGeminiRefusal, noteRun } from './state.mjs'

const sh = promisify(execFile)
const cooldown = () => Number(process.env.CHORUS_GEMINI_COOLDOWN_MIN ?? 60)

async function changesIn(cwd) {
  try { const { stdout } = await sh('git', ['status', '--short'], { cwd }); const l = stdout.trim().split('\n').filter(Boolean); return l.length ? l.slice(0, 20).join('\n') + (l.length > 20 ? `\n… ${l.length - 20} more` : '') : '(clean)' } catch { return '' }
}

/** args: { task, model?, effort?, edit?, resume?, cwd? }. Resolves { ok, text, answer, variant, result, ms, changes }; never rejects. */
export async function execute({ worker, args, onEvent = () => {}, onStart = () => {}, signal }) {
  const cwd = args.cwd || process.cwd(), access = args.edit === false ? 'read' : 'edit'
  const control = {}, steps = [], started = Date.now()
  const reg = registerRun({ worker, cwd, task: String(args.task ?? '').replace(/\s+/g, ' ').slice(0, 70) })
  noteRun(worker)
  const emit = (e) => { steps.push(e); onEvent(e) }
  const stopWatching = watchSteer(reg.box, (note) => { emit({ kind: 'steer', text: note }); control.steer?.(note).catch((e) => emit({ kind: 'denied', text: `steer failed: ${e.message}` })) })
  try {
    const cat = await loadCatalog()
    const v = pick(cat.variants[worker], { model: args.model, effort: args.effort }) ?? { model: '', effort: '', name: 'CLI default', score: null }
    onStart({ worker, variant: v })
    const result = worker === 'codex'
      ? await runCodex({ cwd, model: v.model || undefined, effort: v.effort || undefined, access, task: args.task, resume: args.resume, onEvent: emit, signal, control })
      : await runAgy({ cwd, id: v.id || (v.model && v.effort ? `${v.model}-${v.effort}` : v.model) || undefined, access, task: args.task, resume: args.resume, onEvent: emit, signal, control })
    if (worker === 'codex') noteCodexLimits(result.limits)
    if (worker === 'gemini' && result.error && isQuotaError(result.error)) noteGeminiRefusal(cooldown(), result.error)
    const changes = await changesIn(cwd), ms = Date.now() - started
    return { ok: !(result.error && !result.text), text: report({ worker, variant: v, result, steps, ms, changes, access }), answer: result.text, variant: v, result, ms, changes }
  } catch (e) {
    if (worker === 'gemini' && isQuotaError(e.message)) noteGeminiRefusal(cooldown(), e.message)
    return { ok: false, text: `${worker} worker failed: ${e.message ?? e}. Do the task yourself or try again.`, answer: '', variant: null, result: {}, ms: Date.now() - started, changes: '' }
  } finally { stopWatching(); reg.done() }
}
