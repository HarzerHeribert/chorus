// One worker run, whichever door it came through: pick the variant, run, note state.
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import { promisify } from 'node:util'
import { loadCatalog } from './catalog.mjs'
import { pick } from './rank.mjs'
import { runCodex } from './adapters/codex.mjs'
import { runAgy } from './adapters/agy.mjs'
import { report } from './report.mjs'
import { registerRun, watchSteer } from './runs.mjs'
import { openLog } from './log.mjs'
import { isQuotaError, noteCodexLimits, noteGeminiRefusal, noteRun } from './state.mjs'

const sh = promisify(execFile)
const cooldown = () => Number(process.env.CHORUS_GEMINI_COOLDOWN_MIN ?? 60)

async function changesIn(cwd) {
  try { const { stdout } = await sh('git', ['status', '--short'], { cwd }); const l = stdout.trim().split('\n').filter(Boolean); return l.length ? l.slice(0, 20).join('\n') + (l.length > 20 ? `\n… ${l.length - 20} more` : '') : '(clean)' } catch { return '' }
}

/** args: { task, model?, effort?, edit?, resume?, cwd?, run?, log? }: run names the run, log is the file its steps go to. Resolves { ok, text, answer, variant, result, ms, changes }; never rejects. */
export async function execute({ worker, args, onEvent = () => {}, onStart = () => {}, signal }) {
  const cwd = args.cwd || process.cwd(), access = args.edit === false ? 'read' : 'edit'
  const control = {}, steps = [], started = Date.now()
  if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) return { ok: false, text: `The folder ${cwd} does not exist, so the ${worker} worker did not start. Give an existing folder as cwd.`, answer: '', variant: null, result: {}, ms: 0, changes: '' }
  const task = String(args.task ?? '')
  const reg = registerRun({ id: args.run, worker, cwd, task: task.replace(/\s+/g, ' ').slice(0, 70), log: args.log })
  const log = args.log ? openLog(args.log, `chorus run ${reg.id} · ${worker} · in ${cwd}\ntask: ${task.replace(/\s+/g, ' ').slice(0, 300)}`) : null
  noteRun(worker)
  const emit = (e) => { steps.push(e); log?.write(e); onEvent(e) }
  const stopWatching = watchSteer(reg.box, (note) => { emit({ kind: 'steer', text: note }); control.steer?.(note).catch((e) => emit({ kind: 'denied', text: `steer failed: ${e.message}` })) })
  try {
    const cat = await loadCatalog()
    const v = pick(cat.variants[worker], { model: args.model, effort: args.effort }) ?? { model: '', effort: '', name: 'CLI default', score: null }
    log?.note(`model: ${v.name ?? v.model}${v.effort ? ` ${v.effort}` : ''}${v.score != null ? ` · AA ${v.score}` : ''}`)
    onStart({ worker, variant: v })
    const result = worker === 'codex'
      ? await runCodex({ cwd, model: v.model || undefined, effort: v.effort || undefined, access, task: args.task, resume: args.resume, onEvent: emit, signal, control })
      : await runAgy({ cwd, id: v.id || (v.model && v.effort ? `${v.model}-${v.effort}` : v.model) || undefined, access, task: args.task, resume: args.resume, onEvent: emit, signal, control })
    if (worker === 'codex') noteCodexLimits(result.limits)
    if (worker === 'gemini' && result.error && isQuotaError(result.error)) noteGeminiRefusal(cooldown(), result.error)
    const changes = await changesIn(cwd), ms = Date.now() - started
    const text = report({ worker, variant: v, result, steps, ms, changes, access })
    log?.end(text)
    return { ok: !(result.error && !result.text), text, answer: result.text, variant: v, result, ms, changes }
  } catch (e) {
    if (worker === 'gemini' && isQuotaError(e.message)) noteGeminiRefusal(cooldown(), e.message)
    const text = `${worker} worker failed: ${e.message ?? e}. Do the task yourself or try again.`
    log?.end(text)
    return { ok: false, text, answer: '', variant: null, result: {}, ms: Date.now() - started, changes: '' }
  } finally { stopWatching(); reg.done() }
}
