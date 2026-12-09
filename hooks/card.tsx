// How a worker's call draws under its tool row: one quiet line while it works and when it is done; unfolded, its conversation.
import type { BoxProps, ButtonProps, ElementConstructor, RenderElement, TextProps } from 'claude-code'
import type { Ev, Run } from '../types'
import { editsOf } from './live'

export type Elements = { Box: ElementConstructor<BoxProps>; Text: ElementConstructor<TextProps>; Button: ElementConstructor<ButtonProps> }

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
  return [r.state === 'done' ? 'done' : 'failed', r.tokens ? `${kTok(r.tokens)} tok` : '', edits ? `${edits} edit${edits === 1 ? '' : 's'}` : '', r.readOnly ? 'read-only' : ''].filter(Boolean).join(' · ')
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
    else if (e.kind === 'denied') out.push(<Text key={key} color="error">{`✗ ${fit(e.text, inner - 4)}`}</Text>)
  })
  return out
}

export function card(el: Elements, r: Run, now: number, width: number, isOpen: boolean, toggle: () => void): RenderElement {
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
        {isOpen ? null : <Text color="subtle" wrap="truncate-end">{`· ${summary(r, now, Math.max(10, inner - title.length - 22))}`}</Text>}
      </Box>
      <Button key={`fold-${r.toolUseId}`} plain dimColor label={isOpen ? 'fold ▴' : 'show ▾'} onPress={toggle} />
    </Box>
  )
  if (!isOpen) return head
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

/** The workers running now, one line each, for the band above the prompt: still in sight when their cards have scrolled away. */
export function band(el: Elements, runs: Run[], now: number, width: number): RenderElement | undefined {
  const { Box, Text } = el
  const live = runs.filter(r => r.state === 'running')
  if (live.length === 0) return undefined
  const shown = live.slice(0, 4)
  return (
    <Box flexDirection="column">
      {shown.map(r => {
        const title = `${NAME[r.worker]}${r.label ? ` · ${r.label}` : ''}`
        return (
          <Box key={r.toolUseId} flexDirection="row" gap={1}>
            <Text color={TONE[r.worker]}>◆</Text>
            <Text bold color={TONE[r.worker]}>{title}</Text>
            <Text color="claude">{TURN[Math.floor(now / FRAME_MS) % TURN.length]}</Text>
            <Text color="subtle">{clock(now - r.startedAt)}</Text>
            <Text color="subtle" wrap="truncate-end">{`· ${summary(r, now, Math.max(10, width - title.length - 16))}`}</Text>
          </Box>
        )
      })}
      {live.length > shown.length ? <Text color="subtle">{`+ ${live.length - shown.length} more running`}</Text> : null}
    </Box>
  )
}
