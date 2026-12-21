// Google Antigravity (`agy`) for DocVault: where it lives, the environment it
// runs with, the permission rules that keep it read-only, and install, sign-in,
// status and model listing. One chat turn is in antigravity-chat.ts.
//
// Google's Antigravity terms (section 6, read 2026-12-21) allow running the
// UNMODIFIED agy harness from another app's UI over the Agent Client Protocol,
// and forbid using its sign-in tokens outside the official runtime or using the
// harness as a plain model backend. So DocVault only ever starts Google's own
// binary, never reads its token file, and uses Antigravity for chat only.
//
// Install mirrors Google's installer (antigravity.google/cli/install.sh): read
// the platform manifest, download the release, check its SHA-512, extract the
// `antigravity` binary. It lands in the data folder so it survives image
// updates, and Antigravity's self-update is switched off: DocVault's Install
// button is the update path.

import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream, existsSync, promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { DATA_DIR } from '../data.js';
import { createLogger } from '../logger.js';
import { AcpClient, AcpRequestError } from './acp-client.js';
import { AGENT_HIDDEN_ENTRIES } from './agent-data-view.js';

const log = createLogger('Antigravity');

const MANIFEST_BASE =
  'https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests';
const DOWNLOAD_HOST = 'storage.googleapis.com';
const DOWNLOAD_PATH_PREFIX = '/antigravity-public/antigravity-cli/';
/** The release is ~115 MB; anything past this is not the file we asked for. */
const MAX_DOWNLOAD_BYTES = 1024 * 1024 * 1024;

/** Name the DocVault tool bridge is registered under, in agy's MCP rules too. */
export const DOCVAULT_MCP_SERVER = 'docvault_research';

const LOGIN_URL_TIMEOUT_MS = 30_000;
const LOGIN_TTL_MS = 15 * 60_000;
const LOGIN_FINISH_TIMEOUT_MS = 90_000;
const ACCOUNT_CACHE_MS = 10 * 60_000;

// ── paths and environment ──────────────────────────────────────────────────

/** Antigravity's home: its binary, sign-in and conversations. */
export function antigravityHome(): string {
  return process.env.ANTIGRAVITY_HOME || path.join(DATA_DIR, '.antigravity');
}

export function antigravityBinary(home = antigravityHome()): string {
  return process.env.ANTIGRAVITY_BINARY || path.join(home, '.local', 'bin', 'agy');
}

const cliDir = (home: string) => path.join(home, '.gemini', 'antigravity-cli');
export const agySettingsPath = (home: string) => path.join(cliDir(home), 'settings.json');
/** Presence only: DocVault never opens this file (see the terms note above). */
const signInFile = (home: string) => path.join(cliDir(home), 'antigravity-oauth-token');

const PASSTHROUGH_ENV = [
  'PATH',
  'TZ',
  'LANG',
  'LC_ALL',
  'TMPDIR',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
  'HTTPS_PROXY',
  'https_proxy',
  'HTTP_PROXY',
  'http_proxy',
  'NO_PROXY',
  'no_proxy',
];

/**
 * The complete environment for every agy process. DocVault's own environment
 * holds the master key, the login password and other tokens, and an agent can
 * read its own environment, so only the variables named here pass through.
 */
export function antigravityEnv(
  home: string,
  base: NodeJS.ProcessEnv = process.env
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of PASSTHROUGH_ENV) {
    const value = base[key];
    if (value) env[key] = value;
  }
  return {
    ...env,
    LANG: env.LANG || 'C.UTF-8',
    HOME: home,
    GEMINI_HOME: path.join(home, '.gemini'),
    // A container has no OS keyring. These keep the Google sign-in in a file
    // under GEMINI_HOME (the same switches t3code uses for its managed agy).
    AGY_ACP_FORCE_FILE_STORAGE: '1',
    AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1',
    SSH_CONNECTION: '127.0.0.1 0 127.0.0.1 0',
    AGY_CLI_DISABLE_AUTO_UPDATE: 'true',
    // Never try to open a browser on the server; sign-in pastes a code instead.
    BROWSER: 'true',
  };
}

