import { loadSettings } from '../../data.js';
import { countMarkdown, repoDir } from '../../external-sources.js';
import { listResearchEntries, type ResearchEntry } from '../../routes/research.js';
import { listPicks, type PickListing } from '../../research-picks.js';
import { createLogger } from '../../logger.js';
import { ReadCollector, windowTest, type DateTest } from '../request.js';
import type { ContextSource } from '../types.js';

const log = createLogger('Context');

const RESEARCH_FILES = ['.docvault-research.json', 'research'];

/** In the window when PULLED in it or PUBLISHED in it: a scraper backfilling a
 *  channel's last week of videos is still news the morning after the pull. */
const filedInWindow = (e: ResearchEntry, inWindow: DateTest) =>
  inWindow(e.uploadedAt) || inWindow(e.reportDate ? `${e.reportDate}T12:00:00` : undefined);

/**
 * The full text of research filed in the window, so a reader can synthesize
 * the analysis, not just the titles. Each entry gets an even share of
 * `maxChars`, between 350 and 2,800 characters.
 */
export function buildResearchDigestItems(
  entries: ResearchEntry[],
  afterSince: DateTest,
  opts: { maxChars?: number; cite?: (e: ResearchEntry) => string } = {}
): string[] {
  const eligible = entries
    .filter((e) => filedInWindow(e, afterSince))
    .filter((e) => (e.text ?? '').trim().length > 0);
  if (!eligible.length) return [];

  const maxChars = opts.maxChars ?? 70_000;
  const charsPerEntry = Math.max(350, Math.min(2800, Math.floor(maxChars / eligible.length)));
  return eligible.map((e) => {
    const who = e.publisher ?? e.author ?? e.domain;
    const when = e.reportDate ?? e.uploadedAt.slice(0, 10);
    const clean = (e.text ?? '').replace(/\s+/g, ' ').trim();
    const clipped = clean.length > charsPerEntry;
    const body = clean.slice(0, charsPerEntry);
    const suffix = clipped ? ' … [excerpt truncated; source text remains in Research]' : '';
    const tag = opts.cite?.(e) ?? '';
    return `### ${e.title ?? 'Untitled'} — ${who} (${e.domain}, ${when})${tag}\n${body}${suffix}`;
  });
}

export const researchSource: ContextSource = {
  id: 'research',
  label: 'Research',
  group: 'research',
  description:
    'The research library (finance, health, politics and tech): the full text of every piece ' +
    'filed in the window, with publisher, date and a source link.',
  files: RESEARCH_FILES,
  async read(req) {
    const r = new ReadCollector();
    await r.part('research/full-text', async () => {
      // Local news and home design each have their own source below.
      const entries = (await listResearchEntries()).filter(
        (e) => e.domain !== 'local' && e.domain !== 'home'
      );
      r.lines.push(
        ...buildResearchDigestItems(entries, windowTest(req), { cite: (e) => r.cite(e.sourceUrl) })
      );
      log.info(`[read] research full-text=${r.lines.length} linkable=${r.citations.length}`);
    });
    return r.result();
  },
};

// Local news is its own source so it lands on its own desk: city announcements
// shouldn't be buried among macro research.
export const localNewsSource: ContextSource = {
  id: 'local-news',
  label: 'Local news',
  group: 'local',
  description:
    'Local news filed into the research library (the local domain): the full text of each piece ' +
    'filed in the window, with publisher, date and a source link.',
  files: RESEARCH_FILES,
  async read(req) {
    const r = new ReadCollector();
    await r.part('research/local-full-text', async () => {
      const entries = (await listResearchEntries()).filter((e) => e.domain === 'local');
      r.lines.push(
        ...buildResearchDigestItems(entries, windowTest(req), {
          maxChars: 25_000,
          cite: (e) => r.cite(e.sourceUrl),
        })
      );
      log.info(`[read] local-news full-text=${r.lines.length} linkable=${r.citations.length}`);
    });
    return r.result();
  },
};

// Home design is reference material, not news, so its transcripts stay off the
// research desk. Readers get the picks drawn from them instead: all of them
// for a query, and for an edition only a few from pieces filed in its window
// (a channel's back catalog can file dozens of videos in a day).
const HOME_PICKS_IN_AN_EDITION = 8;

