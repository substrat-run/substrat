/**
 * Start's routes of its own, which the generated entry mounts behind the door and ahead of the
 * declared operations (`substrat.entry.routes`). Harness code: it reads requests and acts as the
 * vertical's service accounts; every rule lives in an operation.
 *
 * ── Who each route acts as ─────────────────────────────────────────────────────
 * Nobody signs in to talk to the homepage. A visitor's request acts as the `besokare` service
 * account, and carries its dialog key in an HttpOnly cookie no script can read. A share link acts
 * as `lanklasare`. The model's answer is written as `assistent`, a system-held role. Only the
 * claim, after the dashboard's login, acts as the person signed in.
 *
 * ── The dialog key ─────────────────────────────────────────────────────────────
 * `start_dialog=<dialogId>.<key>`, HttpOnly, Secure, SameSite=Lax, path `/api/`. The key is
 * answered by `start/starta` once and stripped here: it never reaches the page's script.
 *
 * Written against the `Env` and `EntryRoutes` the generated entry exports, so this file is
 * compiled with the entry (`tsconfig.worker.json`) and left out of the node program.
 */
import type { Context, Hono } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { errorCodeOf, substratError, type EntityRef } from '@substrat-run/contracts';
import type { ScopeStub } from '@substrat-run/kernel';
import { kickFlags } from '@substrat-run/vertical-host';
import { createModelHost } from '@substrat-run/vertical-host/model';
import type { EntryRoutes, Env } from './worker.generated.js';
import { assistentTur, DygnstakNatt } from './assistent.js';
import { turnstileGodkand } from './turnstile.js';
import { startManifest } from './manifest.js';
import { INGEN_DIALOG } from './operations.js';
import type { ServiceRole } from './provision.js';

/**
 * The bindings the generated `Env` does not name. `AI` is Workers AI, bound by the platform on a
 * pushed vertical and lent locally by `substrat serve` unless `--no-models`. The other two configure
 * the bot check (`src/turnstile.ts`): unconfigured, it is skipped, which is how it runs today.
 */
type StartEnv = Env & { AI?: unknown; TURNSTILE_SECRET?: string; TURNSTILE_HOSTNAMES?: string };
type C = Context<{ Bindings: Env }>;

const COOKIE = 'start_dialog';
const COOKIE_DAGAR = 30;

/** The dialog the cookie names, or a 404 shaped like any other missing dialog. */
function nyckelFran(c: C): { dialogId: string; nyckel: string } {
  const [dialogId, nyckel] = (getCookie(c, COOKIE) ?? '').split('.');
  if (!dialogId || !nyckel) throw substratError('not_found', INGEN_DIALOG);
  return { dialogId, nyckel };
}

async function lasJson(c: C): Promise<Record<string, unknown>> {
  try {
    const body = await c.req.json();
    return body && typeof body === 'object' ? (body as Record<string, unknown>) : {};
  } catch {
    throw substratError('validation_failed', 'the body is not JSON');
  }
}