// ── read-only permission rules ─────────────────────────────────────────────

/**
 * Programs denied outright, a second layer under DocVault's command check
 * (agent-commands.ts) in case a mode ever runs a command without asking.
 */
const DENIED_PROGRAMS = [
  'rm',
  'rmdir',
  'mv',
  'cp',
  'dd',
  'tee',
  'truncate',
  'shred',
  'install',
  'chmod',
  'chown',
  'ln',
  'mkdir',
  'touch',
  'sed',
  'awk',
  'perl',
  'python',
  'python3',
  'node',
  'bun',
  'deno',
  'sh',
  'bash',
  'dash',
  'zsh',
  'env',
  'printenv',
  'xargs',
  'sudo',
  'kill',
  'pkill',
  'curl',
  'wget',
  'git',
  'tar',
  'zip',
  'unzip',
  'gzip',
  'sqlite3',
  'rclone',
  'ssh',
  'scp',
  'nc',
  'docker',
  'yt-dlp',
  'ffmpeg',
  'chromium',
  'agy',
  'codex',
];

/**
 * Rules agy itself enforces before any tool runs (Deny > Ask > Allow). Out of
 * the box agy may write files inside its working folder without asking, and
 * DocVault's view of the data folder links to the real files, so file writes
 * are denied outright. Every shell command asks (agy lists folders only through
 * its shell), and antigravity-chat.ts answers with agent-commands.ts; so do
 * reads outside the view. Reads of credentials, of agy's own sign-in and of
 * system paths are denied here as well.
 */
export function managedPermissions(
  dataDir: string,
  home: string
): { deny: string[]; allow: string[] } {
  const deny = new Set([
    'write_file(*)',
    ...DENIED_PROGRAMS.map((program) => `command(${program})`),
    'execute_url(*)',
    `read_file(${home})`,
    ...[...AGENT_HIDDEN_ENTRIES].map((entry) => `read_file(${path.join(dataDir, entry)})`),
    'read_file(/proc)',
    'read_file(/sys)',
    'read_file(/etc)',
    'read_file(/root)',
  ]);
  return { deny: [...deny], allow: ['read_url(*)', `mcp(${DOCVAULT_MCP_SERVER}/*)`] };
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const stringList = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];

/** Add DocVault's rules to agy's settings.json, keeping everything else in it. */
export function mergeAgySettings(
  existing: unknown,
  managed: { deny: string[]; allow: string[] }
): Record<string, unknown> {
  const settings = isRecord(existing) ? { ...existing } : {};
  const permissions = isRecord(settings.permissions) ? { ...settings.permissions } : {};
  permissions.deny = [...new Set([...stringList(permissions.deny), ...managed.deny])];
  // Deny outranks allow, so the owner's own allow and ask entries can stay.
  permissions.allow = [...new Set([...stringList(permissions.allow), ...managed.allow])];
  settings.permissions = permissions;
  // The default policy: commands, web and MCP tools ask unless a rule covers
  // them. 'always-proceed' would run commands with no question, so it is pinned.
  settings.toolPermission = 'request-review';
  return settings;
}

/** Write the managed rules before every agy session; idempotent. */
export async function ensureAgySettings(home: string, dataDir = DATA_DIR): Promise<void> {
  const file = agySettingsPath(home);
  await fs.mkdir(path.dirname(file), { recursive: true });
  let existing: unknown = {};
  try {
    existing = JSON.parse(await fs.readFile(file, 'utf8'));
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== 'ENOENT') {
      const backup = `${file}.unreadable-${Date.now()}`;
      await fs.rename(file, backup).catch(() => {});
      log.warn(`settings.json was unreadable; moved it to ${path.basename(backup)}`);
    }
  }
  const merged = mergeAgySettings(existing, managedPermissions(dataDir, home));
  const next = JSON.stringify(merged, null, 2) + '\n';
  if (JSON.stringify(existing, null, 2) + '\n' === next) return;
  const tmp = `${file}.${process.pid}.tmp`;
  await fs.writeFile(tmp, next, { mode: 0o600 });
  await fs.rename(tmp, file);
  log.info(
    `wrote read-only rules to agy settings (${managedPermissions(dataDir, home).deny.length} deny)`
  );
}

