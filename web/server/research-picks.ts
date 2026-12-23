// Research picks: what a saved video or article recommends buying or doing,
// by category, so the owner can look it up when shopping for a house.
//
// A model reads the text. Unlike the rest of the research library that is
// opt-in and billed (the Parsing model in Settings → Models). Captions misspell
// names and a model can invent a product, so nothing it returns is kept on
// trust: each pick has to copy a few words from the line it cites, and those
// words must be in the stored text. A pick that fails is dropped, and the quote
// shown to the owner is the stored text, never the model's wording.

import { lookupPricing } from './ai/pricing.js';
import { getParsingModel } from './data.js';
import { createLogger } from './logger.js';
import { callClaude, extractToolResult } from './parsers/base.js';
import { extractVideoId } from './parsers/youtube-transcript.js';

const log = createLogger('ResearchPicks');

export const RESEARCH_PICKS_VERSION = 1;

/** Research domains whose entries can be read for picks. The categories are for a house. */
export const PICKS_DOMAINS: readonly string[] = ['home'];

export const PICK_CATEGORIES = [
  'lighting',
  'paint',
  'plumbing',
  'hardware',
  'furniture',
  'textiles',
  'kitchen',
  'surfaces',
  'exterior',
  'trim',
  'decor',
  'layout',
  'other',
] as const;
export type PickCategory = (typeof PICK_CATEGORIES)[number];

const CATEGORY_GUIDE: Record<PickCategory, string> = {
  lighting: 'light fixtures, sconces, recessed cans, lamps, bulbs and color temperature',
  paint: 'paint brands, colors and finishes, limewash, how to choose and test a color',
  plumbing: 'faucets, tubs, sinks, showers, toilets and their fittings',
  hardware: 'door hardware, cabinet pulls, hinges, switch plates and outlets',
  furniture: 'sofas, chairs, tables, beds and storage pieces',
  textiles: 'rugs, curtains, bedding and upholstery fabric',
  kitchen: 'cabinets, appliances, counters, ranges and backsplashes',
  surfaces: 'flooring, tile, stone, wall and ceiling finishes',
  exterior: 'siding, roofing, windows, exterior doors, stonework, pools and landscaping',
  trim: 'stairs, railings, millwork, molding and built-ins',
  decor: 'art, mirrors, objects, plants and styling',
  layout: 'room planning, furniture placement, proportions, how to approach a house',
  other: 'anything else worth acting on',
};

export const PICK_KINDS = ['product', 'brand', 'store', 'material', 'rule'] as const;
export type PickKind = (typeof PICK_KINDS)[number];

export const PICK_VERDICTS = ['recommend', 'avoid', 'mention'] as const;
export type PickVerdict = (typeof PICK_VERDICTS)[number];

export interface ResearchPick {
  id: string;
  category: PickCategory;
  kind: PickKind;
  verdict: PickVerdict;
  /** The product, brand, shop or material, or a short statement of the rule. */
  name: string;
  /** How the captions spelled it, when the model corrected the name. */
  heard?: string;
  /** The model could not tell what name the captions meant. */
  unsure?: boolean;
  /** Who said it, when the text makes that clear. */
  who?: string;
  /** What was said and why, in a sentence or two. */
  note: string;
  /** A price the speaker stated. */
  price?: string;
  /** The stored text at the cited line, timestamps removed. */
  quote: string;
  /** 1-based line of the entry text the pick is tied to. */
  line: number;
  /** Seconds into the video, when the text is a timestamped transcript. */
  timestampSec?: number;
}

export interface ResearchPicks {
  version: typeof RESEARCH_PICKS_VERSION;
  extractedAt: string;
  /** provider:model that read the text. */
  model: string;
  picks: ResearchPick[];
  /** Picks the model returned whose copied words were not in the text. */
  dropped: number;
}

/** The fields of a research entry this module reads. Declared here because
 *  routes/research.ts imports this module. */
export interface PicksInput {
  id: string;
  title?: string | null;
  author?: string | null;
  publisher?: string | null;
  reportDate?: string | null;
  text?: string | null;
}

