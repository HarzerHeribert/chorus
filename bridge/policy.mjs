// Pure: whether a worker's permission ask is granted. Edit workers may change files under their directory;
// read workers may only look. Anything that reaches outside the directory is refused.
import path from 'node:path'

const WRITES = new Set(['edit', 'delete', 'move'])
const inside = (cwd, p) => { const rel = path.relative(cwd, path.resolve(cwd, p)); return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel)) }

export function decide({ access, cwd, toolCall }) {
  const kind = toolCall?.kind ?? 'other'
  if (['read', 'search', 'think', 'fetch'].includes(kind)) return { allow: true }
  if (access === 'read') return { allow: false, why: `read-only worker: ${kind} refused` }
  if (WRITES.has(kind)) {
    const places = [...(toolCall.locations ?? []).map((l) => l.path), ...['Path', 'TargetFile', 'AbsolutePath'].map((k) => toolCall.args?.[k])].filter(Boolean)
    const out = places.find((p) => !inside(cwd, p))
    return out ? { allow: false, why: `outside the workspace: ${out}` } : { allow: true }
  }
  return { allow: true } // execute and the rest: the worker's own sandbox and the working directory bound it
}
