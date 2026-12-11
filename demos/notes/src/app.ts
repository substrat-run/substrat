/**
 * The HTTP app the dev server serves — built here so a test drives the same wiring a browser
 * does.
 *
 * The one thing that differs from a vertical that owns its people is who answers "who is
 * calling". There is no directory lookup and no join: `people` asks the app that owns the
 * people (`devPeople`, the person contract's door), and its three answers are the three
 * statuses below.
 */
import { Hono, type Context } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { invocationLog } from '@substrat-run/vertical-host';
import type { DevCaller, DevLogin, DevPeople } from '@substrat-run/dev-issuer';
import type { ScopeHost } from '@substrat-run/kernel';
import { mountItemNotes, type VouchAt } from './item-notes.js';
import { mountApi } from './routes.js';

export interface AppOptions {
  host: Pick<ScopeHost, 'getScope'>;
  login: Pick<DevLogin, 'handle'>;
  people: DevPeople;
  /**
   * Ask Todo, as the person the request is signed in as, whether they may see the list or item:
   * `seenAsPerson` over a call made for them (`devDelegate`'s `invoke`), as the generated entry asks
   * through `door.peerAs`.
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  vouch: (c: Context<any>, at: VouchAt) => Promise<unknown>;
}

/** What a signed-in person who is not let in is told. No answer says whether they exist. */
const REFUSED = 'the workspace this plugin belongs to does not let you in here';

export function createApp({ host, login, people, vouch }: AppOptions): Hono {
  const app = new Hono();
  app.use('*', invocationLog());

  // The relying-party endpoints. Accounts live at the issuer, and people in the other app.
  app.on(['GET', 'POST'], '/api/auth/*', (c) => login.handle(c.req.raw));

  /**
   * 401 for nobody, 403 for a login the other app does not let in, 503 when it did not answer, 409
   * when the platform cannot tell which instance of it to ask (#3436).
   */
  const callerOf = async (headers: Headers): Promise<DevCaller> => {
    const answer = await people.caller(headers);
    if (answer === null) throw new HTTPException(401, { message: 'unauthorized' });
    if ('refused' in answer) {
      if (answer.refused === 'unavailable') {
        throw new HTTPException(503, { message: 'the workspace this plugin belongs to did not answer' });
      }
      if (answer.refused === 'master-conflict') {
        throw new HTTPException(409, {
          message: 'this tenant runs more than one workspace and this plugin is bound to none that is live; a tenant admin binds the instance',
        });
      }
      throw new HTTPException(403, { message: REFUSED });
    }
    return answer.caller;
  };

  const scopeOf = (caller: DevCaller) =>
    host.getScope(caller.principal, caller.tenantId, caller.scopeId, { verifiedEmail: caller.verifiedEmail });

  // Notes on Todo's items, behind Todo's word: the same routes the generated entry mounts.
  mountItemNotes(app, {
    caller: async (c) => {
      return { scope: await scopeOf(await callerOf(c.req.raw.headers)) };
    },
    vouch,
  });

  mountApi(app, async (c) => scopeOf(await callerOf(c.req.raw.headers)));

  /** Who is signed in. The principal is the person's id in the other app too. */
  app.get('/api/me', async (c) => {
    const caller = await callerOf(c.req.raw.headers);
    return c.json({ principal: caller.principal, display: caller.display });
  });

  return app;
}
