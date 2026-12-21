// Models & Chat — every task carries its own explicit model (no global default):
//   • Document parsing & forms — provider + model
//   • Chat backend — Claude, Codex or Antigravity (+ each one's model)
//   • Deep Research — Agent (Claude Code + WebSearch on the subscription) or
//     API (direct web_search; provider + model)
// Credentials (keys, tokens, Codex and Antigravity sign-in) live in the AI Credentials card.
// Model lists load live from each provider's /v1/models (GET /api/models).

import { useCallback, useEffect, useState } from 'react';
import { Bot, Cpu, Newspaper, RefreshCw, Save, Sparkles } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card } from '@/components/ui/card';
import { useToast } from '../../hooks/useToast';
import { API_BASE } from '../../constants';

type Provider = 'anthropic' | 'openai';
type ChatBackend = 'claude' | 'codex' | 'antigravity';
type ModelEffort = 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
interface ModelRef {
  provider: Provider;
  model: string;
  effort?: ModelEffort;
}
interface SettingsData {
  claudeModel?: string;
  assignmentsModel?: string;
  modelRouting?: { parsing?: ModelRef };
  chat?: {
    mode?: 'agent' | 'api';
    apiModel?: ModelRef;
    backend?: ChatBackend;
    claudeEffort?: ModelEffort;
    codexModel?: string;
    codexEffort?: ModelEffort;
    antigravityModel?: string;
    antigravityEffort?: ModelEffort;
  };
  deepResearch?: { mode?: 'agent' | 'api'; agentBackend?: 'claude' | 'codex'; model?: ModelRef };
  dailyNews?: {
    mode?: 'agent' | 'api';
    agentBackend?: 'claude' | 'codex';
    model?: ModelRef;
    title?: string;
    theme?: string;
    headlineImage?: boolean;
    imageModel?: string;
    narration?: { personId?: string; defaultSpeed?: number };
  };
}

/** Player-default speeds offered for narrated editions. */
const NARRATION_SPEEDS = [1, 1.25, 1.5, 1.75, 2, 2.5, 3];

const DEFAULTS: Record<Provider, string> = { anthropic: 'claude-sonnet-4-6', openai: 'gpt-4o' };
const PROVIDERS: Provider[] = ['anthropic', 'openai'];
// Reasoning-effort levels each provider accepts; the server clamps the rest
// per call surface (e.g. the direct Anthropic API has no 'xhigh').
const EFFORTS: Record<Provider, ModelEffort[]> = {
  anthropic: ['low', 'medium', 'high', 'xhigh', 'max'],
  openai: ['minimal', 'low', 'medium', 'high', 'xhigh'],
};
// Antigravity's thinking levels; the server picks the closest one each model offers.
const ANTIGRAVITY_EFFORTS: ModelEffort[] = ['low', 'medium', 'high', 'xhigh'];
const CUSTOM = '__custom__';
const DEFAULT_CLAUDE_MODEL = 'claude-sonnet-4-6';
// Mirrors getDailyNewsConfig() in server/data.ts.
const DEFAULT_IMAGE_MODEL = 'gpt-image-2.5-flare';
const selectClass =
  'w-full text-[13px] bg-surface-100/60 border border-border/40 rounded-lg px-2 py-1.5';

