// Google Antigravity setup inside the AI Credentials card: install Google's
// `agy` agent on the server, sign in with Google by pasting the code from
// Google's page, and show the plan the account is on. Routes:
// server/routes/antigravity.ts.

import { useCallback, useEffect, useState } from 'react';
import { CheckCircle, Download, LogIn, LogOut, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useToast } from '../../hooks/useToast';
import { API_BASE } from '../../constants';

interface Status {
  installed: boolean;
  version: string | null;
  signedIn: boolean;
  installing: boolean;
}

interface Account {
  plan: string | null;
  models: Array<{ id: string; name: string }>;
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}/antigravity/${path}`, init);
  const body = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
  return body;
}

const post = <T,>(path: string, body?: unknown) =>
  call<T>(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  });

export function AntigravitySignIn() {
  const { addToast } = useToast();
  const [status, setStatus] = useState<Status | null>(null);
  const [account, setAccount] = useState<Account | null>(null);
  const [busy, setBusy] = useState<'install' | 'login' | 'code' | 'logout' | null>(null);
  const [signInUrl, setSignInUrl] = useState<string | null>(null);
  const [code, setCode] = useState('');

  const refresh = useCallback(async () => {
    try {
      const s = await call<Status>('status');
      setStatus(s);
      if (s.signedIn) {
        setAccount(await call<Account>('account').catch(() => null));
      } else {
        setAccount(null);
      }
    } catch {
      setStatus(null);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const run = async (kind: NonNullable<typeof busy>, work: () => Promise<void>) => {
    setBusy(kind);
    try {
      await work();
    } catch (err) {
      addToast(err instanceof Error ? err.message : 'Antigravity request failed', 'error');
    } finally {
      setBusy(null);
    }
  };

  const install = () =>
    run('install', async () => {
      const r = await post<{ version: string }>('install');
      addToast(`Antigravity ${r.version} installed`, 'success');
      await refresh();
    });

  const startSignIn = () =>
    run('login', async () => {
      const r = await post<{ url: string }>('login');
      setCode('');
      setSignInUrl(r.url);
    });

  const finishSignIn = () =>
    run('code', async () => {
      try {
        const r = await post<{ ok: boolean; account?: string; message?: string }>('login/code', {
          code,
        });
        if (!r.ok) throw new Error(r.message ?? 'Sign-in did not finish');
        addToast(r.account ? `Signed in as ${r.account}` : 'Signed in to Antigravity', 'success');
      } finally {
        // agy's sign-in ends with the first code, right or wrong: a retry needs a new link.
        setSignInUrl(null);
        setCode('');
        await refresh();
      }
    });

  const signOut = () =>
    run('logout', async () => {
      await post('logout');
      addToast('Signed out of Antigravity', 'success');
      await refresh();
    });

  return (
    <div className="pt-4 border-t border-border/30">
      <label className="flex items-center gap-2 text-[13px] font-medium text-surface-800 mb-2">
        <LogIn className="w-4 h-4" />
        Antigravity sign-in
        <span className="font-normal text-surface-500">(Google AI subscription)</span>
      </label>

      {!status ? (
        <p className="text-[12px] text-surface-500">Checking Antigravity…</p>
      ) : !status.installed ? (
        <>
          <Button variant="secondary" size="sm" onClick={install} disabled={busy !== null}>
            <Download className="w-4 h-4" />
            {busy === 'install' ? 'Installing (about 115 MB)…' : 'Install Antigravity'}
          </Button>
          <p className="text-[11px] text-surface-500 mt-1">
            Downloads Google&apos;s Antigravity agent onto the server and checks its checksum. Used
            by the Antigravity chat backend (set in Models &amp; Chat).
          </p>
        </>
      ) : status.signedIn && !signInUrl ? (
        <div className="p-3 bg-emerald-500/10 border border-emerald-500/20 rounded-xl">
          <div className="flex items-center gap-2">
            <CheckCircle className="w-5 h-5 text-emerald-400" />
            <span className="flex-1 text-[13px] text-emerald-400 font-medium">
              Signed in{account?.plan ? ` · ${account.plan}` : ''}
              {account ? ` · ${account.models.length} models` : ''}
            </span>
            <Button variant="ghost" size="xs" onClick={install} disabled={busy !== null}>
              <RefreshCw className={`w-3.5 h-3.5 ${busy === 'install' ? 'animate-spin' : ''}`} />
              {busy === 'install' ? 'Updating…' : 'Update'}
            </Button>
            <Button variant="ghost" size="xs" onClick={signOut} disabled={busy !== null}>
              <LogOut className="w-3.5 h-3.5" />
              Sign out
            </Button>
          </div>
          <p className="text-[11px] text-surface-500 mt-2">
            Agent version {status.version ?? 'unknown'}. Google can use Antigravity conversations to
            improve its models unless Enable Telemetry is off for your Google account (Antigravity
            app → Settings → Account).
          </p>
        </div>
      ) : (
        <>
          {!signInUrl ? (
            <Button variant="secondary" size="sm" onClick={startSignIn} disabled={busy !== null}>
              <LogIn className="w-4 h-4" />
              {busy === 'login' ? 'Starting…' : 'Sign in with Google'}
            </Button>
          ) : (
            <div className="space-y-2">
              <p className="text-[12px] text-surface-700">
                1.{' '}
                <a
                  href={signInUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-accent-400 underline"
                >
                  Open Google sign-in
                </a>{' '}
                and sign in with the account that has your Google AI plan.
              </p>
              <p className="text-[12px] text-surface-700">
                2. Paste the code from the page you land on (or that page&apos;s whole URL):
              </p>
              <div className="flex gap-2">
                <Input
                  type="text"
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  placeholder="4/0A…"
                  className="text-[13px] font-mono"
                  autoComplete="off"
                />
                <Button
                  size="sm"
                  onClick={finishSignIn}
                  disabled={busy !== null || code.trim() === ''}
                >
                  {busy === 'code' ? 'Signing in…' : 'Finish'}
                </Button>
              </div>
              <Button variant="ghost" size="xs" onClick={() => setSignInUrl(null)}>
                Cancel
              </Button>
            </div>
          )}
          <p className="text-[11px] text-surface-500 mt-1">
            Agent version {status.version ?? 'unknown'} is installed. The sign-in stays on the
            server, in the data folder.
          </p>
        </>
      )}
    </div>
  );
}
