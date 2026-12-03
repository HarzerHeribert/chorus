// Newline-delimited JSON-RPC 2.0 over a child's stdio: what `codex app-server` and `agy acp` both speak.
import { spawn } from 'node:child_process'

// A worker must not outlive the bridge: a stopped row kills the bridge, and with it every child still running.
const LIVE = new Set()
process.on('exit', () => { for (const r of LIVE) { try { r.child.kill() } catch {} } })

export class Rpc {
  constructor(cmd, args, { cwd, env } = {}) {
    this.nextId = 0; this.pending = new Map(); this.handlers = new Map(); this.stderr = []
    this.child = spawn(cmd, args, { cwd, env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] })
    LIVE.add(this)
    this.closed = new Promise((res) => this.child.once('close', (c) => { LIVE.delete(this); res(c) }))
    this.child.on('error', (e) => this.#failAll(e))
    this.child.once('close', (code) => this.#failAll(new Error(`${cmd} exited (${code}): ${this.stderr.slice(-3).join('').trim()}`)))
    this.child.stderr.on('data', (d) => { this.stderr.push(String(d)); if (this.stderr.length > 50) this.stderr.shift() })
    let buf = ''
    this.child.stdout.on('data', (d) => {
      buf += d
      for (let i; (i = buf.indexOf('\n')) >= 0;) { const line = buf.slice(0, i); buf = buf.slice(i + 1); if (line.trim()) this.#line(line) }
    })
  }
  #failAll(err) { for (const p of this.pending.values()) p.reject(err); this.pending.clear() }
  #send(m) { this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n') }
  async #line(line) {
    let m; try { m = JSON.parse(line) } catch { return }
    if (m.method && m.id !== undefined) { // a request from the server: answer it
      try { this.#send({ id: m.id, result: await (this.requestHandler?.(m.method, m.params) ?? {}) }) }
      catch (e) { this.#send({ id: m.id, error: { code: -32000, message: String(e?.message ?? e) } }) }
    } else if (m.method) this.handlers.get(m.method)?.forEach((fn) => fn(m.params)), this.any?.(m.method, m.params)
    else if (m.id !== undefined) {
      const p = this.pending.get(m.id); if (!p) return
      this.pending.delete(m.id); m.error ? p.reject(Object.assign(new Error(m.error.message), { rpc: m.error })) : p.resolve(m.result)
    }
  }
  request(method, params) { const id = ++this.nextId; return new Promise((resolve, reject) => { this.pending.set(id, { resolve, reject }); this.#send({ id, method, params }) }) }
  notify(method, params) { this.#send({ method, params }) }
  on(method, fn) { (this.handlers.get(method) ?? this.handlers.set(method, []).get(method)).push(fn) }
  close() { try { this.child.stdin.end(); this.child.kill() } catch {} }
}
