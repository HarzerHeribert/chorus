import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, Timer } from 'claude-code'
import type { Run } from '../types'
import { ASK_SCHEMA, NUDGE, WORKERS, modelList, table, toolDescription, usable } from './agents'
import { filterCatalog, isOff, listing, parsePatterns, pickEffort, toggle } from './models.ts'
import { applySetting, describeSettings } from './settings.ts'
import type { Stored } from './settings.ts'
import { band, card, FRAME_MS, meterText, NAME, nameOf, pane, statusText } from './card'
import type { Actions, Elements } from './card'
import { median } from './progress'
import { applyLine, editsOf, fit, MAX_STORED, newRun } from './live'
import { CHECK_MS, GRACE_MS, isGone, procOf, psOf } from './gone'
import type { Proc } from './gone'
import { completedRecord, launchedRecord } from './record'
import { Holds, sentMidTurn } from './detach'
import { folderOf, runIdOf } from './where'
import type { Catalog, Worker } from './agents'
import { configFrom, decide } from './route'
import type { Config, Decision, State } from './route'

const RUNS = atom({ plugin: 'chorus', key: 'runs' } as const, [] as Run[])
/**
 * Every change to the runs goes through here: the list is kept within what the engine stores, one it refuses all the same is trimmed
 * much harder, and a change that still cannot be stored costs the card a line, never the worker its life.
 */
const change = ($: EngineInterface, f: (list: Run[]) => Run[]): Promise<unknown> =>
  update($, RUNS, list => fit(f(list))).catch(() => update($, RUNS, list => fit(f(list), MAX_STORED / 10))).catch(() => undefined)
const OPEN = atom({ plugin: 'chorus', key: 'open' } as const, [] as string[])
let frames: Timer | undefined, checks: Timer | undefined
/** The calls whose worker this copy of the module listens to. A reload of the mod ends the workers and starts this over; the rows stay. */
const heard = new Set<string>()
/** What the check knows of each running row: its process, once its file could be read, and how many looks in a row found it gone. */
let looks = new Map<string, { proc?: Proc; missed: number }>()
const PANE = 'chorus-workers'
/** Past run times by model label, kept across sessions: what a new run's bar starts from when Claude gives no guess. */
let history: Record<string, number[]> = {}
let busy = false // a turn of the main conversation is running

/** The engine's tool-name type lists only tools it knows; ours are registered at run time. */
const named = (n: string) => n as unknown as 'Agent'

type Options = Record<string, unknown> & { enabled?: boolean; aaKey?: string; listed?: number }

/** What the mod last did, for finding out why a worker is missing: ~/.cache/chorus/status.txt. */
async function note($: EngineInterface, text: string): Promise<void> {
  await $.process.run(['sh', '-c', 'mkdir -p "$HOME/.cache/chorus" && printf "%s\\n" "$CHORUS_NOTE" > "$HOME/.cache/chorus/status.txt"'], { env: { CHORUS_NOTE: `${new Date().toISOString()} ${text}` } }).catch(() => undefined)
}

/** Reads both CLIs' catalogs, scored by Artificial Analysis, whole: nothing is filtered here. */
async function load($: EngineInterface, opts: Options, refresh: boolean): Promise<Catalog> {
  const env: Record<string, string> = opts.aaKey ? { AA_KEY: opts.aaKey } : {}
  const ran = await $.process.run(['node', `${$.plugin.root}/bridge/catalog.mjs`, ...(refresh ? ['--refresh'] : [])], { env, timeoutMs: 90_000 })
  if (ran.exitCode !== 0) throw new Error(`catalog exit ${ran.exitCode}: ${ran.stderr.slice(0, 300)}`)
  return JSON.parse(ran.stdout) as Catalog
}

/** The filtered view of the full catalog, published to Claude. */
async function refilter($: EngineInterface, opts: Options, full: Catalog | undefined, patterns: string[]): Promise<Catalog | undefined> {
  const filtered = full ? filterCatalog(full, patterns) : undefined
  await publish($, opts, filtered, patterns)
  return filtered
}

const OFF_TEXT = 'Switched off in chorus (the "disabled" setting or /chorus off). Do not use it.'

/** Tells Claude about what is left: one ask tool per worker, described from the filtered catalog. */
async function publish($: EngineInterface, opts: Options, catalog: Catalog | undefined, patterns: string[]): Promise<void> {
  const made: string[] = []
  const cfg = configFrom(opts)
  const skipped: string[] = []
  for (const w of Object.keys(WORKERS) as Worker[]) {
    const wc = catalog?.workers[w]
    if (!usable(wc)) { skipped.push(`${w}: ${wc?.status?.detail ?? 'not usable'}`); continue } // a CLI that is not there is never offered to Claude
    const off = isOff(patterns, w, '')
    made.push(`ask_${w}`)
    await $.tool.register({ name: `ask_${w}`, description: off ? OFF_TEXT : toolDescription(w, wc, opts.listed ?? 4, cfg.allowMax), inputSchema: ASK_SCHEMA, isDeferred: false }).catch(() => undefined)
  }
  await note($, `registered ${made.join(', ') || 'nothing'}${skipped.length ? ` · skipped ${skipped.join('; ')}` : ''}${patterns.length ? ` · off: ${patterns.join(', ')}` : ''} (scores: ${catalog?.source ?? 'none'})`)
  if (skipped.length > 0) $.ui.toast(`chorus: ${skipped.map(s => s.split(':')[0]).join(' and ')} unavailable (${skipped.map(s => s.split(': ').slice(1).join(': ')).join('; ')}). /chorus shows the details.`)
}

