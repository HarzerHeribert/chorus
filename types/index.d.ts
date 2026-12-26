/** One thing a worker said or did, as the card lists it. */
export type Ev = {
  kind: string
  text: string
  at: number
  /** A command or edit that has finished. */
  done?: boolean
  exit?: number | null
  /** The tail of a command's output. */
  output?: string
  items?: { status: 'done' | 'doing' | 'todo'; step: string }[]
  /** A "progress: NN%" the worker wrote. */
  pct?: number
}

/** One ask_codex / ask_gemini call as its card draws: live while the worker runs, then its outcome. */
export type Run = {
  toolUseId: string
  worker: 'codex' | 'gemini'
  /** "gpt-6.2-astra xhigh", known once the bridge has picked. */
  label: string
  score: number | null
  /** stopped: its process is gone and no last message came. */
  state: 'running' | 'done' | 'failed' | 'stopped'
  startedAt: number
  endedAt?: number
  events: Ev[]
  answer: string
  tokens: number | null
  session: string | null
  readOnly: boolean
  /** A few words naming the task, for the band, the pane and the status line. */
  title?: string
  /** The highest progress the worker's plan or its own note has shown, held at 95 until it finishes. */
  pct?: number
  pctFrom?: 'plan' | 'note'
  /** How long a run like this is expected to take: Claude's expected_minutes, else the median of past runs on the model. */
  expectedMs?: number
  /** Commits it made, known when it finishes. */
  commits?: number
  background?: boolean
}

declare module 'claude-code' {
  interface PluginState {
    chorus: {
      /** This session's worker calls, oldest first. */
      runs: Run[]
      /** The calls whose conversation is unfolded, by tool_use_id. */
      open: string[]
    }
  }
  interface PluginComponents {
    chorus: {
      /** The cards of chorus workers among Agent calls made together, which the engine draws as one group with no row per call. */
      cards: { text: string; data?: { ids?: string[] } }
    }
  }
}
