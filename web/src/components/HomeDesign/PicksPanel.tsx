import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertCircle, ExternalLink, Loader2, RefreshCw, Search, Sparkles } from 'lucide-react';
import { requestJson } from '@/api/client';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { ShowMore } from '@/components/ui/ShowMore';
import { useTopN } from '@/hooks/useTopN';

// The picks drawn from a research domain's filed pieces: what to buy and what
// to do, by category, each linked to the moment it was said. Mirrors the
// GET /api/research/picks response (server/routes/research.ts).

type Verdict = 'recommend' | 'avoid' | 'mention';

interface Pick {
  id: string;
  category: string;
  kind: string;
  verdict: Verdict;
  name: string;
  heard?: string;
  unsure?: boolean;
  who?: string;
  note: string;
  price?: string;
  quote: string;
  timestampSec?: number;
  entryId: string;
  entryTitle: string | null;
  publisher: string | null;
  reportDate: string | null;
  url: string | null;
}

interface PicksEntry {
  id: string;
  title: string | null;
  publisher: string | null;
  reportDate: string | null;
  chars: number;
  pickCount: number | null;
  error: string | null;
}

interface PicksResponse {
  categories: string[];
  picks: Pick[];
  entries: PicksEntry[];
  unread: {
    entries: number;
    chars: number;
    estimate: { model: string; tokens: number; usd: number | null } | null;
  };
  run: {
    running: boolean;
    queued: number;
    done: number;
    failed: number;
    stopped: string | null;
  };
}

// The server sends the category ids; a new one shows under its id until it is named here.
const CATEGORY_LABELS: Record<string, string> = {
  lighting: 'Lighting',
  paint: 'Paint',
  plumbing: 'Plumbing',
  hardware: 'Hardware',
  furniture: 'Furniture',
  textiles: 'Rugs & curtains',
  kitchen: 'Kitchen',
  surfaces: 'Floors & tile',
  exterior: 'Exterior',
  trim: 'Stairs & trim',
  decor: 'Decor',
  layout: 'Layout',
  other: 'Other',
};
const categoryLabel = (id: string): string => CATEGORY_LABELS[id] ?? id;

const VERDICTS: Array<{ id: 'all' | Verdict; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'recommend', label: 'Recommended' },
  { id: 'avoid', label: 'Avoid' },
];

const VERDICT_STYLE: Record<Verdict, string> = {
  recommend: 'bg-emerald-500/10 text-emerald-400',
  avoid: 'bg-red-500/10 text-red-400',
  mention: 'bg-surface-200/50 text-surface-700',
};