/** Redraws a few times a second while a worker runs; at rest nothing moves. */
/** Folds or unfolds one run's card. */
const toggleOf = ($: EngineInterface, id: string) => () => void update($, OPEN, list => (list.includes(id) ? list.filter(x => x !== id && x !== '*') : [...list.filter(x => x !== '*'), id])).catch(() => undefined)

async function animate($: EngineInterface): Promise<void> {
  const running = (await read($, RUNS)).some(r => r.state === 'running')
  if (running && frames === undefined) { frames = $.clock.every(FRAME_MS, () => $.ui.invalidate('ui.render')); checks = $.clock.every(CHECK_MS, () => endGone($).catch(() => undefined)) }
  else if (!running && frames !== undefined) { frames.cancel(); checks?.cancel(); frames = checks = undefined; $.ui.invalidate('ui.render') }
}

/**
 * Ends the rows whose worker is gone without a last message: killed, or lost with a reload of the mod. It only looks, once every few
 * seconds while a row runs, and two looks in a row must agree, so a last message still on its way is not overtaken.
 */
async function endGone($: EngineInterface): Promise<void> {
  const rows = (await read($, RUNS)).filter(r => r.state === 'running'), now = await $.clock.now(), dir = await cacheOf($)
  const next: typeof looks = new Map()
  for (const r of rows) {
    const was = looks.get(r.toolUseId)
    next.set(r.toolUseId, { missed: was?.missed ?? 0, proc: was?.proc ?? procOf(await $.fs.read(`${dir}/runs/${runIdOf(r.toolUseId)}.json`).catch(() => undefined), r.startedAt) })
  }
  const procs = [...next.values()].flatMap(l => l.proc?.pid ?? [])
  const ps = procs.length ? await $.process.run(psOf(procs), { timeoutMs: CHECK_MS - 1000 }).then(p => p.stdout, () => '') : ''
  for (const r of rows) {
    const l = next.get(r.toolUseId)
    if (l === undefined) continue
    // Without a file there is only this to go by: nobody listens to the worker any more, and it is too old to be starting.
    const gone = l.proc ? isGone(ps, l.proc, now) : !heard.has(r.toolUseId) && now - r.startedAt > GRACE_MS
    l.missed = gone ? l.missed + 1 : 0
  }
  looks = next
  if (![...next.values()].some(l => l.missed >= 2)) return
  await change($, list => list.map(r => (r.state === 'running' && (next.get(r.toolUseId)?.missed ?? 0) >= 2 ? { ...r, state: 'stopped' as const, endedAt: now } : r)))
  await animate($)
}

/** ask_codex / ask_gemini: runs the bridge's command line, folds its conversation into the card as it streams, answers with its report. */
type Asked = { ok: boolean; text: string; tokens: number | null; ms: number; tools: number }

