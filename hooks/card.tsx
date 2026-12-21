// How a worker's call draws under its tool row: one quiet line while it works and when it is done; unfolded, its conversation.
import type { BoxProps, ButtonProps, ElementConstructor, InputProps, RenderElement, TextProps } from 'claude-code'
import type { Ev, Run } from '../types'
import { editsOf } from './live'
import { bar, progressText, shown } from './progress'

export type Elements = { Box: ElementConstructor<BoxProps>; Text: ElementConstructor<TextProps>; Button: ElementConstructor<ButtonProps>; Input?: ElementConstructor<InputProps> }

export const FRAME_MS = 400
const TURN = ['◐', '◓', '◑', '◒'] as const
const TONE: Record<Run['worker'], string> = { codex: '#3cc9a5', gemini: '#9a90ff' }
export const NAME: Record<Run['worker'], string> = { codex: 'Codex', gemini: 'Gemini' }
const SHOWN_ROWS = 28

export const clock = (ms: number) => { const s = Math.max(0, Math.round(ms / 1000)); return s < 60 ? `${s}s` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` }
export const fit = (t: string, room: number) => { const f = t.replace(/\s+/g, ' ').trim(); return f.length > room ? `${f.slice(0, Math.max(1, room - 1))}…` : f }
const kTok = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : String(n))

/** The line that stands for the run while it is folded. */
export function summary(r: Run, now: number, room: number): string {
  if (r.state === 'running') {
    const last = [...r.events].reverse().find(e => e.kind === 'command' || e.kind === 'edit' || e.kind === 'say')
    return last ? fit(`${last.kind === 'say' ? '·' : last.kind === 'edit' ? '✎' : '▸'} ${last.text}`, room) : 'starting'
  }
  const edits = editsOf(r)
  return [r.state === 'done' ? 'done' : 'failed', r.commits ? `${r.commits} commit${r.commits === 1 ? '' : 's'}` : '', edits ? `${edits} edit${edits === 1 ? '' : 's'}` : '', r.tokens ? `${kTok(r.tokens)} tok` : '', r.readOnly ? 'read-only' : ''].filter(Boolean).join(' · ')
}

/** The step in hand: the plan's current step, else the last thing it ran. */
const doing = (r: Run): string => {
  const plan = [...r.events].reverse().find(e => e.kind === 'plan')
  const items = plan?.items ?? []
  const i = items.findIndex(x => x.status === 'doing')
  if (i >= 0) return `step ${i + 1}/${items.length} ${items[i]?.step ?? ''}`
  return summary(r, 0, 200)
}

/** The bar and its numbers, or nothing while nothing is known. */
function meterOf(el: Elements, r: Run, now: number, tone: string): RenderElement | null {
  const s = shown(r, now)
  if (r.state !== 'running' || s === null) return null
  const { Box, Text } = el
  return <Box flexDirection="row" gap={1}><Text color={tone}>{bar(s.pct)}</Text><Text color="subtle">{progressText(s)}</Text></Box>
}

function rows(el: Elements, r: Run, now: number, inner: number): RenderElement[] {
  const { Box, Text } = el
  const frame = Math.floor(now / FRAME_MS)
  const shown = r.events.slice(-SHOWN_ROWS)
  const hidden = r.events.length - shown.length
  const out: RenderElement[] = []
  if (hidden > 0) out.push(<Text key="more" color="inactive">{`… ${hidden} earlier`}</Text>)
  shown.forEach((e: Ev, i) => {
    const key = `e${hidden + i}`
    if (e.kind === 'say') {
      const lines = e.text.split('\n').filter(l => l.trim() !== '' && !l.trim().startsWith('```'))
      const text = lines.slice(0, 5).join('\n') + (lines.length > 5 ? ' …' : '')
      out.push(<Box key={key} paddingLeft={2}><Text wrap="wrap">{text.length > 420 ? `${text.slice(0, 419)}…` : text}</Text></Box>)
    }
    else if (e.kind === 'command' || e.kind === 'edit') {
      const mark = !e.done ? (r.state === 'running' ? TURN[frame % TURN.length] : '·') : e.exit && e.exit !== 0 ? '✕' : '✓'
      const tone = !e.done ? 'claude' : e.exit && e.exit !== 0 ? 'error' : 'success'
      out.push(
        <Box key={key} flexDirection="column">
          <Box flexDirection="row" gap={1}><Text color={tone}>{mark}</Text><Text color="subtle">{e.kind === 'edit' ? 'edit' : 'run '}</Text><Text wrap="truncate-end">{fit(e.text, inner - 10)}</Text></Box>
          {e.output ? <Box paddingLeft={4}><Text color="inactive" wrap="truncate-end">{fit(e.output.split('\n').slice(-3).join(' ⏎ '), inner - 8)}</Text></Box> : null}
        </Box>,
      )
    } else if (e.kind === 'plan') {
      out.push(
        <Box key={key} flexDirection="column" paddingLeft={2}>
          {(e.items ?? []).map((it, j) => <Text key={`${key}-${j}`} color={it.status === 'done' ? 'success' : it.status === 'doing' ? 'claude' : 'inactive'}>{`${it.status === 'done' ? '✓' : it.status === 'doing' ? '▸' : '·'} ${fit(it.step, inner - 8)}`}</Text>)}
        </Box>,
      )
    } else if (e.kind === 'steer') out.push(<Text key={key} color="warning">{`↪ ${fit(e.text, inner - 4)}`}</Text>)
    else if (e.kind === 'review') out.push(<Text key={key} color="subtle">{`⇡ ${fit(e.text, inner - 4)}`}</Text>)
    else if (e.kind === 'denied') out.push(<Text key={key} color="error">{`✗ ${fit(e.text, inner - 4)}`}</Text>)
  })
  return out
}

