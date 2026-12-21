// A scripted fake `agy` over real stdio and a temp vault of synthetic files;
// no inference, credentials or user data.
import { afterAll, beforeEach, describe, expect, test, vi } from 'vite-plus/test';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { RESEARCH_CHAT_TOOLS, type ExecutableChatTool } from '../chat-tool-definitions.js';

const fixture = vi.hoisted(() => ({ root: `/tmp/docvault-antigravity-chat-test-${Date.now()}` }));
vi.mock('../data.js', () => ({ DATA_DIR: `${fixture.root}/data` }));
vi.mock('../logger.js', () => ({
  createLogger: () => ({
    info: () => {},
    warn: () => {},
    error: () => {},
    debug: () => {},
    timer: () => () => 0,
  }),
}));

const {
  createTurnTranslator,
  decidePermission,
  imageBlock,
  permissionResponse,
  pickThoughtLevel,
  refusalFollowUp,
  runAntigravityChat,
  workspaceRules,
} = await import('./antigravity-chat.js');

const dataDir = `${fixture.root}/data`;
const home = `${fixture.root}/home`;
afterAll(() => fs.rm(fixture.root, { recursive: true, force: true }));

describe('turn translator', () => {
  const update = (u: Record<string, unknown>) => ({ sessionId: 's', update: u });

  test('streams text and pairs each tool call with one result', () => {
    const t = createTurnTranslator();
    expect(
      t.translate(
        update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Hi' } })
      )
    ).toEqual([{ type: 'text', text: 'Hi' }]);
    const call = {
      toolCallId: 'c1',
      name: 'mcp_docvault_research_run_calculation',
      kind: 'other',
      rawInput: { code: 'return 6*7', toolSummary: 'Run calculation' },
    };
    expect(
      t.translate(update({ sessionUpdate: 'tool_call', status: 'in_progress', ...call }))
    ).toEqual([
      { type: 'tool_call', id: 'c1', toolName: 'run_calculation', input: { code: 'return 6*7' } },
    ]);
    const done = {
      sessionUpdate: 'tool_call_update',
      status: 'completed',
      ...call,
      rawOutput: '{"result":42}',
    };
    expect(t.translate(update(done))).toEqual([
      { type: 'tool_result', toolUseId: 'c1', result: { result: 42 }, isError: false },
    ]);
    expect(t.translate(update(done))).toEqual([]);
    expect(t.toolCalls).toBe(1);
  });

  test('a call first seen as failed still yields both events, with prose output', () => {
    const t = createTurnTranslator();
    expect(
      t.translate(
        update({
          sessionUpdate: 'tool_call_update',
          toolCallId: 'c2',
          name: 'write_file',
          status: 'failed',
          content: [{ type: 'content', content: { type: 'text', text: 'Permission denied' } }],
        })
      )
    ).toEqual([
      { type: 'tool_call', id: 'c2', toolName: 'write_file', input: {} },
      { type: 'tool_result', toolUseId: 'c2', result: 'Permission denied', isError: true },
    ]);
  });

  test('ignores updates with no chat surface', () => {
    const t = createTurnTranslator();
    for (const sessionUpdate of [
      'agent_thought_chunk',
      'usage_update',
      'session_info_update',
      'plan',
    ]) {
      expect(t.translate(update({ sessionUpdate }))).toEqual([]);
    }
    expect(t.translate(null)).toEqual([]);
  });
});