// ── install ────────────────────────────────────────────────────────────────

/** Google's manifest name for this machine, or null where agy has no build. */
export function antigravityPlatform(
  platform: NodeJS.Platform,
  arch: string,
  musl: boolean
): string | null {
  const cpu = arch === 'x64' ? 'amd64' : arch === 'arm64' ? 'arm64' : null;
  if (!cpu) return null;
  if (platform === 'linux') return musl ? `linux_${cpu}_musl` : `linux_${cpu}`;
  if (platform === 'darwin') return `darwin_${cpu}`;
  return null;
}

function isMusl(): boolean {
  return [
    '/lib/libc.musl-x86_64.so.1',
    '/lib/libc.musl-aarch64.so.1',
    '/lib/ld-musl-x86_64.so.1',
    '/lib/ld-musl-aarch64.so.1',
  ].some((p) => existsSync(p));
}

export interface AgyRelease {
  version: string;
  url: string;
  sha512: string;
}

/** Validate a release manifest; the download must come from Google's bucket. */
export function parseAgyManifest(raw: unknown): AgyRelease {
  if (!isRecord(raw)) throw new Error('release manifest is not a JSON object');
  const { version, url, sha512 } = raw;
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+/.test(version)) {
    throw new Error('release manifest has no version');
  }
  if (typeof sha512 !== 'string' || !/^[0-9a-f]{128}$/i.test(sha512)) {
    throw new Error('release manifest has no SHA-512');
  }
  let parsed: URL;
  try {
    parsed = new URL(String(url));
  } catch {
    throw new Error('release manifest has no download URL');
  }
  if (
    parsed.protocol !== 'https:' ||
    parsed.hostname !== DOWNLOAD_HOST ||
    !parsed.pathname.startsWith(DOWNLOAD_PATH_PREFIX)
  ) {
    throw new Error(
      `release download is not from Google's bucket: ${parsed.origin}${parsed.pathname}`
    );
  }
  return { version, url: parsed.toString(), sha512: sha512.toLowerCase() };
}

function run(
  file: string,
  args: string[],
  opts: { env?: Record<string, string>; timeoutMs: number; cwd?: string }
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      { env: opts.env, timeout: opts.timeoutMs, cwd: opts.cwd, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          const detail = String(stderr || stdout || err.message)
            .trim()
            .slice(-500);
          reject(new Error(`${path.basename(file)} ${args.join(' ')}: ${detail}`));
        } else resolve({ stdout: String(stdout), stderr: String(stderr) });
      }
    );
  });
}

let installing = false;
const versionCache = new Map<string, { mtimeMs: number; version: string | null }>();

