// The environment an AI agent's process starts with. DocVault's own
// environment holds the master key, the login password and the Claude token,
// and an agent with a shell (Codex) can print its environment and fetch web
// pages, so agents get only the variables named here, never process.env.

const PASSTHROUGH = [
  'PATH',
  'HOME',
  'USER',
  'TZ',
  'LANG',
  'LC_ALL',
  'TERM',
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

export function agentBaseEnv(base: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of PASSTHROUGH) {
    const value = base[key];
    if (value) env[key] = value;
  }
  return env;
}