describe('permission requests', () => {
  const ctx = { viewDir: '/tmp/view', dataDir: '/data', home: '/data/.antigravity' };
  const options = [
    { optionId: 'yes', kind: 'allow_once' },
    { optionId: 'no', kind: 'reject_once' },
  ];
  const read = (kind: string, p: string) => ({
    toolCall: { kind, locations: [{ path: p }] },
    options,
  });
  const run = (commandLine: string) => ({
    toolCall: { kind: 'execute', name: 'run_command', rawInput: { CommandLine: commandLine } },
    options,
  });

  test.each([
    ['read', '/tmp/view/acme/statement.pdf', 'allow'],
    ['search', '/data/acme', 'allow'],
    ['search', '/data', 'deny'],
    ['read', '/data/.docvault-settings.json', 'deny'],
    ['read', '/data/.antigravity/.gemini/antigravity-cli/token', 'deny'],
    ['read', '/tmp/view/../../etc/passwd', 'deny'],
    ['read', '/proc/1/environ', 'deny'],
    ['edit', '/tmp/view/acme/notes.txt', 'deny'],
  ])('%s %s → %s', (kind, p, expected) => {
    expect(decidePermission(read(kind, p), ctx).decision).toBe(expected);
  });

  test.each([
    ['find -L . -name statement.pdf', 'allow'],
    ['grep -R balance acme', 'allow'],
    ['pdftotext acme/2026/statement.pdf -', 'allow'],
    ['ls > listing.txt', 'deny'],
    ['cat acme/../.docvault-settings.json', 'deny'],
    ['grep -r token /data', 'deny'],
    ['rm -rf acme', 'deny'],
  ])('command %s → %s', (commandLine, expected) => {
    expect(decidePermission(run(commandLine), ctx).decision).toBe(expected);
  });

  test('a read with no path, a command with no line, or a question is declined', () => {
    expect(decidePermission({ toolCall: { kind: 'read' } }, ctx).decision).toBe('deny');
    expect(decidePermission({ toolCall: { kind: 'execute', rawInput: {} } }, ctx).decision).toBe(
      'deny'
    );
    expect(
      decidePermission({ toolCall: { kind: 'other', title: 'Ask the user' } }, ctx).decision
    ).toBe('deny');
  });

  test('answers with the matching option, reports refusals, or cancels with no option', () => {
    const refused: string[] = [];
    expect(
      permissionResponse(read('read', '/data/acme/a.txt'), ctx, (r) => refused.push(r))
    ).toEqual({
      outcome: { outcome: 'selected', optionId: 'yes' },
    });
    expect(permissionResponse(run('ls | head'), ctx, (r) => refused.push(r))).toEqual({
      outcome: { outcome: 'selected', optionId: 'no' },
    });
    expect(refused).toEqual([expect.stringMatching(/shell syntax/)]);
    expect(permissionResponse({ toolCall: { kind: 'edit' }, options: [] }, ctx)).toEqual({
      outcome: { outcome: 'cancelled' },
    });
  });
});

describe('instructions', () => {
  test('the workspace rules name every approved command and the link-following flags', () => {
    const rules = workspaceRules();
    for (const program of ['ls', 'find', 'grep', 'pdftotext']) expect(rules).toContain(program);
    expect(rules).toContain('find -L');
    expect(rules).toContain('grep -R');
  });

  test('a refusal follow-up explains the rule, and the last one asks for the answer', () => {
    expect(refusalFollowUp(['rule A', 'rule A'])).toMatch(/^DocVault refused a command: rule A\./);
    expect(refusalFollowUp(['rule A'])).toMatch(/Continue the original request/);
    expect(refusalFollowUp(['rule A'], true)).toMatch(/Run no more commands/);
  });
});

describe('session options', () => {
  test('picks the closest thinking level, lower on ties', () => {
    expect(pickThoughtLevel('high', ['low', 'medium', 'high', 'xhigh'])).toBe('high');
    expect(pickThoughtLevel('max', ['low', 'medium', 'high', 'xhigh'])).toBe('xhigh');
    expect(pickThoughtLevel('minimal', ['low', 'high'])).toBe('low');
    expect(pickThoughtLevel('medium', ['low', 'high'])).toBe('low');
    expect(pickThoughtLevel('xhigh', ['Low', 'High'])).toBe('High');
    expect(pickThoughtLevel(undefined, ['low'])).toBeUndefined();
    expect(pickThoughtLevel('high', ['turbo'])).toBeUndefined();
  });

  test('turns data: URL images into ACP image blocks', () => {
    expect(imageBlock('data:image/png;base64,iVBOR\nw0K')).toEqual({
      type: 'image',
      mimeType: 'image/png',
      data: 'iVBORw0K',
    });
    expect(imageBlock('https://example.com/a.png')).toBeNull();
    expect(imageBlock('data:text/plain;base64,aGk=')).toBeNull();
  });
});