/** Download and install the latest agy for this machine. Also the update path. */
export async function installAntigravity(
  home = antigravityHome()
): Promise<{ version: string; ms: number }> {
  if (installing) throw new Error('An Antigravity install is already running');
  installing = true;
  const t0 = Date.now();
  const staging = path.join(home, '.local', `staging-${process.pid}-${Date.now()}`);
  try {
    const platform = antigravityPlatform(process.platform, process.arch, isMusl());
    if (!platform)
      throw new Error(`Antigravity has no build for ${process.platform}/${process.arch}`);
    log.info(`[install] reading the ${platform} release manifest`);
    const manifestRes = await fetch(`${MANIFEST_BASE}/${platform}.json`, {
      signal: AbortSignal.timeout(30_000),
    });
    if (!manifestRes.ok) throw new Error(`release manifest HTTP ${manifestRes.status}`);
    const release = parseAgyManifest(await manifestRes.json());
    log.info(`[install] downloading agy ${release.version}`);

    await fs.mkdir(staging, { recursive: true });
    const archive = path.join(staging, 'download');
    const res = await fetch(release.url, { signal: AbortSignal.timeout(15 * 60_000) });
    if (!res.ok || !res.body) throw new Error(`release download HTTP ${res.status}`);
    const hash = createHash('sha512');
    let bytes = 0;
    const body = Readable.fromWeb(res.body as import('node:stream/web').ReadableStream);
    body.on('data', (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > MAX_DOWNLOAD_BYTES) body.destroy(new Error('release download is too large'));
      hash.update(chunk);
    });
    await pipeline(body, createWriteStream(archive, { mode: 0o600 }));
    const digest = hash.digest('hex');
    if (digest !== release.sha512) {
      throw new Error('release download failed its SHA-512 check; nothing was installed');
    }
    log.info(`[install] downloaded ${(bytes / 1024 / 1024).toFixed(1)} MB, checksum ok`);

    let staged = archive;
    if (new URL(release.url).pathname.endsWith('.tar.gz')) {
      await run('tar', ['-xzf', archive, '-C', staging, 'antigravity'], { timeoutMs: 120_000 });
      staged = path.join(staging, 'antigravity');
    }
    await fs.chmod(staged, 0o755);
    const { stdout } = await run(staged, ['--version'], {
      env: antigravityEnv(home),
      timeoutMs: 30_000,
    });
    const installed = stdout.trim().split('\n').pop()?.trim() ?? '';
    if (!/^\d+\.\d+\.\d+/.test(installed))
      throw new Error(`new agy reports no version: ${installed}`);

    const binary = antigravityBinary(home);
    await fs.mkdir(path.dirname(binary), { recursive: true });
    // Rename over the old binary: a chat turn still running keeps its copy.
    await fs.rename(staged, binary);
    versionCache.delete(binary);
    const ms = Date.now() - t0;
    log.info(`[install] agy ${installed} installed in ${ms} ms`);
    return { version: installed, ms };
  } finally {
    installing = false;
    await fs.rm(staging, { recursive: true, force: true });
  }
}

/** The installed agy's version, or null when it isn't installed or won't run. */
export async function antigravityVersion(home = antigravityHome()): Promise<string | null> {
  const binary = antigravityBinary(home);
  let mtimeMs: number;
  try {
    mtimeMs = (await fs.stat(binary)).mtimeMs;
  } catch {
    return null;
  }
  const cached = versionCache.get(binary);
  if (cached && cached.mtimeMs === mtimeMs) return cached.version;
  let version: string | null = null;
  try {
    const { stdout } = await run(binary, ['--version'], {
      env: antigravityEnv(home),
      timeoutMs: 20_000,
    });
    version = stdout.trim().split('\n').pop()?.trim() || null;
  } catch (err) {
    log.warn(`agy --version failed: ${err instanceof Error ? err.message : err}`);
  }
  versionCache.set(binary, { mtimeMs, version });
  return version;
}

async function exists(p: string): Promise<boolean> {
  return fs.stat(p).then(
    () => true,
    () => false
  );
}

export interface AntigravityStatus {
  installed: boolean;
  version: string | null;
  signedIn: boolean;
  installing: boolean;
  signInPending: boolean;
}

export async function antigravityStatus(home = antigravityHome()): Promise<AntigravityStatus> {
  const installed = await exists(antigravityBinary(home));
  return {
    installed,
    version: installed ? await antigravityVersion(home) : null,
    signedIn: await exists(signInFile(home)),
    installing,
    signInPending: login !== null,
  };
}

// ── sign-in ────────────────────────────────────────────────────────────────

interface LoginProcess {
  proc: ChildProcessWithoutNullStreams;
  output: string;
  expires: ReturnType<typeof setTimeout>;
  exited: Promise<number | null>;
}

let login: LoginProcess | null = null;

function endLogin(reason: string): void {
  if (!login) return;
  clearTimeout(login.expires);
  try {
    login.proc.kill();
  } catch {
    /* already gone */
  }
  log.info(`sign-in ended: ${reason}`);
  login = null;
}

/**
 * Start Google sign-in: agy prints a link, the owner signs in in any browser,
 * and the code from the page they land on goes to finishAntigravityLogin. This
 * is agy's own paste-a-code flow (`agy acp --login`), made for machines with
 * no browser, so it works from the NAS container.
 */