/** The model that reads the text. Tests pass a stand-in. */
export interface PicksReader {
  /** provider:model, recorded on the result. */
  label(): Promise<string>;
  /** One part of the text in, the record_picks tool input out. */
  read(request: { system: string; user: string }): Promise<unknown>;
}

// ---------------------------------------------------------------------------
// Transcript lines
// ---------------------------------------------------------------------------

// "(M:SS)" from DocVault's own caption cleaner, whose minutes run past 59, or
// "(H:MM:SS)" from a transcript pasted from elsewhere.
const TIMESTAMP_PREFIX = /^\s*\((?:(\d+):)?(\d+):(\d\d)\)\s*/;

export function lineTimestampSec(line: string): number | null {
  const m = TIMESTAMP_PREFIX.exec(line);
  if (!m) return null;
  return (m[1] ? Number(m[1]) * 3600 : 0) + Number(m[2]) * 60 + Number(m[3]);
}

const stripTimestamp = (line: string): string => line.replace(TIMESTAMP_PREFIX, '');

const normalize = (s: string): string =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

// ---------------------------------------------------------------------------
// The model call
// ---------------------------------------------------------------------------

const SYSTEM_PROMPT = `You index what a home design video or article recommends, so its owner can look up what to buy and what to do when building and furnishing a house.

The text is usually an auto-captioned transcript: no speaker labels, loose punctuation, and names spelled by sound ("Pharaoh and Ball" for Farrow & Ball). Every line starts with its line number, like L12.

Record a pick for each specific, usable recommendation or warning:
- a named product, brand, maker, shop or website;
- a named material, finish or color;
- a design rule concrete enough to act on: a number, a placement, a clear do or don't.

Leave out jokes and banter, sponsor reads, talk about one particular listing or house that carries no advice, and names said only in passing.

For each pick:
- category: the closest of these.
${PICK_CATEGORIES.map((c) => `  ${c}: ${CATEGORY_GUIDE[c]}`).join('\n')}
- kind: product, brand, store, material or rule.
- verdict: "recommend" when the speaker endorses it, "avoid" when they warn against it or call it dated, "mention" when they only say what they used.
- name: the real name, correctly spelled, when you are confident what the captions meant. Then put the captions' spelling in "heard". If you cannot tell what was meant, keep the captions' spelling and set "unsure" to true. For a rule, a short statement of it.
- who: the speaker's name, only when the text makes clear who is talking.
- note: one or two plain sentences on what was said and why. Add nothing the text does not say.
- price: only a price the speaker states.
- line: the number of the line where it is said.
- evidence: three to eight consecutive words copied exactly from that line. A pick whose evidence is not in the text is discarded.

Record each recommendation once, at the line where it is made most clearly. If the text has nothing to record, return an empty list.`;

const PICKS_TOOL = {
  name: 'record_picks',
  description: 'Record every pick found in the text',
  input_schema: {
    type: 'object' as const,
    properties: {
      picks: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            category: { type: 'string', enum: [...PICK_CATEGORIES] },
            kind: { type: 'string', enum: [...PICK_KINDS] },
            verdict: { type: 'string', enum: [...PICK_VERDICTS] },
            name: { type: 'string' },
            heard: { type: 'string' },
            unsure: { type: 'boolean' },
            who: { type: 'string' },
            note: { type: 'string' },
            price: { type: 'string' },
            line: { type: 'integer' },
            evidence: { type: 'string' },
          },
          required: ['category', 'kind', 'verdict', 'name', 'note', 'line', 'evidence'],
        },
      },
    },
    required: ['picks'],
  },
};

const MAX_OUTPUT_TOKENS = 8_000;

const parsingModelReader: PicksReader = {
  async label() {
    const { provider, model } = await getParsingModel();
    return `${provider}:${model}`;
  },
  async read({ system, user }) {
    const response = await callClaude({
      system,
      userContent: [{ type: 'text', text: user }],
      maxTokens: MAX_OUTPUT_TOKENS,
      tools: [PICKS_TOOL],
      toolChoice: { type: 'tool', name: PICKS_TOOL.name },
      purpose: 'research-picks',
    });
    // A list cut off at the limit would be kept as if it were the whole list.
    if (response.stop_reason === 'max_tokens') {
      throw new Error('The model ran out of output before finishing its list');
    }
    return extractToolResult(response);
  },
};

