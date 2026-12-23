import { describe, expect, test } from 'vite-plus/test';
import {
  chunkLines,
  extractResearchPicks,
  groundPicks,
  lineTimestampSec,
  listPicks,
  pickUrl,
  type PicksReader,
} from './research-picks';

// A made-up transcript in the shape DocVault's caption cleaner stores.
const TRANSCRIPT = [
  '[YouTube auto-captions via yt-dlp, cleaned — channel: Example Channel, published 2026-01-01]',
  '(0:00) welcome back to the show today we are',
  '(0:03) talking about lighting for a new build',
  '(0:07) i always buy the acme lighting brass',
  '(0:10) sconce it is about ninety dollars',
  '(0:14) and never use six inch recessed cans',
  '(0:18) in a living room they look like an airport',
  '(1:05) for paint go to example paint company',
  '(1:09) and test a sample on the wall first',
].join('\n');

const sconce = {
  category: 'lighting',
  kind: 'product',
  verdict: 'recommend',
  name: 'Acme Lighting brass sconce',
  heard: 'acme lighting brass sconce',
  note: 'The host buys this sconce for every build.',
  price: 'about $90',
  line: 4,
  evidence: 'buy the acme lighting brass',
};

const reader = (answers: unknown[]): PicksReader & { prompts: string[] } => {
  const prompts: string[] = [];
  return {
    prompts,
    label: async () => 'test:fake-model',
    read: async ({ user }) => {
      prompts.push(user);
      return answers.shift() ?? { picks: [] };
    },
  };
};

describe('lineTimestampSec', () => {
  test('reads M:SS with minutes past 59, and H:MM:SS', () => {
    expect(lineTimestampSec('(1:02) hello')).toBe(62);
    expect(lineTimestampSec('(75:10) hello')).toBe(4510);
    expect(lineTimestampSec('(1:37:28) hello')).toBe(5848);
    expect(lineTimestampSec('no stamp (1:02) here')).toBeNull();
  });
});