// The fake agy answers like agy 1.6.1 and logs every message it receives (plus
// its cwd listing and env names). Each prompt asks one permission question:
// by default a read outside the vault, then it answers. With a
// "silent-refusal" marker file it asks to run `cat ../x` and, once refused,
// ends the turn with no answer the way agy does; the next prompt answers.
const FAKE_AGY = (runtime: string) => `#!${runtime}
const fs = require('node:fs');
const readline = require('node:readline');
const logFile = process.env.HOME + '/received.jsonl';
const silent = fs.existsSync(process.env.HOME + '/silent-refusal');
const log = (m) => fs.appendFileSync(logFile, JSON.stringify(m) + '\\n');
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n');
const up = (u) => send({ method: 'session/update', params: { sessionId: 'sess-1', update: u } });
const options = (model) => [
  { id: 'model', category: 'model', type: 'select', currentValue: model,
    options: [{ value: 'model-a', name: 'A' }, { value: 'model-b', name: 'B' }] },
  { id: 'thought_level', category: 'thought_level', type: 'select', currentValue: 'high',
    options: [{ value: 'low' }, { value: 'medium' }, { value: 'high' }] },
];
const modes = { currentModeId: 'default', availableModes: [{ id: 'default' }, { id: 'plan' }] };
let promptId;
let prompts = 0;
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line);
  if (m.method === undefined) {
    log({ answer: m });
    if (silent) {
      up({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'failed', rawOutput: 'user denied permission' });
      return send({ id: promptId, result: { stopReason: 'end_turn', usage: { inputTokens: 7, outputTokens: 1 } } });
    }
    up({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed', rawOutput: 'Balance: $1,234.56' });
    up({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Acme balance is $1,234.56.' } });
    return send({ id: promptId, result: { stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 5 } } });
  }
  log({ method: m.method, params: m.params, cwdEntries: fs.readdirSync(process.cwd()).sort(), envNames: Object.keys(process.env).sort() });
  switch (m.method) {
    case 'initialize':
      return send({ id: m.id, result: { protocolVersion: 1, agentCapabilities: { _meta: { antigravity: { systemPrompt: { append: true } } } } } });
    case 'session/new':
      return send({ id: m.id, result: { sessionId: 'sess-1', modes, configOptions: options('model-a') } });
    case 'session/resume':
      return send({ id: m.id, result: { modes, configOptions: options('model-b') } });
    case 'session/set_config_option':
      return send({ id: m.id, result: { configOptions: options(m.params.configId === 'model' ? m.params.value : 'model-b') } });
    case 'session/prompt':
      promptId = m.id;
      prompts += 1;
      if (silent && prompts > 1) {
        up({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Recovered answer.' } });
        return send({ id: m.id, result: { stopReason: 'end_turn', usage: { inputTokens: 3, outputTokens: 2 } } });
      }
      if (silent) {
        up({ sessionUpdate: 'tool_call', toolCallId: 't1', name: 'run_command', kind: 'execute', status: 'pending', rawInput: { CommandLine: 'cat ../x' } });
        return send({ id: 'perm-1', method: 'session/request_permission', params: { sessionId: 'sess-1',
          toolCall: { toolCallId: 't1', kind: 'execute', rawInput: { CommandLine: 'cat ../x' } },
          options: [{ optionId: 'allow', kind: 'allow_once' }, { optionId: 'reject', kind: 'reject_once' }] } });
      }
      up({ sessionUpdate: 'tool_call', toolCallId: 't1', name: 'read_file', kind: 'read', status: 'in_progress', rawInput: { Path: 'acme/statement.txt' } });
      return send({ id: 'perm-1', method: 'session/request_permission', params: { sessionId: 'sess-1',
        toolCall: { toolCallId: 't9', kind: 'read', locations: [{ path: '/etc/passwd' }] },
        options: [{ optionId: 'allow', kind: 'allow_once' }, { optionId: 'reject', kind: 'reject_once' }] } });
    default:
      return send({ id: m.id, error: { code: -32601, message: 'unknown' } });
  }
});
`;

async function received(): Promise<Array<Record<string, any>>> {
  const text = await fs.readFile(`${home}/received.jsonl`, 'utf8');
  return text
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l));
}

