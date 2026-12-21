// What Claude is told about each worker, built from the live catalog.
import { HEAVY, ladderLine, pickEffort } from './models.ts'

export type Efforts = { effort: string; score: number | null }[]
export type Family = { model: string; name: string; top: number; price?: { in: number; out: number } | null; efforts: Efforts }
export type WorkerStatus = { state: 'ready' | 'missing' | 'not-signed-in' | 'unreadable'; detail: string; version?: string }
export type WorkerCatalog = { best: { name: string; model: string; effort: string; score: number | null } | null; families: Family[]; status?: WorkerStatus }

/** Can this worker be used at all? Missing or signed-out CLIs cannot; one whose model list is unreadable still runs on its defaults. */
export const usable = (c: WorkerCatalog | undefined): boolean => c?.status === undefined || c.status.state === 'ready' || c.status.state === 'unreadable'
export type Catalog = { source: string; error?: string; workers: { codex: WorkerCatalog; gemini: WorkerCatalog } }

export const WORKERS = {
  codex: { label: 'Codex', account: 'your ChatGPT account' },
  gemini: { label: 'Gemini (Antigravity)', account: 'your Google account' },
} as const
export type Worker = keyof typeof WORKERS

const scored = (e: Efforts, allowMax = true) => {
  const s = e.filter(x => x.score !== null)
  const shown = allowMax || s.every(x => HEAVY.includes(x.effort)) ? s : s.filter(x => !HEAVY.includes(x.effort))
  return shown.slice(0, 3).map(x => `${x.effort} ${x.score}`).join(' · ')
}

/** Said to Claude beside a model list that leaves max out. */
export const effortNote = (allowMax: boolean) => (allowMax ? '' : ' The max, ultra and persistent efforts are left out of the list: they use up usage limits far faster than the points they add (persistent also keeps a worker going on long tasks), so ask for one only when the task truly needs it.')

/** "gpt-6.2-astra (xhigh 62 · max 62 · high 60)", best model first; unscored models trail without a number. */
export function modelList(c: WorkerCatalog | undefined, limit: number, allowMax = false): string {
  if (!c || c.families.length === 0) return 'the catalog could not be read; leave model out for the CLI default'
  const money = (n: number) => (n < 1 ? n.toFixed(2).replace(/0$/, '') : String(n))
  const ranked = c.families.filter(f => f.top >= 0).slice(0, limit).map(f => `${f.model} (${scored(f.efforts, allowMax)}${f.price ? ` · $${money(f.price.in)}/$${money(f.price.out)} per 1M tokens` : ''})`)
  const rest = c.families.filter(f => f.top < 0).length
  return ranked.length ? ranked.join('; ') + (rest ? `; ${rest} more unscored` : '') : c.families.slice(0, limit).map(f => f.model).join('; ') + ' (no scores: add an Artificial Analysis key)'
}

export function toolDescription(w: Worker, c: WorkerCatalog | undefined, limit: number, allowMax = false): string {
  const { label, account } = WORKERS[w]
  return `Runs a task on a full ${label} agent on ${account}: it reads, edits files and runs commands in the project and returns its answer, the steps it took and the working tree afterwards. Its conversation draws live under this call, folded to one line until the person opens it. Use it to put another model on work that can be written out completely, or for a second opinion; start several in one step to run them side by side. Models, best Artificial Analysis score first: ${modelList(c, limit, allowMax)}. Leave model and effort out for the best one.${effortNote(allowMax)} ${ladderLine(c)} The worker knows only the task text, so make it stand alone. Set read_only to have it only look. Set background for anything that takes more than a minute or two: the call returns at once, the person can keep talking to you, and the report arrives as a message. A call that waits in the foreground is stopped when the person interrupts you. resume takes the session id from an earlier result to continue that worker with its context.`
}

export const ASK_SCHEMA = {
  type: 'object', required: ['task', 'description'],
  properties: {
    task: { type: 'string', description: 'The whole task, standing alone: goal, files, constraints, what done means.' },
    description: { type: 'string', description: 'A short (3-5 word) name for the task, shown to the person while it runs.' },
    expected_minutes: { type: 'number', description: 'Your guess of how long it takes, which its progress bar starts from.' },
    model: { type: 'string', description: 'A model id from the list; absent: the best scored.' },
    effort: { type: 'string', description: 'Reasoning effort; absent: the best scored one that is not max.' },
    read_only: { type: 'boolean', description: 'true: the worker may only look, not change anything.' },
    resume: { type: 'string', description: 'A session id from an earlier result, to continue that worker.' },
    cwd: { type: 'string', description: 'The folder the worker works in, such as a worktree: absolute, or relative to the session folder. It must exist. Absent: the session folder.' },
    background: { type: 'boolean', description: 'true: return at once and let the worker run on its own; its report arrives as a message when it finishes. Use it for anything longer than a minute or two: the person can keep talking to you meanwhile, and sending a message does not stop the worker.' },
  },
}

/** A worker's report without its Steps block: the card already shows the steps, the message that carries a finished background run does not need them. */
export const withoutSteps = (text: string): string => text.replace(/\n\nSteps:\n(?: {2}.*\n?)*/, '\n')

export const NUDGE = 'chorus: when you would start a subagent for work that stands alone (a feature from a spec, tests to a target, a review), prefer chorus:codex or chorus:gemini, which spend other accounts. Keep lookups, small edits and anything that depends on this conversation in house.'

/** The /chorus view: each worker's models as bars of their score. */
export function table(c: Catalog | undefined, limit = 6, status = '', allowMax = false): string {
  if (!c) return 'the catalog is not loaded yet.'
  const lines = [`scores from artificialanalysis.ai (${c.source}${c.error ? `, ${c.error}` : ''})`]
  if (status) lines.push(status)
  for (const w of ['codex', 'gemini'] as const) {
    const wc = c.workers[w]
    const st = wc.status
    lines.push('', `${WORKERS[w].label}${wc.best ? ` — default ${wc.best.model} ${pickEffort(wc.families.find(f => f.model === wc.best?.model)?.efforts ?? [], 'top', allowMax) ?? wc.best.effort}` : ''}${st ? ` — ${st.state === 'ready' ? `ready${st.version ? ` (${st.version})` : ''}` : st.detail}` : ''}`)
    for (const f of wc.families.slice(0, limit)) {
      const bar = f.top >= 0 ? '█'.repeat(Math.round(f.top / 5)).padEnd(14, '░') : '░'.repeat(14)
      lines.push(`  ${f.model.padEnd(30)} ${bar} ${f.top >= 0 ? String(f.top).padStart(3) : '  –'}  ${scored(f.efforts)}`)
    }
  }
  return lines.join('\n')
}
