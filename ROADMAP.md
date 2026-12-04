# Roadmap: more workers

Parked, not started. Chorus runs two workers today, Codex (`codex app-server`) and Gemini (`agy acp`). This note keeps what was found about adding more, so the work can start from it once the other CLIs are in real use. Findings are from 2026-12-04.

## What a worker needs

1. A conversation protocol (ACP or an app-server), not just a print mode. That is what gives visibility, resume, steering and a permission policy.
2. A real agent loop with file and shell tools, so it can edit and run things.
3. Someone else's quota behind it.

A raw model API (DeepSeek, OpenRouter, Vertex) is a model, not a worker. The agent loop for those already exists: OpenCode takes them as providers.

## Probe: what each CLI reports over ACP

`initialize` and `session/new` only, no prompt sent, so no usage.

| CLI | Command | Models in `session/new` | Notes |
|---|---|---|---|
| Antigravity | `agy acp` | 14, effort is part of the id | already supported |
| Cursor | `cursor-agent acp` | 56 (Grok, Claude, Composer, GPT), parameters in the id: `grok-4.7[reasoning_effort=high,fast=true]` | modes: agent, plan, ask |
| GitHub Copilot | `copilot --acp` | `auto` only | modes are URLs; has an `allow_all` option |
| OpenCode | `opencode acp` | none listed there; `model` and `effort` come as config options | login via `opencode acp --login` |
| Grok Build, Amp | | | only placeholders on the test machine, not installed |

All four answer the same `initialize`/`session/new` shape, and `bridge/rpc.mjs` is already generic. One ACP adapter with a small profile per CLI (command, how models are listed, how effort is set) covers them.

## What the web says

| | Finding | Confidence |
|---|---|---|
| Registry | ACP agents listed: Gemini CLI, Kimi CLI, Qwen Code, Goose, Augment, Copilot CLI, OpenCode; Claude Code and Codex through adapters. Protocol v2 is still a draft. | official docs |
| Copilot | ACP server in public preview since 2026-01. Free plan: sources disagree (50 or 300 premium requests a month), few models, no buying extra. | mixed |
| Cursor | Not listed as an ACP agent anywhere, yet the command works. Free limits unpublished; forum reports say a free agent session can run out in minutes. CLI usage counts like the editor. Headless is not meant as an API proxy. | forum and staff replies |
| Grok Build | `grok agent stdio` (ACP) and `grok -p`. SuperGrok or X Premium+, one source says Heavy only. No free tier confirmed. | official page, sources differ |
| OpenCode | OpenRouter by key, including `openrouter/free` and `:free` models. Its own free models need an OpenCode Zen key. Catalog comes from models.dev. DeepSeek, Vertex and Ollama support is not confirmed by what was read. | partly confirmed |

So the free-quota idea only holds up for OpenRouter's free models and, thinly, Copilot Free. Cursor and Copilot belong in as overflow, not as defaults.

## Plan

1. **One ACP adapter.** Generalise `bridge/adapters/agy.mjs`: the same session, prompt, cancel and permission code, with a profile per CLI. Keep `policy.mjs` as the single permission gate.
2. **A worker registry.** `codex` and `gemini` are hard-wired today in `agents.ts`, `route.ts`, the card and the cooldown state. Make the worker a table entry: id, label, CLI probe, catalog source, adapter.
3. **Detect, don't list.** A small registry of known ACP agents (command and args). Use whatever is on `PATH` and signed in; the missing-CLI handling already skips the rest.
4. **One `ask` tool** with a `worker` field, instead of one tool per worker. Five tools with long model lists would crowd Claude's tool list. `ask_codex` and `ask_gemini` can stay as aliases while it settles.
5. **Overflow ranking.** Give each worker a rank for automatic use: Codex and Gemini first, small free tiers last. Put a worker on a cooldown after its first quota refusal (the Gemini mechanism, generalised). Cursor reports no remaining quota over the protocol, so refusals are the only signal.
6. **Names and scores.** Cursor offers models from many vendors. Matching their ids to Artificial Analysis names needs a fuzzier matcher than the current normalised-name one; parameter suffixes like `[effort=high]` must be split off first.
7. **OpenCode as the key door.** One login per provider inside OpenCode, then chorus uses it over ACP. Test with an OpenRouter free model first.

## Order

OpenCode, then Cursor as overflow, then Copilot. Grok Build and the registry's other agents (Kimi, Qwen, Goose) come with the profile table once they are installed and can be tested.

## Open questions

- How does each CLI signal a quota refusal over ACP? Gemini's is recognised from its error text; the others are unknown until one runs dry.
- Does Cursor's `[context=...,fast=...]` parameter set map onto the effort model chorus uses, or does it need its own picker?
- Which worker should be the default for light work when several are on?
- Copilot ACP is a preview and may change; pin a version in the profile.

## Not planned

Print-mode-only CLIs, and building an agent loop of our own for raw APIs.
