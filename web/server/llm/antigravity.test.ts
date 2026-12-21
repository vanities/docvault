// Synthetic settings, manifests and session results only; nothing is downloaded or run.
import { afterAll, describe, expect, test, vi } from 'vite-plus/test';
import { promises as fs } from 'node:fs';

const fixture = vi.hoisted(() => ({ dataDir: `/tmp/docvault-antigravity-test-${Date.now()}` }));
vi.mock('../data.js', () => ({ DATA_DIR: fixture.dataDir }));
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
  accountFromSession,
  agySettingsPath,
  antigravityEnv,
  antigravityPlatform,
  ensureAgySettings,
  friendlyAntigravityError,
  managedPermissions,
  mergeAgySettings,
  parseAgyManifest,
  selectOptionValues,
} = await import('./antigravity.js');
const { AcpRequestError } = await import('./acp-client.js');

afterAll(() => fs.rm(fixture.dataDir, { recursive: true, force: true }));

describe('antigravityEnv', () => {
  test('keeps DocVault secrets out and points agy at its own home', () => {
    const env = antigravityEnv('/data/.antigravity', {
      PATH: '/usr/bin',
      TZ: 'America/Chicago',
      DOCVAULT_MASTER_KEY: 'synthetic-master-key',
      DOCVAULT_PASSWORD: 'synthetic-password',
      CLAUDE_CODE_OAUTH_TOKEN: 'synthetic-token',
      HOME: '/root',
    });
    expect(env.PATH).toBe('/usr/bin');
    expect(env.TZ).toBe('America/Chicago');
    expect(env.HOME).toBe('/data/.antigravity');
    expect(env.GEMINI_HOME).toBe('/data/.antigravity/.gemini');
    expect(env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE).toBe('1');
    expect(env.AGY_CLI_DISABLE_AUTO_UPDATE).toBe('true');
    expect(Object.values(env).join(' ')).not.toMatch(/synthetic-(master-key|password|token)/);
    expect(Object.keys(env)).not.toContain('DOCVAULT_MASTER_KEY');
  });
});

describe('read-only rules', () => {
  const managed = managedPermissions('/data', '/data/.antigravity');

  test('deny writes, commands, credentials and the sign-in folder', () => {
    expect(managed.deny).toEqual(
      expect.arrayContaining([
        'write_file(*)',
        'command(rm)',
        'command(sh)',
        'execute_url(*)',
        'read_file(/data/.antigravity)',
        'read_file(/data/.docvault-settings.json)',
        'read_file(/data/.codex)',
        'read_file(/data/.rclone.conf)',
        'read_file(/proc)',
      ])
    );
    // Commands are not denied wholesale: they ask, and DocVault checks each one.
    expect(managed.deny).not.toContain('command(*)');
    expect(managed.deny).not.toContain('command(ls)');
    expect(new Set(managed.deny).size).toBe(managed.deny.length);
    expect(managed.allow).toEqual(['read_url(*)', 'mcp(docvault_research/*)']);
  });

  test('merging keeps the owner settings and is idempotent', () => {
    const owner = {
      model: 'synthetic-model',
      permissions: { allow: ['command(git)'], deny: ['read_file(/srv)'], ask: ['mcp(*)'] },
    };
    const once = mergeAgySettings(owner, managed);
    expect(once.model).toBe('synthetic-model');
    const perms = once.permissions as Record<string, string[]>;
    expect(perms.ask).toEqual(['mcp(*)']);
    expect(perms.deny).toEqual(expect.arrayContaining(['read_file(/srv)', 'write_file(*)']));
    expect(perms.allow).toEqual(['command(git)', 'read_url(*)', 'mcp(docvault_research/*)']);
    expect(once.toolPermission).toBe('request-review');
    expect(mergeAgySettings({ ...once, toolPermission: 'always-proceed' }, managed)).toEqual(once);
    expect(mergeAgySettings(once, managed)).toEqual(once);
    expect(mergeAgySettings('not an object', managed).permissions).toEqual({
      deny: managed.deny,
      allow: managed.allow,
    });
  });

  test('ensureAgySettings writes the rules privately and leaves other keys alone', async () => {
    const home = `${fixture.dataDir}/.antigravity`;
    const file = agySettingsPath(home);
    await fs.mkdir(file.replace(/\/settings\.json$/, ''), { recursive: true });
    await fs.writeFile(file, JSON.stringify({ theme: 'synthetic' }));
    await ensureAgySettings(home, fixture.dataDir);
    const written = JSON.parse(await fs.readFile(file, 'utf8'));
    expect(written.theme).toBe('synthetic');
    expect(written.permissions.deny).toContain('write_file(*)');
    expect((await fs.stat(file)).mode & 0o777).toBe(0o600);

    await fs.writeFile(file, '{ broken');
    await ensureAgySettings(home, fixture.dataDir);
    expect(JSON.parse(await fs.readFile(file, 'utf8')).permissions.deny).toContain('command(rm)');
    const leftovers = await fs.readdir(file.replace(/\/settings\.json$/, ''));
    expect(leftovers.some((f) => f.startsWith('settings.json.unreadable-'))).toBe(true);
  });
});

