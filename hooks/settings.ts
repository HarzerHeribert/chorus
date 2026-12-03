// Pure: the few settings chorus has, kept out of the install screen. Changed with /chorus set, shown with /chorus settings.

type Def = { name: string; kind: 'choice' | 'number' | 'bool'; choices?: string[]; min?: number; max?: number; default: string | number | boolean; help: string }

export const DEFS: Def[] = [
  { name: 'routing', kind: 'choice', choices: ['auto', 'nudge', 'off'], default: 'auto', help: 'auto: subagent work moves to Codex or Gemini by itself. nudge: Claude gets a reminder on each prompt. off: only when Claude calls ask_codex or ask_gemini.' },
  { name: 'allowMax', kind: 'bool', default: false, help: 'let automatic picks run at max effort. Off by default: max spends usage limits far faster than the points it adds.' },
  { name: 'effortPolicy', kind: 'choice', choices: ['top', 'balanced'], default: 'top', help: 'top: the best effort. balanced: the lowest effort within 5 points of the best.' },
  { name: 'codexCutoff', kind: 'number', min: 1, max: 100, default: 100, help: 'stop sending work to Codex at this percent of its weekly window. 100 keeps going until Codex itself refuses.' },
  { name: 'geminiCooldownMin', kind: 'number', min: 0, max: 1440, default: 60, help: 'minutes to leave Gemini alone after it refuses for quota.' },
  { name: 'minTaskChars', kind: 'number', min: 0, max: 5000, default: 240, help: 'subagent tasks shorter than this stay on Claude; handing off a small one costs more than it saves.' },
  { name: 'listed', kind: 'number', min: 1, max: 12, default: 4, help: 'how many models per worker Claude is told about.' },
  { name: 'enabled', kind: 'bool', default: true, help: 'turn chorus off or on without uninstalling it.' },
]

const YES = ['on', 'yes', 'true', '1'], NO = ['off', 'no', 'false', '0']
export type Stored = Record<string, string | number | boolean>

/** Sets one value ("default" resets it). Answers the new settings, or a plain reason it was refused. */
export function applySetting(stored: Stored, name: string, raw: string): { ok: true; settings: Stored; note: string } | { ok: false; note: string } {
  const d = DEFS.find(x => x.name.toLowerCase() === name.trim().toLowerCase())
  if (!d) return { ok: false, note: `No setting called "${name}". They are: ${DEFS.map(x => x.name).join(', ')}.` }
  const v = raw.trim().toLowerCase()
  const next: Stored = { ...stored }
  if (v === 'default' || v === 'reset') { delete next[d.name]; return { ok: true, settings: next, note: `${d.name} is back at its default (${show(d.default)}).` } }
  if (d.kind === 'choice') {
    if (!d.choices?.includes(v)) return { ok: false, note: `${d.name} takes ${d.choices?.join(', ')}.` }
    next[d.name] = v
  } else if (d.kind === 'bool') {
    if (!YES.includes(v) && !NO.includes(v)) return { ok: false, note: `${d.name} takes on or off.` }
    next[d.name] = YES.includes(v)
  } else {
    const n = Number(v)
    if (!v || !Number.isFinite(n) || n < (d.min ?? -Infinity) || n > (d.max ?? Infinity)) return { ok: false, note: `${d.name} takes a number from ${d.min} to ${d.max}.` }
    next[d.name] = Math.round(n)
  }
  return { ok: true, settings: next, note: `${d.name} is now ${show(next[d.name] as string | number | boolean)}.` }
}

const show = (v: string | number | boolean) => (typeof v === 'boolean' ? (v ? 'on' : 'off') : String(v))

/** The /chorus settings view. */
export function describeSettings(stored: Stored, hasKey: boolean): string {
  const rows = DEFS.map(d => {
    const v = stored[d.name] ?? d.default
    return `  ${d.name.padEnd(18)} ${show(v).padEnd(9)} ${stored[d.name] === undefined ? '' : '(changed) '}${d.help}`
  })
  return ['settings, all optional · change with /chorus set <name> <value>, reset with /chorus set <name> default', '', ...rows, '',
    `  Artificial Analysis key: ${hasKey ? 'set' : 'not set; models run unranked. A free key from artificialanalysis.ai, then /chorus key <key>'}`,
    '  Models: /chorus models, /chorus off <n|model>, /chorus on all'].join('\n')
}
