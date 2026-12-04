#!/usr/bin/env node
// Live model catalogs from both CLIs, scored by Artificial Analysis (https://artificialanalysis.ai/), cached a day.
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import fs from 'node:fs/promises'
import { realpathSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import os from 'node:os'
import path from 'node:path'
import { agyVariants, codexVariants, families, scoreMap, pick } from './rank.mjs'

const run = promisify(execFile)
const TTL_MS = 24 * 3600 * 1000
const AA = 'https://artificialanalysis.ai/api/v2/language/models/free'
const cacheFile = () => path.join(process.env.CHORUS_CACHE ?? path.join(os.homedir(), '.cache', 'chorus'), 'aa-free.json')

async function aaKey() {
  const k = process.env.CHORUS_AA_KEY ?? process.env.AA_KEY
  if (k) return k.trim()
  try { return (await fs.readFile(path.join(os.homedir(), '.config', 'chorus', 'aa.key'), 'utf8')).trim() } catch { return '' }
}

// A snapshot of AA's scores ships with the mod, so ranking works with no key. A key keeps it current: it is what
// brings in a model AA scored after this snapshot was taken.
async function bundled() {
  try { const s = JSON.parse(await fs.readFile(new URL('./scores.json', import.meta.url), 'utf8')); return { rows: s.rows, source: `bundled ${s.at}` } } catch { return { rows: [], source: 'none' } }
}

/** Every page of AA's free model list: live with a key, else the cache, else the snapshot that ships with the mod. */
export async function aaRows({ refresh = false } = {}) {
  let cached = null
  try { cached = JSON.parse(await fs.readFile(cacheFile(), 'utf8')) } catch {}
  if (cached && !refresh && Date.now() - cached.at < TTL_MS) return { rows: cached.rows, source: 'cache' }
  const key = await aaKey()
  if (!key) return cached ? { rows: cached.rows, source: 'stale' } : bundled()
  try {
    const rows = []
    for (let page = 1; page <= 20; page++) {
      const res = await fetch(`${AA}?page=${page}`, { headers: { 'x-api-key': key }, signal: AbortSignal.timeout(20000) })
      if (!res.ok) throw new Error(`AA ${res.status}`)
      const body = await res.json(); rows.push(...body.data)
      if (!body.pagination?.has_more) break
    }
    await fs.mkdir(path.dirname(cacheFile()), { recursive: true })
    await fs.writeFile(cacheFile(), JSON.stringify({ at: Date.now(), rows: rows.map(slim) }))
    return { rows, source: 'live' }
  } catch (e) {
    return { ...(cached ? { rows: cached.rows, source: 'stale' } : await bundled()), error: String(e.message ?? e) }
  }
}
const slim = (r) => ({ name: r.name, slug: r.slug, release_date: r.release_date, pricing: r.pricing ? { price_1m_input_tokens: r.pricing.price_1m_input_tokens, price_1m_output_tokens: r.pricing.price_1m_output_tokens } : null, evaluations: { artificial_analysis_intelligence_index: r.evaluations?.artificial_analysis_intelligence_index ?? null } })

/** Is a CLI there, and can it be used? Never throws. */
async function probe(cmd, args) {
  try { const r = await run(cmd, args, { timeout: 15000 }); return { ok: true, out: `${r.stdout}${r.stderr}`.trim() } }
  catch (e) { return { ok: false, missing: e.code === 'ENOENT', out: String(e.stderr || e.stdout || e.message || '').trim().split('\n')[0].slice(0, 200) } }
}
const lastWord = (s) => s.split(/\s+/).filter(Boolean).pop() ?? ''

/** missing: not on PATH. not-signed-in: installed, login refused. unreadable: installed, but its model list could not be read. ready otherwise. */
async function codexStatus(hasModels) {
  const v = await probe('codex', ['--version'])
  if (!v.ok) return v.missing ? { state: 'missing', detail: 'codex was not found on PATH' } : { state: 'unreadable', detail: `codex --version failed: ${v.out}` }
  const version = lastWord(v.out)
  const l = await probe('codex', ['login', 'status'])
  if (!l.ok) return { state: 'not-signed-in', version, detail: 'codex is installed but not signed in; run `codex login`' }
  return hasModels ? { state: 'ready', version, detail: l.out.split('\n')[0] } : { state: 'unreadable', version, detail: 'codex is signed in but its model list could not be read' }
}
async function agyStatus(hasModels) {
  const v = await probe('agy', ['--version'])
  if (!v.ok) return v.missing ? { state: 'missing', detail: 'agy was not found on PATH' } : { state: 'unreadable', detail: `agy --version failed: ${v.out}` }
  const version = lastWord(v.out)
  return hasModels ? { state: 'ready', version, detail: 'agy answered' } : { state: 'unreadable', version, detail: 'agy is installed but `agy models` failed; is it signed in?' }
}

async function codexCatalog() { try { return JSON.parse((await run('codex', ['debug', 'models'], { maxBuffer: 1 << 25 })).stdout) } catch { return null } }
async function agyLines() { try { return (await run('agy', ['models'])).stdout.split('\n').filter(Boolean) } catch { return null } }

/** { variants: { codex: [...], gemini: [...] }, source } with scores filled where a name matched. */
export async function loadCatalog(opts = {}) {
  const [{ rows, source, error }, cx, ag] = await Promise.all([aaRows(opts), codexCatalog(), agyLines()])
  const scores = scoreMap(rows)
  const [codex, gemini] = await Promise.all([codexStatus(!!cx), agyStatus(!!ag)])
  return { source, error, status: { codex, gemini }, variants: { codex: cx ? codexVariants(cx, scores) : [], gemini: ag ? agyVariants(ag, scores) : [] } }
}

// realpath: the mod folder may be reached through a symlink, and import.meta.url is always the real path
if (import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const cat = await loadCatalog({ refresh: process.argv.includes('--refresh') })
  const out = { source: cat.source, error: cat.error, workers: {} }
  for (const [w, vs] of Object.entries(cat.variants)) out.workers[w] = { best: pick(vs), families: families(vs), status: cat.status[w] }
  process.stdout.write(JSON.stringify(out))
}