export function ModelsSettingsSection() {
  const { addToast } = useToast();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const [claudeModel, setClaudeModel] = useState(DEFAULT_CLAUDE_MODEL);
  const [assignmentsModel, setAssignmentsModel] = useState(''); // '' = same as chat
  const [parsing, setParsing] = useState<ModelRef>({
    provider: 'anthropic',
    model: DEFAULTS.anthropic,
  });
  const [chatMode, setChatMode] = useState<'agent' | 'api'>('agent');
  const [chatApiModel, setChatApiModel] = useState<ModelRef>({
    provider: 'anthropic',
    model: DEFAULTS.anthropic,
  });
  const [chatBackend, setChatBackend] = useState<ChatBackend>('claude');
  const [claudeEffort, setClaudeEffort] = useState<ModelEffort | ''>('');
  const [codexModel, setCodexModel] = useState('');
  const [codexEffort, setCodexEffort] = useState<ModelEffort | ''>('');
  const [antigravityModel, setAntigravityModel] = useState(''); // '' = account default
  const [antigravityEffort, setAntigravityEffort] = useState<ModelEffort | ''>('');
  const [antigravityAccount, setAntigravityAccount] = useState<{
    plan: string | null;
    models: Array<{ id: string; name: string }>;
    error?: string;
  } | null>(null);
  const [drMode, setDrMode] = useState<'agent' | 'api'>('api');
  const [drAgentBackend, setDrAgentBackend] = useState<'claude' | 'codex'>('claude');
  const [drModel, setDrModel] = useState<ModelRef>({
    provider: 'anthropic',
    model: DEFAULTS.anthropic,
  });
  const [dnMode, setDnMode] = useState<'agent' | 'api'>('api');
  const [dnAgentBackend, setDnAgentBackend] = useState<'claude' | 'codex'>('claude');
  const [dnModel, setDnModel] = useState<ModelRef>({
    provider: 'anthropic',
    model: DEFAULTS.anthropic,
  });
  const [dnTitle, setDnTitle] = useState('');
  const [dnTheme, setDnTheme] = useState('brew');
  const [dnHeadlineImage, setDnHeadlineImage] = useState(false);
  const [dnImageModel, setDnImageModel] = useState(DEFAULT_IMAGE_MODEL);
  const [dnNarrator, setDnNarrator] = useState(''); // personId; '' = narration off
  const [dnSpeed, setDnSpeed] = useState(1);
  const [people, setPeople] = useState<Array<{ id: string; name: string }>>([]);
  const [themes, setThemes] = useState<Array<{ id: string; label: string }>>([]);

  const [modelsByProvider, setModelsByProvider] = useState<Record<Provider, string[]>>({
    anthropic: [],
    openai: [],
  });
  // OpenAI image-generation models (gpt-image-*), listed by the same /api/models call.
  const [openaiImageModels, setOpenaiImageModels] = useState<string[]>([]);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE}/settings`);
      const d: SettingsData = await res.json();
      const anthropicFallback: ModelRef = {
        provider: 'anthropic',
        model: d.claudeModel || DEFAULTS.anthropic,
      };
      setClaudeModel(d.claudeModel || DEFAULT_CLAUDE_MODEL);
      setAssignmentsModel(d.assignmentsModel ?? '');
      setParsing(d.modelRouting?.parsing ?? anthropicFallback);
      setChatMode(d.chat?.mode === 'api' ? 'api' : 'agent');
      setChatApiModel(d.chat?.apiModel ?? anthropicFallback);
      setChatBackend(
        d.chat?.backend === 'codex' || d.chat?.backend === 'antigravity' ? d.chat.backend : 'claude'
      );
      setAntigravityModel(d.chat?.antigravityModel ?? '');
      setAntigravityEffort(d.chat?.antigravityEffort ?? '');
      setClaudeEffort(d.chat?.claudeEffort ?? '');
      setCodexModel(d.chat?.codexModel ?? '');
      setCodexEffort(d.chat?.codexEffort ?? '');
      setDrMode(d.deepResearch?.mode === 'agent' ? 'agent' : 'api');
      setDrAgentBackend(d.deepResearch?.agentBackend === 'codex' ? 'codex' : 'claude');
      setDrModel(d.deepResearch?.model ?? anthropicFallback);
      setDnMode(d.dailyNews?.mode === 'agent' ? 'agent' : 'api');
      setDnAgentBackend(d.dailyNews?.agentBackend === 'codex' ? 'codex' : 'claude');
      setDnModel(d.dailyNews?.model ?? anthropicFallback);
      setDnTitle(d.dailyNews?.title ?? '');
      setDnTheme(d.dailyNews?.theme ?? 'brew');
      setDnHeadlineImage(d.dailyNews?.headlineImage ?? false);
      setDnImageModel(d.dailyNews?.imageModel ?? DEFAULT_IMAGE_MODEL);
      setDnNarrator(d.dailyNews?.narration?.personId ?? '');
      setDnSpeed(d.dailyNews?.narration?.defaultSpeed ?? 1);
    } catch {
      /* ignore */
    } finally {
      setLoading(false);
    }
  }, []);

  const fetchModels = useCallback(
    async (refresh = false) => {
      if (refresh) setRefreshing(true);
      try {
        const results = await Promise.all(
          PROVIDERS.map((p) =>
            fetch(`${API_BASE}/models?provider=${p}${refresh ? '&refresh=1' : ''}`)
              .then((r) => r.json())
              .then((d) => ({
                p,
                models: (d.models as string[]) ?? [],
                imageModels: (d.imageModels as string[]) ?? [],
                source: (d.source as string) ?? 'error',
              }))
              .catch(() => ({
                p,
                models: [] as string[],
                imageModels: [] as string[],
                source: 'error',
              }))
          )
        );
        const byProvider: Record<Provider, string[]> = { anthropic: [], openai: [] };
        for (const { p, models } of results) {
          byProvider[p] = models;
        }
        setModelsByProvider(byProvider);
        setOpenaiImageModels(results.find((r) => r.p === 'openai')?.imageModels ?? []);
        if (refresh) {
          const live = results.filter((r) => r.source === 'live').length;
          addToast(
            live
              ? `Refreshed model lists (${live}/2 live)`
              : 'Refreshed (using cached/fallback lists)',
            live ? 'success' : 'info'
          );
        }
      } finally {
        if (refresh) setRefreshing(false);
      }
    },
    [addToast]
  );

  // The Antigravity model list belongs to the signed-in Google account, so it
  // loads only when that backend is picked (the server caches it 10 minutes).
  useEffect(() => {
    if (chatBackend !== 'antigravity' || antigravityAccount) return;
    void fetch(`${API_BASE}/antigravity/account`)
      .then(async (r) => {
        const d = await r.json();
        if (!r.ok) throw new Error(d.error ?? `HTTP ${r.status}`);
        setAntigravityAccount({ plan: d.plan ?? null, models: d.models ?? [] });
      })
      .catch((err: unknown) =>
        setAntigravityAccount({
          plan: null,
          models: [],
          error: err instanceof Error ? err.message : 'could not load the model list',
        })
      );
  }, [chatBackend, antigravityAccount]);

  useEffect(() => {
    void load();
    void fetchModels();
    void fetch(`${API_BASE}/daily-news/themes`)
      .then((r) => r.json())
      .then((d) => setThemes(d.cycle ? [d.cycle, ...(d.themes ?? [])] : (d.themes ?? [])))
      .catch(() => setThemes([]));
    // People for the narrator dropdown (cloned voices live per person).
    void fetch(`${API_BASE}/health/people`)
      .then((r) => r.json())
      .then((d) => setPeople((d.people as Array<{ id: string; name: string }>) ?? []))
      .catch(() => setPeople([]));
    const onRefresh = () => {
      void load();
      void fetchModels(true);
    };
    window.addEventListener('docvault:models-refresh', onRefresh);
    return () => window.removeEventListener('docvault:models-refresh', onRefresh);
  }, [fetchModels, load]);

  const save = async () => {
    setSaving(true);
    try {
      const res = await fetch(`${API_BASE}/settings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          claudeModel: claudeModel.trim() || DEFAULT_CLAUDE_MODEL,
          assignmentsModel: assignmentsModel.trim(),
          modelRouting: { parsing },
          chat: {
            mode: chatMode,
            apiModel: chatApiModel,
            backend: chatBackend,
            claudeEffort,
            codexModel: codexModel.trim(),
            codexEffort,
            antigravityModel,
            antigravityEffort,
          },
          deepResearch: { mode: drMode, agentBackend: drAgentBackend, model: drModel },
          dailyNews: {
            mode: dnMode,
            agentBackend: dnAgentBackend,
            model: dnModel,
            title: dnTitle.trim(),
            theme: dnTheme,
            headlineImage: dnHeadlineImage,
            imageModel: dnImageModel,
            narration: { personId: dnNarrator, defaultSpeed: dnSpeed },
          },
        }),
      });
      if ((await res.json()).ok) {
        addToast('Models & Chat saved', 'success');
        await load();
      } else {
        addToast('Failed to save', 'error');
      }
    } catch {
      addToast('Failed to save', 'error');
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <Card variant="glass" className="p-6 mb-8">
        <div className="text-center py-4 text-surface-600">Loading…</div>
      </Card>
    );
  }

  const drApiOpenaiFallback = drMode === 'api' && drModel.provider === 'openai';

  return (
    <Card variant="glass" className="p-6 mb-8">
      <div className="flex items-start justify-between gap-2 mb-1">
        <h3 className="text-lg font-semibold text-surface-950 flex items-center gap-2">
          <Cpu className="w-5 h-5" />
          Models &amp; Chat
        </h3>
        <Button
          variant="ghost"
          size="xs"
          onClick={() => void fetchModels(true)}
          disabled={refreshing}
          title="Re-fetch each provider's current model list"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
          {refreshing ? 'Refreshing…' : 'Refresh models'}
        </Button>
      </div>
      <p className="text-[12px] text-surface-600 mb-4">
        Each task uses its own explicit model. PDFs always parse on Anthropic (OpenAI can't read
        PDFs directly). Keys live in the AI Credentials card above.
      </p>

      <div className="space-y-5">
        <ScopeRow
          label="Document parsing & forms"
          value={parsing}
          onChange={setParsing}
          models={modelsByProvider}
        />

        {/* Chat — Agent (subscription) vs API, mirroring Deep Research / Newsstand */}
        <div className="pt-3 border-t border-border/30">
          <label className="flex items-center gap-2 text-[13px] font-medium text-surface-800 mb-1">
            <Bot className="w-4 h-4" />
            Chat
            <span className="font-normal text-surface-500">(how Chat runs)</span>
          </label>
          <select
            value={chatMode}
            onChange={(e) => setChatMode(e.target.value as 'agent' | 'api')}
            className={selectClass}
          >
            <option value="agent">
              Agent — Claude Code / Codex / Antigravity on your subscription (no API billing)
            </option>
            <option value="api">
              API — direct Anthropic call (provider + model, bills credits)
            </option>
          </select>

          {chatMode === 'agent' ? (
            <div className="mt-2 space-y-2">
              {/* backend | model | effort — one row, same shape as ScopeRow */}
              <div className="flex flex-col sm:flex-row sm:items-end gap-2">
                <div className="min-w-0 flex-1">
                  <label className="block text-[11px] text-surface-500 mb-1">
                    Agent (subscription)
                  </label>
                  <select
                    value={chatBackend}
                    onChange={(e) => setChatBackend(e.target.value as ChatBackend)}
                    className={selectClass}
                  >
                    <option value="claude">Claude — Claude Code (Claude sub)</option>
                    <option value="codex">Codex — app-server (OpenAI sub)</option>
                    <option value="antigravity">Antigravity — agy (Google AI sub)</option>
                  </select>
                </div>
                {chatBackend === 'claude' ? (
                  <>
                    <div className="min-w-0 flex-1">
                      <label className="block text-[11px] text-surface-500 mb-1">
                        Claude model
                      </label>
                      <ModelSelect
                        value={claudeModel}
                        onChange={setClaudeModel}
                        models={modelsByProvider.anthropic}
                      />
                    </div>
                    <div className="sm:w-40">
                      <EffortSelect
                        provider="anthropic"
                        value={claudeEffort}
                        onChange={setClaudeEffort}
                      />
                    </div>
                  </>
                ) : chatBackend === 'antigravity' ? (
                  <>
                    <div className="min-w-0 flex-1">
                      <label className="block text-[11px] text-surface-500 mb-1">
                        Antigravity model
                      </label>
                      <select
                        value={antigravityModel}
                        onChange={(e) => setAntigravityModel(e.target.value)}
                        className={selectClass}
                      >
                        <option value="">Account default</option>
                        {antigravityModel &&
                          !antigravityAccount?.models.some((m) => m.id === antigravityModel) && (
                            <option value={antigravityModel}>{antigravityModel}</option>
                          )}
                        {antigravityAccount?.models.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="sm:w-40">
                      <EffortSelect
                        efforts={ANTIGRAVITY_EFFORTS}
                        label="Thinking"
                        value={antigravityEffort}
                        onChange={setAntigravityEffort}
                      />
                    </div>
                  </>
                ) : (
                  <>
                    <div className="min-w-0 flex-1">
                      <label className="block text-[11px] text-surface-500 mb-1">
                        Codex model (optional)
                      </label>
                      <Input
                        type="text"
                        value={codexModel}
                        onChange={(e) => setCodexModel(e.target.value)}
                        placeholder="blank = codex default"
                        className="text-[13px] font-mono"
                      />
                    </div>
                    <div className="sm:w-40">
                      <EffortSelect
                        provider="openai"
                        value={codexEffort}
                        onChange={setCodexEffort}
                      />
                    </div>
                  </>
                )}
              </div>
              <p className="text-[11px] text-surface-600 leading-relaxed">
                {chatBackend === 'codex'
                  ? 'Runs codex on your ChatGPT subscription with native tools — no API billing. Sign in via AI Credentials.'
                  : chatBackend === 'antigravity'
                    ? `Runs Google's Antigravity agent on your Google AI subscription, read-only, with its own file and web tools plus DocVault's research tools. Install and sign in via AI Credentials.${
                        antigravityAccount?.plan ? ` Plan: ${antigravityAccount.plan}.` : ''
                      }${antigravityAccount?.error ? ` (${antigravityAccount.error})` : ''}`
                    : 'Runs Claude Code on your Claude subscription with DocVault tools — no API billing. Uses the OAuth token from AI Credentials.'}
              </p>
            </div>
          ) : (
            <div className="mt-2">
              <ScopeRow
                label="Chat model"
                value={chatApiModel}
                onChange={setChatApiModel}
                models={modelsByProvider}
              />
              {chatApiModel.provider === 'openai' && (
                <p className="text-[11px] text-amber-500/90 mt-1">
                  API-mode chat runs on Anthropic for now — an OpenAI pick falls back to a Claude
                  model. For OpenAI, use the Codex agent above.
                </p>
              )}
              <p className="text-[11px] text-surface-600 leading-relaxed mt-1">
                Direct Anthropic Messages API call — same DocVault tools, but BILLS API credits (not
                your subscription).
              </p>
            </div>
          )}
        </div>

        {/* Assignment check-ins always run the Claude agent, whatever chat uses */}
        <div className="pt-3 border-t border-border/30">
          <label className="flex items-center gap-2 text-[13px] font-medium text-surface-800 mb-1">
            <Bot className="w-4 h-4" />
            Assignments
            <span className="font-normal text-surface-500">(how check-ins run)</span>
          </label>
          <select
            value={assignmentsModel}
            onChange={(e) => setAssignmentsModel(e.target.value)}
            className={selectClass}
          >
            <option value="">Same as the chat Claude model</option>
            {assignmentsModel && !modelsByProvider.anthropic.includes(assignmentsModel) && (
              <option value={assignmentsModel}>{assignmentsModel}</option>
            )}
            {modelsByProvider.anthropic.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
          <p className="text-[11px] text-surface-600 leading-relaxed mt-1">
            Check-ins run Claude Code on your subscription; this picks their model without changing
            chat.
          </p>
        </div>

        {/* Deep Research engine */}
        <div className="pt-3 border-t border-border/30">
          <label className="flex items-center gap-2 text-[13px] font-medium text-surface-800 mb-1">
            <Sparkles className="w-4 h-4" />
            Deep Research
            <span className="font-normal text-surface-500">(how research runs)</span>
          </label>
          <select
            value={drMode}
            onChange={(e) => setDrMode(e.target.value as 'agent' | 'api')}
            className={selectClass}
          >
            <option value="api">API — direct web_search call (provider + model)</option>
            <option value="agent">Agent — Claude Code + WebSearch on your subscription</option>
          </select>
          {drMode === 'api' ? (
            <div className="mt-2">
              <ScopeRow
                label="Research model"
                value={drModel}
                onChange={setDrModel}
                models={modelsByProvider}
              />
              {drApiOpenaiFallback && (
                <p className="text-[11px] text-amber-500/90 mt-1">
                  Native web search is Anthropic-only for now — an OpenAI pick falls back to a
                  Claude model until per-provider search is wired.
                </p>
              )}
            </div>
          ) : (
            <div className="mt-2 space-y-2">
              {/* One row: backend | model | effort — same shape as the API-mode row. */}
              <div className="flex flex-col sm:flex-row sm:items-end gap-2">
                <div className="min-w-0 flex-1">
                  <label className="block text-[11px] text-surface-500 mb-1">
                    Agent (subscription)
                  </label>
                  <select
                    value={drAgentBackend}
                    onChange={(e) => {
                      const backend = e.target.value as 'claude' | 'codex';
                      setDrAgentBackend(backend);
                      // Keep the scope's ModelRef coherent with the backend's provider.
                      const provider: Provider = backend === 'codex' ? 'openai' : 'anthropic';
                      if (drModel.provider !== provider) {
                        setDrModel({
                          provider,
                          model: DEFAULTS[provider],
                          ...(drModel.effort ? { effort: drModel.effort } : {}),
                        });
                      }
                    }}
                    className={selectClass}
                  >
                    <option value="claude">Claude — Claude Code + WebSearch (Claude sub)</option>
                    <option value="codex">Codex — app-server + web_search (OpenAI sub)</option>
                  </select>
                </div>
                <div className="min-w-0 flex-[2]">
                  <AgentModelRow
                    backend={drAgentBackend}
                    value={drModel}
                    onChange={setDrModel}
                    models={modelsByProvider}
                  />
                </div>
              </div>
              <p className="text-[11px] text-surface-600 leading-relaxed">
                {drAgentBackend === 'codex'
                  ? 'Runs codex with web search on your OpenAI/ChatGPT subscription — an agentic loop, no API billing. Sign in via AI Credentials.'
                  : 'Runs Claude Code with WebSearch on your Claude subscription — an agentic loop (search → read → iterate), no API billing. Uses the OAuth token from AI Credentials.'}
              </p>
            </div>
          )}
        </div>

        {/* Newsstand engine — same three-way choice as Deep Research, but no
            web search (it synthesizes your own data), so any provider works. */}
        <div className="pt-3 border-t border-border/30">
          <label className="flex items-center gap-2 text-[13px] font-medium text-surface-800 mb-1">
            <Newspaper className="w-4 h-4" />
            Newsstand
            <span className="font-normal text-surface-500">(how the newspaper is written)</span>
          </label>
          <select
            value={dnMode}
            onChange={(e) => setDnMode(e.target.value as 'agent' | 'api')}
            className={selectClass}
          >
            <option value="api">API — direct call (provider + model)</option>
            <option value="agent">Agent — Claude Code or Codex on your subscription</option>
          </select>
          {dnMode === 'api' ? (
            <div className="mt-2">
              <ScopeRow
                label="Edition model"
                value={dnModel}
                onChange={setDnModel}
                models={modelsByProvider}
              />
              <p className="text-[11px] text-surface-500 mt-1">
                Newsstand synthesizes your own data (no web search), so any provider works here.
              </p>
            </div>
          ) : (
            <div className="mt-2 space-y-2">
              {/* One row: backend | model | effort — same shape as the API-mode row. */}
              <div className="flex flex-col sm:flex-row sm:items-end gap-2">
                <div className="min-w-0 flex-1">
                  <label className="block text-[11px] text-surface-500 mb-1">
                    Agent (subscription)
                  </label>
                  <select
                    value={dnAgentBackend}
                    onChange={(e) => {
                      const backend = e.target.value as 'claude' | 'codex';
                      setDnAgentBackend(backend);
                      // Keep the scope's ModelRef coherent with the backend's provider.
                      const provider: Provider = backend === 'codex' ? 'openai' : 'anthropic';
                      if (dnModel.provider !== provider) {
                        setDnModel({
                          provider,
                          model: DEFAULTS[provider],
                          ...(dnModel.effort ? { effort: dnModel.effort } : {}),
                        });
                      }
                    }}
                    className={selectClass}
                  >
                    <option value="claude">Claude — Claude Code (Claude sub)</option>
                    <option value="codex">Codex — app-server (OpenAI sub)</option>
                  </select>
                </div>
                <div className="min-w-0 flex-[2]">
                  <AgentModelRow
                    backend={dnAgentBackend}
                    value={dnModel}
                    onChange={setDnModel}
                    models={modelsByProvider}
                  />
                </div>
              </div>
              <p className="text-[11px] text-surface-600 leading-relaxed">
                Runs on your subscription (no API billing). API mode is recommended for the
                unattended morning run — a stored API key doesn't expire like an OAuth session.
              </p>
            </div>
          )}
          <div className="mt-3">
            <label className="block text-[11px] text-surface-500 mb-1">Theme (house style)</label>
            <select
              value={dnTheme}
              onChange={(e) => setDnTheme(e.target.value)}
              className={selectClass}
            >
              {(themes.length ? themes : [{ id: 'brew', label: 'Morning Brew' }]).map((t) => (
                <option key={t.id} value={t.id}>
                  {t.label}
                </option>
              ))}
            </select>
            {dnTheme === 'cycle' && (
              <p className="text-[11px] text-surface-500 mt-1">
                Each day&apos;s edition uses the next house style, rotating through them all across
                the week.
              </p>
            )}
          </div>
          <div className="mt-3">
            <label className="block text-[11px] text-surface-500 mb-1">Masthead title</label>
            <Input
              type="text"
              value={dnTitle}
              onChange={(e) => setDnTitle(e.target.value)}
              placeholder="The DocVault Dispatch"
              className="text-[13px]"
            />
          </div>
          {/* Narration — who reads the paper, and the player's default speed. */}
          <div className="mt-3 flex flex-col sm:flex-row sm:items-end gap-2">
            <div className="min-w-0 flex-1">
              <label className="block text-[11px] text-surface-500 mb-1">
                Narrator (cloned voice)
              </label>
              <select
                value={dnNarrator}
                onChange={(e) => setDnNarrator(e.target.value)}
                className={selectClass}
              >
                <option value="">Off — no narration</option>
                {people.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="sm:w-36">
              <label className="block text-[11px] text-surface-500 mb-1">Default speed</label>
              <select
                value={String(dnSpeed)}
                onChange={(e) => setDnSpeed(Number(e.target.value))}
                className={selectClass}
              >
                {NARRATION_SPEEDS.map((s) => (
                  <option key={s} value={s}>
                    {s}×
                  </option>
                ))}
              </select>
            </div>
          </div>
          <p className="text-[11px] text-surface-500 mt-1">
            Narrated editions play at this speed by default. The narrator&apos;s voice comes from
            their reference clips (Health → person → Voice).
          </p>
          <div className="mt-3 flex items-center justify-between gap-3">
            <div>
              <label className="block text-[12px] font-medium text-surface-800">
                Headline image
              </label>
              <p className="text-[11px] text-surface-500">
                Generate an AI hero image per edition, matched to the theme (OpenAI · costs per
                image).
              </p>
            </div>
            <button
              type="button"
              onClick={() => setDnHeadlineImage(!dnHeadlineImage)}
              className={`relative w-10 h-5 rounded-full flex-shrink-0 transition-colors ${dnHeadlineImage ? 'bg-violet-500' : 'bg-surface-400'}`}
            >
              <span
                className="absolute top-0.5 w-4 h-4 rounded-full bg-white shadow transition-transform"
                style={{ left: dnHeadlineImage ? 22 : 2 }}
              />
            </button>
          </div>
          {dnHeadlineImage && (
            <div className="mt-2">
              <label className="block text-[11px] text-surface-500 mb-1">
                Image model (OpenAI)
              </label>
              <ModelSelect
                value={dnImageModel}
                onChange={setDnImageModel}
                models={openaiImageModels}
              />
              <p className="text-[11px] text-surface-500 mt-1">
                Every image model your OpenAI account can use, listed live. Defaults to{' '}
                {DEFAULT_IMAGE_MODEL}; if the chosen model fails, the edition falls back to
                gpt-image-2.
              </p>
            </div>
          )}
        </div>

        <Button onClick={save} size="sm" disabled={saving}>
          <Save className="w-4 h-4" />
          {saving ? 'Saving…' : 'Save'}
        </Button>
      </div>
    </Card>
  );
}

/**
 * Reasoning-effort dropdown. '' = the provider's default (the param is simply
 * not sent). Lists only the levels the given provider understands.
 */
function EffortSelect({
  provider,
  efforts,
  value,
  onChange,
  label = 'Effort',
}: {
  provider?: Provider;
  /** Levels to offer instead of the provider's list. */
  efforts?: ModelEffort[];
  value: ModelEffort | '';
  onChange: (v: ModelEffort | '') => void;
  label?: string;
}) {
  return (
    <div>
      <label className="block text-[11px] text-surface-500 mb-1">{label}</label>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value as ModelEffort | '')}
        className={selectClass}
        title="How much reasoning/thinking the model applies — higher is smarter but slower and costlier"
      >
        <option value="">Default</option>
        {(efforts ?? EFFORTS[provider ?? 'anthropic']).map((e) => (
          <option key={e} value={e}>
            {e}
          </option>
        ))}
      </select>
    </div>
  );
}