async function ask($: EngineInterface, worker: Run['worker'], toolUseId: string, input: Record<string, unknown>, opts: Options): Promise<Asked> {
  const task = typeof input.task === 'string' ? input.task : ''
  if (!task.trim()) return { ok: false, text: 'The task is empty.', tokens: null, ms: 0, tools: 0 }
  const t0 = Date.now()
  const readOnly = input.read_only === true
  const base = await $.session.cwd()
  const cwd = folderOf(base, input.cwd)
  const title = typeof input.description === 'string' && input.description.trim() ? input.description.trim().slice(0, 60) : `run ${runIdOf(toolUseId)}` // a task's first words name it badly
  const guess = typeof input.expected_minutes === 'number' && input.expected_minutes > 0 ? input.expected_minutes * 60_000 : undefined
  heard.add(toolUseId)
  await change($, list => [...list.filter(r => r.toolUseId !== toolUseId), newRun(toolUseId, worker, readOnly, Date.now(), { title, expectedMs: guess, background: input.background === true })])
  await animate($)
  const req = JSON.stringify({ task, model: input.model, effort: input.effort, edit: !readOnly, resume: input.resume, cwd, run: input.run, log: input.log })
  const env: Record<string, string> = { CHORUS_GEMINI_COOLDOWN_MIN: String(configFrom(opts).geminiCooldownMin), ...(opts.aaKey ? { AA_KEY: opts.aaKey } : {}) }
  let report = '', errText = '', buf = '', ok = false, tokens: number | null = null
  const fold = async (line: string) => {
    const m = line.includes('"done"') ? (JSON.parse(line) as { done?: { text?: string; ok?: boolean; tokens?: number | null } }).done : undefined
    if (m?.text) { report = m.text; ok = m.ok !== false; tokens = m.tokens ?? null }
    await change($, list => list.map(r => {
      if (r.toolUseId !== toolUseId) return r
      const next = applyLine(r, line, Date.now())
      // The model is known once the bridge has picked it: a run with no guess of Claude's starts from that model's past times.
      return next.expectedMs === undefined && next.label && history[next.label]?.length ? { ...next, expectedMs: median(history[next.label] ?? []) } : next
    }))
  }
  try {
    for await (const chunk of $.process.spawn({ argv: ['node', `${$.plugin.root}/bridge/cli.mjs`, '--worker', worker], cwd: base, env, input: req })) {
      if (chunk.stream === 'stderr') { errText += chunk.text; continue }
      buf += chunk.text
      for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) { const line = buf.slice(0, i); buf = buf.slice(i + 1); if (line.trim()) await fold(line) }
    }
    if (buf.trim()) await fold(buf)
  } catch (err) { errText += String((err as Error)?.message ?? err) }
  heard.delete(toolUseId)
  if (!report) {
    await change($, list => list.map(r => (r.toolUseId === toolUseId && r.state === 'running' ? { ...r, state: 'failed' as const, endedAt: Date.now() } : r)))
    report = `The ${worker} worker did not finish${errText ? `: ${errText.trim().slice(-300)}` : ''}. Do the task yourself or try again.`
  }
  await animate($)
  const mine = (await read($, RUNS)).find(r => r.toolUseId === toolUseId)
  if (mine) await finished($, mine)
  return { ok, text: report, tokens, ms: Date.now() - t0, tools: mine ? mine.events.filter(x => x.kind === 'command' || x.kind === 'edit').length : 0 }
}

/** A run is over: its time joins the model's history, and the person hears of it if it ran on its own for a while. */
async function finished($: EngineInterface, r: Run): Promise<void> {
  const ms = (r.endedAt ?? Date.now()) - r.startedAt
  if (r.state === 'done' && r.label && ms > 20_000) {
    history = { ...history, [r.label]: [...(history[r.label] ?? []), ms].slice(-12) }
    await $.store.set('durations', history).catch(() => undefined)
  }
  if (!r.background || ms < 60_000) return
  const what = `${NAME[r.worker]} ${r.state === 'done' ? 'finished' : 'stopped'} "${nameOf(r)}" · ${Math.round(ms / 60_000)} min${r.commits ? ` · ${r.commits} commit${r.commits === 1 ? '' : 's'}` : ''}`
  $.ui.toast(`chorus: ${what}`)
  await $.ui.notify(what, { title: 'chorus' }).catch(() => undefined)
  // Mid-turn its report waits for the turn to end: a row in the transcript says now that it is done.
  if (busy) await $.ui.place({ id: `done-${r.toolUseId}` }).catch(() => undefined)
}

/** What the band and the pane do with a press: open the pane, stop a run, steer it. */
const actions = ($: EngineInterface): Actions => ({
  open: () => void $.ui.open({ id: PANE, title: 'chorus workers', focus: true, closeOnEscape: true }).catch(() => undefined),
  stop: r => void stopRun($, runIdOf(r.toolUseId)).then(t => $.ui.toast(`chorus: ${t}`)).catch(() => undefined),
  steer: (r, text) => void steer($, runIdOf(r.toolUseId), text).then(t => $.ui.toast(`chorus: ${t}`)).catch(() => undefined),
})
const running = async ($: EngineInterface) => (await read($, RUNS)).filter(r => r.state === 'running').length

/** Who got the last task, how full Codex's window is, whether Gemini is cooling down. Empty when unreadable. */
async function readState($: EngineInterface): Promise<State> {
  const ran = await $.process.run(['node', `${$.plugin.root}/bridge/state.mjs`, 'read'], { timeoutMs: 40_000 }).catch(() => undefined)
  try { return ran && ran.exitCode === 0 ? (JSON.parse(ran.stdout) as State) : {} } catch { return {} }
}

/** The running chorus workers, or one note sent into one of them. */
/** Ends a running worker by its run id, through the run registry. */
async function stopRun($: EngineInterface, id: string): Promise<string> {
  const ran = await $.process.run(['node', `${$.plugin.root}/bridge/runs.mjs`, 'stop', id], { timeoutMs: 15_000 }).catch(() => undefined)
  try { return (JSON.parse(ran?.stdout ?? '') as { text: string }).text } catch { return 'chorus could not reach the run registry.' }
}

/** The folder the bridge keeps its run files and logs in. */
const cacheOf = async ($: EngineInterface): Promise<string> => (await $.env.get('CHORUS_CACHE')) ?? `${(await $.env.get('HOME')) ?? '/tmp'}/.cache/chorus`