function clock(totalSec: number): string {
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = String(totalSec % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

function homePickLine(p: PickListing): string {
  const what = `${p.name} (${p.kind}${p.price ? `, ${p.price}` : ''})`;
  const said = [p.who, p.entryTitle ? `"${p.entryTitle}"` : null, p.publisher]
    .filter(Boolean)
    .join(', ');
  const at = p.timestampSec === undefined ? '' : ` at ${clock(p.timestampSec)}`;
  return `Home pick, ${p.category}, ${p.verdict}: ${what}. ${p.note}${said ? ` Source: ${said}${at}.` : ''}`;
}

export const homeDesignSource: ContextSource = {
  id: 'home-design',
  label: 'Home design picks',
  group: 'research',
  description:
    'What the saved home design videos and articles recommend buying or doing, by category ' +
    '(lighting, paint, plumbing, hardware, furniture and more): the thing, the verdict, who said ' +
    'it and where. A query gets every pick whatever the window; an edition gets a few from ' +
    'pieces filed in its window.',
  files: RESEARCH_FILES,
  async read(req) {
    const r = new ReadCollector();
    await r.part('research/home-picks', async () => {
      const entries = (await listResearchEntries()).filter((e) => e.domain === 'home');
      const everything = req.purpose === 'query';
      const inWindow = windowTest(req);
      const picks = listPicks(
        everything ? entries : entries.filter((e) => filedInWindow(e, inWindow))
      );
      const shown = everything ? picks : picks.slice(0, HOME_PICKS_IN_AN_EDITION);
      // One link per piece, however many picks it gave.
      const tags = new Map<string, string>();
      for (const pick of shown) {
        if (!tags.has(pick.entryId)) {
          const entry = entries.find((e) => e.id === pick.entryId);
          tags.set(pick.entryId, r.cite(entry?.sourceUrl));
        }
        r.lines.push(homePickLine(pick) + tags.get(pick.entryId));
      }
      if (picks.length > shown.length) {
        r.lines.push(
          `${picks.length - shown.length} more home design pick(s) from these pieces are on the Home design page.`
        );
      }
      const unread = entries.filter((e) => !e.picks && (e.text ?? '').trim() !== '').length;
      if (everything && unread > 0) {
        r.lines.push(
          `${unread} saved home design piece(s) have not been read for picks yet (Home design page).`
        );
      }
      log.info(
        `[read] home-design picks=${shown.length}/${picks.length} pieces=${entries.length} unread=${unread}`
      );
    });
    return r.result();
  },
};

export const researchFilingsSource: ContextSource = {
  id: 'research-filings',
  label: 'Research filed',
  group: 'documents',
  description:
    'A one-line entry for each research piece filed in the window, in any domain: title, ' +
    'publisher and the first line of its summary.',
  files: RESEARCH_FILES,
  async read(req) {
    const r = new ReadCollector();
    const inWindow = windowTest(req);
    await r.part('docs/research', async () => {
      for (const e of (await listResearchEntries()).filter((x) => filedInWindow(x, inWindow))) {
        const snippet = e.intelligence?.summary?.[0]?.text;
        const title = e.title ?? e.filename ?? 'untitled';
        r.lines.push(
          `Filed (${e.domain}): ${title}` +
            `${e.publisher ? ` — ${e.publisher}` : ''}${snippet ? ` — ${snippet}` : ''}.`
        );
        r.pulled.push({
          source: `research/${e.domain}`,
          title: `${title}${e.publisher ? ` — ${e.publisher}` : ''}`,
          ...(e.sourceUrl?.trim() ? { url: e.sourceUrl.trim() } : {}),
        });
      }
    });
    return r.result();
  },
};

export const externalSourcesSource: ContextSource = {
  id: 'external-sources',
  label: 'External sources',
  group: 'research',
  description:
    'Git repositories of markdown the owner linked as reference material: each repo, how many ' +
    'markdown files it holds, and when it last synced. Chat can search and read the files.',
  files: ['.external-sources'],
  async read(req) {
    const r = new ReadCollector();
    const inWindow = windowTest(req);
    await r.part('research/external-sources', async () => {
      const repos = (await loadSettings()).externalSources?.repos ?? [];
      for (const repo of repos.filter((x) => x.enabled !== false)) {
        const synced = repo.lastSyncedAt && inWindow(repo.lastSyncedAt);
        if (!synced && !req.full && req.purpose !== 'query') continue;
        const files = await countMarkdown(repoDir(repo.id));
        r.lines.push(
          `External source "${repo.name}": ${files} markdown file(s)` +
            (repo.lastSyncedAt ? `, synced ${repo.lastSyncedAt.slice(0, 10)}` : '') +
            (repo.lastError ? `, last sync failed: ${repo.lastError.slice(0, 120)}` : '') +
            '.'
        );
      }
    });
    return r.result();
  },
};
