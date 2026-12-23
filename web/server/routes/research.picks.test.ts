import { mkdtemp, rm } from 'fs/promises';
import path from 'path';
import { tmpdir } from 'os';
import { afterEach, describe, expect, test, vi } from 'vite-plus/test';

// The picks routes with a stand-in for the model call, against a temp store.

const tempDirs: string[] = [];

const TRANSCRIPT = [
  '(0:00) welcome back to the show today we are',
  '(0:07) i always buy the acme lighting brass',
  '(0:10) sconce it is about ninety dollars',
].join('\n');

const SCONCE = {
  category: 'lighting',
  kind: 'product',
  verdict: 'recommend',
  name: 'Acme Lighting brass sconce',
  note: 'The host buys this sconce for every build.',
  line: 2,
  evidence: 'buy the acme lighting brass',
};

type ModelCall = () => Promise<unknown>;

async function importRoutes(model: ModelCall) {
  const dir = await mkdtemp(path.join(tmpdir(), 'docvault-research-picks-'));
  tempDirs.push(dir);
  vi.resetModules();
  vi.stubEnv('DOCVAULT_DATA_DIR', dir);
  vi.doMock('../parsers/base', async (importOriginal) => ({
    ...(await importOriginal<typeof import('../parsers/base')>()),
    callClaude: vi.fn(model),
  }));
  const { handleResearchRoutes } = await import('./research');
  const call = async (method: string, pathname: string, body?: unknown) => {
    const url = new URL(`http://localhost${pathname}`);
    const response = await handleResearchRoutes(
      new Request(url, {
        method,
        ...(body === undefined
          ? {}
          : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
      }),
      url,
      url.pathname
    );
    return { status: response?.status, json: (await response?.json()) as Record<string, any> };
  };
  const file = async (domain: string, title: string) =>
    (await call('POST', '/api/research/text', { domain, title, text: TRANSCRIPT })).json.entry
      .id as string;
  const settled = async () => {
    for (let i = 0; i < 400; i++) {
      const { json } = await call('GET', '/api/research/picks?domain=home');
      if (!json.run.running) return json;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    throw new Error('the picks run did not end');
  };
  return { call, file, settled };
}

const toolAnswer = (picks: unknown[]) => ({
  stop_reason: 'tool_use',
  content: [{ type: 'tool_use', input: { picks } }],
});

afterEach(async () => {
  vi.doUnmock('../parsers/base');
  vi.unstubAllEnvs();
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe('research picks routes', () => {
  test('nothing is read until asked; a run stores the picks that quote the text', async () => {
    const model = vi.fn(async () =>
      toolAnswer([
        SCONCE,
        { ...SCONCE, name: 'Globex lamp', evidence: 'words that were never said' },
      ])
    );
    const { call, file, settled } = await importRoutes(model);
    const id = await file('home', 'Example home video');

    const before = await call('GET', '/api/research/picks?domain=home');
    expect(before.status).toBe(200);
    expect(before.json.picks).toEqual([]);
    expect(before.json.unread).toMatchObject({ entries: 1, chars: TRANSCRIPT.length });
    expect(before.json.unread.estimate.tokens).toBeGreaterThan(0);
    expect(before.json.entries[0]).toMatchObject({ id, pickCount: null, error: null });
    expect(model).not.toHaveBeenCalled();

    const started = await call('POST', '/api/research/picks/run', { domain: 'home' });
    expect(started.status).toBe(202);
    expect(started.json.queued).toBe(1);

    const after = await settled();
    expect(model).toHaveBeenCalledTimes(1);
    expect(after.run).toMatchObject({ running: false, done: 1, failed: 0, stopped: null });
    expect(after.unread.entries).toBe(0);
    expect(after.entries[0]).toMatchObject({ id, pickCount: 1, error: null });
    expect(after.picks).toHaveLength(1);
    expect(after.picks[0]).toMatchObject({
      name: 'Acme Lighting brass sconce',
      entryId: id,
      entryTitle: 'Example home video',
      timestampSec: 7,
    });

    // Already read, so asking for the domain again reads nothing.
    expect((await call('POST', '/api/research/picks/run', { domain: 'home' })).json.queued).toBe(0);
    await settled();
    expect(model).toHaveBeenCalledTimes(1);
    // Unless it is asked to read everything again.
    expect(
      (await call('POST', '/api/research/picks/run', { domain: 'home', redo: true })).json.queued
    ).toBe(1);
    await settled();
    expect(model).toHaveBeenCalledTimes(2);
  });

  test('only domains that have picks are read', async () => {
    const model = vi.fn(async () => toolAnswer([SCONCE]));
    const { call, file, settled } = await importRoutes(model);
    const financeId = await file('finance', 'Example finance note');

    expect((await call('POST', '/api/research/picks/run', { domain: 'finance' })).status).toBe(400);
    expect((await call('POST', '/api/research/picks/run', {})).status).toBe(400);
    const byId = await call('POST', '/api/research/picks/run', { ids: [financeId] });
    expect(byId.json.queued).toBe(0);
    await settled();
    expect(model).not.toHaveBeenCalled();
  });

  test('a failed read is recorded on the entry, and a streak of failures ends the run', async () => {
    const model = vi.fn(async () => {
      throw new Error('model unavailable');
    });
    const { call, file, settled } = await importRoutes(model);
    for (let i = 1; i <= 5; i++) await file('home', `Example home video ${i}`);

    expect((await call('POST', '/api/research/picks/run', { domain: 'home' })).json.queued).toBe(5);
    const after = await settled();
    expect(model).toHaveBeenCalledTimes(3);
    expect(after.run).toMatchObject({ done: 0, failed: 3 });
    expect(after.run.stopped).toMatch(/3 failures in a row with 2 left/);
    const errors = after.entries.map((e: { error: string | null }) => e.error).filter(Boolean);
    expect(errors).toEqual(Array(3).fill('model unavailable'));
    expect(after.picks).toEqual([]);
  });
});
