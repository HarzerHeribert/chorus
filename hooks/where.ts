// Pure: a run's name and the folder its worker works in.

/** A run's name in the registry, from its tool call: what steer and TaskStop take, and its log's file name. */
export const runIdOf = (toolUseId: string): string => toolUseId.replace(/[^A-Za-z0-9]/g, '').slice(-8).toLowerCase()

/** The folder a worker works in: the session's, or the cwd it was given, absolute or relative to the session's. */
export function folderOf(base: string, want: unknown): string {
  const w = typeof want === 'string' ? want.trim() : ''
  if (!w) return base
  if (w.startsWith('/')) return w.replace(/(.)\/+$/, '$1')
  return `${base.replace(/\/+$/, '')}/${w.replace(/^(\.\/)+/, '').replace(/\/+$/, '')}`
}
