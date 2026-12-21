// Pure: what a worker's run reads like to the model that asked, and its short progress lines.
export const clock = (ms) => { const s = Math.round(ms / 1000); return s < 60 ? `${s}s` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` }
const minutes = (ms) => { const m = Math.round(ms / 60000); return m < 1 ? `${Math.max(1, Math.round(ms / 1000))}s` : m < 90 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min` }

const GLYPH = { command: '▸', 'command-done': '✓', edit: '✎', plan: '☰', say: '·', denied: '✗', steer: '↪', review: '⇡', progress: '%' }
export const progressLine = (e) => `${GLYPH[e.kind] ?? '·'} ${e.text}`.slice(0, 200)

/** What chorus asks of every worker, outside its task: a plan it keeps current and a guess at how far it is. */
export const PROGRESS_NOTE = 'Keep your plan current with your planning tool while you work. After each milestone, write one line on its own: "progress: NN%", your honest estimate of how much of the whole task is done.'

/** The last "progress: NN%" a worker wrote in a message, or null. */
export function progressOf(text) {
  let last = null
  for (const m of String(text ?? '').matchAll(/(?:^|\n)\W{0,3}progress\W{0,3}:?\s*(\d{1,3})\s*%/gi)) last = Math.min(100, Number(m[1]))
  return last
}

/** A shell line's top-level pieces, each with the separator after it; quotes, $( ) and escapes are not split. */
function pieces(s) {
  const out = []; let cur = '', q = '', depth = 0
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (q) { cur += c; if (c === '\\' && q === '"') cur += s[++i] ?? ''; else if (c === q) q = ''; continue }
    if (c === '\\') { cur += c + (s[++i] ?? ''); continue }
    if (c === '"' || c === "'") { q = c; cur += c; continue }
    if (c === '(') depth++
    if (c === ')') depth = Math.max(0, depth - 1)
    if (depth === 0 && (c === ';' || c === '\n' || ((c === '&' || c === '|') && s[i + 1] === c))) {
      const sep = c === ';' || c === '\n' ? ';' : c + c
      if (sep.length === 2) i++
      out.push({ text: cur.trim(), sep }); cur = ''; continue
    }
    cur += c
  }
  if (cur.trim()) out.push({ text: cur.trim(), sep: '' })
  return out.filter((p) => p.text)
}

const VALUE = `("[^"]*"|'[^']*'|[^\\s"']+)+`
const SETUP = new RegExp(`^(unset|export|cd|pushd|popd|source|\\.|set|ulimit|umask|trap|true|:)(\\s|$)|^eval "\\$\\(|^[A-Za-z_][A-Za-z0-9_]*=${VALUE}?$`)
const ASSIGN = new RegExp(`^([A-Za-z_][A-Za-z0-9_]*=${VALUE}?\\s+)+`)

/** The shell wrapper and its quotes taken off: `/bin/zsh -lc 'cargo test'` is `cargo test`. */
export const unwrap = (s) => { const t = String(s ?? '').replace(/^\/bin\/\w+ -l?c /, '').trim(); return /^(["']).*\1$/s.test(t) ? t.slice(1, -1) : t }

/** The command a person would name: the shell wrapper, env setup (unset, export, cd, VAR=…) and leading assignments dropped. */
export function commandText(raw) {
  const all = pieces(unwrap(raw))
  if (all.length === 0) return ''
  const kept = all.filter((p) => !SETUP.test(p.text)).map((p) => ({ ...p, text: p.text.replace(ASSIGN, '') }))
  const use = kept.length ? kept : all.slice(-1)
  return use.map((p, i) => (i < use.length - 1 ? `${p.text} ${p.sep}` : p.text)).join(' ').replace(/\s+/g, ' ').trim()
}

const WINDOW = (mins) => (mins === 10080 ? 'weekly' : mins === 1440 ? 'daily' : mins % 1440 === 0 ? `${mins / 1440}-day` : mins % 60 === 0 ? `${mins / 60}-hour` : `${mins}-minute`)
const when = (sec) => { const d = new Date(sec * 1000); return `${d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })} ${d.toTimeString().slice(0, 5)}` }

/** "Codex weekly limit: 7% used, resets Sat 27 Dec 09:13 · this run ≈ 1%": the account's level, never to be read as the run's cost. */
export function usageLine(label, before, after) {
  const out = []
  for (const key of ['primary', 'secondary']) {
    const w = after?.[key]
    if (!w || typeof w.usedPercent !== 'number') continue
    const b = before?.[key]
    const d = b && typeof b.usedPercent === 'number' && b.resetsAt === w.resetsAt ? w.usedPercent - b.usedPercent : null
    out.push(`${label} ${WINDOW(w.windowDurationMins ?? 0)} limit: ${w.usedPercent}% used${w.resetsAt ? `, resets ${when(w.resetsAt)}` : ''}${d === null ? '' : ` · this run ${d < 1 ? '< 1%' : `≈ ${d}%`}`}`)
  }
  if (after?.rateLimitReachedType) out.push(`${label} limit reached (${after.rateLimitReachedType}).`)
  return out.join('\n')
}

const NAME = { codex: 'Codex', gemini: 'Gemini' }

/** What the model that asked reads: who ran it and for how long, the answer, then only facts it acts on. */
export function report({ worker, variant, result, ms, changes = [], commits = [], access }) {
  const who = `${variant.model || variant.name || 'CLI default'}${variant.effort ? ` ${variant.effort}` : ''}`
  const answer = String(result.text ?? '').replace(/^\W{0,3}progress\W{0,3}:?\s*\d{1,3}\s*%[^\n]*\n?/gim, '').replace(/\n{3,}/g, '\n\n').trim()
  const out = [`${NAME[worker] ?? worker} · ${who} · ${minutes(ms)}${access === 'read' ? ' · read-only' : ''}`, '', answer || '(no answer text)']
  const tail = []
  if (result.error) tail.push(`Problem: ${result.error}`)
  if (result.denied?.length) tail.push(`Refused: ${result.denied.join('; ')}`)
  if (result.reviewDenied?.length) tail.push(`Reviewer denied: ${result.reviewDenied.join('; ')}`)
  if (commits.length) tail.push(`Commits: ${commits.length} new · ${commits.slice(0, 6).join(' · ')}${commits.length > 6 ? ` · … ${commits.length - 6} more` : ''}`)
  if (changes.length) tail.push(`Uncommitted: ${changes.length} file${changes.length === 1 ? '' : 's'} · ${changes.slice(0, 12).join(' · ')}${changes.length > 12 ? ` · … ${changes.length - 12} more` : ''}`)
  if (result.session) tail.push(`Resume: ${result.session}`)
  if (result.usageLine) tail.push(result.usageLine)
  if (tail.length) out.push('', ...tail)
  return out.join('\n')
}
