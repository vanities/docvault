// A scripted fake ACP agent over real stdio; no network, credentials or user data.
import { afterAll, beforeAll, describe, expect, test, vi } from 'vite-plus/test';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

vi.mock('../logger.js', () => ({
  createLogger: () => ({
    info: () => {},
    warn: () => {},
    error: () => {},
    debug: () => {},
    timer: () => () => 0,
  }),
}));

const { AcpClient, AcpRequestError } = await import('./acp-client.js');

// The fake agent: answers initialize, streams one update and asks one permission
// question per prompt, fails 'session/boom', and dies on 'session/die'.
const AGENT = `
import readline from 'node:readline';
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n');
const waiting = new Map();
let asked = 0;
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line);
  if (m.method === undefined && waiting.has(m.id)) { waiting.get(m.id)(m); waiting.delete(m.id); return; }
  if (m.method === 'initialize') return send({ id: m.id, result: { protocolVersion: 1, env: process.env.SECRET ?? null } });
  if (m.method === 'session/prompt') {
    send({ method: 'session/update', params: { sessionId: 's1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hello' } } } });
    const qid = 'q' + ++asked;
    waiting.set(qid, (answer) => send({ id: m.id, result: { stopReason: 'end_turn', answer } }));
    return send({ id: qid, method: m.params.ask, params: { sessionId: 's1' } });
  }
  if (m.method === 'session/boom') return send({ id: m.id, error: { code: -32000, message: 'Authentication required' } });
  if (m.method === 'session/die') { process.stderr.write('synthetic crash\\n'); process.exit(3); }
});
`;

let dir: string;
let agentPath: string;

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'docvault-acp-test-'));
  agentPath = path.join(dir, 'agent.mjs');
  await fs.writeFile(agentPath, AGENT);
});
afterAll(() => fs.rm(dir, { recursive: true, force: true }));

function start(onRequest?: (r: { method: string }) => unknown) {
  const notes: unknown[] = [];
  const client = new AcpClient({
    command: process.execPath,
    args: [agentPath],
    env: { PATH: process.env.PATH ?? '' },
    onNotification: (n) => notes.push(n),
    onRequest,
  });
  return { client, notes };
}

describe('AcpClient', () => {
  test('correlates responses, delivers notifications and answers the agent', async () => {
    const { client, notes } = start((r) =>
      r.method === 'session/request_permission' ? { outcome: { outcome: 'cancelled' } } : undefined
    );
    try {
      const init = await client.request<{ protocolVersion: number; env: unknown }>(
        'initialize',
        {}
      );
      expect(init.protocolVersion).toBe(1);
      const answered = await client.request<{ answer: { result?: unknown } }>('session/prompt', {
        ask: 'session/request_permission',
      });
      expect(answered.answer.result).toEqual({ outcome: { outcome: 'cancelled' } });
      expect(notes).toEqual([
        {
          method: 'session/update',
          params: {
            sessionId: 's1',
            update: {
              sessionUpdate: 'agent_message_chunk',
              content: { type: 'text', text: 'hello' },
            },
          },
        },
      ]);
      // A request DocVault doesn't handle gets a JSON-RPC "method not found".
      const unknown = await client.request<{ answer: { error?: { code: number } } }>(
        'session/prompt',
        { ask: 'fs/write_text_file' }
      );
      expect(unknown.answer.error?.code).toBe(-32601);
    } finally {
      client.kill();
      await client.waitForExit();
    }
  });

  test('passes only the environment it is given', async () => {
    process.env.SECRET = 'synthetic-secret';
    const { client } = start();
    try {
      const init = await client.request<{ env: unknown }>('initialize', {});
      expect(init.env).toBeNull();
    } finally {
      delete process.env.SECRET;
      client.kill();
      await client.waitForExit();
    }
  });

  test('turns an error response into AcpRequestError', async () => {
    const { client } = start();
    try {
      const err = await client.request('session/boom', {}).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(AcpRequestError);
      expect(err).toMatchObject({ code: -32000, method: 'session/boom' });
      expect(String((err as Error).message)).toContain('Authentication required');
    } finally {
      client.kill();
      await client.waitForExit();
    }
  });

  test('rejects pending requests with the stderr tail when the agent dies', async () => {
    const exits: Array<number | null> = [];
    const client = new AcpClient({
      command: process.execPath,
      args: [agentPath],
      env: { PATH: process.env.PATH ?? '' },
      onExit: (code) => exits.push(code),
    });
    const err = await client.request('session/die', {}).catch((e: unknown) => e);
    expect(String((err as Error).message)).toMatch(/agent exited \(code 3\).*synthetic crash/);
    expect(exits).toEqual([3]);
    expect(client.running).toBe(false);
    await expect(client.request('initialize', {})).rejects.toThrow(/already exited/);
  });

  test('a missing binary fails the request instead of hanging', async () => {
    const client = new AcpClient({ command: path.join(dir, 'no-such-agent'), env: {} });
    await expect(client.request('initialize', {})).rejects.toThrow(/ENOENT|exited/);
  });
});
