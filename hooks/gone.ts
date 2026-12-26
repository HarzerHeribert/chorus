// Pure: whether a running worker's process still exists, read from its file in the run registry and one ps for all of them.

/** What the bridge noted about itself when the run began. */
export type Proc = { pid: number; started: number }

export const CHECK_MS = 4_000
/** A run this young may have no file yet. */
export const GRACE_MS = 15_000
/** How far two readings of the time may lie apart: ps counts whole seconds, and a laptop that wakes sets its clock. */
const SLACK_MS = 60_000

/** The process in a run's file. None when the file is missing, half written, or left by an earlier run of the same name. */
export function procOf(file: string | undefined, startedAt: number): Proc | undefined {
  try {
    const { pid, started } = JSON.parse(file ?? '') as Proc
    return Number.isInteger(pid) && pid > 1 && started >= startedAt - SLACK_MS ? { pid, started } : undefined
  } catch { return undefined }
}

/** Asks about every pid at once, and only looks. Process 1 always exists: an answer without it says nothing about the others. */
export const psOf = (pids: number[]): string[] => ['ps', '-ww', '-o', 'pid=,etime=,args=', '-p', [1, ...pids].join(',')]

/** ps's elapsed time, [[dd-]hh:]mm:ss; NaN when it is written another way. */
function elapsedMs(t: string): number {
  const m = /^(?:(?:(\d+)-)?(\d+):)?(\d+):(\d+)$/.exec(t)
  return m ? (((Number(m[1] ?? 0) * 24 + Number(m[2] ?? 0)) * 60 + Number(m[3])) * 60 + Number(m[4])) * 1000 : NaN
}

/** Is the worker gone? The system may have given its pid to another program, so the command and the start time must fit too. */
export function isGone(ps: string, p: Proc, now: number): boolean {
  const rows = ps.split('\n').flatMap(l => { const m = /^\s*(\d+)\s+(\S+)\s+(.*)$/.exec(l); return m ? [{ pid: Number(m[1]), since: now - elapsedMs(m[2] ?? ''), args: m[3] ?? '' }] : [] })
  if (!rows.some(r => r.pid === 1)) return false
  const at = rows.find(r => r.pid === p.pid)
  return at === undefined || !/cli\.mjs\s.*--worker/.test(at.args) || at.since > p.started + SLACK_MS
}