export function card(el: Elements, r: Run, now: number, width: number, isOpen: boolean, toggle: () => void, asCard = false): RenderElement {
  const { Box, Text, Button } = el
  const tone = TONE[r.worker]
  const inner = Math.max(30, width - 6)
  const running = r.state === 'running'
  const mark = running ? TURN[Math.floor(now / FRAME_MS) % TURN.length] : r.state === 'done' ? '✓' : '✕'
  const markTone = running ? 'claude' : r.state === 'done' ? 'success' : 'error'
  const title = `${NAME[r.worker]}${r.label ? ` · ${r.label}` : ''}${r.score !== null ? ` · AA ${r.score}` : ''}`
  const head = (
    <Box flexDirection="row" justifyContent="space-between">
      <Box flexDirection="row" gap={1} flexShrink={1}>
        <Text color={tone}>◆</Text>
        <Text bold color={tone}>{title}</Text>
        <Text color={markTone}>{mark}</Text>
        <Text color="subtle">{clock((r.endedAt ?? now) - r.startedAt)}</Text>
        {meterOf(el, r, now, tone)}
        {isOpen ? null : <Text color="subtle" wrap="truncate-end">{`· ${summary(r, now, Math.max(10, inner - title.length - 40))}`}</Text>}
      </Box>
      <Button key={`fold-${r.toolUseId}`} plain dimColor label={isOpen ? 'fold ▴' : 'show ▾'} onPress={toggle} />
    </Box>
  )
  // A phone draws a bordered Box under the row as a card the person sees without a tap.
  if (!isOpen) return asCard ? <Box borderStyle="round" borderColor={running ? tone : 'subtle'} paddingX={1}>{head}</Box> : head
  return (
    <Box flexDirection="column" borderStyle="round" borderColor={running ? tone : 'subtle'} paddingX={1}>
      {head}
      <Box flexDirection="column" marginTop={1}>{rows(el, r, now, inner)}</Box>
      {r.state === 'running' || !r.answer ? null : (
        <Box flexDirection="column" marginTop={1}>
          <Text color="subtle">{'─'.repeat(Math.min(inner, 60))}</Text>
          <Text wrap="wrap">{r.answer.length > 1400 ? `${r.answer.slice(0, 1399)}…` : r.answer}</Text>
          <Text color="inactive">{summary(r, now, inner)}{r.session ? ` · session ${r.session.slice(0, 8)}` : ''}</Text>
        </Box>
      )}
    </Box>
  )
}

