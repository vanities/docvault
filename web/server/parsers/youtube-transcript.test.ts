import { readFile, writeFile } from 'fs/promises';
import path from 'path';
import { describe, expect, test } from 'vite-plus/test';
import {
  createYouTubeTranscriptFetcher,
  isRoutineYouTubeFailure,
  selectEnglishCaption,
  type YtDlpProcessResult,
} from './youtube-transcript';

const FIRST = 'abcdefghijk';
const SECOND = 'lmnopqrstuv';
const vtt = 'WEBVTT\n\n00:00:01.000 --> 00:00:03.000\nSynthetic research transcript.\n';

function harness(
  failures: YtDlpProcessResult[] = [],
  opts: { meta?: Record<string, unknown>; metadataFailure?: YtDlpProcessResult } = {}
) {
  let clock = Date.parse('2026-06-01T12:00:00Z');
  const commands: string[][] = [];
  const delays: number[] = [];
  let active = 0;
  let maxActive = 0;
  const fetch = createYouTubeTranscriptFetcher({
    now: () => clock,
    random: () => 0.5,
    sleep: async (ms) => {
      delays.push(ms);
      clock += ms;
    },
    run: async (cmd) => {
      commands.push(cmd);
      active++;
      maxActive = Math.max(maxActive, active);
      try {
        await Promise.resolve();
        if (cmd.includes('--dump-single-json')) {
          if (opts.metadataFailure) return opts.metadataFailure;
          const id = cmd.at(-1)!.split('v=')[1];
          return {
            exitCode: 0,
            stderr: '',
            stdout: JSON.stringify({
              id,
              title: 'Example video',
              channel: 'Example channel',
              automatic_captions: { 'en-orig': [{}], en: [{}], 'en-US': [{}] },
              ...opts.meta,
            }),
          };
        }
        const failure = failures.shift();
        if (failure) return failure;
        const infoPath = cmd[cmd.indexOf('--load-info-json') + 1];
        const meta = JSON.parse(await readFile(infoPath, 'utf8'));
        await writeFile(path.join(path.dirname(infoPath), `${meta.id}.en-orig.vtt`), vtt);
        return { exitCode: 0, stderr: '', stdout: '' };
      } finally {
        active--;
      }
    },
  });
  return {
    fetch,
    commands,
    delays,
    advance: (ms: number) => {
      clock += ms;
    },
    maxActive: () => maxActive,
  };
}

