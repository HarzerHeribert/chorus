/**
 * A foreground worker call that a message from the person ends early: the call answers at once,
 * so the engine can hand the message to the model, and the worker runs on, detached.
 * (Bash does the same for its own commands.)
 */
export type Held<T> = T | 'detached'

export class Holds {
  private steps = new Map<string, () => void>()

  /** Resolves with what `run` resolves to, or 'detached' if `release` comes first. */
  wait<T>(id: string, run: Promise<T>, failed: (err: unknown) => T): Promise<Held<T>> {
    return new Promise<Held<T>>(resolve => {
      this.steps.set(id, () => resolve('detached'))
      run.then(resolve, err => resolve(failed(err)))
    }).finally(() => this.steps.delete(id))
  }

  /** Ends every wait in progress; how many there were. */
  release(): number {
    const all = [...this.steps.values()]
    this.steps.clear()
    for (const step of all) step()
    return all.length
  }

  get size(): number { return this.steps.size }
}

type Submitted = { turnId?: string; wait: boolean; isMeta?: true; command?: unknown; origin?: { kind: string } }

/** A prompt the person sent into a running turn to be read now: typed or from their phone, not set to wait its turn (ctrl+x enter), no command, not a plugin's. */
export function sentMidTurn(e: Submitted): boolean {
  return e.turnId !== undefined && !e.wait && e.isMeta !== true && e.command === undefined && (e.origin?.kind === 'composer' || e.origin?.kind === 'bridge')
}