describe('chunkLines', () => {
  test('splits by size and repeats the last lines so a remark on a boundary is seen whole', () => {
    const lines = Array.from({ length: 30 }, (_, i) => ({ n: i + 1, text: 'x'.repeat(10) }));
    const chunks = chunkLines(lines, 100);
    expect(chunks.length).toBeGreaterThan(2);
    expect(chunks[0].map((l) => l.n)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(chunks[1][0].n).toBe(10);
    expect(new Set(chunks.flat().map((l) => l.n)).size).toBe(30);
  });

  test('a short text is one part', () => {
    expect(chunkLines([{ n: 1, text: 'only line' }])).toHaveLength(1);
    expect(chunkLines([])).toEqual([]);
  });
});

describe('groundPicks', () => {
  test('keeps a pick whose copied words are in the text, with the stored text as its quote', () => {
    const { picks, dropped } = groundPicks(TRANSCRIPT, [sconce]);
    expect(dropped).toBe(0);
    expect(picks).toHaveLength(1);
    expect(picks[0]).toMatchObject({
      id: 'p1',
      category: 'lighting',
      name: 'Acme Lighting brass sconce',
      price: 'about $90',
      line: 4,
      timestampSec: 7,
    });
    expect(picks[0].quote).toContain(
      'i always buy the acme lighting brass sconce it is about ninety dollars'
    );
    expect(picks[0].quote).not.toContain('(0:07)');
    // The captions spelled the name the same way, so there is nothing to show.
    expect(picks[0].heard).toBeUndefined();
  });

  test('drops what the text does not say', () => {
    const { picks, dropped } = groundPicks(TRANSCRIPT, [
      { ...sconce, name: 'Globex chandelier', evidence: 'the globex crystal chandelier is great' },
      { ...sconce, evidence: 'sconce' },
      { ...sconce, verdict: 'adore' },
      { ...sconce, note: '' },
      null,
    ]);
    expect(picks).toEqual([]);
    expect(dropped).toBe(5);
  });

  test('ties a pick to the line its words are on, not the line the model cited', () => {
    const { picks } = groundPicks(TRANSCRIPT, [
      {
        category: 'lighting',
        kind: 'rule',
        verdict: 'avoid',
        name: 'Six-inch recessed cans',
        note: 'They make a living room look like an airport.',
        line: 2,
        evidence: 'never use six inch recessed cans',
      },
      {
        category: 'paint',
        kind: 'store',
        verdict: 'recommend',
        name: 'Example Paint Company',
        heard: 'example paint co',
        note: 'Where to buy paint.',
        line: 400,
        evidence: 'go to example paint company and test',
      },
    ]);
    expect(picks.map((p) => [p.name, p.line, p.timestampSec])).toEqual([
      ['Six-inch recessed cans', 6, 14],
      ['Example Paint Company', 8, 65],
    ]);
    expect(picks[1].heard).toBe('example paint co');
  });

  test('records a repeat once and files an unknown category under other', () => {
    const { picks, dropped } = groundPicks(TRANSCRIPT, [
      sconce,
      { ...sconce, line: 5, evidence: 'acme lighting brass sconce it is' },
      {
        ...sconce,
        name: 'Sample first',
        category: 'gardening',
        evidence: 'test a sample on the wall',
      },
    ]);
    expect(dropped).toBe(0);
    expect(picks.map((p) => [p.name, p.category])).toEqual([
      ['Acme Lighting brass sconce', 'lighting'],
      ['Sample first', 'other'],
    ]);
  });

  test('a long paragraph is quoted around the copied words', () => {
    const paragraph = `${'filler words here '.repeat(40)}buy the acme lighting brass sconce today ${'more filler after '.repeat(40)}`;
    const { picks } = groundPicks(paragraph, [{ ...sconce, line: 1 }]);
    expect(picks[0].quote).toContain('buy the acme lighting brass sconce');
    expect(picks[0].quote.length).toBeLessThan(330);
    expect(picks[0].quote.startsWith('…')).toBe(true);
    expect(picks[0].timestampSec).toBeUndefined();
  });
});

describe('extractResearchPicks', () => {
  test('grounds what the reader returns and records which model read it', async () => {
    const fake = reader([
      { picks: [sconce, { ...sconce, name: 'Globex lamp', evidence: 'not in the text at all' }] },
    ]);
    const result = await extractResearchPicks(
      { id: 'e1', title: 'Example video', publisher: 'Example Channel', text: TRANSCRIPT },
      fake
    );
    expect(result).toMatchObject({ version: 1, model: 'test:fake-model', dropped: 1 });
    expect(result.picks.map((p) => p.name)).toEqual(['Acme Lighting brass sconce']);
    expect(fake.prompts).toHaveLength(1);
    expect(fake.prompts[0]).toContain('Title: Example video');
    expect(fake.prompts[0]).toContain('L4 (0:07) i always buy the acme lighting brass');
  });

  test('reads a long text in parts, numbered against the whole text', async () => {
    const long = Array.from(
      { length: 4000 },
      (_, i) => `(${i}:00) line number ${i} of filler talk`
    ).join('\n');
    const fake = reader([]);
    await extractResearchPicks({ id: 'e2', text: long }, fake);
    expect(fake.prompts.length).toBeGreaterThan(1);
    expect(fake.prompts[1]).toContain('This is part 2 of');
    expect(fake.prompts.at(-1)).toContain('L4000 (3999:00)');
  });

  test('refuses an entry with no text and a reader that returns no list', async () => {
    await expect(extractResearchPicks({ id: 'e3', text: '  ' }, reader([]))).rejects.toThrow(
      /no text/
    );
    await expect(
      extractResearchPicks({ id: 'e4', text: TRANSCRIPT }, reader([{ nothing: true }]))
    ).rejects.toThrow(/no list/);
  });
});

describe('listing', () => {
  test('a YouTube link opens two seconds before the line; other links are left alone', () => {
    expect(pickUrl('https://www.youtube.com/watch?v=abcdefghijk', 65)).toBe(
      'https://www.youtube.com/watch?v=abcdefghijk&t=63s'
    );
    expect(pickUrl('https://www.youtube.com/watch?v=abcdefghijk', 1)).toContain('t=0s');
    expect(pickUrl('https://example.test/article', 65)).toBe('https://example.test/article');
    expect(pickUrl('https://www.youtube.com/watch?v=abcdefghijk', undefined)).toBe(
      'https://www.youtube.com/watch?v=abcdefghijk'
    );
    expect(pickUrl('not a link', 5)).toBeNull();
    expect(pickUrl(undefined, 5)).toBeNull();
  });

  test('lists every entry’s picks by category, each with its source', () => {
    const { picks } = groundPicks(TRANSCRIPT, [
      {
        ...sconce,
        name: 'Example Paint Company',
        category: 'paint',
        line: 8,
        evidence: 'go to example paint company',
      },
      sconce,
    ]);
    const listed = listPicks([
      {
        id: 'e1',
        title: 'Example video',
        publisher: 'Example Channel',
        uploadedAt: '2026-01-02T00:00:00.000Z',
        sourceUrl: 'https://www.youtube.com/watch?v=abcdefghijk',
        picks: {
          version: 1,
          extractedAt: '2026-01-02T00:00:00.000Z',
          model: 'test:fake',
          picks,
          dropped: 0,
        },
      },
      { id: 'e2', uploadedAt: '2026-01-03T00:00:00.000Z' },
    ]);
    expect(listed.map((p) => p.category)).toEqual(['lighting', 'paint']);
    expect(listed[0]).toMatchObject({
      entryId: 'e1',
      entryTitle: 'Example video',
      publisher: 'Example Channel',
      reportDate: '2026-01-02',
      url: 'https://www.youtube.com/watch?v=abcdefghijk&t=5s',
    });
  });
});