function clock(totalSec: number): string {
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = String(totalSec % 60).padStart(2, '0');
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

function compactCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}K`;
  return String(n);
}

const pieces = (n: number): string => `${n} ${n === 1 ? 'piece' : 'pieces'}`;

const chipClass = (active: boolean): string =>
  `px-2 py-1 rounded-lg text-[11px] transition-colors ${
    active
      ? 'bg-accent-500/15 text-accent-300'
      : 'bg-surface-200/40 text-surface-700 hover:bg-surface-200'
  }`;

export function PicksPanel({ domain, refreshKey }: { domain: 'home'; refreshKey?: string }) {
  const [data, setData] = useState<PicksResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [category, setCategory] = useState('all');
  const [verdict, setVerdict] = useState<'all' | Verdict>('all');
  const [query, setQuery] = useState('');

  const load = useCallback(async () => {
    try {
      setData(await requestJson<PicksResponse>(`/api/research/picks?domain=${domain}`));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load the picks');
    }
  }, [domain]);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  // A run adds picks piece by piece; follow it until it ends.
  const running = data?.run.running ?? false;
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => void load(), 5000);
    return () => clearInterval(timer);
  }, [running, load]);

  const startRun = async (body: { domain?: string; ids?: string[] }) => {
    setStarting(true);
    try {
      await requestJson('/api/research/picks/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not start reading');
    } finally {
      setStarting(false);
    }
  };

  const picks = useMemo(() => data?.picks ?? [], [data]);
  const searched = useMemo(() => {
    const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
    return picks.filter((p) => {
      if (verdict !== 'all' && p.verdict !== verdict) return false;
      if (terms.length === 0) return true;
      const haystack = [p.name, p.heard, p.note, p.quote, p.who, p.price, p.kind, p.entryTitle]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return terms.every((t) => haystack.includes(t));
    });
  }, [picks, verdict, query]);
  const shown = useMemo(
    () => (category === 'all' ? searched : searched.filter((p) => p.category === category)),
    [searched, category]
  );
  const list = useTopN(shown, 40);
  const unreadEntries = useMemo(
    () => (data?.entries ?? []).filter((e) => e.pickCount === null && !e.error && e.chars > 0),
    [data]
  );
  const unreadList = useTopN(unreadEntries, 4);

  if (!data) {
    return (
      <Card variant="glass" className="mb-6 p-4 text-[13px] text-surface-700">
        {error ? (
          <span className="flex items-center gap-2 text-red-400">
            <AlertCircle className="w-3.5 h-3.5" />
            {error}
          </span>
        ) : (
          <span>
            <Loader2 className="w-4 h-4 animate-spin inline mr-2" />
            Loading picks…
          </span>
        )}
      </Card>
    );
  }

  const { unread, run } = data;
  const failed = data.entries.filter((e) => e.error);
  const finished = run.done + run.failed;
  const estimate = unread.estimate;
  const readCount = data.entries.filter((e) => e.pickCount !== null).length;

  return (
    <Card variant="glass" className="mb-6 p-4">
      <div className="flex items-start justify-between gap-3 mb-3">
        <div>
          <h2 className="text-[14px] font-semibold text-surface-950">Picks</h2>
          <p className="text-[12px] text-surface-700">
            {[
              readCount > 0 ? `${picks.length} from ${pieces(readCount)}` : null,
              unread.entries > 0 && !running ? `${pieces(unread.entries)} not read yet` : null,
            ]
              .filter(Boolean)
              .join(', ') || 'Nothing filed yet'}
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <Button variant="ghost" size="icon-xs" onClick={() => void load()} title="Refresh">
            <RefreshCw />
          </Button>
          {running ? (
            <Button size="sm" disabled>
              <Loader2 className="animate-spin" />
              Reading {finished + 1} of {finished + run.queued + 1}
            </Button>
          ) : (
            unread.entries > 0 && (
              <Button size="sm" disabled={starting} onClick={() => void startRun({ domain })}>
                <Sparkles />
                Read {pieces(unread.entries)}
              </Button>
            )
          )}
        </div>
      </div>

      {unread.entries > 0 && !running && estimate && (
        <p className="text-[11px] text-surface-600 mb-3 leading-relaxed">
          A model reads each piece for what it recommends: about {compactCount(estimate.tokens)}{' '}
          tokens with {estimate.model}
          {estimate.usd === null
            ? ''
            : `, ${estimate.usd < 0.01 ? 'under $0.01' : `roughly $${estimate.usd.toFixed(2)}`} at list price (a guess from the text length)`}
          . It runs only when you start it.
        </p>
      )}
      {unreadEntries.length > 1 && !running && (
        <div className="mb-3 space-y-1">
          {unreadList.visible.map((e) => (
            <div key={e.id} className="flex items-center justify-between gap-2">
              <p className="text-[11px] text-surface-700 truncate">
                {e.title ?? e.id}
                <span className="text-surface-600">
                  {' '}
                  ·{' '}
                  {[e.publisher, `about ${compactCount(Math.ceil(e.chars / 4))} tokens`]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </p>
              <Button
                variant="ghost"
                size="xs"
                disabled={starting}
                onClick={() => void startRun({ ids: [e.id] })}
              >
                Read this one
              </Button>
            </div>
          ))}
          <ShowMore
            expanded={unreadList.expanded}
            hiddenCount={unreadList.hiddenCount}
            onToggle={unreadList.toggle}
          />
        </div>
      )}
      {error && (
        <p className="flex items-center gap-2 text-[12px] text-red-400 mb-3">
          <AlertCircle className="w-3.5 h-3.5" />
          {error}
        </p>
      )}
      {run.stopped && !running && <p className="text-[12px] text-red-400 mb-3">{run.stopped}</p>}
      {failed.length > 0 && !running && (
        <div className="mb-3 rounded-lg border border-red-500/20 bg-red-500/5 p-2 space-y-1">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[12px] text-red-400">Could not read {pieces(failed.length)}</p>
            <Button
              variant="ghost"
              size="xs"
              disabled={starting}
              onClick={() => void startRun({ ids: failed.map((e) => e.id) })}
            >
              Try again
            </Button>
          </div>
          {failed.slice(0, 3).map((e) => (
            <p key={e.id} className="text-[11px] text-surface-700">
              {e.title ?? e.id}: {e.error}
            </p>
          ))}
        </div>
      )}

      {picks.length === 0 ? (
        <p className="text-[13px] text-surface-700 py-4 text-center">
          {data.entries.length === 0
            ? 'Nothing is filed yet. Fetch a video below, or turn on a channel collector in Settings → Jobs.'
            : running
              ? 'Reading. Picks appear here as each piece finishes.'
              : unread.entries > 0
                ? 'Nothing has been read yet.'
                : 'The pieces filed here had nothing to record.'}
        </p>
      ) : (
        <>
          <div className="flex items-center gap-2 mb-2 flex-wrap">
            <div className="relative flex-1 min-w-[180px]">
              <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-surface-600" />
              <Input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                className="h-8 text-[12px] pl-8"
                placeholder="Search picks: sconce, brass, faucet…"
              />
            </div>
            <div className="flex items-center gap-1">
              {VERDICTS.map((v) => (
                <button
                  key={v.id}
                  type="button"
                  onClick={() => setVerdict(v.id)}
                  className={chipClass(verdict === v.id)}
                >
                  {v.label}
                </button>
              ))}
            </div>
          </div>
          <div className="flex items-center gap-1 flex-wrap mb-3">
            <button
              type="button"
              onClick={() => setCategory('all')}
              className={chipClass(category === 'all')}
            >
              All {searched.length}
            </button>
            {data.categories.map((id) => {
              const count = searched.filter((p) => p.category === id).length;
              if (count === 0 && category !== id) return null;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setCategory(id)}
                  className={chipClass(category === id)}
                >
                  {categoryLabel(id)} {count}
                </button>
              );
            })}
          </div>

          {shown.length === 0 ? (
            <p className="text-[13px] text-surface-700 py-4 text-center">No picks match.</p>
          ) : (
            <div className="space-y-2">
              {list.visible.map((pick) => (
                <PickRow
                  key={`${pick.entryId}:${pick.id}`}
                  pick={pick}
                  showCategory={category === 'all'}
                />
              ))}
              <ShowMore
                expanded={list.expanded}
                hiddenCount={list.hiddenCount}
                onToggle={list.toggle}
                className="mt-1"
              />
            </div>
          )}
        </>
      )}
    </Card>
  );
}

function PickRow({ pick, showCategory }: { pick: Pick; showCategory: boolean }) {
  // The host of a channel is often both the speaker and the publisher.
  const source = [
    pick.who,
    pick.entryTitle,
    pick.publisher === pick.who ? null : pick.publisher,
    pick.reportDate,
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <div className="rounded-lg border border-border/40 bg-surface-100/25 p-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="text-[13px] font-semibold text-surface-950">{pick.name}</span>
            {pick.price && <span className="text-[11px] text-surface-700">{pick.price}</span>}
            <span
              className={`text-[10px] px-1.5 py-0.5 rounded uppercase ${VERDICT_STYLE[pick.verdict]}`}
            >
              {pick.verdict}
            </span>
            <span className="text-[10px] px-1.5 py-0.5 rounded bg-surface-200/50 text-surface-700 uppercase">
              {pick.kind}
            </span>
            {showCategory && (
              <span className="text-[10px] text-surface-600">{categoryLabel(pick.category)}</span>
            )}
          </div>
          {pick.unsure ? (
            <p className="text-[11px] text-surface-600 mt-0.5">
              The captions are unclear about this name.
            </p>
          ) : (
            pick.heard && (
              <p className="text-[11px] text-surface-600 mt-0.5">
                The captions say “{pick.heard}”.
              </p>
            )
          )}
          <p className="text-[12px] text-surface-800 mt-1 leading-relaxed">{pick.note}</p>
          <p className="text-[11px] text-surface-600 mt-1 leading-relaxed italic">“{pick.quote}”</p>
          {source && <p className="text-[11px] text-surface-600 mt-1.5">{source}</p>}
        </div>
        {pick.url && (
          <Button variant="outline" size="xs" asChild className="shrink-0">
            <a href={pick.url} target="_blank" rel="noopener noreferrer">
              <ExternalLink />
              {pick.timestampSec === undefined ? 'Open' : clock(pick.timestampSec)}
            </a>
          </Button>
        )}
      </div>
    </div>
  );
}
