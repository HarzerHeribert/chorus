import test from 'node:test'
import assert from 'node:assert/strict'
import { commandText, progressOf, report, usageLine } from '../bridge/report.mjs'
import { decide } from '../bridge/policy.mjs'

test('a step line names the real command, not the env setup before it', () => {
  const cases = {
    "/bin/zsh -lc 'unset ALIGN52_DATA ALIGN52_TOKEN; export CARGO_TARGET_DIR=\"$PWD/.target\" NODE_PATH=/x; cargo test -p core'": 'cargo test -p core',
    "/bin/zsh -lc \"cd /repo && FOO=1 BAR='a b' pnpm test -- --run\"": 'pnpm test -- --run',
    'git status --short': 'git status --short',
    'export A=1': 'export A=1',
    "/bin/zsh -lc 'set -e; source .env; make build && make test || echo \"failed; see log\"'": 'make build && make test || echo "failed; see log"',
  }
  for (const [raw, want] of Object.entries(cases)) assert.equal(commandText(raw), want, raw)
})

test('Codex mixed quoting and timeout wrappers come off down to the real command', () => {
  // exactly as codex app-server 0.179 reported it on 2026-12-21: single quotes, then the rest in double quotes
  const app = "/bin/zsh -lc 'unset FOO BAR; export A=$PWD/x B=/tmp; /usr/bin/perl -e '\"'alarm shift; exec @ARGV' 20 /bin/zsh -f -c 'echo \\\"it'\\\"'\\\"'s ok\\\" | wc -c'\""
  assert.equal(commandText(app), `echo "it'"'"'s ok" | wc -c`.replace(`'"'"'`, "'"))
  assert.equal(commandText("/bin/zsh -lc 'cd /r && timeout 600 env CI=1 cargo test -p core'"), 'cargo test -p core')
  assert.equal(commandText("/bin/zsh -lc 'node <<JS\nconsole.log(1)\nJS'"), 'node <<JS …')
  assert.equal(commandText("/bin/zsh -lc 'git commit -m \"add notes\"'"), 'git commit -m "add notes"')
})

test('the usage line is the account level with this run apart, so it is never read as the run cost', () => {
  const at = (p) => ({ primary: { usedPercent: p, windowDurationMins: 10080, resetsAt: 1798336422 } })
  assert.match(usageLine('Codex', at(6), at(7)), /^Codex weekly limit: 7% used, resets .+ · this run ≈ 1%$/)
  assert.match(usageLine('Codex', at(7), at(7)), /this run < 1%$/)
  assert.doesNotMatch(usageLine('Codex', null, at(7)), /this run/)
  const reset = { primary: { ...at(2).primary, resetsAt: 1 } }
  assert.doesNotMatch(usageLine('Codex', at(90), { ...at(2), primary: { ...reset.primary } }), /this run/)
  assert.match(usageLine('Codex', null, { primary: { usedPercent: 40, windowDurationMins: 300, resetsAt: 9 } }), /^Codex 5-hour limit: 40% used/)
})

test('a worker note "progress: NN%" is read, and kept out of the report', () => {
  assert.equal(progressOf('Committed the model.\n\nprogress: 33%'), 33)
  assert.equal(progressOf('**Progress: 80%** page checks left'), 80)
  assert.equal(progressOf('a 30% speedup'), null)
  const r = report({ worker: 'gemini', variant: { model: 'gemini-4-neon' }, result: { text: 'Step 1 done.\n\nprogress: 33%\n\nAll done.' }, ms: 5000 })
  assert.ok(!/progress/i.test(r), r)
})

// Up to 0.7.1 this took seconds for 26 letters and years for a path, so the bridge hung: no report, no steering, one core busy.
test('a long value before an open quote is read at once', () => {
  const t = performance.now()
  commandText('OUT=' + 'a'.repeat(27) + ' "')
  commandText('OUT=/Users/someone/' + 'folder/'.repeat(performance.now() - t < 1000 ? 4000 : 0) + 'file.log "')
  assert.ok(performance.now() - t < 1000, 'took ' + Math.round(performance.now() - t) + ' ms')
  assert.equal(commandText('OUT=/tmp/a.log npm test'), 'npm test')
})

test('an edit worker may edit in its folder, its git folder and temp, nowhere else', () => {
  const cwd = '/work/wt', roots = ['/work/main/.git', '/tmp']
  const edit = (p) => decide({ access: 'edit', cwd, roots, toolCall: { kind: 'edit', locations: [{ path: p }] } }).allow
  assert.ok(edit('src/a.ts'))
  assert.ok(edit('/work/main/.git/worktrees/wt/index'))
  assert.ok(edit('/tmp/x'))
  assert.ok(!edit('/work/main/src/a.ts'))
  assert.ok(!edit('../main/src/a.ts'))
})
