// Agent Client Protocol (ACP) client: JSON-RPC 2.0 over newline-delimited JSON
// on an agent's stdio (https://agentclientprotocol.com). Same shape as
// codex-app-server.ts, plain TypeScript.
//
// DocVault is the client. It starts the agent, sends requests (initialize,
// session/new, session/prompt), receives session/update notifications, and
// answers the agent's own requests (session/request_permission).
//
//   request       (us → agent): {jsonrpc, id, method, params}
//   notification  (us → agent): {jsonrpc, method, params}           (session/cancel)
//   agent request (agent → us): {jsonrpc, id, method, params}       (we must answer)
//   notification  (agent → us): {jsonrpc, method, params}           (session/update)
//   response      (agent → us): {jsonrpc, id, result} | {jsonrpc, id, error}

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createLogger } from '../logger.js';

const log = createLogger('ACP');

/** Kept for error messages: the agent's last words when it exits early. */
const STDERR_TAIL_CHARS = 4000;
/** One protocol line larger than this means the stream is broken, not busy. */
const MAX_LINE_CHARS = 32 * 1024 * 1024;

export interface AcpNotification {
  method: string;
  params?: unknown;
}

export interface AcpAgentRequest {
  id: string | number;
  method: string;
  params?: unknown;
}

export class AcpRequestError extends Error {
  readonly method: string;
  readonly code: number;
  readonly data?: unknown;

  constructor(method: string, code: number, detail: string, data?: unknown) {
    super(`${method} failed (${code}): ${detail}`);
    this.name = 'AcpRequestError';
    this.method = method;
    this.code = code;
    this.data = data;
  }
}

export interface AcpClientOptions {
  command: string;
  args?: string[];
  cwd?: string;
  /** The child's complete environment. Nothing is inherited from DocVault's own. */
  env: Record<string, string>;
  /** Log tag, e.g. 'antigravity'. */
  label?: string;
  onNotification?: (n: AcpNotification) => void;
  /**
   * Answer one of the agent's requests. A returned value becomes the result;
   * `undefined` answers "method not found" and a throw answers an internal error.
   */
  onRequest?: (r: AcpAgentRequest) => Promise<unknown> | unknown;
  onExit?: (code: number | null, signal: NodeJS.Signals | null) => void;
}

interface Pending {
  method: string;
  startedAt: number;
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
  timer?: ReturnType<typeof setTimeout>;
}

export class AcpClient {
  private readonly proc: ChildProcessWithoutNullStreams;
  private readonly label: string;
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private buffer = '';
  private stderr = '';
  private exitedWith: { code: number | null; signal: NodeJS.Signals | null } | null = null;
  private readonly opts: AcpClientOptions;

