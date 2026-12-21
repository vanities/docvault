// A fake codex that reports its environment's variable names; synthetic values only.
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

const { agentBaseEnv } = await import('./agent-env.js');
const { CodexAppServerClient } = await import('./codex-app-server.js');

const SECRETS = {
  DOCVAULT_MASTER_KEY: 'synthetic-master-key',
  DOCVAULT_PASSWORD: 'synthetic-password',
  CLAUDE_CODE_OAUTH_TOKEN: 'synthetic-claude-token',
  CHECKTHEVOTE_API_KEY: 'synthetic-api-key',
};

describe('agentBaseEnv', () => {
  test('passes the basics and nothing else', () => {
    const env = agentBaseEnv({ PATH: '/usr/bin', HOME: '/root', TZ: 'UTC', ...SECRETS });
    expect(env).toEqual({ PATH: '/usr/bin', HOME: '/root', TZ: 'UTC' });
  });
});

describe('Codex app-server', () => {
  let dir: string;
  let fakeCodex: string;

  beforeAll(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'docvault-agent-env-test-'));
    fakeCodex = path.join(dir, 'codex');
    // Codex's wire format has no "jsonrpc" field; answer initialize with the env names.
    await fs.writeFile(
      fakeCodex,
      `#!${process.execPath}
const readline = require('node:readline');
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line);
  if (m.method === 'initialize') {
    process.stdout.write(JSON.stringify({ id: m.id, result: { envNames: Object.keys(process.env).sort() } }) + '\\n');
  }
});
`,
      { mode: 0o755 }
    );
  });
  afterAll(() => fs.rm(dir, { recursive: true, force: true }));

  test('starts without DocVault secrets in its environment', async () => {
    Object.assign(process.env, SECRETS);
    const client = new CodexAppServerClient({ binaryPath: fakeCodex, codexHome: `${dir}/home` });
    try {
      const res = (await client.initialize({ name: 'test', version: '0' })) as {
        envNames: string[];
      };
      expect(res.envNames).toEqual(expect.arrayContaining(['CODEX_HOME', 'PATH']));
      for (const name of Object.keys(SECRETS)) expect(res.envNames).not.toContain(name);
    } finally {
      for (const name of Object.keys(SECRETS)) delete process.env[name];
      client.kill();
    }
  });
});