export async function startAntigravityLogin(home = antigravityHome()): Promise<{ url: string }> {
  if (!(await exists(antigravityBinary(home)))) throw new Error('Install Antigravity first');
  endLogin('a new sign-in started');
  const proc = spawn(antigravityBinary(home), ['acp', '--login'], {
    cwd: home,
    env: antigravityEnv(home),
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const exited = new Promise<number | null>((resolve) => {
    proc.on('exit', (code) => resolve(code));
    proc.on('error', () => resolve(null));
  });
  const state: LoginProcess = {
    proc,
    output: '',
    exited,
    expires: setTimeout(() => endLogin('the sign-in link expired'), LOGIN_TTL_MS),
  };
  login = state;
  proc.stdin.on('error', () => {});
  const collect = (d: Buffer) => {
    state.output = (state.output + d.toString()).slice(-8000);
  };
  proc.stdout.on('data', collect);
  proc.stderr.on('data', collect);

  const deadline = Date.now() + LOGIN_URL_TIMEOUT_MS;
  for (;;) {
    const match = /https:\/\/accounts\.google\.com\/\S+/.exec(state.output);
    if (match) {
      log.info('sign-in started; waiting for the code from the browser');
      return { url: match[0] };
    }
    const finished = await Promise.race([
      exited.then(() => true),
      new Promise<false>((r) => setTimeout(() => r(false), 200)),
    ]);
    if (finished || Date.now() > deadline) {
      const tail = state.output.trim().split('\n').slice(-3).join(' | ');
      endLogin('no sign-in link');
      throw new Error(`agy did not offer a sign-in link${tail ? `: ${tail}` : ''}`);
    }
  }
}

/** Hand agy the code (or the whole URL) from Google's page; resolves when it exits. */
export async function finishAntigravityLogin(
  code: string,
  home = antigravityHome()
): Promise<{ ok: boolean; account?: string; message?: string }> {
  const current = login;
  if (!current) throw new Error('No sign-in is waiting. Start it again.');
  const value = code.trim();
  if (!value || value.length > 4096 || /[\r\n]/.test(value)) {
    throw new Error('That does not look like a sign-in code');
  }
  current.proc.stdin.write(value + '\n');
  const exitCode = await Promise.race([
    current.exited,
    new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), LOGIN_FINISH_TIMEOUT_MS)),
  ]);
  const output = current.output;
  endLogin(exitCode === 'timeout' ? 'timed out after the code' : `agy exited ${exitCode}`);
  const signedIn = await exists(signInFile(home));
  accountCache.delete(home);
  // The account address is shown to the owner but kept out of the logs.
  const account = /Logged in as (\S+?)\.?\s*$/m.exec(output)?.[1];
  if (exitCode === 0 && signedIn) return { ok: true, ...(account ? { account } : {}) };
  const tail = output.trim().split('\n').slice(-2).join(' ').slice(0, 300);
  return { ok: false, message: tail || 'Sign-in did not finish' };
}

export async function antigravityLogout(home = antigravityHome()): Promise<void> {
  endLogin('signing out');
  if (await exists(antigravityBinary(home))) {
    await run(antigravityBinary(home), ['logout'], {
      env: antigravityEnv(home),
      timeoutMs: 30_000,
      cwd: home,
    }).catch((err) => log.warn(`agy logout: ${err instanceof Error ? err.message : err}`));
  }
  // `agy logout` clears its sign-in; remove the file if this version left it.
  await fs.rm(signInFile(home), { force: true });
  accountCache.delete(home);
  log.info('signed out of Antigravity');
}

// ── account: plan and models ───────────────────────────────────────────────

export interface AntigravityModel {
  id: string;
  name: string;
}

export interface AntigravityAccount {
  plan: string | null;
  models: AntigravityModel[];
  defaultModel: string | null;
  thoughtLevels: string[];
}

interface ConfigOptionValue {
  value?: unknown;
  name?: unknown;
  options?: unknown;
}

/** Flatten an ACP select option's values (plain entries or named groups). */
export function selectOptionValues(option: unknown): AntigravityModel[] {
  if (!isRecord(option) || !Array.isArray(option.options)) return [];
  return (option.options as ConfigOptionValue[]).flatMap((entry) => {
    const list = Array.isArray(entry.options) ? (entry.options as ConfigOptionValue[]) : [entry];
    return list.flatMap((e) =>
      typeof e.value === 'string'
        ? [{ id: e.value, name: typeof e.name === 'string' ? e.name : e.value }]
        : []
    );
  });
}