describe('YouTube caption collection', () => {
  test('prefers uploaded English over translated auto-caption variants', () => {
    expect(
      selectEnglishCaption({
        id: FIRST,
        subtitles: { en: [{}] },
        automatic_captions: { 'en-orig': [{}], 'en-US': [{}] },
      })
    ).toEqual({ language: 'en', automatic: false });
    expect(
      selectEnglishCaption({ id: FIRST, automatic_captions: { en: [{}], 'en-orig': [{}] } })
    ).toEqual({ language: 'en-orig', automatic: true });
  });

  test('retries a transient caption failure using the same metadata and one English track', async () => {
    const h = harness([
      {
        exitCode: 1,
        stdout: '',
        stderr: 'ERROR: Unable to download video subtitles: HTTP Error 503',
      },
    ]);
    const result = await h.fetch(FIRST);
    expect(result.text).toContain('Synthetic research transcript');
    expect(h.commands.filter((c) => c.includes('--dump-single-json'))).toHaveLength(1);
    const captions = h.commands.filter((c) => c.includes('--load-info-json'));
    expect(captions).toHaveLength(2);
    expect(captions[0][captions[0].indexOf('--sub-langs') + 1]).toBe('^en-orig$');
    expect(captions[0]).toContain('deno');
    expect(h.delays).toContain(5000);
  });

  test('serializes different channel requests and coalesces duplicate videos', async () => {
    const h = harness();
    const [first, duplicate, second] = await Promise.all([
      h.fetch(FIRST),
      h.fetch(`https://youtu.be/${FIRST}`),
      h.fetch(SECOND),
    ]);
    expect(first).toBe(duplicate);
    expect(second.videoId).toBe(SECOND);
    expect(h.commands).toHaveLength(4);
    expect(h.maxActive()).toBe(1);
    expect(h.delays.filter((ms) => ms >= 3000).length).toBeGreaterThanOrEqual(3);
  });

  test('a 429 pauses every channel without repeated requests, then allows recovery', async () => {
    const h = harness([
      { exitCode: 1, stdout: '', stderr: 'ERROR: HTTP Error 429: Too Many Requests' },
    ]);
    await expect(h.fetch(FIRST)).rejects.toMatchObject({
      code: 'rate-limited',
      attempts: 1,
      retryAt: expect.any(String),
    });
    await expect(h.fetch(SECOND)).rejects.toMatchObject({ code: 'rate-limited', attempts: 0 });
    expect(h.commands).toHaveLength(2);
    h.advance(15 * 60 * 1000);
    expect((await h.fetch(SECOND)).videoId).toBe(SECOND);
    expect(h.commands).toHaveLength(4);
  });

  test('digits inside a solver stack trace are not a rate limit', async () => {
    const h = harness([
      {
        exitCode: 1,
        stdout: '',
        stderr:
          'WARNING: [youtube] [jsc] Error solving n challenge request\n' +
          '    at Object.g.H (eval at <anonymous> (file:///tmp/stdin.js:58:6268), <anonymous>:4292:7)\n' +
          'ERROR: [youtube] abc123: This video is not available',
      },
    ]);
    await expect(h.fetch(FIRST)).rejects.toMatchObject({ code: 'extractor', retryable: false });
    expect((await h.fetch(SECOND)).videoId).toBe(SECOND);
  });

  test('does not repeatedly request a permanently unavailable video', async () => {
    const h = harness([{ exitCode: 1, stdout: '', stderr: 'ERROR: Private video' }]);
    await expect(h.fetch(FIRST)).rejects.toMatchObject({
      code: 'unavailable',
      retryable: false,
      attempts: 1,
    });
    expect(h.commands).toHaveLength(2);
  });

  test('a members-only video is a routine skip, not an unavailable failure', async () => {
    // yt-dlp's wording for a members-only upload, refused at the metadata stage.
    const h = harness([], {
      metadataFailure: {
        exitCode: 1,
        stdout: '',
        stderr: `ERROR: [youtube] ${FIRST}: Join this channel to get access to members-only content like this video, and other exclusive perks.`,
      },
    });
    await expect(h.fetch(FIRST)).rejects.toMatchObject({
      code: 'members-only',
      retryable: false,
      attempts: 1,
    });
    expect(h.commands).toHaveLength(1);
    expect(h.delays).toEqual([]);

    const tiered = harness([], {
      metadataFailure: {
        exitCode: 1,
        stdout: '',
        stderr: `ERROR: [youtube] ${FIRST}: Video unavailable. This video is available to this channel's members on level: Tier 1`,
      },
    });
    await expect(tiered.fetch(FIRST)).rejects.toMatchObject({ code: 'members-only' });

    expect(isRoutineYouTubeFailure('members-only')).toBe(true);
    expect(isRoutineYouTubeFailure('not-ready')).toBe(true);
    expect(isRoutineYouTubeFailure('unavailable')).toBe(false);
    expect(isRoutineYouTubeFailure(undefined)).toBe(false);
  });

  test('a live, upcoming, or just-uploaded video without captions is not ready yet, not failed', async () => {
    const fresh = harness([], {
      meta: { automatic_captions: {}, timestamp: Date.parse('2026-06-01T10:00:00Z') / 1000 },
    });
    await expect(fresh.fetch(FIRST)).rejects.toMatchObject({
      code: 'not-ready',
      retryable: true,
      retryAt: '2026-06-01T14:00:00.000Z',
    });
    expect(fresh.commands).toHaveLength(1);

    const processing = harness([], {
      meta: { automatic_captions: {}, live_status: 'post_live', upload_date: '20260101' },
    });
    await expect(processing.fetch(FIRST)).rejects.toMatchObject({ code: 'not-ready' });

    const upcoming = harness([], {
      metadataFailure: {
        exitCode: 1,
        stdout: '',
        stderr: `ERROR: [youtube] ${FIRST}: This live event will begin in 3 hours.`,
      },
    });
    await expect(upcoming.fetch(FIRST)).rejects.toMatchObject({ code: 'not-ready', attempts: 1 });
    expect(upcoming.commands).toHaveLength(1);
    expect(upcoming.delays).toEqual([]);
  });

  test('an old video without English captions is permanently caption-less', async () => {
    const h = harness([], { meta: { automatic_captions: {}, upload_date: '20260101' } });
    await expect(h.fetch(FIRST)).rejects.toMatchObject({ code: 'no-captions', retryable: false });
    expect(h.commands).toHaveLength(1);
  });

  test('bounds retries for repeated timeouts', async () => {
    const h = harness(
      Array.from({ length: 3 }, () => ({ exitCode: null, stdout: '', stderr: '', timedOut: true }))
    );
    await expect(h.fetch(FIRST)).rejects.toMatchObject({ code: 'timeout', attempts: 3 });
    expect(h.commands).toHaveLength(4);
    expect(h.delays).toContain(10000);
  });
});