export function mountRoutes(app: Hono<{ Bindings: Env }>, { door, stub, nodeFor, grantDeclaredShape }: EntryRoutes): void {
  /** A stub acting as one of the service accounts, or 503 before the scope's provision minted it. */
  const som = async (c: C, role: ServiceRole): Promise<ScopeStub> => {
    // The flags ask the platform to collect what the request queued (a model call's usage line) now.
    const service = await door.service(c, role, kickFlags((name, value) => c.header(name, value)));
    if (!service) throw substratError('unavailable', `the ${role} account is not provisioned yet`);
    return service.scope;
  };

  // ── The visitor ──────────────────────────────────────────────────────────

  app.post('/api/start/dialog', async (c) => {
    const body = await lasJson(c);
    const ip = c.req.header('cf-connecting-ip');
    const env = c.env as StartEnv;
    if (!(await turnstileGodkand({ secret: env.TURNSTILE_SECRET, hostnames: env.TURNSTILE_HOSTNAMES }, body.turnstile, ip))) {
      throw substratError('forbidden', 'the bot check did not pass');
    }
    const { nyckel, ...dialog } = await (await som(c, 'besokare')).invoke<{ id: string; nyckel: string }>('start/starta', {
      sprak: body.sprak === 'en' ? 'en' : 'sv',
      // Locally there is no address: every local visitor is the same one, which the limit then counts.
      besokare: ip ?? 'local',
    });
    setCookie(c, COOKIE, `${dialog.id}.${nyckel}`, {
      httpOnly: true,
      secure: true,
      sameSite: 'Lax',
      path: '/api/',
      maxAge: COOKIE_DAGAR * 86_400,
    });
    return c.json(dialog, 201);
  });

  /**
   * Forget the dialog the cookie names, then the cookie, so a reload starts blank. The cookie also
   * goes when the dialog is already gone, or the key no longer opens it or is malformed, since it
   * names nothing then. It stays on any other failure, so trying again can still forget. Set
   * before the response is built: Hono adds headers set on the context to the response `c.json` or `onError` builds.
   */
  app.post('/api/start/dialog/glom', async (c) => {
    const glom = () => deleteCookie(c, COOKIE, { path: '/api/', secure: true });
    try {
      const svar = await (await som(c, 'besokare')).invoke('start/glom', nyckelFran(c));
      glom();
      return c.json(svar);
    } catch (e) {
      const code = errorCodeOf(e);
      if (code === 'not_found' || code === 'validation_failed') glom();
      throw e;
    }
  });

  app.get('/api/start/dialog', async (c) => c.json(await (await som(c, 'besokare')).invoke('start/dialog', nyckelFran(c))));

  /**
   * An answer. In AI mode the assistant answers in the same request: the visitor waits a few
   * seconds for the next question, as in any chat. The response is the dialog as it then stands.
   */
  app.post('/api/start/dialog/svar', async (c) => {
    const body = await lasJson(c);
    const nyckel = nyckelFran(c);
    const besokare = await som(c, 'besokare');
    const svar = await besokare.invoke<{ lage: string }>('start/svara', { ...nyckel, text: body.text });
    if (svar.lage === 'ai') {
      const env = c.env as StartEnv;
      const assistent = await som(c, 'assistent');
      const node = nodeFor(c.req.raw, c.env);
      await assistentTur({
        assistent,
        host: createModelHost({
          env: env as unknown as Record<string, string | undefined>,
          ...(env.AI ? { aiBinding: env.AI } : {}),
          sent: 'The visitor’s answers and the draft so far',
          // The day's cap, asked of the scope before anything is sent.
          guard: async () => {
            const tak = await assistent.invoke<{ natt: boolean }>('start/dygnstak', {});
            if (tak.natt) throw new DygnstakNatt('the daily model budget is spent');
          },
        }),
        dialogId: nyckel.dialogId,
        attribution: {
          tenant: node.tenantId,
          scope: node.scopeId,
          vertical: startManifest.id,
          version: startManifest.version,
          operation: 'start/assistent-svar',
        },
      });
    }
    return c.json(await besokare.invoke('start/dialog', nyckel));
  });

  app.post('/api/start/dialog/utkast', async (c) => {
    const body = await lasJson(c);
    return c.json(await (await som(c, 'besokare')).invoke('start/redigera-utkast', { ...nyckelFran(c), andring: body.andring }));
  });

  /** A share link: a page path with the key in the fragment, which no server and no Referer ever sees. */
  app.post('/api/start/dialog/dela', async (c) => {
    const body = await lasJson(c);
    const { delnyckel } = await (await som(c, 'besokare')).invoke<{ delnyckel: string }>('start/dela', nyckelFran(c));
    return c.json({ lank: `${body.sprak === 'en' ? '/en/draft/' : '/utkast/'}#${delnyckel}` });
  });

  // ── The share link ───────────────────────────────────────────────────────

  /** POST, so the key travels in a body and not in a URL a log would keep. */
  app.post('/api/start/delat', async (c) => {
    const body = await lasJson(c);
    return c.json(await (await som(c, 'lanklasare')).invoke('start/las-delat', { delnyckel: body.delnyckel }));
  });

  // ── The claim, after the dashboard's login ───────────────────────────────

  /**
   * "Save and build" sends the visitor here. Not signed in: to the login, which returns here.
   * Signed in (open sign-up admits a newcomer as `utkastagare`): claim the draft the cookie names,
   * give the person the `utkast` shape on it, and land them on it.
   */
  app.get('/api/start/ta-over', async (c) => {
    const sprak = c.req.query('sprak') === 'en' ? 'en' : 'sv';
    const who = await door.caller(c);
    if (!who) return c.redirect(`/api/auth/login?returnTo=${encodeURIComponent(`/api/start/ta-over?sprak=${sprak}`)}`);
    const utkast = await (await stub(c)).invoke<{ id: string }>('start/ta-over', nyckelFran(c));
    const ref: EntityRef = { entityType: 'utkast', entityId: utkast.id };
    await grantDeclaredShape(c, ref, who.principal);
    return c.redirect(`${sprak === 'en' ? '/en/saved/' : '/sparat/'}#${utkast.id}`);
  });
}
