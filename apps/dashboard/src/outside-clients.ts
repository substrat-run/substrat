import { OUTSIDE_CLIENTS_CONFIG_PREFIX, type ScopeId } from '@substrat-run/contracts';
import { z } from 'zod';

/**
 * The outside apps a team lets reach one of its apps' API (#4395).
 *
 * An app built outside Substrat signs a person in at the team auth-server and asks for a token for
 * the app's API, `https://<host>/api` (`apiResourceOf`). The auth-server mints one only to a client
 * on this list, and only after the person consented to that app having the API
 * (`demos/auth-server/src/outside-clients.ts`). Each entry is a client id: a CIMD document's https
 * address, or the id of a client an administrator registered at the auth-server by hand.
 *
 * It is kept in the dashboard as one row of `dashboard_app_env` under `substrat:outside-clients`,
 * beside the app's `substrat:auth`, and edited with the same key, `dashboard:provision-app`: the
 * people who may change how an app signs people in may change who reaches it from outside (the
 * owner's decision of 2026-12-24). It is delivered to the auth-server the app signs in with as
 * `substrat:outside-clients:<app scope id>`, the WHOLE list each time, `""` for none.
 */

/** The reserved `dashboard_app_env` key the list is kept under. */
export const OUTSIDE_CLIENTS_KEY = 'substrat:outside-clients';

/** The auth-server's own bounds (`parseOutsideClientsEntry`), so a list saved here is one it takes. */
export const MAX_OUTSIDE_CLIENTS = 64;
const MAX_CLIENT_ID_LENGTH = 2048;

/** Why `id` is not a client id the auth-server would take, or undefined when it is one. */
function clientIdProblem(id: string): string | undefined {
  if (id.length === 0 || id.length > MAX_CLIENT_ID_LENGTH || /\s/.test(id)) return 'is not a client id';
  if (!/^[a-z][a-z0-9+.-]*:/i.test(id)) return undefined;
  let url: URL;
  try {
    url = new URL(id);
  } catch {
    return 'is not a client id';
  }
  if (url.protocol !== 'https:') return 'is a URL but not https, which a CIMD client id must be';
  if (url.hash || id.includes('#')) return 'carries a fragment';
  if (url.username || url.password) return 'carries credentials';
  return undefined;
}

/** A list as it is saved: each id checked, repeats dropped, order kept. */
export const outsideClientIds = z
  .array(z.string())
  .max(MAX_OUTSIDE_CLIENTS)
  .superRefine((ids, ctx) => {
    ids.forEach((id, i) => {
      const problem = clientIdProblem(id);
      if (problem) ctx.addIssue({ code: 'custom', path: [i], message: `${JSON.stringify(id)} ${problem}` });
    });
  })
  .transform((ids) => [...new Set(ids)]);

/** The entry the auth-server reads for an app: the list as JSON, or `""` for none. */
export function outsideClientsEntry(appScopeId: ScopeId, clientIds: readonly string[]): { key: string; value: string } {
  return { key: `${OUTSIDE_CLIENTS_CONFIG_PREFIX}${appScopeId}`, value: clientIds.length > 0 ? JSON.stringify(clientIds) : '' };
}