// A part this size holds about 45 minutes of captions, and its picks fit well
// inside MAX_OUTPUT_TOKENS.
const CHUNK_CHARS = 60_000;
// Parts overlap so a recommendation that straddles a boundary is seen whole.
const CHUNK_OVERLAP_LINES = 4;
const MAX_TEXT_CHARS = 1_500_000;

interface NumberedLine {
  n: number;
  text: string;
}

export function chunkLines(lines: NumberedLine[], maxChars = CHUNK_CHARS): NumberedLine[][] {
  const chunks: NumberedLine[][] = [];
  let current: NumberedLine[] = [];
  let size = 0;
  let fresh = 0;
  for (const line of lines) {
    if (fresh > 0 && size + line.text.length > maxChars) {
      chunks.push(current);
      // Capped by size too: long paragraphs carried over whole would leave the
      // next part with room for one new line, and every part would be reread.
      const tail: NumberedLine[] = [];
      let tailSize = 0;
      for (let i = current.length - 1; i >= 0 && tail.length < CHUNK_OVERLAP_LINES; i--) {
        if (tailSize + current[i].text.length > maxChars / 10) break;
        tail.unshift(current[i]);
        tailSize += current[i].text.length;
      }
      current = tail;
      size = tailSize;
      fresh = 0;
    }
    current.push(line);
    size += line.text.length;
    fresh += 1;
  }
  if (fresh > 0) chunks.push(current);
  return chunks;
}

function userPrompt(entry: PicksInput, chunk: NumberedLine[], index: number, total: number) {
  const head = [
    entry.title ? `Title: ${entry.title}` : null,
    entry.publisher ? `Channel or publisher: ${entry.publisher}` : null,
    entry.author ? `Author: ${entry.author}` : null,
    entry.reportDate ? `Date: ${entry.reportDate}` : null,
    total > 1 ? `This is part ${index + 1} of ${total} of one text.` : null,
  ].filter((line): line is string => line !== null);
  return `${head.join('\n')}\n\nText:\n${chunk.map((l) => `L${l.n} ${l.text}`).join('\n')}`;
}

// ---------------------------------------------------------------------------
// Grounding: tie each returned pick to words that are in the text
// ---------------------------------------------------------------------------

const MIN_EVIDENCE_CHARS = 10;
// How far from the line the model cited to look before searching the whole text.
const NEAR_LINES = 6;
const QUOTE_MAX_CHARS = 320;
const QUOTE_TARGET_CHARS = 200;
const QUOTE_MAX_LINES = 5;
// The same thing named again this close to a kept pick is the same remark.
const DUPLICATE_LINES = 6;

/** 0-based index of the line where `evidence` starts, nearest `hint` first. */
function findEvidenceLine(norm: string[], evidence: string, hint: number): number | null {
  const needle = normalize(evidence);
  if (needle.length < MIN_EVIDENCE_CHARS || !needle.includes(' ')) return null;
  const startsAt = (i: number): boolean => {
    if (i < 0 || i >= norm.length || !norm[i]) return false;
    // Caption cues are a few words long, so the copied words can run on into
    // the next lines; they still have to start on this one.
    const joined = `${norm[i]} ${norm[i + 1] ?? ''} ${norm[i + 2] ?? ''}`;
    const at = ` ${joined} `.indexOf(` ${needle} `);
    return at !== -1 && at < norm[i].length;
  };
  if (startsAt(hint)) return hint;
  for (let d = 1; d <= NEAR_LINES; d++) {
    if (startsAt(hint + d)) return hint + d;
    if (startsAt(hint - d)) return hint - d;
  }
  for (let i = 0; i < norm.length; i++) if (startsAt(i)) return i;
  return null;
}

