// Pure: whether a worker's permission ask is granted. Edit workers may change files under their directory;
// read workers may only look. An edit outside them is refused; the extra roots (its git folder, temp folders) count as inside.
import path from 'node:path'

const WRITES = new Set(['edit', 'delete', 'move'])
const inside = (cwd, p) => { const rel = path.relative(cwd, path.resolve(cwd, p)); return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel)) }

// A read-only worker may look at things the way a reviewer does: git history and diffs, listings, searches. Nothing that writes.
const SAFE_PROGRAMS = new Set(['ls', 'cat', 'head', 'tail', 'wc', 'grep', 'rg', 'pwd', 'echo', 'sort', 'uniq', 'stat', 'file', 'tree', 'diff', 'cut', 'nl', 'date', 'which', 'basename', 'dirname', 'realpath', 'readlink', 'du', 'find', 'git'])
const SAFE_GIT = new Set(['log', 'diff', 'show', 'status', 'blame', 'ls-files', 'ls-tree', 'rev-parse', 'rev-list', 'cat-file', 'grep', 'shortlog', 'describe', 'merge-base', 'name-rev', 'branch', 'tag', 'remote', 'diff-tree', 'show-ref', 'for-each-ref', 'count-objects', 'whatchanged'])
const FIND_WRITES = /(^|\s)-(exec|execdir|ok|okdir|delete|fprint|fprint0|fprintf|fls)\b/
const GIT_WRITES = /(^|\s)(--output(=|\s)|-o\s|--ext-diff|--textconv|-c\s|--exec-path|--git-dir|--work-tree|-C\s)/

/** Is this one shell command made only of read-only programs? Quoting tricks, redirects and substitutions all say no. */
export function readOnlyCommand(command) {
  if (typeof command !== 'string' || !command.trim()) return false
  const text = command.replace(/2>\s*\/dev\/null|2>&1/g, '')
  if (/[`<>\n\r]|\$\(|\$\{|\\|(^|[^&])&([^&]|$)/.test(text)) return false
  return text.split(/&&|\|\||;|\|/).every((part) => {
    const words = part.trim().split(/\s+/)
    const program = words[0]
    if (!program || !SAFE_PROGRAMS.has(program)) return false
    if (program === 'find') return !FIND_WRITES.test(part)
    if (program === 'git') {
      const sub = words.slice(1).find((w) => !w.startsWith('-'))
      return SAFE_GIT.has(sub) && !GIT_WRITES.test(part) && !(sub === 'branch' && /\s-[dDmMcC]\b|--delete|--move|--copy/.test(part)) && !(sub === 'tag' && /\s-[dfa]\b|--delete/.test(part)) && !(sub === 'remote' && /\s(add|remove|rm|rename|set-url|prune)\b/.test(part))
    }
    return true
  })
}

const commandOf = (t) => t?.args?.CommandLine ?? t?.args?.command ?? t?.rawInput?.CommandLine ?? t?.rawInput?.command ?? t?.command

export function decide({ access, cwd, roots = [], toolCall }) {
  const kind = toolCall?.kind ?? 'other'
  if (['read', 'search', 'think', 'fetch'].includes(kind)) return { allow: true }
  if (access === 'read') return kind === 'execute' && readOnlyCommand(commandOf(toolCall)) ? { allow: true } : { allow: false, why: `read-only worker: ${kind} refused${kind === 'execute' ? ' (only reading commands such as git diff, ls, grep run)' : ''}` }
  if (WRITES.has(kind)) {
    const places = [...(toolCall.locations ?? []).map((l) => l.path), ...['Path', 'TargetFile', 'AbsolutePath'].map((k) => toolCall.args?.[k])].filter(Boolean)
    const out = places.find((p) => ![cwd, ...roots].some((root) => inside(root, path.resolve(cwd, p))))
    return out ? { allow: false, why: `outside the workspace: ${out}` } : { allow: true }
  }
  return { allow: true } // execute and the rest: the worker's own sandbox and the working directory bound it
}
