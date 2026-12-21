// Google Antigravity setup from Settings: install the agent, sign in with
// Google, and read the plan and models the account offers.
//
//   GET  /api/antigravity/status       → {installed, version, signedIn, installing, signInPending}
//   POST /api/antigravity/install      → {version, ms}   (also the update path)
//   POST /api/antigravity/login        → {url}           (open it, sign in, copy the code)
//   POST /api/antigravity/login/code   {code} → {ok, account?, message?}
//   POST /api/antigravity/logout       → {ok}
//   GET  /api/antigravity/account      → {plan, models, defaultModel, thoughtLevels}  (?fresh=1)

import { jsonResponse } from '../data.js';
import { readJsonBody } from '../http.js';
import {
  antigravityLogout,
  antigravityStatus,
  finishAntigravityLogin,
  installAntigravity,
  probeAntigravityAccount,
  startAntigravityLogin,
} from '../llm/antigravity.js';
import { createLogger } from '../logger.js';

const log = createLogger('AntigravityRoutes');

const fail = (err: unknown, status = 500) => {
  const message = err instanceof Error ? err.message : String(err);
  return jsonResponse({ error: message }, status);
};

export async function handleAntigravityRoutes(
  req: Request,
  url: URL,
  pathname: string
): Promise<Response | null> {
  if (!pathname.startsWith('/api/antigravity/')) return null;
  const route = `${req.method} ${pathname}`;
  try {
    switch (route) {
      case 'GET /api/antigravity/status':
        return jsonResponse(await antigravityStatus());
      case 'POST /api/antigravity/install':
        return jsonResponse(await installAntigravity());
      case 'POST /api/antigravity/login':
        return jsonResponse(await startAntigravityLogin());
      case 'POST /api/antigravity/login/code': {
        const body = await readJsonBody<{ code?: unknown }>(req).catch(
          () => ({}) as { code?: unknown }
        );
        if (typeof body.code !== 'string') return jsonResponse({ error: 'code is required' }, 400);
        return jsonResponse(await finishAntigravityLogin(body.code));
      }
      case 'POST /api/antigravity/logout':
        await antigravityLogout();
        return jsonResponse({ ok: true });
      case 'GET /api/antigravity/account':
        return jsonResponse(
          await probeAntigravityAccount(undefined, { fresh: url.searchParams.get('fresh') === '1' })
        );
      default:
        return jsonResponse({ error: 'Not found' }, 404);
    }
  } catch (err) {
    log.warn(`${route} failed: ${err instanceof Error ? err.message : err}`);
    const message = err instanceof Error ? err.message : '';
    return fail(
      err,
      /already running|No sign-in is waiting|does not look like|Install Antigravity first/.test(
        message
      )
        ? 409
        : 500
    );
  }
}