/**
 * Model + effort row for the agent (subscription) engines. The provider is
 * implied by the chosen backend (claude → Anthropic, codex → OpenAI); every
 * change rewrites the scope's ModelRef so it stays coherent with the backend.
 */
function AgentModelRow({
  backend,
  value,
  onChange,
  models,
}: {
  backend: 'claude' | 'codex';
  value: ModelRef;
  onChange: (v: ModelRef) => void;
  models: Record<Provider, string[]>;
}) {
  const provider: Provider = backend === 'codex' ? 'openai' : 'anthropic';
  const model = value.provider === provider ? value.model : DEFAULTS[provider];
  return (
    <div className="flex flex-col sm:flex-row gap-2">
      <div className="flex-1">
        <label className="block text-[11px] text-surface-500 mb-1">
          {backend === 'codex' ? 'Codex model' : 'Claude model'}
        </label>
        <ModelSelect
          value={model}
          onChange={(m) =>
            onChange({ provider, model: m, ...(value.effort ? { effort: value.effort } : {}) })
          }
          models={models[provider]}
        />
      </div>
      <div className="sm:w-40">
        <EffortSelect
          provider={provider}
          value={value.effort ?? ''}
          onChange={(effort) =>
            onChange(effort ? { provider, model, effort } : { provider, model })
          }
        />
      </div>
    </div>
  );
}

