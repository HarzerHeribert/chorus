// What the routing hook needs to know between runs: who got the last task, how full Codex's window is,
// and whether Gemini recently refused for quota. One small JSON file; Codex reports its window, Gemini does not.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Rpc } from './rpc.mjs'

export const dir = () => process.env.CHORUS_CACHE ?? path.join(os.homedir(), '.cache', 'chorus')
const file = () => path.join(dir(), 'state.json')

export function readState() { try { return JSON.parse(fs.readFileSync(file(), 'utf8')) } catch { return {} } }
export function patchState(fn) {
  const next = fn(readState()) ?? readState()
  fs.mkdirSync(dir(), { recursive: true }); fs.writeFileSync(file(), JSON.stringify(next))
  return next
}
export const isQuotaError = (m) => /quota|rate.?limit|resource.?exhausted|too many requests|usage limit|\b429\b/i.test(String(m ?? ''))

/** Codex's rateLimits object (account/rateLimits/*) -> the part routing reads. */
export function noteCodexLimits(limits) {
  const p = limits?.primary
  if (!p) return
  patchState((s) => ({ ...s, codex: { usedPercent: p.usedPercent, resetsAt: p.resetsAt, limitReached: Boolean(limits.rateLimitReachedType), at: Date.now() } }))
}
export const noteGeminiRefusal = (cooldownMin, why) => patchState((s) => ({ ...s, gemini: { blockedUntil: Date.now() + cooldownMin * 60000, why: String(why).slice(0, 200) } }))
export const noteRun = (worker) => patchState((s) => ({ ...s, last: worker }))

/** Asks `codex app-server` for the account's window; resolves quietly with the old state if it cannot. */
export async function refreshCodex() {
  const rpc = new Rpc('codex', ['app-server'])
  try {
    await Promise.race([rpc.request('initialize', { clientInfo: { name: 'chorus', version: '0.1.0' }, capabilities: {} }), new Promise((_, no) => setTimeout(() => no(new Error('timeout')), 12000))])
    rpc.notify('initialized')
    const res = await Promise.race([rpc.request('account/rateLimits/read', {}), new Promise((_, no) => setTimeout(() => no(new Error('timeout')), 12000))])
    noteCodexLimits(res?.rateLimits ?? res)
  } catch {} finally { rpc.close() }
}

if (process.argv[1] && import.meta.url === new URL(`file://${fs.realpathSync(process.argv[1])}`).href) {
  const [cmd, ...rest] = process.argv.slice(2)
  if (cmd === 'read') {
    const maxAge = Number((rest.find((a) => a.startsWith('--max-age=')) ?? '--max-age=600').split('=')[1]) * 1000
    const s = readState()
    if (!s.codex || Date.now() - s.codex.at > maxAge) await refreshCodex()
    process.stdout.write(JSON.stringify(readState()))
  }
}
