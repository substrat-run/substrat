/**
 * The SESSION read a vertical mounts — `GET /api/me`: who is signed in here, or why nobody is.
 *
 * Three deployed workers carried this route, each the same four steps in its own words: resolve
 * the signed-in subject, map it to a principal in the routed scope, tell the identity pool what
 * that established (#1670), and — when it bound nobody — say whether the owner seat is waiting to
 * be claimed (#925). They also each picked their own field names, so two of them answered `key`
 * where the third answered `principal`, and a shared header component could not read all three.
 * The route lives here so the answer has one shape, which `@substrat-run/elements`'
 * `<sub-user-menu>` and `<sub-avatar>` read as they are.
 *
 * A vertical supplies only what is its own: how a request resolves to a caller (a vertical that
 * selects among sites resolves the site itself), its directory, and any fields of its own — a
 * role, a capability map — which go beside the standard ones and never replace them.
 *
 * The answers:
 *   - **200 `{ principal, display, email?, …extra }`** — signed in and bound here. `display` is
 *     the issuer's `name`, else `email`, else `You`; never empty. `email` is the issuer's, sent
 *     only when it sent one, verified or not: this is what the header shows, never an identifier
 *     anything is decided on.
 *   - **200 `{ status: 'needs-setup', firstSignInOpen }`** — nobody bound, and the owner seat is
 *     unclaimed. A 200 because it is not a refusal: the app shows "set this up" instead of a
 *     sign-in, and `firstSignInOpen` says whether a plain sign-in still claims the seat or only a
 *     claim link from the dashboard does — the app must not offer a sign-in that binds nobody.
 *     `ownerAddressReserved: true` is added when the seat is reserved for one address (#3202): no
 *     window is open, yet a sign-in whose issuer verified that address claims it, so the app
 *     offers a sign-in with that address instead of sending the owner for a claim link. The
 *     address itself is not in the answer.
 *   - **401** — nobody bound, seat claimed (or never provisioned here). An `HTTPException`, so
 *     the vertical's own `onError` renders it, as `mountOwnerClaim`'s refusals are.
 *
 * A vertical that passes `unbound` gets two answers in place of that 401 (#4640, #4651), because
 * a page that sends a signed-out visitor straight to the issuer must not do the same to a person
 * the issuer has already signed in — that loops, or signs them back in:
 *   - **200 `{ status: 'signed-out' }`** — no session. Nothing else.
 *   - **200 `{ status: 'no-access', principal: null, display, email?, …unbound.extra }`** — the
 *     issuer signed this person in, and they have no principal in this scope. `display` and
 *     `email` are their own, as above, and say nothing of the tenant a 401 did not.
 * `needs-setup` keeps its place before both for a visitor with no session. A signed-in person on an
 * unclaimed seat — one whose issuer verified another address than the one the seat is reserved
 * for — is `no-access` with `ownerSeatUnclaimed: true` (and `firstSignInOpen`,
 * `ownerAddressReserved` as above):
 * answered `needs-setup`, a page took them for signed out and sent them to sign in again, which
 * the issuer's own session answered by signing them straight back in. Without `unbound` the route
 * answers as it always has.
 */

