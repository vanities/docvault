// Antigravity chat backend: one chat turn through Google's `agy acp`, with its
// session/update notifications translated into DocVault's chat SSE events (the
// same {type:'text'|'tool_call'|'tool_result'|'done'} shapes the Claude and
// Codex paths emit). Like Codex, the agent uses its own file tools on a view of
// the data folder without credentials, plus DocVault's research tools through
// the same private MCP bridge. Read-only comes from agy's own deny rules
// (antigravity.ts); every request that still reaches DocVault is answered here:
// reads of data-folder files, and read-only commands that pass agent-commands.ts.

import { promises as fs } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { ExecutableChatTool } from '../chat-tool-definitions.js';
import { DATA_DIR, type ModelEffort } from '../data.js';
import { createLogger } from '../logger.js';
import { AcpClient, type AcpAgentRequest } from './acp-client.js';
import { READ_ONLY_PROGRAMS, checkCommand, isAllowedPath } from './agent-commands.js';
import { buildAgentDataView } from './agent-data-view.js';
import {
  ACP_INITIALIZE,
  DOCVAULT_MCP_SERVER,
  antigravityBinary,
  antigravityEnv,
  antigravityHome,
  ensureAgySettings,
  findConfigOption,
  friendlyAntigravityError,
  selectOptionValues,
} from './antigravity.js';
import { openChatToolBridge } from './chat-tool-bridge.js';

const log = createLogger('AntigravityChat');

const MCP_TOOL_PREFIX = `mcp_${DOCVAULT_MCP_SERVER}_`;
/** After a Stop, how long agy gets to end the turn itself before it is killed. */
const CANCEL_GRACE_MS = 5_000;
/**
 * How many times one message may be continued after DocVault refuses a
 * command. The last continuation asks for the answer with no more commands,
 * so a chat message never ends with tool cards and no reply.
 */
const MAX_REFUSAL_CONTINUES = 3;

/** How the view and DocVault's approvals work, appended to DocVault's chat instructions. */
export function workspaceRules(): string {
  return [
    'How this workspace works:',
    "- Your working folder is a read-only view of the owner's DocVault data folder. Each top-level folder in it is a link, so search with `find -L` and `grep -R` (capital R), and list a folder as `ls name/` with the trailing slash.",
    `- DocVault approves only these shell commands: ${READ_ONLY_PROGRAMS.join(', ')}. Run one command per call, with no pipes, redirects, \`&&\`, \`;\`, \`$\` or \`..\`, and no paths outside this folder. Anything else is refused, and file writes are blocked.`,
    '- Read text files with read_file (absolute paths) and PDFs with `pdftotext <file> -` (the final `-` prints the text).',
    '- Cite a document by its path inside this folder, as plain text, never as a file:// link.',
  ].join('\n');
}

