# chorus

Put Codex and Gemini to work inside Claude Code. Chorus hands a task to a full agent on your own ChatGPT or Google account: it reads, edits files and runs commands in your project, and you watch it work under the prompt, folded to one line until you open it.

![One prompt, a Codex worker and a Gemini worker side by side](docs/assets/cards.png)

## Install

In Claude Code:

```
/plugin install chorus --marketplace HarzerHeribert/chorus
```

Answer `y` to add the marketplace, then pick a scope. From a shell: `claude plugin install chorus --marketplace HarzerHeribert/chorus`.

You need the CLIs of the accounts you want to use, installed and signed in:

- **Codex**: `codex` (checked with `codex login status`)
- **Gemini**: Antigravity's `agy`

Chorus checks at session start which of them it can use. A CLI that is missing or signed out is never offered to Claude and never routed to; you get one line saying so, and `/chorus` shows each CLI's state. With neither installed, chorus does nothing.

Nothing is asked when you install it. It works as soon as the CLIs do.

A snapshot of the [Artificial Analysis](https://artificialanalysis.ai/) scores ships with the mod, so models are ranked from the first run. The snapshot only knows models AA had scored when it was taken. A model released later shows up in the CLI at once, but stays unscored (and is never picked automatically) until it is scored. A free AA key keeps the scores current, so a new model is ranked within a day without a mod update:

```
/chorus key <your key>
```

Scores: [artificialanalysis.ai](https://artificialanalysis.ai/).

## What it does

**Models come from the CLIs, never from a config.** At session start chorus reads each CLI's live model list (`codex debug models`, `agy models`), matches the names against the Artificial Analysis Intelligence Index, and the highest score wins. Claude can name a model and effort per call; one that is not in the catalog yet passes straight through.

**Claude does not have to be told to use it.** With `routing: auto` (the default) a hook on subagent spawns hands self-contained `general-purpose` work to a worker itself. Short tasks, lookups, forks and teammates, and anything leaning on "as we discussed" stay on Claude, as do `Explore` and `Plan`. The worker is the one with room: Codex's weekly window is read over RPC, and Gemini goes on a cooldown after it refuses for quota. If both have room, the higher score wins and a tie alternates.

**A model Claude names wins.** An `Agent` call that names a model (`opus`, `sonnet`, `haiku`) runs on that Claude model; chorus routes only the calls that name none, to the best worker model. For lighter work Claude picks a worker model itself: each `ask_*` tool lists its models with score and price, and says which fits which weight of task. A rung is the cheapest model within 90% (routine) or 75% (light) of the worker's best score, so the ladder moves with the catalog.

**Max effort is left out on purpose.** `max` (and `ultra`) use up usage limits far faster than the points they add. Automatic picks stop at the best effort below them, and the lists Claude sees leave them out. A call that names `max` still gets it, and `/chorus set allowMax on` turns it back on.

**Switch off what you don't like.** Everything is on by default.

```
/chorus models            every live model: number, score, price, on or off
/chorus off 5             by number, by model, or by pattern: *-luna, gemini-4-hydrogen:low, codex
/chorus on all
```

A switched-off model is not listed to Claude, not routed to, and refused if named.

**Steer a running worker.** The `steer` tool sends a note to the newest running worker. Codex takes it mid-turn. Gemini has no mid-turn steer in ACP, so chorus cancels its turn and prompts again in the same session; the command it was in the middle of runs again. Every result carries a session id that resumes the worker with its context.

## Background workers

A worker called in the foreground belongs to the turn that started it: if you interrupt the turn, it is stopped. If you send a message while it works, it is not: chorus moves it to the background so your message reaches Claude at once, and its report arrives as a message when it is done (ctrl+x enter, which asks your message to wait for the turn, leaves it in the foreground). For longer tasks Claude can start it with `background`, which detaches it. The call returns at once, you keep talking to Claude, and the worker's report arrives as a message when it is done.

`Agent` calls made together are drawn by Claude Code as one "agents finished" group with no row per call. When chorus ran any of them, a row under the group holds their cards, live while they run.

**Watching, steering, stopping, and where a worker works.** Every worker writes a live log, one line per step and its report at the end, to `~/.cache/chorus/logs/<run>.log` (kept a week). A background call's result names the run and its log; for a routed background `Agent` call the log is the output file Claude reads anyway. `steer` redirects a running worker, and `TaskStop` with its run id ends it, as it ends any subagent: the worker winds down and its report so far arrives as usual. `ask_*` takes `cwd`, the folder to work in (a worktree, say), which must exist. An `Agent` call that asks for `isolation: "worktree"` stays on Claude, so it gets the worktree Claude Code makes.

**Seeing them.** A running worker shows where you look, not only at the call that started it:

- its card under the call: model, time, a progress bar with a guessed share done and time left, and what it runs now (`cargo test -p core`, not the env setup before it); unfolded, its plan, steps, and each command Codex's reviewer let out of the sandbox
- a row above the prompt per worker: task name, bar, the plan step in hand, and `pane` / `stop` buttons (ctrl+x tab gives them the keys)
- the status line: each worker's name and guess; it stays when a survey takes the row above the prompt
- a meter beside the prompt (`◆2 ▰▰▱▱▱ ~39%`), a hint under it, and a suffix on Claude's own spinner while its turn runs
- `/chorus workers`, a pane of every worker of the session: plan, last steps, a box to steer each running one, and stop
- when a background worker finishes after a minute or more: a toast and a notification; if Claude's turn is still running, a row in the transcript says it is done before its report arrives
- on a phone, the card as a card under the call
- a worker whose process is gone without a last word (killed, or lost when the mod reloads) ends as `stopped` within seconds, its steps kept

**The progress guess.** Each worker is asked, outside its task, to keep its plan current and to write `progress: NN%` at milestones. The bar takes the plan's share done (half a step for the one in hand) or the worker's own number, whichever is higher; before either, the time it has had against `expected_minutes` (Claude's guess) or the median of past runs on that model, at most 60%. It never goes back, and waits at 95% until the worker is done. The time left comes from its rate.

## Commands

| Command | |
|---|---|
| `/chorus` | routing, account headroom, each CLI's state, the ranked models |
| `/chorus models`, `on`, `off` | list and switch models |
| `/chorus settings`, `set` | the few options, in plain words; change one with `/chorus set <name> <value>` |
| `/chorus key <key>` | save your Artificial Analysis key (`clear` removes it) |
| `/chorus open`, `fold` | unfold or fold every worker card |
| `/chorus refresh` | read the catalogs and scores again |

## Settings

Every one is optional, and `/chorus settings` shows them with what they do. The defaults are the ones to keep.

| Setting | Default | |
|---|---|---|
| `routing` | `auto` | `auto`, `nudge` (one reminder line per prompt, Claude decides) or `off` |
| `allowMax` | off | let automatic picks run at max effort |
| `effortPolicy` | `top` | `top`, or `balanced`: the lowest effort within 5 points of the best |
| `codexCutoff` | `100` | stop routing to Codex at this percent of its weekly window |
| `geminiCooldownMin` | `60` | minutes to avoid Gemini after it refuses for quota |
| `minTaskChars` | `240` | spawns shorter than this stay on Claude |
| `listed` | `4` | models per worker named to Claude |
| `enabled` | on | turn chorus off or on without uninstalling |

## How it works

Two tools, `ask_codex` and `ask_gemini`, run `bridge/cli.mjs`, which talks JSON-RPC to `codex app-server` or ACP to `agy acp` and streams the worker's steps back. A card under the tool row draws them, folded by default. The `Agent` hook answers a routed spawn with the same worker, so Claude reads it as a subagent that finished.

An edit worker can do what a person at the terminal does: commit in its worktree, reach local servers, start a browser. Codex runs in its `workspace-write` sandbox with the network on and the worktree's git folder writable; anything else it needs it asks for, and Codex's own reviewer decides (`approvalsReviewer: auto_review`, the same as `codex exec --approve-for-me`). Each approval shows on the card, each refusal in the report. Gemini's commands come to chorus as permission asks and run (not Antigravity's auto mode, whose own approvals run in a sandbox that refuses local connections and browsers); its edits may land in its folder, its git folder and the temp folders (`bridge/policy.mjs`). `read_only` limits a worker to looking.

**The report Claude gets** is the worker's final answer and only what Claude acts on: problems, refusals, the commits it made, what it left uncommitted, the session id to resume, and for Codex the account's level, worded so it is not read as the run's cost: `Codex weekly limit: 7% used, resets Sun 27 Dec 02:53 · this run < 1%`. Steps, scores and token counts stay on the card and in the log.

## Limits

- Gemini cannot be steered without re-running the command it was in the middle of.
- Workers edit files under the working directory. Review what they changed.

## Roadmap

More workers (Cursor, Copilot, OpenCode and other ACP agents) are researched and parked in [ROADMAP.md](ROADMAP.md).

## Development

```
claude --plugin-dir .          run it from this folder
node --test tests/*.test.mjs tests/*.test.ts     unit tests
claude plugin validate .
tests/ui.test.tsx: the drawings, under `claude plugin test` on a copy without the node tests
```

MIT. Model scores from [artificialanalysis.ai](https://artificialanalysis.ai/). Not affiliated with OpenAI, Google or Anthropic.