import type { Context, Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import type { ScopeId, TenantId } from '@substrat-run/contracts';
import type { IdentityStub } from './identity-do.js';
import type { AuthChoice } from './instance-auth.js';
import { observePlace, placesReporter } from './places.js';
import type { AuthSubject } from './provider.js';

/** The fields every signed-in answer carries. */
export interface SessionAnswer {
  principal: string;
  display: string;
  email?: string;
}

/** The standard answer for a bound subject — for a host that answers `/api/me` without the mount. */
export function sessionAnswer(principal: string, subject: Pick<AuthSubject, 'name' | 'email'>): SessionAnswer {
  return {
    principal,
    display: subject.name || subject.email || 'You',
    ...(subject.email ? { email: subject.email } : {}),
  };
}

/** What a request resolved to, as the vertical resolves it. */
export interface ResolvedCaller<N> {
  /** The (tenant, scope) the principal was resolved in — the one the seat is read from. */
  node: N;
  subject: AuthSubject | null;
  /** The principal `subject` is bound to in `node`, or null. */
  principal: string | null;
  /** The delivered identity choice — where the place report goes. Null sends none. */
  identity: AuthChoice | null;
  /**
   * Whether this resolve is a place the identity pool should hear about. Default true; false for
   * a scope the platform does not register as one (a site picked in-app rather than routed).
   */
  place?: boolean;
}

/** A bound caller, as `extra` is told about it. */
export interface SignedIn<N> {
  node: N;
  principal: string;
  subject: AuthSubject;
}

/** A signed-in caller with no principal here, as `unbound.extra` is told about it. */
export interface SignedInUnbound<N> {
  node: N;
  subject: AuthSubject;
}

/** The answer for a signed-in person with no seat here. */
export interface NoAccessAnswer {
  status: 'no-access';
  principal: null;
  display: string;
  email?: string;
  /**
   * The owner seat is unclaimed (only with a session, see the header): a page says how it is
   * claimed rather than asking for an invite. `ownerAddressReserved` as in `needs-setup`.
   */
  ownerSeatUnclaimed?: true;
  /** With `ownerSeatUnclaimed`, as in `needs-setup`. */
  firstSignInOpen?: boolean;
  ownerAddressReserved?: true;
}

/** What the vertical supplies. `E` is its worker's bindings; `N` what a request resolves to. */
export interface SessionRouteDeps<E extends object, N extends { tenantId: TenantId; scopeId: ScopeId }> {
  /** Who this request is, in which scope. Resolved once; the route reads nothing else for it. */
  caller: (c: Context<{ Bindings: E }>) => Promise<ResolvedCaller<N>>;
  /** The tenant's identity directory — read only for the owner seat, when nobody is bound. */
  directory: (env: E, node: N) => Pick<IdentityStub, 'ownerSeat'>;
  /** The vertical's own fields, beside the standard ones. A standard field of the same name wins. */
  extra?: (c: Context<{ Bindings: E }>, signedIn: SignedIn<N>) => Promise<Record<string, unknown>>;
  /**
   * Opt in to telling "signed out" from "signed in, no seat here" (see the header): both answer
   * 200 with a `status` instead of 401. `extra` adds the vertical's own fields to `no-access` —
   * a site picker, a sign-up state — which a standard field of the same name overrides. Whatever
   * it adds is shown to a person who holds nothing here, so it must hold nothing of the tenant's.
   */
  unbound?: {
    extra?: (c: Context<{ Bindings: E }>, signedIn: SignedInUnbound<N>) => Promise<Record<string, unknown>>;
  };
}

/** Mount `GET /api/me` on a vertical's Hono app. What its deps throw is passed through untouched. */
export function mountSession<E extends object, N extends { tenantId: TenantId; scopeId: ScopeId }>(
  app: Hono<{ Bindings: E }>,
  deps: SessionRouteDeps<E, N>,
): void {
  app.get('/api/me', async (c) => {
    const { node, subject, principal, identity, place = true } = await deps.caller(c);
    // After the response, and it never throws: one request per login per isolate (#1670). Every
    // screen asks this route first, so this is what catches every way a binding is made — the
    // owner's first sign-in, a claim link, an accepted invite.
    if (subject && place) {
      c.executionCtx.waitUntil(observePlace(placesReporter({ identity }), node.scopeId, subject.sub, principal));
    }
    if (!principal || !subject) {
      const seat = await deps.directory(c.env, node).ownerSeat(node.scopeId);
      // Signed in, and the seat is still unclaimed: a sign-in with another address, or before the
      // claim link. With `unbound` this is `no-access`, so the page does not send them to sign in
      // again; the seat's two flags say no more than `needs-setup` tells anyone signed out.
      if (seat.state === 'unclaimed' && subject && deps.unbound) {
        const own = deps.unbound.extra ? await deps.unbound.extra(c, { node, subject }) : {};
        const { display, email } = sessionAnswer('', subject);
        const answer: NoAccessAnswer = {
          status: 'no-access',
          principal: null,
          display,
          ...(email ? { email } : {}),
          ownerSeatUnclaimed: true,
          firstSignInOpen: seat.firstSignIn?.open ?? false,
          ...(seat.addressReserved ? { ownerAddressReserved: true as const } : {}),
        };
        return c.json({ ...own, ...answer });
      }
      if (seat.state === 'unclaimed') {
        return c.json({
          status: 'needs-setup' as const,
          firstSignInOpen: seat.firstSignIn?.open ?? false,
          ...(seat.addressReserved ? { ownerAddressReserved: true as const } : {}),
        });
      }
      if (!deps.unbound) throw new HTTPException(401, { message: 'unauthorized' });
      if (!subject) return c.json({ status: 'signed-out' as const });
      const own = deps.unbound.extra ? await deps.unbound.extra(c, { node, subject }) : {};
      const { display, email } = sessionAnswer('', subject);
      const answer: NoAccessAnswer = { status: 'no-access', principal: null, display, ...(email ? { email } : {}) };
      return c.json({ ...own, ...answer });
    }
    const own = deps.extra ? await deps.extra(c, { node, principal, subject }) : {};
    return c.json({ ...own, ...sessionAnswer(principal, subject) });
  });
}