describe('runAntigravityChat', () => {
  beforeEach(async () => {
    await fs.rm(fixture.root, { recursive: true, force: true });
    await fs.mkdir(`${dataDir}/acme`, { recursive: true });
    await fs.writeFile(`${dataDir}/acme/statement.txt`, 'Acme Bank. Balance: $1,234.56.');
    await fs.writeFile(`${dataDir}/.docvault-settings.json`, '{"synthetic":true}');
    await fs.mkdir(`${home}/.local/bin`, { recursive: true });
    await fs.writeFile(`${home}/.local/bin/agy`, FAKE_AGY(process.execPath), { mode: 0o755 });
  });

  const tools: ExecutableChatTool[] = RESEARCH_CHAT_TOOLS.map((d) => ({
    ...d,
    execute: async () => ({ synthetic: true }),
  }));

  test('runs a new session read-only, with the chosen model and DocVault tools', async () => {
    process.env.DOCVAULT_MASTER_KEY = 'synthetic-master-key';
    const events: Array<Record<string, unknown>> = [];
    try {
      await runAntigravityChat({
        userText: 'What is the Acme balance?',
        systemPrompt: 'Synthetic DocVault instructions',
        model: 'model-b',
        effort: 'medium',
        tools,
        home,
        dataDir,
        send: (e) => events.push(e as Record<string, unknown>),
      });
    } finally {
      delete process.env.DOCVAULT_MASTER_KEY;
    }

    expect(events).toEqual([
      { type: 'session', sessionId: 'sess-1' },
      {
        type: 'tool_call',
        id: 't1',
        toolName: 'read_file',
        input: { Path: 'acme/statement.txt' },
      },
      { type: 'tool_result', toolUseId: 't1', result: 'Balance: $1,234.56', isError: false },
      { type: 'text', text: 'Acme balance is $1,234.56.' },
      {
        type: 'done',
        stopReason: 'end_turn',
        isError: false,
        usage: { inputTokens: 10, outputTokens: 5 },
      },
    ]);

    const log = await received();
    const byMethod = (method: string) => log.filter((m) => m.method === method);
    const created = byMethod('session/new')[0]!;
    const appended = created.params._meta.antigravity.systemPrompt.append as string;
    expect(appended.startsWith('Synthetic DocVault instructions\n\n')).toBe(true);
    expect(appended).toContain(workspaceRules());
    expect(created.params._meta.antigravity.eagerMcpServers).toEqual(['docvault_research']);
    expect(created.params.mcpServers[0]).toMatchObject({ name: 'docvault_research' });
    // The view lists the vault but not its credentials.
    expect(created.cwdEntries).toEqual(['acme']);
    expect(created.envNames).not.toContain('DOCVAULT_MASTER_KEY');
    expect(byMethod('session/set_config_option').map((m) => m.params.value)).toEqual([
      'model-b',
      'medium',
    ]);
    expect(byMethod('session/prompt')).toHaveLength(1);
    expect(byMethod('session/prompt')[0]!.params.prompt).toEqual([
      { type: 'text', text: 'What is the Acme balance?' },
    ]);
    // The read outside the vault was declined, and the turn still answered, so no follow-up.
    expect(log.find((m) => m.answer)!.answer.result).toEqual({
      outcome: { outcome: 'selected', optionId: 'reject' },
    });

    const settings = JSON.parse(
      await fs.readFile(`${home}/.gemini/antigravity-cli/settings.json`, 'utf8')
    );
    expect(settings.permissions.deny).toEqual(
      expect.arrayContaining(['write_file(*)', 'command(rm)'])
    );
    expect(settings.toolPermission).toBe('request-review');
    // The temporary view is gone.
    await expect(fs.stat(created.params.cwd)).rejects.toThrow();
  });

  test('continues a turn that ended on a refused command, then answers', async () => {
    await fs.writeFile(`${home}/silent-refusal`, '');
    const events: Array<Record<string, unknown>> = [];
    await runAntigravityChat({
      userText: 'Read the file above the vault.',
      systemPrompt: 'Synthetic',
      home,
      dataDir,
      send: (e) => events.push(e as Record<string, unknown>),
    });
    const prompts = (await received()).filter((m) => m.method === 'session/prompt');
    expect(prompts).toHaveLength(2);
    expect(prompts[1]!.params.prompt[0].text).toMatch(
      /^DocVault refused a command: an argument climbs out of the folder/
    );
    expect(events.filter((e) => e.type === 'text')).toEqual([
      { type: 'text', text: 'Recovered answer.' },
    ]);
    expect(events.at(-1)).toEqual({
      type: 'done',
      stopReason: 'end_turn',
      isError: false,
      usage: { inputTokens: 10, outputTokens: 3 },
    });
  });

  test('resumes an earlier session without re-sending the instructions', async () => {
    const events: Array<Record<string, unknown>> = [];
    await runAntigravityChat({
      userText: 'And last month?',
      systemPrompt: 'Synthetic DocVault instructions',
      resumeSessionId: 'sess-1',
      model: 'model-b',
      home,
      dataDir,
      send: (e) => events.push(e as Record<string, unknown>),
    });
    const log = await received();
    expect(log.some((m) => m.method === 'session/new')).toBe(false);
    const resumed = log.find((m) => m.method === 'session/resume')!;
    expect(resumed.params).toMatchObject({ sessionId: 'sess-1', mcpServers: [] });
    expect(path.basename(resumed.params.cwd)).toMatch(/^docvault-antigravity-view-/);
    // model-b is already current after the resume, and no effort was asked for.
    expect(log.some((m) => m.method === 'session/set_config_option')).toBe(false);
    expect(events[0]).toEqual({ type: 'session', sessionId: 'sess-1' });
    expect(events.at(-1)).toMatchObject({ type: 'done', isError: false });
  });

  test('says how to install when agy is missing', async () => {
    await fs.rm(`${home}/.local/bin/agy`);
    const events: Array<Record<string, unknown>> = [];
    await runAntigravityChat({
      userText: 'Hello',
      systemPrompt: 'Synthetic',
      home,
      dataDir,
      send: (e) => events.push(e as Record<string, unknown>),
    });
    expect(events[0]).toMatchObject({ type: 'error' });
    expect(String(events[0]!.message)).toMatch(/not installed/);
    expect(events.at(-1)).toMatchObject({ type: 'done', isError: true });
  });
});