describe('install checks', () => {
  test('maps machines to Google manifest names', () => {
    expect(antigravityPlatform('linux', 'x64', false)).toBe('linux_amd64');
    expect(antigravityPlatform('linux', 'arm64', true)).toBe('linux_arm64_musl');
    expect(antigravityPlatform('darwin', 'arm64', false)).toBe('darwin_arm64');
    expect(antigravityPlatform('linux', 'ia32', false)).toBeNull();
    expect(antigravityPlatform('win32', 'x64', false)).toBeNull();
  });

  const good = {
    version: '1.6.1',
    url: 'https://storage.googleapis.com/antigravity-public/antigravity-cli/1.6.1-123/linux-x64/cli_linux_x64.tar.gz',
    sha512: 'ab'.repeat(64),
  };

  test('accepts a release from Google’s bucket', () => {
    expect(parseAgyManifest(good)).toEqual(good);
  });

  test.each([
    ['plain http', { ...good, url: good.url.replace('https:', 'http:') }],
    [
      'another host',
      { ...good, url: 'https://example.com/antigravity-public/antigravity-cli/x.tar.gz' },
    ],
    ['another bucket path', { ...good, url: 'https://storage.googleapis.com/other/x.tar.gz' }],
    ['a short checksum', { ...good, sha512: 'abc' }],
    ['no version', { ...good, version: undefined }],
    ['not an object', 'manifest'],
  ])('rejects %s', (_name, manifest) => {
    expect(() => parseAgyManifest(manifest)).toThrow();
  });
});

describe('account', () => {
  // Shaped like agy 1.6.1's session/new result, with made-up names.
  const session = {
    sessionId: 'synthetic',
    configOptions: [
      {
        id: 'model',
        category: 'model',
        type: 'select',
        currentValue: 'model-a',
        options: [
          { value: 'model-a', name: 'Model A' },
          { group: 'partners', name: 'Partners', options: [{ value: 'model-b', name: 'Model B' }] },
        ],
      },
      {
        id: 'thought_level',
        category: 'thought_level',
        type: 'select',
        currentValue: 'high',
        options: [{ value: 'low' }, { value: 'high' }],
      },
    ],
    _meta: { antigravity: { tier: { name: 'Synthetic Plan', id: 'synthetic-tier' } } },
  };

  test('reads the plan, the models (grouped or not) and the thinking levels', () => {
    expect(accountFromSession(session)).toEqual({
      plan: 'Synthetic Plan',
      models: [
        { id: 'model-a', name: 'Model A' },
        { id: 'model-b', name: 'Model B' },
      ],
      defaultModel: 'model-a',
      thoughtLevels: ['low', 'high'],
    });
    expect(accountFromSession({})).toEqual({
      plan: null,
      models: [],
      defaultModel: null,
      thoughtLevels: [],
    });
    expect(selectOptionValues(undefined)).toEqual([]);
  });

  test('explains sign-in and install problems in plain words', () => {
    expect(
      friendlyAntigravityError(
        new AcpRequestError('session/new', -32000, 'Authentication required')
      )
    ).toMatch(/not signed in/);
    expect(friendlyAntigravityError(new Error('spawn /x/agy ENOENT'))).toMatch(/not installed/);
    expect(friendlyAntigravityError(new Error('quota'), 'line one\nline two')).toBe(
      'quota (line one line two)'
    );
  });
});