function quoteAt(lines: string[], index: number, evidence: string): string {
  const first = stripTimestamp(lines[index]).replace(/\s+/g, ' ').trim();
  if (first.length > QUOTE_MAX_CHARS) {
    // A long paragraph: open a little before the copied words, not at its top.
    const words = normalize(evidence).split(' ').slice(0, 4);
    const found = new RegExp(words.join('[^a-z0-9]+'), 'i').exec(first);
    let start = Math.max(0, (found?.index ?? 0) - 80);
    if (start > 0) start = first.indexOf(' ', start) + 1;
    const cut = first.slice(start, start + QUOTE_MAX_CHARS).trimEnd();
    return `${start > 0 ? '…' : ''}${cut}${start + QUOTE_MAX_CHARS < first.length ? '…' : ''}`;
  }
  const parts = [first];
  let size = first.length;
  for (
    let i = index + 1;
    i < lines.length && parts.length < QUOTE_MAX_LINES && size < QUOTE_TARGET_CHARS;
    i++
  ) {
    const next = stripTimestamp(lines[i]).replace(/\s+/g, ' ').trim();
    if (!next) continue;
    parts.push(next);
    size += next.length + 1;
  }
  const quote = parts.join(' ');
  return quote.length > QUOTE_MAX_CHARS
    ? `${quote.slice(0, QUOTE_MAX_CHARS - 1).trimEnd()}…`
    : quote;
}

function cleanString(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value.replace(/\s+/g, ' ').trim();
  return text ? text.slice(0, max) : undefined;
}

const isOneOf = <T extends string>(list: readonly T[], value: unknown): value is T =>
  typeof value === 'string' && (list as readonly string[]).includes(value);

/**
 * Keep the model's picks that quote the text, each tied to the line its words
 * are on. `raw` is the picks from every part, in any order.
 */
export function groundPicks(
  text: string,
  raw: readonly unknown[]
): { picks: ResearchPick[]; dropped: number } {
  const lines = text.split('\n');
  const norm = lines.map((line) => normalize(stripTimestamp(line)));
  const kept: Array<Omit<ResearchPick, 'id'>> = [];
  let dropped = 0;

  for (const item of raw) {
    const r = (item ?? {}) as Record<string, unknown>;
    const name = cleanString(r.name, 200);
    const note = cleanString(r.note, 600);
    const evidence = cleanString(r.evidence, 300);
    if (
      !name ||
      !note ||
      !evidence ||
      !isOneOf(PICK_KINDS, r.kind) ||
      !isOneOf(PICK_VERDICTS, r.verdict)
    ) {
      dropped += 1;
      continue;
    }
    const hint = typeof r.line === 'number' && Number.isFinite(r.line) ? Math.round(r.line) - 1 : 0;
    const index = findEvidenceLine(norm, evidence, hint);
    if (index === null) {
      dropped += 1;
      continue;
    }
    const category = isOneOf(PICK_CATEGORIES, r.category) ? r.category : 'other';
    const key = normalize(name);
    const repeat = kept.some(
      (k) =>
        k.category === category &&
        normalize(k.name) === key &&
        Math.abs(k.line - (index + 1)) <= DUPLICATE_LINES
    );
    if (repeat) continue;

    const heard = cleanString(r.heard, 200);
    const who = cleanString(r.who, 120);
    const price = cleanString(r.price, 120);
    const timestampSec = lineTimestampSec(lines[index]);
    kept.push({
      category,
      kind: r.kind,
      verdict: r.verdict,
      name,
      ...(heard && normalize(heard) !== key ? { heard } : {}),
      ...(r.unsure === true ? { unsure: true } : {}),
      ...(who ? { who } : {}),
      note,
      ...(price ? { price } : {}),
      quote: quoteAt(lines, index, evidence),
      line: index + 1,
      ...(timestampSec === null ? {} : { timestampSec }),
    });
  }

  kept.sort((a, b) => a.line - b.line);
  return { picks: kept.map((pick, i) => ({ id: `p${i + 1}`, ...pick })), dropped };
}