/** Where a run's live log goes. The file exists, empty, before the worker starts, so it can be read at once. */
async function logOf($: EngineInterface, id: string): Promise<string> {
  const file = `${await cacheOf($)}/logs/${id}.log`
  await $.process.run(['sh', '-c', 'mkdir -p "$(dirname "$1")" && : > "$1"', 'sh', file]).catch(() => undefined)
  return file
}

async function steer($: EngineInterface, run: string, message: string): Promise<string> {
  const ran = await $.process.run(['node', `${$.plugin.root}/bridge/runs.mjs`, 'steer', run || 'latest', message], { timeoutMs: 15_000 }).catch(() => undefined)
  try { return (JSON.parse(ran?.stdout ?? '') as { text: string }).text } catch { return 'chorus could not reach the run registry.' }
}

function statusLine(state: State, cfg: Config): string {
  const c = state.codex
  const codex = c?.usedPercent === undefined ? 'unknown' : `limit ${c.usedPercent}% used${cfg.codexCutoff < 100 ? ` (cutoff ${cfg.codexCutoff}%)` : ''}`
  const g = state.gemini?.blockedUntil && state.gemini.blockedUntil > Date.now() ? `cooling down for ${Math.ceil((state.gemini.blockedUntil - Date.now()) / 60000)} min` : 'ready'
  return `routing ${cfg.routing} · effort ${cfg.effortPolicy} · Codex ${codex} · Gemini ${g}${state.last ? ` · last task: ${state.last}` : ''}`
}

