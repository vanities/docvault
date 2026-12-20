import { describe, expect, test } from 'vite-plus/test';
import { ndjsonResponse, type NdjsonWriter } from './ndjson-stream';

const lines = (text: string) =>
  text
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as unknown);

describe('ndjsonResponse', () => {
  test('streams each line as NDJSON, then closes', async () => {
    const res = ndjsonResponse(
      'test',
      async (out) => {
        out.send({ type: 'progress', current: 1, total: 2 });
        out.send({ type: 'progress', current: 2, total: 2 });
        out.send({ type: 'result', ok: true });
      },
      { 'Access-Control-Allow-Origin': '*' }
    );
    expect(res.headers.get('content-type')).toBe('application/x-ndjson');
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
    expect(lines(await res.text())).toEqual([
      { type: 'progress', current: 1, total: 2 },
      { type: 'progress', current: 2, total: 2 },
      { type: 'result', ok: true },
    ]);
  });

  test('a client that leaves early does not stop the work or make send throw', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let writer!: NdjsonWriter;
    let finished = false;
    const res = ndjsonResponse('test', async (out) => {
      writer = out;
      out.send({ type: 'progress', current: 1 });
      await gate;
      // After the reader cancels, these must be dropped, not thrown.
      out.send({ type: 'progress', current: 2 });
      out.send({ type: 'result', ok: true });
      finished = true;
    });
    const reader = res.body!.getReader();
    const first = await reader.read();
    expect(lines(new TextDecoder().decode(first.value))).toEqual([
      { type: 'progress', current: 1 },
    ]);
    await reader.cancel('client went away');
    expect(writer.open).toBe(false);
    release();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(finished).toBe(true);
  });

  test('an error from the work fails the read instead of ending it cleanly', async () => {
    const res = ndjsonResponse('test', async (out) => {
      out.send({ type: 'progress', current: 1 });
      throw new Error('synthetic failure');
    });
    await expect(res.text()).rejects.toThrow('synthetic failure');
  });
});