/** What DocVault tells agy after a turn ended on a refused command. */
export function refusalFollowUp(reasons: string[], last = false): string {
  const unique = [...new Set(reasons)];
  return [
    `DocVault refused ${unique.length === 1 ? 'a command' : 'some commands'}: ${unique.join('; ')}.`,
    'That was an automatic read-only rule, not the owner.',
    last
      ? 'Run no more commands. Answer the original request now with what you have, and say what you could not check.'
      : 'Continue the original request with the allowed commands and read_file, then answer it.',
  ].join(' ');
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

// ── session/update → chat events ───────────────────────────────────────────

function toolNameOf(update: Record<string, unknown>): string {
  const name = str(update.name) ?? str(update.title) ?? str(update.kind) ?? 'tool';
  // DocVault's own tools arrive as mcp_docvault_research_<tool>; the chat page
  // labels (and charts run_calculation) by the bare name, as on the Claude path.
  return name.startsWith(MCP_TOOL_PREFIX) ? name.slice(MCP_TOOL_PREFIX.length) : name;
}

function toolInputOf(update: Record<string, unknown>): unknown {
  const input = update.rawInput ?? update.args;
  if (!isRecord(input)) return input ?? {};
  // agy adds a one-line summary of its own to every call; it isn't the input.
  const { toolSummary: _summary, ...rest } = input;
  return rest;
}

function contentText(content: unknown): string | undefined {
  if (!Array.isArray(content)) return undefined;
  return content
    .map((c) => (isRecord(c) && isRecord(c.content) ? (str(c.content.text) ?? '') : ''))
    .join('\n');
}

function toolResultOf(update: Record<string, unknown>): unknown {
  const raw = update.rawOutput;
  if (raw !== undefined && typeof raw !== 'string') return raw;
  const text = typeof raw === 'string' ? raw : contentText(update.content);
  if (text === undefined) return null;
  // DocVault's own tools answer in JSON (chatToolResult); agy's answer in prose.
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/**
 * Per-turn translator. agy announces a tool with `tool_call` and finishes it
 * with one or more `tool_call_update`s; the chat page wants exactly one
 * tool_call and one tool_result per call, so the state remembers what it sent.
 */
export function createTurnTranslator() {
  const announced = new Set<string>();
  const settled = new Set<string>();
  return {
    get toolCalls(): number {
      return announced.size;
    },
    translate(params: unknown): object[] {
      const update = isRecord(params) && isRecord(params.update) ? params.update : undefined;
      if (!update) return [];
      switch (update.sessionUpdate) {
        case 'agent_message_chunk': {
          const content = isRecord(update.content) ? update.content : {};
          const text = content.type === 'text' ? str(content.text) : undefined;
          return text ? [{ type: 'text', text }] : [];
        }
        case 'tool_call':
        case 'tool_call_update': {
          const id = str(update.toolCallId);
          if (!id) return [];
          const events: object[] = [];
          if (!announced.has(id)) {
            announced.add(id);
            events.push({
              type: 'tool_call',
              id,
              toolName: toolNameOf(update),
              input: toolInputOf(update),
            });
          }
          const status = str(update.status);
          if ((status === 'completed' || status === 'failed') && !settled.has(id)) {
            settled.add(id);
            events.push({
              type: 'tool_result',
              toolUseId: id,
              result: toolResultOf(update),
              isError: status === 'failed',
            });
          }
          return events;
        }
        default:
          // agent_thought_chunk, plan, usage_update, session_info_update,
          // available_commands_update, current_mode_update, config_option_update:
          // no chat surface for these yet.
          return [];
      }
    },
  };
}

// ── permission requests ────────────────────────────────────────────────────

export interface PermissionContext {
  viewDir: string;
  dataDir: string;
  home: string;
}

function pathsOf(toolCall: Record<string, unknown>): string[] {
  const paths: string[] = [];
  if (Array.isArray(toolCall.locations)) {
    for (const loc of toolCall.locations) {
      const p = isRecord(loc) ? str(loc.path) : undefined;
      if (p) paths.push(p);
    }
  }
  const input = isRecord(toolCall.rawInput) ? toolCall.rawInput : {};
  for (const [key, value] of Object.entries(input)) {
    if (typeof value === 'string' && /path|file|dir/i.test(key)) paths.push(value);
  }
  return paths;
}

function stringField(input: Record<string, unknown>, pattern: RegExp): string | undefined {
  for (const [key, value] of Object.entries(input)) {
    if (typeof value === 'string' && pattern.test(key)) return value;
  }
  return undefined;
}

/**
 * agy asks before every shell command and before reading outside its working
 * folder. Reads and searches of data-folder files are allowed, and so are
 * commands that pass checkCommand. Everything else, including questions agy
 * wants put to the owner, is declined: nobody is there to answer mid-turn.
 */
export function decidePermission(
  params: unknown,
  ctx: PermissionContext
): { decision: 'allow' | 'deny'; reason: string } {
  const toolCall = isRecord(params) && isRecord(params.toolCall) ? params.toolCall : {};
  const kind = str(toolCall.kind);
  if (kind === 'execute') {
    const input = isRecord(toolCall.rawInput) ? toolCall.rawInput : {};
    const command = stringField(input, /^command(line)?$/i);
    if (!command) return { decision: 'deny', reason: 'no command line' };
    const verdict = checkCommand(command, ctx, stringField(input, /^(cwd|directory|workingdir)/i));
    return verdict.ok
      ? { decision: 'allow', reason: 'read-only command' }
      : { decision: 'deny', reason: verdict.reason };
  }
  if (kind !== 'read' && kind !== 'search') {
    return { decision: 'deny', reason: `${kind ?? 'unknown'} actions are not allowed` };
  }
  const paths = pathsOf(toolCall);
  if (paths.length === 0) return { decision: 'deny', reason: 'no path' };
  return paths.every((p) => isAllowedPath(p, ctx))
    ? { decision: 'allow', reason: 'data-folder read' }
    : { decision: 'deny', reason: 'outside the data folder' };
}

export function permissionResponse(
  params: unknown,
  ctx: PermissionContext,
  onRefusal?: (reason: string) => void
): unknown {
  const { decision, reason } = decidePermission(params, ctx);
  if (decision === 'deny') onRefusal?.(reason);
  const options = isRecord(params) && Array.isArray(params.options) ? params.options : [];
  const option = (kind: string) =>
    options.find(
      (o): o is { optionId: string } => isRecord(o) && o.kind === kind && !!str(o.optionId)
    );
  const toolCall = isRecord(params) && isRecord(params.toolCall) ? params.toolCall : {};
  log.info(
    `[permission] ${str(toolCall.name) ?? str(toolCall.title) ?? 'tool'} (${str(toolCall.kind) ?? '?'}) → ${decision}: ${reason}`
  );
  const chosen =
    decision === 'allow'
      ? option('allow_once')
      : (option('reject_once') ?? option('reject_always'));
  return chosen
    ? { outcome: { outcome: 'selected', optionId: chosen.optionId } }
    : { outcome: { outcome: 'cancelled' } };
}

function answerAgentRequest(
  r: AcpAgentRequest,
  ctx: PermissionContext,
  onRefusal: (reason: string) => void
): unknown {
  if (r.method === 'session/request_permission')
    return permissionResponse(r.params, ctx, onRefusal);
  // fs/* and terminal/* were never offered (ACP_INITIALIZE); anything else is unknown.
  return undefined;
}

// ── session options ────────────────────────────────────────────────────────

const THOUGHT_LADDER = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

/** The closest thinking level agy offers for DocVault's effort setting. */
export function pickThoughtLevel(
  effort: ModelEffort | undefined,
  available: string[]
): string | undefined {
  if (!effort || available.length === 0) return undefined;
  const want = THOUGHT_LADDER.indexOf(effort);
  let best: string | undefined;
  let bestDistance = Infinity;
  for (const value of available) {
    const at = THOUGHT_LADDER.indexOf(value.toLowerCase());
    if (at < 0) continue;
    const distance = Math.abs(at - want);
    // Ties go to the lower level: less thinking is the cheaper surprise.
    if (distance < bestDistance) {
      best = value;
      bestDistance = distance;
    }
  }
  return best;
}

async function applySessionOptions(
  client: AcpClient,
  sessionId: string,
  setup: Record<string, unknown>,
  model: string | undefined,
  effort: ModelEffort | undefined
): Promise<void> {
  // 'auto' (offered where agy can sandbox commands) reads outside the working
  // folder without asking; 'default' asks, and DocVault answers.
  const modes = isRecord(setup.modes) ? setup.modes : {};
  const available = Array.isArray(modes.availableModes) ? modes.availableModes : [];
  if (
    str(modes.currentModeId) !== 'default' &&
    available.some((m) => isRecord(m) && m.id === 'default')
  ) {
    await client.request('session/set_mode', { sessionId, modeId: 'default' }, 15_000);
  }

  let options: unknown = setup.configOptions;
  const modelOption = findConfigOption(options, 'model');
  if (model && modelOption) {
    const offered = selectOptionValues(modelOption).map((m) => m.id);
    if (!offered.includes(model)) {
      log.warn(
        `model ${model} is not offered to this account; using ${String(modelOption.currentValue)}`
      );
    } else if (modelOption.currentValue !== model) {
      const res = await client.request<Record<string, unknown>>(
        'session/set_config_option',
        { sessionId, configId: str(modelOption.id) ?? 'model', value: model },
        15_000
      );
      if (isRecord(res) && Array.isArray(res.configOptions)) options = res.configOptions;
    }
  }

  const thought = findConfigOption(options, 'thought_level');
  if (effort && thought) {
    const level = pickThoughtLevel(
      effort,
      selectOptionValues(thought).map((v) => v.id)
    );
    if (level && thought.currentValue !== level) {
      await client.request(
        'session/set_config_option',
        { sessionId, configId: str(thought.id) ?? 'thought_level', value: level },
        15_000
      );
    }
  }
}

/** A data: URL attachment as an ACP image block. */
export function imageBlock(url: string): { type: 'image'; mimeType: string; data: string } | null {
  const match = /^data:(image\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(url);
  return match ? { type: 'image', mimeType: match[1]!, data: match[2]!.replace(/\s/g, '') } : null;
}

// ── one turn ───────────────────────────────────────────────────────────────

export interface AntigravityChatOptions {
  userText: string;
  /** Model from the account's list (e.g. 'gemini-4-neon'); omit for the account default. */
  model?: string;
  effort?: ModelEffort;
  /** DocVault's chat instructions; appended to agy's system prompt for a new session. */
  systemPrompt: string;
  /** Continue an earlier Antigravity session. */
  resumeSessionId?: string;
  images?: { url: string }[];
  signal?: AbortSignal;
  /** Shared app tools; they run in the main process via the private socket. */
  tools?: ExecutableChatTool[];
  send: (event: object) => void;
  /** Test seams. */
  home?: string;
  dataDir?: string;
}

export async function runAntigravityChat(opts: AntigravityChatOptions): Promise<void> {
  const { send } = opts;
  const home = opts.home ?? antigravityHome();
  const dataDir = opts.dataDir ?? DATA_DIR;
  const t0 = Date.now();
  // Same audit line as the Claude and Codex paths: which account pays.
  log.info(
    `[ai-billing] antigravity-chat → Google AI SUBSCRIPTION (agy sign-in) · model=${opts.model ?? 'default'}`
  );

  await ensureAgySettings(home, dataDir);
  const cwd = await buildAgentDataView('docvault-antigravity-view-', dataDir);
  let bridge: Awaited<ReturnType<typeof openChatToolBridge>> | undefined;
  try {
    if (opts.tools?.length) bridge = await openChatToolBridge(opts.tools, opts.signal);
  } catch (error) {
    await fs.rm(cwd, { recursive: true, force: true });
    throw error;
  }

  const translator = createTurnTranslator();
  let finished = false;
  const finish = (extra: Record<string, unknown> = {}): void => {
    if (finished) return;
    finished = true;
    send({ type: 'done', stopReason: 'end_turn', isError: false, ...extra });
  };

  const ctx: PermissionContext = { viewDir: cwd, dataDir, home };
  // agy ends a turn the moment a permission is refused, with no answer, as if
  // the owner had said no. These track that, so the turn can be continued.
  const refusals: string[] = [];
  let answeredSinceRefusal = false;
  const client = new AcpClient({
    command: antigravityBinary(home),
    args: ['acp', '--disable-telemetry'],
    cwd,
    env: antigravityEnv(home),
    label: 'antigravity',
    onNotification: (n) => {
      if (n.method !== 'session/update') return;
      for (const event of translator.translate(n.params)) {
        if ((event as { type?: string }).type === 'text') answeredSinceRefusal = true;
        send(event);
      }
    },
    onRequest: (r) =>
      answerAgentRequest(r, ctx, (reason) => {
        refusals.push(reason);
        answeredSinceRefusal = false;
      }),
  });

  let sessionId: string | undefined;
  let cancelled = false;
  const abort = () => {
    cancelled = true;
    if (sessionId) client.notify('session/cancel', { sessionId });
    setTimeout(() => client.kill(), CANCEL_GRACE_MS).unref?.();
  };
  opts.signal?.addEventListener('abort', abort, { once: true });

  try {
    opts.signal?.throwIfAborted();
    const init = await client.request<Record<string, unknown>>(
      'initialize',
      ACP_INITIALIZE,
      30_000
    );
    const mcpServers = bridge
      ? [
          {
            name: DOCVAULT_MCP_SERVER,
            command: process.execPath,
            args: ['run', fileURLToPath(new URL('./codex-research-mcp.ts', import.meta.url))],
            env: [{ name: 'DOCVAULT_TOOL_SOCKET', value: bridge.socketPath }],
          },
        ]
      : [];

    let setup: Record<string, unknown>;
    let userText = opts.userText;
    if (opts.resumeSessionId) {
      // The instructions appended at creation carry over (verified on agy 1.6.1).
      sessionId = opts.resumeSessionId;
      setup = await client.request('session/resume', { sessionId, cwd, mcpServers }, 60_000);
    } else {
      const caps = isRecord(init.agentCapabilities) ? init.agentCapabilities : {};
      const agyMeta =
        isRecord(caps._meta) && isRecord(caps._meta.antigravity) ? caps._meta.antigravity : {};
      const appends = isRecord(agyMeta.systemPrompt) && agyMeta.systemPrompt.append === true;
      const instructions = `${opts.systemPrompt}\n\n${workspaceRules()}`;
      const meta = {
        antigravity: {
          ...(appends ? { systemPrompt: { append: instructions } } : {}),
          ...(bridge ? { eagerMcpServers: [DOCVAULT_MCP_SERVER] } : {}),
        },
      };
      setup = await client.request('session/new', { cwd, mcpServers, _meta: meta }, 60_000);
      sessionId = str(setup.sessionId);
      if (!sessionId) throw new Error('agy started no session');
      // An older agy without the append extension gets the instructions in the first message.
      if (!appends) userText = `${instructions}\n\n---\n\n${opts.userText}`;
    }
    send({ type: 'session', sessionId });
    await applySessionOptions(client, sessionId, setup, opts.model, opts.effort);

    let prompt: object[] = [
      { type: 'text', text: userText },
      ...(opts.images ?? []).flatMap((img) => {
        const block = imageBlock(img.url);
        return block ? [block] : [];
      }),
    ];
    let inputTokens = 0;
    let outputTokens = 0;
    let stopReason = 'end_turn';
    for (let round = 0; ; round++) {
      refusals.length = 0;
      answeredSinceRefusal = false;
      const result = await client.request<Record<string, unknown>>('session/prompt', {
        sessionId,
        prompt,
      });
      stopReason = str(result?.stopReason) ?? 'end_turn';
      const usage = isRecord(result?.usage) ? result.usage : {};
      inputTokens += Number(usage.inputTokens) || 0;
      outputTokens += Number(usage.outputTokens) || 0;
      const endedOnRefusal =
        refusals.length > 0 && !answeredSinceRefusal && stopReason === 'end_turn';
      if (!endedOnRefusal || cancelled || round >= MAX_REFUSAL_CONTINUES) break;
      log.info(
        `[permission] the turn ended on a refused command; asking agy to continue (${round + 1}/${MAX_REFUSAL_CONTINUES})`
      );
      prompt = [
        { type: 'text', text: refusalFollowUp(refusals, round + 1 === MAX_REFUSAL_CONTINUES) },
      ];
    }
    finish({
      stopReason: stopReason === 'cancelled' ? 'interrupted' : stopReason,
      isError: stopReason === 'cancelled' || stopReason === 'refusal',
      usage: { inputTokens, outputTokens },
    });
  } catch (err) {
    if (cancelled) {
      finish({ isError: true, stopReason: 'interrupted' });
    } else {
      const message = friendlyAntigravityError(err, client.stderrTail);
      log.warn(`antigravity chat failed after ${Date.now() - t0} ms: ${message}`);
      send({ type: 'error', message });
      finish({ isError: true });
    }
  } finally {
    opts.signal?.removeEventListener('abort', abort);
    client.kill();
    await bridge?.close();
    await fs.rm(cwd, { recursive: true, force: true });
    log.info(
      `turn finished in ${Date.now() - t0} ms · tools=${translator.toolCalls}${cancelled ? ' · stopped' : ''}`
    );
  }
}