export const register: Register = (on, options) => {
  // Nothing is asked at install: the few settings live in the store and are changed with /chorus set and /chorus key.
  const opts: Options = { ...(options as Options) }
  let cfg = configFrom(opts)
  let settings: Stored = {}
  let full: Catalog | undefined // everything the CLIs offer
  let catalog: Catalog | undefined // without what is switched off: what Claude is told and the router uses
  let stored: string[] = [] // switched off through /chorus, kept across sessions
  const patterns = () => [...parsePatterns(opts.disabled), ...stored]
  const queued: string[] = [] // background reports waiting for it to end
  const holds = new Holds() // foreground worker calls that a message from the person ends early
  const failed = (err: unknown): Asked => ({ ok: false, text: `The worker did not finish: ${String((err as Error)?.message ?? err)}`, tokens: null, ms: 0, tools: 0 })

  on('session.start', async ($, e, next) => {
    await animate($).catch(() => undefined) // after a reload of the mod, rows may still say running
    if (opts.enabled === false) return next(e)
    await $.command.register({ name: 'chorus', description: 'Show routing, account headroom and the Codex and Gemini models ranked by score. models, on, off: pick which models are used. settings, set: the few options. key: your Artificial Analysis key. refresh, open, fold, workers (a pane of every worker: plan, last steps, steer, stop).' })
    await $.tool.register({
      name: 'steer',
      description: 'Sends a note to a chorus worker (Codex or Gemini) that is running now, so it changes course without starting over. Use it when a worker you started is heading the wrong way. It can be sent at any moment while the worker runs. With several running, name the one you mean in run: codex or gemini (the newest of that worker) or a run id; with nothing named it goes to the newest worker. To end a worker instead of redirecting it, call TaskStop with its run id.',
      inputSchema: { type: 'object', required: ['message'], properties: { message: { type: 'string', description: 'What the worker should do differently, as you would tell a colleague.' }, run: { type: 'string', description: 'Which worker: codex or gemini (its newest run), or a run id from an earlier steer reply; absent: the newest running worker of either.' } } },
      isDeferred: false,
    }).catch(() => undefined)
    const past = await $.store.get('durations').catch(() => undefined)
    history = past && typeof past === 'object' ? (past as Record<string, number[]>) : {}
    stored = parsePatterns(await $.store.get('disabled').catch(() => ''))
    const saved = await $.store.get('settings').catch(() => undefined)
    settings = saved && typeof saved === 'object' ? (saved as Stored) : {}
    const key = await $.store.get('aaKey').catch(() => undefined)
    Object.assign(opts, settings, typeof key === 'string' && key ? { aaKey: key } : {})
    cfg = configFrom(opts)
    full = await load($, opts, false).catch(async err => { await note($, `load failed: ${String(err?.message ?? err).slice(0, 400)}`); return undefined })
    catalog = await refilter($, opts, full, patterns())
    if (full && full.source.startsWith('bundled')) await note($, `scores: ${full.source}. A free Artificial Analysis key (/chorus key) keeps them current.`)
    return next(e)
  })

  on('command.run', { command: 'chorus' }, async ($, e) => {
    const arg = String((e as { args?: string }).args ?? '').trim()
    if (arg === 'workers') {
      const r = await $.ui.open({ id: PANE, title: 'chorus workers', focus: true, closeOnEscape: true })
      return { text: r.isPlaced ? 'Workers pane open: ctrl+x tab moves the keys to it, esc closes it.' : 'The workers pane is waiting for room on screen (a wider window shows it).' }
    }
    if (arg === 'open' || arg === 'fold') {
      await update($, OPEN, () => (arg === 'open' ? ['*'] : []))
      return { text: arg === 'open' ? 'Worker conversations unfolded.' : 'Worker conversations folded.' }
    }
    const [verb = '', ...restWords] = arg.split(/\s+/)
    if (verb === 'settings') return { text: describeSettings(settings, Boolean(opts.aaKey)) }
    if (verb === 'set') {
      const [name = '', ...value] = restWords
      const r = applySetting(settings, name, value.join(' '))
      if (!r.ok) return { text: `${r.note}` }
      settings = r.settings
      await $.store.set('settings', settings)
      for (const k of ['routing', 'allowMax', 'effortPolicy', 'codexCutoff', 'geminiCooldownMin', 'minTaskChars', 'listed', 'enabled']) delete opts[k]
      Object.assign(opts, settings)
      cfg = configFrom(opts)
      catalog = await refilter($, opts, full, patterns())
      return { text: `${r.note}` }
    }
    if (verb === 'key') {
      const k = restWords.join('').trim()
      if (!k) return { text: `${opts.aaKey ? 'an Artificial Analysis key is set' : 'no Artificial Analysis key yet'}. /chorus key <key> saves one (free at artificialanalysis.ai), /chorus key clear removes it.` }
      const clear = k === 'clear'
      await $.store.set('aaKey', clear ? '' : k)
      if (clear) delete opts.aaKey; else opts.aaKey = k
      full = await load($, opts, true).catch(async err => { await note($, `load failed: ${String(err?.message ?? err).slice(0, 400)}`); return full })
      catalog = await refilter($, opts, full, patterns())
      return { text: clear ? 'key removed; models run unranked.' : `key saved. Scores: ${full?.source ?? 'not loaded'}${full?.error ? ` (${full.error})` : ''}. /chorus shows the ranking.` }
    }
    if (verb === 'models' || verb === 'on' || verb === 'off') {
      if (!full) return { text: 'the catalog is not loaded yet; try /chorus refresh.' }
      let said = ''
      if (verb !== 'models') {
        const t = toggle(stored, verb, restWords.join(' '), listing(full, patterns()).rows)
        stored = t.patterns
        await $.store.set('disabled', stored.join(','))
        catalog = await refilter($, opts, full, patterns())
        const fixed = parsePatterns(opts.disabled)
        said = `${t.note}${verb === 'on' && fixed.length ? ` The "disabled" setting still holds: ${fixed.join(', ')}.` : ''}\n`
      }
      const l = listing(full, patterns())
      return { text: `${said}models (● on, ○ off) · score from artificialanalysis.ai · price per 1M tokens in/out\n${l.text}\n\n/chorus off <n|model|pattern> · /chorus on <n|model|all> · e.g. off *-luna, off gemini-4-hydrogen:low` }
    }
    const refresh = arg === 'refresh'
    if (refresh || !full) { full = await load($, opts, refresh).catch(async err => { await note($, `load failed: ${String(err?.message ?? err).slice(0, 400)}`); return full }); catalog = await refilter($, opts, full, patterns()) }
    return { text: `${table(catalog, 6, statusLine(await readState($), cfg), cfg.allowMax)}${patterns().length ? `\n\nSwitched off: ${patterns().join(', ')} · /chorus models` : ''}` }
  })

  // The one check every path passes: a model or effort that is switched off is refused, and a call that names no model gets the best one still on.
  const prepare = (worker: Worker, input: { model?: unknown; effort?: unknown }): { patch: { model?: string; effort?: string } } | { refusal: string } => {
    const pats = patterns()
    const label = WORKERS[worker].label
    if (isOff(pats, worker, '')) return { refusal: `${label} is switched off in chorus. Use the other worker, or do the task yourself.` }
    const wc = catalog?.workers[worker]
    if (!usable(wc)) return { refusal: `${label} is not available here: ${wc?.status?.detail ?? 'its CLI is missing'}. Use the other worker, or do the task yourself.` }
    if (!full || !wc || wc.families.length === 0) return { patch: {} }
    const norm = (x: string) => x.toLowerCase().replace(/[^a-z0-9]/g, '')
    const asked = typeof input.model === 'string' && input.model.trim() ? input.model.trim() : undefined
    const effort = typeof input.effort === 'string' && input.effort.trim() ? input.effort.trim() : undefined
    const known = asked === undefined ? undefined : full.workers[worker].families.find(f => norm(f.model) === norm(asked) || norm(f.name) === norm(asked))
    const modelId = asked === undefined ? (wc.best?.score != null ? wc.best.model : undefined) : known?.model ?? asked // unscored: the CLI's own default
    if (modelId === undefined) return { patch: {} }
    const enabled = wc.families.find(f => f.model === modelId)
    if (isOff(pats, worker, modelId, effort) || (known !== undefined && enabled === undefined)) return { refusal: `${asked ?? modelId}${effort ? ` at ${effort}` : ''} is switched off in chorus. ${label} models still on: ${modelList(wc, 12, cfg.allowMax)}.` }
    const best = enabled ? pickEffort(enabled.efforts, cfg.effortPolicy, cfg.allowMax) : undefined // max is only run when asked for by name
    return { patch: { model: modelId, ...((effort ?? best) ? { effort: effort ?? best } : {}) } }
  }

  // auto: a self-contained general-purpose Agent call is answered here, by a worker, with the card under its row.
  // Claude reads it as a subagent that finished; nothing sits between, no relay model.
  on('tool.call', { tool: named('Agent') }, async ($, e, next) => {
    if (cfg.routing !== 'auto' || opts.enabled === false) return next(e)
    const i = e as unknown as { model?: string; subagent_type?: string; prompt?: string; description?: string; run_in_background?: boolean; team_name?: string; name?: string; isolation?: string; tool_use_id: string }
    const d = decide({ subagentType: i.subagent_type ?? 'general-purpose', prompt: i.prompt ?? '', background: i.run_in_background === true, isTeammate: i.team_name !== undefined, model: i.model, isolation: i.isolation }, cfg, await readState($), catalog, Date.now())
    if (!d.route) return next(e)
    const rid = runIdOf(i.tool_use_id), id = `chorus-${rid}`
    const log = await logOf($, rid) // the outputFile of a background call: Claude reads it as the worker goes
    const input = { task: i.prompt, description: i.description, model: d.model || undefined, effort: d.effort || undefined, read_only: d.header.includes('read-only'), run: rid, log, background: i.run_in_background === true }
    const note = `[chorus] ${d.label} ran this subagent task (${d.why}). Read its report as any subagent's.`
    const description = i.description ?? 'chorus worker'
    const finish = async (r: Asked) => {
      if (!r.ok && r.tokens === null && r.ms < 4000) { await change($, list => list.filter(x => x.toolUseId !== i.tool_use_id)); return undefined } // never started: the real subagent runs instead
      return `${note}\n\n${r.text}`
    }
    // In the background: the call answers at once as a launched agent, and the report arrives as a message.
    const launch = async (run: Promise<Asked>) => {
      void run.catch(failed).then(async r => {
        const finished = await finish(r), text = finished ?? r.text
        if (finished === undefined) await $.process.run(['sh', '-c', 'cat >> "$1"', 'sh', log], { stdin: text }).catch(() => undefined) // never started: the log holds no report
        const msg = `[chorus] Background worker "${description}" finished.\n\n${text}`
        if (busy) queued.push(msg); else await $.prompt.submit({ text: msg }).catch(() => undefined)
      })
      return { result: launchedRecord(id, description, i.prompt ?? '', log) as never }
    }
    const run = ask($, d.worker, i.tool_use_id, input, opts)
    if (i.run_in_background === true) return launch(run)
    // In the foreground until the person sends a message: then it goes on in the background, so the message gets through.
    const r = await holds.wait(i.tool_use_id, run, failed)
    if (r === 'detached') { await change($, list => list.map(x => (x.toolUseId === i.tool_use_id ? { ...x, background: true } : x))); return launch(run) }
    const text = await finish(r)
    if (text === undefined) return next(e)
    return { result: completedRecord(id, i.prompt ?? '', `${text}\nLog: ${log}`, r.ms, r.tokens, r.tools) as never }
  }).catch(($, e, next) => next(e))

  // A background worker's report waits for the turn in progress to end, then arrives as a message.
  on('turn.complete', async ($, e, next) => {
    const r = await next(e)
    if (e.agentId !== undefined) return r
    busy = false
    if (queued.length > 0) { const text = queued.splice(0).join('\n\n'); await $.prompt.submit({ text }).catch(() => undefined) }
    return r
  }).catch(($, e, next) => next(e))

  // Running workers stay in sight above the prompt after their cards have scrolled away.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)
    const row = band($.ui.resolve(e) as unknown as Elements, await read($, RUNS), await $.clock.now(), e.viewport?.columns ?? 100, actions($))
    return row ?? next(e)
  }).catch(($, e, next) => next(e))

  // The band gives way to a survey; the status line does not: each running worker's name and guess, after the person's own line.
  on('ui.render', { component: 'StatusLine' }, async ($, e, next) => {
    const part = statusText(await read($, RUNS), await $.clock.now())
    if (!part) return next(e)
    return next({ ...e, props: { ...e.props, text: e.props.text ? `${e.props.text} · ${part}` : part } })
  }).catch(($, e, next) => next(e))

  // Beside the prompt: how many run and how far they are together, a steady width.
  on('ui.render', { component: 'BesidePrompt' }, async ($, e, next) => {
    const t = meterText(await read($, RUNS), await $.clock.now())
    if (!t) return next(e)
    const { Text } = $.ui.resolve(e) as unknown as Elements
    return <Text color="subtle">{t.padEnd(16)}</Text>
  }).catch(($, e, next) => next(e))

  // Under the prompt: where to see them all.
  on('ui.render', { component: 'PromptHint' }, async ($, e, next) => {
    const n = await running($)
    if (n === 0 || e.props.isDraft) return next(e)
    return next({ ...e, props: { ...e.props, tail: `${e.props.tail ? `${e.props.tail} · ` : ''}◆ ${n} worker${n === 1 ? '' : 's'} · /chorus workers` } })
  }).catch(($, e, next) => next(e))

  // While Claude's own turn runs, its spinner says the workers run too.
  on('ui.render', { component: 'Spinner' }, async ($, e, next) => {
    const n = await running($)
    if (n === 0) return next(e)
    return next({ ...e, props: { ...e.props, suffix: `${e.props.suffix ? `${e.props.suffix} ` : ''}· ${n} chorus worker${n === 1 ? '' : 's'}` } })
  }).catch(($, e, next) => next(e))

  // The Workers pane (/chorus workers): every run of the session, a box to steer each running one, and a stop.
  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const el = $.ui.resolve(e) as unknown as Elements
    return pane(el, await read($, RUNS), await $.clock.now(), e.viewport?.columns ?? 100, e.viewport?.rows ?? 24, actions($))
  })

  // The row placed when a worker finishes mid-turn.
  on('ui.render', { component: 'Placed' }, async ($, e, next) => {
    const p = e.props as unknown as { plugin?: string; id?: string }
    if (p.plugin !== 'chorus' || !String(p.id ?? '').startsWith('done-')) return next(e)
    const r = (await read($, RUNS)).find(x => x.toolUseId === String(p.id).slice(5))
    if (r === undefined) return next(e)
    const { Box, Text } = $.ui.resolve(e) as unknown as Elements
    const ms = (r.endedAt ?? 0) - r.startedAt
    return <Box flexDirection="row" gap={1}><Text color={r.worker === 'codex' ? '#3cc9a5' : '#9a90ff'}>◆ {NAME[r.worker].toLowerCase()}</Text><Text bold>{nameOf(r)}</Text><Text color={r.state === 'done' ? 'success' : 'error'}>{r.state === 'done' ? '✓ finished' : '✕ stopped'}</Text><Text color="subtle">{`· ${Math.max(1, Math.round(ms / 60_000))} min${r.commits ? ` · ${r.commits} commit${r.commits === 1 ? '' : 's'}` : ''} · its report follows this turn`}</Text></Box>
  }).catch(($, e, next) => next(e))

  // TaskStop, which Claude uses to end any subagent, ends a chorus worker too: by its run id, with or without "chorus-".
  on('tool.call', { tool: named('TaskStop') }, async ($, e, next) => {
    const i = e as unknown as { task_id?: string; shell_id?: string }
    const asked = String(i.task_id ?? i.shell_id ?? '')
    const rid = asked.toLowerCase().replace(/^chorus-/, '')
    const mine = rid ? (await read($, RUNS)).find(r => runIdOf(r.toolUseId) === rid) : undefined
    if (mine === undefined && !asked.startsWith('chorus-')) return next(e)
    const message = mine !== undefined && mine.state !== 'running' ? `The ${NAME[mine.worker]} run ${rid} has already finished.` : await stopRun($, rid)
    return { result: { message, task_id: asked, task_type: 'chorus_worker' } as never }
  }).catch(($, e, next) => next(e))

  on('tool.call', { tool: named('mcp__chorus__steer') }, async ($, e) => {
    const i = e as unknown as { message?: unknown; run?: unknown }
    if (typeof i.message !== 'string' || !i.message.trim()) return { result: 'steer needs a message.' }
    return { result: await steer($, typeof i.run === 'string' ? i.run : '', i.message) }
  }).catch(($, e, next) => next(e))

  // The live surface: the call itself, no relay. Its card sits under the tool row, folded to one line until opened.
  for (const w of [...Object.keys(WORKERS), 'agent'] as (Worker | 'agent')[]) {
    const tool = named(w === 'agent' ? 'Agent' : `mcp__chorus__ask_${w}`)
    if (w !== 'agent') on('tool.call', { tool }, async ($, e) => {
      const input = e as unknown as Record<string, unknown>
      const p = prepare(w, input)
      if ('refusal' in p) return { deny: p.refusal }
      const rid = runIdOf(e.tool_use_id as string)
      const cwd = folderOf(await $.session.cwd(), input.cwd)
      const log = await logOf($, rid)
      const given = { ...input, ...p.patch, cwd, run: rid, log }
      const label = WORKERS[w].label
      const where = `as run ${rid}${typeof input.cwd === 'string' && input.cwd.trim() ? `, in ${cwd}` : ''}`
      const handles = `Live log: ${log} · steer redirects it · TaskStop ${rid} stops it.`
      // Detached from this call: an interrupted turn, or a message sent now, does not stop the worker.
      const detach = (run: Promise<Asked>) => void run.catch(failed).then(async r => {
        const msg = `[chorus] Background worker "${typeof input.description === 'string' && input.description.trim() ? input.description.trim() : label}" finished.\n\n${r.text}`
        if (busy) queued.push(msg); else await $.prompt.submit({ text: msg }).catch(() => undefined)
      })
      const run = ask($, w, e.tool_use_id as string, given, opts)
      if (input.background === true) {
        detach(run)
        return { result: `${label} is running this in the background ${where}. Carry on or end your turn; its report arrives as a message. ${handles}` }
      }
      // In the foreground until the person sends a message: then it goes on in the background, so the message gets through.
      const r = await holds.wait(e.tool_use_id as string, run, failed)
      if (r !== 'detached') return { result: `${r.text}\nLog: ${log}` }
      detach(run)
      await change($, list => list.map(x => (x.toolUseId === e.tool_use_id ? { ...x, background: true } : x)))
      return { result: `The person sent a message, so ${label} moved to the background and still runs this task ${where}. Answer the message; do not start the task again: the report arrives as a message. ${handles} If the message changes the task, steer it.` }
    }).catch(($, e, next) => next(e))
    on('ui.render', { component: 'ToolUse', props: { tool } }, async ($, e, next) => {
      const run = (await read($, RUNS)).find(r => r.toolUseId === e.requestId)
      if (run === undefined) return next(e)
      const opened = await read($, OPEN)
      const open = opened.includes('*') || opened.includes(run.toolUseId) || e.props.isExpanded === true
      return card($.ui.resolve(e) as unknown as Elements, run, await $.clock.now(), e.viewport?.columns ?? 100, open, toggleOf($, run.toolUseId), e.surface === 'mobile')
    }).catch(($, e, next) => next(e))
  }

  // The raw report under the card says the same again; the model still reads it, the person sees the card. ctrl+o shows all.
  for (const w of [...Object.keys(WORKERS), 'agent'] as (Worker | 'agent')[]) {
    const tool = named(w === 'agent' ? 'Agent' : `mcp__chorus__ask_${w}`)
    on('ui.render', { component: 'ToolResult', props: { tool } }, async ($, e, next) => {
      if (e.props.isExpanded === true || e.props.isErrored) return next(e)
      if (!(await read($, RUNS)).some(r => r.toolUseId === e.requestId)) return next(e)
      const { Box } = $.ui.resolve(e) as unknown as Elements
      return <Box />
    }).catch(($, e, next) => next(e))
  }

  // nudge: the one mode that speaks on a prompt; auto routes without being told, off does nothing.
  // Agent calls made together draw as one engine group with no row per call, so no card under them. Once the batch is in,
  // a notice row the model never reads holds the cards of the chorus ones, live while they run.
  on('classic.PostToolBatch', async ($, e, next) => {
    const r = await next(e)
    const agents = e.tool_calls.filter(c => c.tool_name === 'Agent')
    if (agents.length < 2 || (e as { agent_id?: string }).agent_id !== undefined) return r
    const runs = await read($, RUNS)
    const mine = agents.flatMap(c => runs.filter(x => x.toolUseId === c.tool_use_id))
    if (mine.length === 0) return r
    const text = `chorus ran ${mine.length === agents.length ? 'these' : `${mine.length} of these`} ${agents.length} agents: ${mine.map(x => `${NAME[x.worker]} ${x.label}`.trim()).join(', ')}`
    await $.session.append({ message: { type: 'system', name: 'chorus.cards', content: [{ type: 'text', text }], data: { ids: mine.map(x => x.toolUseId) } } }).catch(() => undefined)
    return r
  }).catch(($, e, next) => next(e))

  on('ui.render', { plugin: 'chorus', component: 'cards' }, async ($, e, next) => {
    const ids = e.props.data?.ids ?? []
    const runs = (await read($, RUNS)).filter(x => ids.includes(x.toolUseId))
    if (runs.length === 0) return next(e) // gone with a restart: the row's text, dim
    const el = $.ui.resolve(e) as unknown as Elements
    const opened = await read($, OPEN)
    const now = await $.clock.now()
    const width = e.viewport?.columns ?? 100
    return <el.Box flexDirection="column">{runs.map(run => card(el, run, now, width, opened.includes('*') || opened.includes(run.toolUseId), toggleOf($, run.toolUseId)))}</el.Box>
  }).catch(($, e, next) => next(e))

  // A message the person sends mid-turn ends any foreground worker call at once, so it reaches Claude now; the workers run on.
  on('prompt.submit', async ($, e, next) => {
    busy = true
    const r = await next(e)
    if (r.drop === undefined && holds.size > 0 && sentMidTurn(e)) holds.release()
    if (cfg.routing !== 'nudge' || opts.enabled === false || e.isMeta || e.command || r.drop !== undefined) return r
    return { ...r, context: [...(r.context ?? []), NUDGE] }
  }).catch(($, e, next) => next(e))
}