export type Actions = { open: () => void; stop: (r: Run) => void; steer: (r: Run, text: string) => void }

/** What names a run to the person: the title Claude gave, else the model. */
export const nameOf = (r: Run): string => r.title || r.label || NAME[r.worker]

/** The workers running now, one line each, for the band above the prompt; the ones just done stay a short while, marked. */
export function band(el: Elements, runs: Run[], now: number, width: number, act?: Actions): RenderElement | undefined {
  const { Box, Text, Button } = el
  const live = runs.filter(r => r.state === 'running' || (r.endedAt !== undefined && now - r.endedAt < RECENT_MS && r.background))
  if (live.length === 0) return undefined
  const rowsShown = live.slice(0, 4)
  return (
    <Box flexDirection="column">
      {rowsShown.map(r => {
        const running = r.state === 'running'
        const name = fit(nameOf(r), 28)
        const s = shown(r, now)
        const mark = running ? TURN[Math.floor(now / FRAME_MS) % TURN.length] : r.state === 'done' ? '✓' : '✕'
        // One line each, whatever the width: everything but the step keeps its size, and the step is cut to what is left.
        const head = 9 + name.length + 3 + 6 + (running && s ? 7 : 0) + (act && running ? 12 : 0)
        const room = Math.max(8, width - head - 4)
        return (
          <Box key={r.toolUseId} flexDirection="row" justifyContent="space-between">
            <Box flexDirection="row" gap={1} flexShrink={1}>
              <Text color={TONE[r.worker]} wrap="truncate-end">◆ {NAME[r.worker].toLowerCase()}</Text>
              <Text bold wrap="truncate-end">{name}</Text>
              <Text color={running ? 'claude' : r.state === 'done' ? 'success' : 'error'}>{mark}</Text>
              <Text color="subtle" wrap="truncate-end">{clock((r.endedAt ?? now) - r.startedAt)}</Text>
              {running && s ? <Text color={TONE[r.worker]} wrap="truncate-end">{bar(s.pct, 6)}</Text> : null}
              <Text color="subtle" wrap="truncate-end">{fit(running ? [progressText(s), doing(r)].filter(Boolean).join(' · ') : summary(r, now, room), room)}</Text>
            </Box>
            {act && running ? <Box flexDirection="row" gap={1}><Button key={`pane-${r.toolUseId}`} plain dimColor label="pane" onPress={act.open} /><Button key={`stop-${r.toolUseId}`} plain dimColor label="stop" onPress={() => act.stop(r)} /></Box> : null}
          </Box>
        )
      })}
      {live.length > rowsShown.length ? <Text color="subtle">{`+ ${live.length - rowsShown.length} more · /chorus workers`}</Text> : null}
    </Box>
  )
}

const RECENT_MS = 30_000

/** The cell beside the prompt: how many workers run and how far they are together. */
export function meterText(runs: Run[], now: number): string {
  const live = runs.filter(r => r.state === 'running')
  if (live.length === 0) return ''
  const ps = live.map(r => shown(r, now)?.pct).filter((p): p is number => p !== undefined)
  const avg = ps.length ? Math.round(ps.reduce((a, b) => a + b, 0) / ps.length) : null
  return `◆${live.length}${avg !== null ? ` ${bar(avg, 5)} ~${avg}%` : ''}`
}