/** Anthropic-only model dropdown (live list + Custom…). For Claude chat model. */
function ModelSelect({
  value,
  onChange,
  models,
}: {
  value: string;
  onChange: (v: string) => void;
  models: string[];
}) {
  const [custom, setCustom] = useState(false);
  if (custom) {
    return (
      <Input
        type="text"
        autoFocus
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={DEFAULT_CLAUDE_MODEL}
        className="text-[13px] font-mono"
      />
    );
  }
  return (
    <select
      value={value}
      onChange={(e) => {
        if (e.target.value === CUSTOM) {
          setCustom(true);
          return;
        }
        onChange(e.target.value);
      }}
      className={`${selectClass} font-mono`}
    >
      {!models.includes(value) && value && <option value={value}>{value}</option>}
      {models.map((m) => (
        <option key={m} value={m}>
          {m}
        </option>
      ))}
      <option value={CUSTOM}>Custom…</option>
    </select>
  );
}

function ScopeRow({
  label,
  value,
  onChange,
  models,
}: {
  label: string;
  value: ModelRef;
  onChange: (v: ModelRef) => void;
  models: Record<Provider, string[]>;
}) {
  const [custom, setCustom] = useState(false);
  // Reset custom mode when the provider changes (model resets to a default).
  useEffect(() => {
    setCustom(false);
  }, [value.provider]);

  const list = models[value.provider] ?? [];
  const knownValue = list.includes(value.model);

  return (
    <div className="flex flex-col sm:flex-row sm:items-end gap-2">
      <div className="flex-1">
        <label className="block text-[13px] font-medium text-surface-800 mb-1">{label}</label>
        <select
          value={value.provider}
          onChange={(e) => {
            const provider = e.target.value as Provider;
            onChange({ provider, model: DEFAULTS[provider] });
          }}
          className={selectClass}
        >
          <option value="anthropic">Anthropic (Claude)</option>
          <option value="openai">OpenAI</option>
        </select>
      </div>
      <div className="flex-1">
        <label className="block text-[11px] text-surface-500 mb-1">Model</label>
        <select
          value={custom ? CUSTOM : value.model}
          onChange={(e) => {
            if (e.target.value === CUSTOM) {
              setCustom(true);
              return;
            }
            setCustom(false);
            onChange({ ...value, model: e.target.value });
          }}
          className={`${selectClass} font-mono`}
        >
          {!knownValue && value.model && !custom && (
            <option value={value.model}>{value.model}</option>
          )}
          {list.map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
          <option value={CUSTOM}>Custom…</option>
        </select>
        {custom && (
          <Input
            type="text"
            autoFocus
            value={value.model}
            onChange={(e) => onChange({ ...value, model: e.target.value })}
            placeholder="model id, e.g. gpt-4o-mini"
            className="text-[13px] font-mono mt-1.5"
          />
        )}
      </div>
      <div className="sm:w-36">
        <EffortSelect
          provider={value.provider}
          value={value.effort ?? ''}
          onChange={(effort) =>
            onChange(
              effort ? { ...value, effort } : { provider: value.provider, model: value.model }
            )
          }
        />
      </div>
    </div>
  );
}