export function findConfigOption(
  options: unknown,
  id: string
): Record<string, unknown> | undefined {
  if (!Array.isArray(options)) return undefined;
  return options.find(
    (o): o is Record<string, unknown> => isRecord(o) && (o.id === id || o.category === id)
  );
}

/** Read the plan and models from a session's setup result. */
export function accountFromSession(result: unknown): AntigravityAccount {
  const r = isRecord(result) ? result : {};
  const model = findConfigOption(r.configOptions, 'model');
  const thought = findConfigOption(r.configOptions, 'thought_level');
  const meta = isRecord(r._meta) && isRecord(r._meta.antigravity) ? r._meta.antigravity : {};
  const tier = isRecord(meta.tier) ? meta.tier : {};
  return {
    plan: typeof tier.name === 'string' ? tier.name : null,
    models: selectOptionValues(model),
    defaultModel: model && typeof model.currentValue === 'string' ? model.currentValue : null,
    thoughtLevels: selectOptionValues(thought).map((v) => v.id),
  };
}

const accountCache = new Map<string, { at: number; account: AntigravityAccount }>();

/**
 * Open a throwaway session in an empty folder to read the plan and the models
 * the account offers. No prompt is sent, so it uses no quota.
 */
export async function probeAntigravityAccount(
  home = antigravityHome(),
  opts: { fresh?: boolean } = {}
): Promise<AntigravityAccount> {
  const cached = accountCache.get(home);
  if (!opts.fresh && cached && Date.now() - cached.at < ACCOUNT_CACHE_MS) return cached.account;
  if (!(await exists(antigravityBinary(home)))) throw new Error('Antigravity is not installed');
  await ensureAgySettings(home);
  const empty = await fs.mkdtemp(path.join(os.tmpdir(), 'docvault-antigravity-probe-'));
  const t0 = Date.now();
  const client = new AcpClient({
    command: antigravityBinary(home),
    args: ['acp', '--disable-telemetry'],
    cwd: empty,
    env: antigravityEnv(home),
    label: 'antigravity:probe',
  });
  try {
    await client.request('initialize', ACP_INITIALIZE, 30_000);
    const session = await client.request<Record<string, unknown>>(
      'session/new',
      { cwd: empty, mcpServers: [] },
      60_000
    );
    const account = accountFromSession(session);
    if (typeof session.sessionId === 'string') {
      await client
        .request('session/close', { sessionId: session.sessionId }, 10_000)
        .catch(() => undefined);
    }
    accountCache.set(home, { at: Date.now(), account });
    log.info(
      `account probe: plan=${account.plan ?? 'unknown'} models=${account.models.length} in ${Date.now() - t0} ms`
    );
    return account;
  } catch (err) {
    throw new Error(friendlyAntigravityError(err, client.stderrTail));
  } finally {
    client.kill();
    await fs.rm(empty, { recursive: true, force: true });
  }
}

export const ACP_INITIALIZE = {
  protocolVersion: 1,
  // No client file or terminal access: agy uses its own tools, under its rules.
  clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
  clientInfo: { name: 'docvault', title: 'DocVault', version: '1.0.0' },
};

/** Turn agy's protocol errors into something the owner can act on. */
export function friendlyAntigravityError(err: unknown, stderrTail = ''): string {
  if (err instanceof AcpRequestError) {
    if (/authentication required/i.test(err.message)) {
      return 'Antigravity is not signed in. Open Settings → AI Credentials and sign in with Google.';
    }
    return err.message;
  }
  const message = err instanceof Error ? err.message : String(err);
  if (/ENOENT/.test(message)) {
    return 'Antigravity is not installed. Open Settings → AI Credentials and install it.';
  }
  const tail = stderrTail.split('\n').slice(-2).join(' ').trim();
  return tail && !message.includes(tail) ? `${message} (${tail.slice(0, 300)})` : message;
}