  constructor(opts: AcpClientOptions) {
    this.opts = opts;
    this.label = opts.label ?? 'acp';
    log.debug(`[${this.label}] spawn ${opts.command} ${(opts.args ?? []).join(' ')}`);
    this.proc = spawn(opts.command, opts.args ?? [], {
      cwd: opts.cwd,
      env: opts.env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.proc.stdout.setEncoding('utf8');
    this.proc.stdout.on('data', (chunk: string) => this.onStdout(chunk));
    this.proc.stderr.setEncoding('utf8');
    this.proc.stderr.on('data', (chunk: string) => {
      this.stderr = (this.stderr + chunk).slice(-STDERR_TAIL_CHARS);
    });
    // A write after the agent died fails with EPIPE on this stream; the exit
    // handler already rejects whatever was waiting.
    this.proc.stdin.on('error', (err) => log.debug(`[${this.label}] stdin: ${err.message}`));
    this.proc.on('exit', (code, signal) => this.onExit(code, signal));
    this.proc.on('error', (err) => {
      log.warn(`[${this.label}] could not start ${opts.command}: ${err.message}`);
      this.failAll(err);
      this.onExit(null, null);
    });
  }

  /** The last few KB the agent wrote to stderr. */
  get stderrTail(): string {
    return this.stderr.trim();
  }

  get running(): boolean {
    return this.exitedWith === null;
  }

  request<T = unknown>(method: string, params?: unknown, timeoutMs?: number): Promise<T> {
    if (this.exitedWith) {
      return Promise.reject(new Error(`${method}: agent already exited (${this.exitSummary()})`));
    }
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const entry: Pending = {
        method,
        startedAt: Date.now(),
        resolve: resolve as (v: unknown) => void,
        reject,
      };
      if (timeoutMs) {
        entry.timer = setTimeout(() => {
          this.pending.delete(id);
          reject(new Error(`${method} timed out after ${timeoutMs} ms`));
        }, timeoutMs);
      }
      this.pending.set(id, entry);
      this.write({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) });
    });
  }

  notify(method: string, params?: unknown): void {
    if (this.exitedWith) return;
    this.write({ jsonrpc: '2.0', method, ...(params === undefined ? {} : { params }) });
  }

  kill(): void {
    if (this.exitedWith) return;
    try {
      this.proc.kill('SIGTERM');
    } catch {
      /* already gone */
    }
  }

  /** Resolves once the agent has exited (immediately if it already has). */
  waitForExit(): Promise<void> {
    if (this.exitedWith) return Promise.resolve();
    return new Promise((resolve) => this.proc.once('exit', () => resolve()));
  }

  // ── transport ────────────────────────────────────────────────────────────

  private write(message: object): void {
    try {
      this.proc.stdin.write(JSON.stringify(message) + '\n');
    } catch (err) {
      log.debug(`[${this.label}] write failed: ${err instanceof Error ? err.message : err}`);
    }
  }

  private onStdout(chunk: string): void {
    this.buffer += chunk;
    if (this.buffer.length > MAX_LINE_CHARS && !this.buffer.includes('\n')) {
      log.warn(`[${this.label}] protocol line over ${MAX_LINE_CHARS} chars; stopping the agent`);
      this.buffer = '';
      this.kill();
      return;
    }
    const lines = this.buffer.split('\n');
    this.buffer = lines.pop() ?? '';
    for (const raw of lines) {
      const line = raw.replace(/\r$/, '');
      if (!line.trim()) continue;
      let msg: unknown;
      try {
        msg = JSON.parse(line);
      } catch {
        // Agents sometimes print a stray banner; it isn't protocol, so skip it.
        log.debug(`[${this.label}] non-JSON stdout line: ${line.slice(0, 200)}`);
        continue;
      }
      this.route(msg);
    }
  }

  private route(msg: unknown): void {
    if (typeof msg !== 'object' || msg === null) return;
    const m = msg as Record<string, unknown>;
    const hasMethod = typeof m.method === 'string';
    const hasId = typeof m.id === 'number' || typeof m.id === 'string';
    if (hasMethod && hasId) {
      void this.answer({
        id: m.id as string | number,
        method: m.method as string,
        params: m.params,
      });
    } else if (hasMethod) {
      try {
        this.opts.onNotification?.({ method: m.method as string, params: m.params });
      } catch (err) {
        log.warn(
          `[${this.label}] notification handler threw on ${m.method}: ${err instanceof Error ? err.message : err}`
        );
      }
    } else if (hasId) {
      this.settle(m);
    }
  }

  private settle(m: Record<string, unknown>): void {
    const id = typeof m.id === 'number' ? m.id : Number(m.id);
    const entry = this.pending.get(id);
    if (!entry) return;
    this.pending.delete(id);
    if (entry.timer) clearTimeout(entry.timer);
    const ms = Date.now() - entry.startedAt;
    const error = m.error as { code?: number; message?: string; data?: unknown } | undefined;
    if (error) {
      log.debug(`[${this.label}] ${entry.method} → error ${error.code} in ${ms} ms`);
      entry.reject(
        new AcpRequestError(
          entry.method,
          error.code ?? -32603,
          error.message ?? 'error',
          error.data
        )
      );
    } else {
      log.debug(`[${this.label}] ${entry.method} → ok in ${ms} ms`);
      entry.resolve(m.result);
    }
  }

  private async answer(r: AcpAgentRequest): Promise<void> {
    let result: unknown;
    try {
      result = await this.opts.onRequest?.(r);
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      log.warn(`[${this.label}] answering ${r.method} failed: ${detail}`);
      this.write({ jsonrpc: '2.0', id: r.id, error: { code: -32603, message: detail } });
      return;
    }
    if (result === undefined) {
      log.debug(`[${this.label}] agent asked for unsupported ${r.method}`);
      this.write({
        jsonrpc: '2.0',
        id: r.id,
        error: { code: -32601, message: `Method not supported: ${r.method}` },
      });
      return;
    }
    this.write({ jsonrpc: '2.0', id: r.id, result });
  }

  private exitSummary(): string {
    const e = this.exitedWith;
    if (!e) return 'running';
    return e.signal ? `signal ${e.signal}` : `code ${e.code}`;
  }

  private failAll(reason: unknown): void {
    for (const entry of this.pending.values()) {
      if (entry.timer) clearTimeout(entry.timer);
      entry.reject(reason);
    }
    this.pending.clear();
  }

  private onExit(code: number | null, signal: NodeJS.Signals | null): void {
    if (this.exitedWith) return;
    this.exitedWith = { code, signal };
    log.debug(`[${this.label}] agent exited (${this.exitSummary()})`);
    if (this.pending.size > 0) {
      const tail = this.stderrTail.split('\n').slice(-3).join(' | ');
      this.failAll(new Error(`agent exited (${this.exitSummary()})${tail ? `: ${tail}` : ''}`));
    }
    this.opts.onExit?.(code, signal);
  }
}