/** One status-line part: each running worker's name and guess. */
export function statusText(runs: Run[], now: number): string {
  const live = runs.filter(r => r.state === 'running')
  if (live.length === 0) return ''
  return `chorus ${live.slice(0, 3).map(r => { const s = shown(r, now); return `${NAME[r.worker].toLowerCase()} ${fit(nameOf(r), 18)}${s ? ` ~${s.pct}%` : ''}` }).join(' · ')}${live.length > 3 ? ` · +${live.length - 3}` : ''}`
}

/** The Workers pane: every run of this session, running first; a running one shows its plan, its last steps, a box to steer it and a stop. */
export function pane(el: Elements, runs: Run[], now: number, width: number, rowsRoom: number, act: Actions): RenderElement {
  const { Box, Text, Button, Input } = el
  const order = [...runs.filter(r => r.state === 'running'), ...runs.filter(r => r.state !== 'running').reverse().slice(0, 4)]
  if (order.length === 0) return <Text color="subtle">No chorus workers in this session yet.</Text>
  const inner = Math.max(30, width - 4)
  return (
    <Box flexDirection="column" gap={1}>
      {order.map(r => {
        const running = r.state === 'running'
        const plan = [...r.events].reverse().find(e => e.kind === 'plan')?.items ?? []
        const steps = r.events.filter(e => e.kind === 'command' || e.kind === 'edit' || e.kind === 'review' || e.kind === 'denied' || e.kind === 'steer').slice(running ? -3 : -1)
        const s = shown(r, now)
        return (
          <Box key={r.toolUseId} flexDirection="column">
            <Box flexDirection="row" justifyContent="space-between">
              <Box flexDirection="row" gap={1} flexShrink={1}>
                <Text color={TONE[r.worker]} wrap="truncate-end">◆ {NAME[r.worker].toLowerCase()}</Text>
                <Text bold wrap="truncate-end">{fit(nameOf(r), 40)}</Text>
                <Text color="subtle" wrap="truncate-end">{r.label}</Text>
                <Text color={running ? 'claude' : r.state === 'done' ? 'success' : 'error'}>{running ? TURN[Math.floor(now / FRAME_MS) % TURN.length] : r.state === 'done' ? '✓' : '✕'}</Text>
                <Text color="subtle">{clock((r.endedAt ?? now) - r.startedAt)}</Text>
                {running && s ? <Text color={TONE[r.worker]}>{bar(s.pct)}</Text> : null}
                <Text color="subtle" wrap="truncate-end">{running ? progressText(s) : summary(r, now, 60)}</Text>
              </Box>
              {running ? <Button key={`pstop-${r.toolUseId}`} plain dimColor label="stop" onPress={() => act.stop(r)} /> : null}
            </Box>
            {running && plan.length ? <Box paddingLeft={2}><Text wrap="wrap">{plan.map(p => `${p.status === 'done' ? '✓' : p.status === 'doing' ? '▸' : '·'} ${fit(p.step, 28)}`).join('   ')}</Text></Box> : null}
            {steps.map((e, i) => <Box key={`${r.toolUseId}-s${i}`} paddingLeft={2}><Text color={e.kind === 'denied' ? 'error' : e.kind === 'steer' ? 'warning' : 'subtle'} wrap="truncate-end">{`${e.kind === 'review' ? '⇡' : e.kind === 'denied' ? '✗' : e.kind === 'steer' ? '↪' : e.kind === 'edit' ? '✎' : '▸'} ${fit(e.text, inner - 6)}`}</Text></Box>)}
            {running && Input ? <Box paddingLeft={2}><Input key={`steer-${r.toolUseId}`} label="steer" placeholder="a note for this worker; enter sends" submitLabel="send" onSubmit={v => { if (v.trim()) act.steer(r, v.trim()) }} /></Box> : null}
          </Box>
        )
      }).slice(0, Math.max(1, Math.floor(rowsRoom / 4)))}
    </Box>
  )
}
