// Pure: what a worker's run reads like to the model that asked, and its short progress lines.
const k = (n) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : String(n))
export const clock = (ms) => { const s = Math.round(ms / 1000); return s < 60 ? `${s}s` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` }

const GLYPH = { command: '▸', 'command-done': '✓', edit: '✎', plan: '☰', say: '·', denied: '✗', steer: '↪' }
export const progressLine = (e) => `${GLYPH[e.kind] ?? '·'} ${e.text}`.slice(0, 200)

export function report({ worker, variant, result, steps, ms, changes, access }) {
  const who = `${worker} · ${variant.name ?? variant.model}${variant.effort ? ` (${variant.effort})` : ''}${variant.score != null ? ` · AA ${variant.score}` : ''}`
  const head = [who, clock(ms), result.usage && `${k(result.usage.total)} tok`, access === 'read' ? 'read-only' : null, result.limit && `account ${result.limit}`].filter(Boolean).join(' · ')
  const out = [head, '', result.text || '(no answer text)']
  if (result.error) out.push('', `Problem: ${result.error}`)
  if (result.denied?.length) out.push('', `Refused: ${result.denied.join('; ')}`)
  if (steps.length) out.push('', 'Steps:', ...steps.slice(-25).map((s) => `  ${progressLine(s)}`))
  if (changes) out.push('', 'Working tree after the run:', changes)
  if (result.session) out.push('', `session: ${result.session} (pass it as resume to continue this worker with its context)`)
  return out.join('\n')
}