/** Have the model read one entry and return the picks that hold up against its text. */
export async function extractResearchPicks(
  entry: PicksInput,
  reader: PicksReader = parsingModelReader
): Promise<ResearchPicks> {
  const text = entry.text ?? '';
  if (!text.trim()) throw new Error('This entry has no text to read yet');
  if (text.length > MAX_TEXT_CHARS) {
    throw new Error(`This entry is too long to read (${text.length.toLocaleString()} characters)`);
  }
  const elapsed = log.timer();
  const lines = text
    .split('\n')
    .map((line, i) => ({ n: i + 1, text: line }))
    .filter((line) => line.text.trim() !== '');
  const chunks = chunkLines(lines);

  const raw: unknown[] = [];
  for (const [i, chunk] of chunks.entries()) {
    const partElapsed = log.timer();
    const result = await reader.read({
      system: SYSTEM_PROMPT,
      user: userPrompt(entry, chunk, i, chunks.length),
    });
    const picks = (result as { picks?: unknown } | null)?.picks;
    if (!Array.isArray(picks)) throw new Error('The model returned no list of picks');
    raw.push(...picks);
    log.debug(
      `[picks] entry=${entry.id} part=${i + 1}/${chunks.length} lines=${chunk.length} ` +
        `returned=${picks.length} in ${partElapsed()}ms`
    );
  }

  const { picks, dropped } = groundPicks(text, raw);
  log.info(
    `[picks] entry=${entry.id} chars=${text.length} parts=${chunks.length} returned=${raw.length} ` +
      `kept=${picks.length} dropped=${dropped} in ${elapsed()}ms`
  );
  return {
    version: RESEARCH_PICKS_VERSION,
    extractedAt: new Date().toISOString(),
    model: await reader.label(),
    picks,
    dropped,
  };
}

// ---------------------------------------------------------------------------
// Listing
// ---------------------------------------------------------------------------

/** The fields of a research entry a listing needs. */
export interface PickSource {
  id: string;
  title?: string;
  filename?: string | null;
  publisher?: string;
  author?: string;
  reportDate?: string;
  uploadedAt: string;
  sourceUrl?: string;
  picks?: ResearchPicks;
}

/** One pick with the entry it came from, ready to show. */
export interface PickListing extends ResearchPick {
  entryId: string;
  entryTitle: string | null;
  publisher: string | null;
  reportDate: string | null;
  /** The source, opened at the moment it is said when that is a YouTube video. */
  url: string | null;
}

export function pickUrl(
  sourceUrl: string | undefined | null,
  timestampSec: number | undefined
): string | null {
  const raw = sourceUrl?.trim();
  if (!raw || !/^https?:\/\//i.test(raw)) return null;
  if (timestampSec === undefined || !extractVideoId(raw)) return raw;
  try {
    const url = new URL(raw);
    // Two seconds early, so playback starts before the sentence does.
    url.searchParams.set('t', `${Math.max(0, timestampSec - 2)}s`);
    return url.toString();
  } catch {
    return raw;
  }
}

/** Every pick across `entries`: by category, then newest source first, then in spoken order. */
export function listPicks(entries: readonly PickSource[]): PickListing[] {
  const out: PickListing[] = [];
  for (const entry of entries) {
    for (const pick of entry.picks?.picks ?? []) {
      out.push({
        ...pick,
        entryId: entry.id,
        entryTitle: entry.title ?? entry.filename ?? null,
        publisher: entry.publisher ?? entry.author ?? null,
        reportDate: entry.reportDate ?? entry.uploadedAt.slice(0, 10),
        url: pickUrl(entry.sourceUrl, pick.timestampSec),
      });
    }
  }
  const order = (c: PickCategory) => PICK_CATEGORIES.indexOf(c);
  return out.sort(
    (a, b) =>
      order(a.category) - order(b.category) ||
      (b.reportDate ?? '').localeCompare(a.reportDate ?? '') ||
      a.entryId.localeCompare(b.entryId) ||
      a.line - b.line
  );
}

export interface PicksCostEstimate {
  /** provider:model that would read the text. */
  model: string;
  /** Rough input size. */
  tokens: number;
  /** Rough dollars at the model's list price; null when DocVault has no price for it. */
  usd: number | null;
}

/**
 * A rough price for reading `chars` characters, shown before the owner starts
 * a run. Assumes four characters a token and a tenth as much output as input.
 * Both are guesses; real spend is in the AI usage log under "research-picks".
 */
export async function estimatePicksCost(chars: number): Promise<PicksCostEstimate> {
  const { provider, model } = await getParsingModel();
  const tokens = Math.round(chars / 4);
  const price = lookupPricing(model);
  const usd = price
    ? (tokens / 1_000_000) * price.inputPerMTok + (tokens / 10 / 1_000_000) * price.outputPerMTok
    : null;
  return { model: `${provider}:${model}`, tokens, usd };
}
