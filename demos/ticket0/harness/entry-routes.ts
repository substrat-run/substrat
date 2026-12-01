/**
 * ticket0's HTTP routes of its own, outside its declared operations (#3523, #3524): the module
 * `substrat.entry.routes` names, which the generated entry mounts behind the door and ahead of the
 * declared operations and the catch-alls. Everything here was `src/worker.ts`'s, in the order it
 * registered them, so the path that answers a request is the one that answered it before.
 *
 * Under `harness/` with the surfaces it mounts, for the reason everything here is: it is the
 * worker's wiring, reading requests and acting as the desk's service accounts, not module code.
 *
 * The node suites mount the SAME surfaces from the same harness files, over a node host (the
 * invites, widget and assistant tests). What differs is host-specific and is all here: which desk a request belongs to (the hostname the router
 * resolved), where the login lives (the issuer the tenant bound), and how background work is kept
 * alive (`executionCtx.waitUntil`).
 *
 * ── Who each route acts as ────────────────────────────────────────────────────
 * A signed-in person acts as themselves: `stub(c)`, or `door.caller(c)` where only the principal is
 * needed. Everything unauthenticated acts as one of the desk's service accounts (`door.service`),
 * which the door minted at provision from `substrat.entry.services`: `widget` for the chat widget,
 * `signup` for the public sign-up surface, `relay` for mail in and out, `ingest` for a hook-token
 * knowledge-base refresh, and `assistant` / `assistant-autonomous` for the answer to a customer.
 * Each holds the keys its role holds and no others.
 *
 * Written against the `Env` and `EntryRoutes` the generated entry exports, so this file is compiled
 * with the entry (`tsconfig.worker.json`) and left out of the node program.
 */
import type { Context, Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { substratError, type ScopeId, type TenantId } from '@substrat-run/contracts';
// The subpath, not the root: the root loads `cloudflare:workers`, which `pnpm lint:entry` cannot import in node.
import { cloudflareClientContext } from '@substrat-run/adapter-cloudflare/client-context';
import { globalFetch } from '@substrat-run/kernel';
import { kickFlags, mountLiveReads, problemResponse, refuseStatus } from '@substrat-run/vertical-host';
import { createModelHost, type ModelAttribution } from '@substrat-run/vertical-host/model';
import { createAnthropic } from '@ai-sdk/anthropic';
import type { EntryRoutes, Env } from '../src/worker.generated.js';
import { API_DOCUMENT } from '../src/api.js';
import { ticket0Manifest } from '../src/manifest.js';
import { CONTACT_BOUND_ROLE, HUMAN_ROLES, STAFF_ROLES, type ServiceRole } from '../src/provision.js';
import { answerConversation, describeModel, errorText, modelFor, recordAssistantFailure } from './assistant.js';
import { mountAssistantStatus } from './assistant-status.js';
import { mountKbRefresh } from './kb-refresh.js';
import { senderFor, sweepOutbound } from './relay.js';
import { inboundConfigFor, receiveInbound } from './inbound.js';
import { mountInvites } from './invites.js';
import { mountWidgetSurface } from './widget-surface.js';
import { mountPortalLive } from './portal-live.js';
import { mountSignupSurface } from './signups.js';

/**
 * The bindings the generated `Env` does not name, which this desk's routes read.
 *
 * PLATFORM-held model credentials (#1054) are deployment-wide on purpose, the one place a bare
 * binding read is the design rather than the bug (#374): the platform pays the provider and meters
 * the desk, and a desk never holds one. Read only by the model host, which reads each row's own
 * variables and nothing else. Every setting a desk is configured with is read through
 * `door.settings`, never off `env`.
 */
type DeskEnv = Env & {
  CLOUDFLARE_AI_BASE_URL?: string;
  CLOUDFLARE_AI_API_TOKEN?: string;
  ANTHROPIC_API_KEY?: string;
  SCALEWAY_API_KEY?: string;
  /** Workers AI, bound by the platform on every pushed vertical (#1054). Absent locally. */
  AI?: unknown;
};

/** The (tenant, scope) a request is addressed to: one desk. */
interface DeskNode {
  tenantId: TenantId;
  scopeId: ScopeId;
}

/**
 * The platform's model host (#1054), over this worker's own bindings. One per request is fine: it
 * holds no state beyond the credential map and the wired factories.
 */
const modelHostFor = (env: DeskEnv) =>
  createModelHost({
    env: env as unknown as Record<string, string | undefined>,
    factories: { anthropic: createAnthropic },
    // The platform binds `env.AI` on every pushed vertical (#1054), so the default Cloudflare row
    // runs with no credential on this script at all. Absent locally and in a test, where the row
    // falls back to its HTTP transport or to extractive.
    ...(env.AI ? { aiBinding: env.AI } : {}),
    sent: 'Customer messages and the knowledge-base excerpts they match',
  });

/** The five keys every model call this desk makes is attributed with. */
const attributionFor = (node: DeskNode): ModelAttribution => ({
  tenant: node.tenantId,
  scope: node.scopeId,
  vertical: ticket0Manifest.id,
  version: ticket0Manifest.version,
  operation: 'ticket0/answer',
});

export function mountRoutes(app: Hono<{ Bindings: Env }>, { door, stub, nodeFor }: EntryRoutes): void {
  type C = Context<{ Bindings: Env }>;
  const service = (c: C, role: ServiceRole, options?: Parameters<typeof door.service>[2]) => door.service(c, role, options);

  // ── Invites: the only way a second person reaches a hosted desk ────────────
  //
  // The flow is `harness/invites.ts`, mounted by the dev server too. What is host-specific is what
  // this passes it: the desk's invite rows and the host's invite verbs (`door.inviteDesk`), how a
  // caller is authenticated, and what "may manage people" means on this vertical.
  mountInvites(app, {
    humanRoles: HUMAN_ROLES,
    staffRoles: STAFF_ROLES,
    contactBoundRole: CONTACT_BOUND_ROLE,
    /** The worker serves the SPA as well as the API, so an invite link points at itself. */
    appOrigin: (c) => new URL(c.req.raw.url).origin,
    subjectOf: (c) => door.subject(c as C),
    /**
     * Gate an admin-only action, and say who passed it. `get-desk` IS the check: it asserts
     * `desk:configure` inside the operation, which only `desk-admin` holds, so the authority comes
     * from this desk's own grants rather than from a second role table out here.
     *
     * What an invite may confer is the kernel's to bound, past this gate (#1931, #1686): a staff
     * invite's role under the assignment bound, a customer invite's bind onto their contact under
     * `contact:invite` on that contact, both asked about the principal returned here.
     */
    requireAdmin: async (c) => {
      await (await stub(c as C)).invoke('ticket0/get-desk', {});
      const who = await door.caller(c as C);
      if (!who) throw new HTTPException(401, { message: 'unauthorized' });
      return { principal: who.principal };
    },
    deskOf: async (c) => {
      const desk = await door.inviteDesk(c as C);
      const { node, directory } = desk;
      /** Claim, and say at which role: read from the pending list before the claim consumes the row. */
      const withRole = async (claim: () => Promise<string | null>) => {
        const pending = await directory.listInvites(node.scopeId);
        const principal = await claim();
        return principal ? { principal, roleKey: pending.find((i) => i.principal === principal)?.roleKey ?? '' } : null;
      };
      return {
        scopeId: node.scopeId,
        store: {
          legacyCount: () => directory.legacyInviteCount(node.scopeId),
          /**
           * The DO stamps `created_at` as epoch millis; every other timestamp this vertical shows
           * is ISO text, and the screen rendering these calls the same `ago()` it calls on rows out
           * of a scope. Normalising here keeps the surface one shape.
           */
          list: async () =>
            (await directory.listInvites(node.scopeId)).map((i) => ({
              principal: i.principal,
              roleKey: i.roleKey,
              email: i.email,
              created_at: new Date(i.createdAt).toISOString(),
            })),
          create: ({ principal, roleKey, email, tokenHash, capabilityId }) =>
            directory.createInvite(node.scopeId, principal, roleKey, email, tokenHash, capabilityId),
          linkOf: (principal) => directory.inviteLink(node.scopeId, principal),
          revoke: async (principal) => {
            await directory.revokeInvite(node.scopeId, principal);
          },
          matches: (tokenHash) => directory.inviteMatches(node.scopeId, tokenHash),
          /**
           * The role is read BEFORE the claim consumes the invite: afterwards the row is gone and
           * nothing can still say whether this person works the desk.
           */
          claimByCapability: (sub, capabilityId, principal) =>
            withRole(() => directory.claimInviteByCapability(node.scopeId, sub, capabilityId, principal)),
          // LEGACY: a hash-only invite minted before #1686 (#2175 tracks retiring it).
          claim: (sub, tokenHash) => withRole(() => directory.claimInvite(node.scopeId, sub, tokenHash)),
        },
        grantRole: (caller, principal, roleKey) => desk.assignScopeRoleBounded(caller, principal, roleKey),
        revokeRole: (principal, roleKey) => desk.revokeScopeRole(principal, roleKey),
        mintLink: (caller, input) => desk.mintBecomeCapabilityBounded(caller, input),
        revokeLink: (caller, capabilityId) => desk.revokeBecomeCapability(caller, capabilityId),
        exchange: (secret) => desk.exchangeCapability(secret),
        /**
         * Only an accepted STAFF invite asks this, for the newcomer's own profile row, and by then
         * the invite has bound them: the caller IS that principal, so the row is written as them.
         */
        invokeAs: async (_principal, operation, input) => (await door.scope(c as C)).invoke(operation, input),
      };
    },
  });

  // ── The knowledge base: the fetching half ──────────────────────────────────
  //
  // Both doors: the caller's stub for the Re-read button, and the desk's `ingest` service for a
  // request presenting a hook token, null before this desk was reconciled onto a version minting it.
  //
  // The runtime's fetch is never handed on BARE (`lint:bound-fetch`): workerd checks the receiver,
  // and a callee is free to call what it was given as `options.fetch(…)`. Bound rather than
  // `globalFetch` because this seam is typed against the DOM `fetch` (the ingester reads a
  // `Response`), the one case the kernel's own note says wants `.bind(globalThis)` and no cast.
  mountKbRefresh(app, stub, globalThis.fetch.bind(globalThis), async (c) => {
    const ingest = await service(c as C, 'ingest');
    if (!ingest) return null;
    return { invoke: <T,>(op: string, input: unknown) => ingest.scope.invoke(op, input) as Promise<T> };
  });

  // Which model THIS install would answer with, beside its failed turns: the read behind
  // Settings → Assistant. Per install, through the desk's settings, like the job.
  mountAssistantStatus(app, stub, async (c) => {
    const env = c.env as DeskEnv;
    const settings = await door.settings(env, nodeFor(c.req.raw, env));
    return describeModel(modelHostFor(env), settings.TICKET0_MODEL as string | undefined);
  });

  // ── The public widget surface ──────────────────────────────────────────────
  mountWidgetSurface(app, {
    /**
     * One desk per hostname, and the ROUTER decides which: the embedding origin does not pick the
     * desk here, it is only checked against the desk the hostname already resolved to.
     */
    resolveDesk: async (c) => {
      const node = nodeFor(c.req.raw, c.env as Env);
      const widget = await service(c as C, 'widget');
      if (!widget) return null; // not provisioned yet: no desk to embed
      const invoke = <T,>(op: string, input: unknown) => widget.scope.invoke(op, input) as Promise<T>;
      const declared = await invoke<{ origins: string[] }>('ticket0/widget-origins', {});
      const surface = door.liveReads(c.env as Env);
      // The rate limiter's scope. One script answers for every desk the router sends it, so the
      // node, asserted by the router with a signature and never read off a header the caller
      // controls, is what keeps one desk's flood out of another's budget.
      return {
        invoke,
        allowedOrigins: declared.origins,
        deskKey: `${node.tenantId}:${node.scopeId}`,
        // A visitor's live feed subscribes as this desk's widget service (#1853).
        ...(surface ? { live: { surface, subscriber: { ...node, principal: widget.principal } } } : {}),
      };
    },
    // The edge knows where the request came from; the adapter is the one place that reads
    // `request.cf`, and the operation sees only the normalised shape.
    clientOf: (c) => cloudflareClientContext(c.req.raw),
    onCustomerMessage: (c, m) => {
      // `waitUntil`, not a floating promise: a Workers isolate stops executing the moment the
      // response is returned, so an un-tracked model call would be cancelled mid-flight and the
      // visitor would watch the dots spin until the widget's own ceiling gave up.
      c.executionCtx.waitUntil(answerFor(c as C, m));
    },
  });

  // ── The public signup surface ──────────────────────────────────────────────
  mountSignupSurface(app, {
    /**
     * One desk per hostname, as with the widget. The allowlist is read through the SIGNUP
     * service's own key rather than the widget's: each door holds exactly one key.
     */
    resolveDesk: async (c) => {
      // The kick flags (#381): a signup queues its confirmation mail as a platform intent, and the
      // flag on this response is what has the router drain it in seconds, not at the sweep.
      const signup = await service(c as C, 'signup', kickFlags((name, value) => c.header(name, value)));
      // Null before this desk was reconciled onto a version minting the signup principal (#1172):
      // the surface turns it into a denial rather than a crash.
      if (!signup) return null;
      const invoke = <T,>(op: string, input: unknown) => signup.scope.invoke(op, input) as Promise<T>;
      const declared = await invoke<{ origins: string[] }>('ticket0/signup-origins', {});
      return { invoke, allowedOrigins: declared.origins };
    },
    /** A token link out of an email. Exactly one candidate: the hostname resolved a desk first. */
    desksForToken: async (c) => {
      const signup = await service(c as C, 'signup');
      if (!signup) return [];
      return [{ invoke: <T,>(op: string, input: unknown) => signup.scope.invoke(op, input) as Promise<T>, allowedOrigins: [] }];
    },
    /**
     * The URL the browser just reached, rather than a `Host` header taken on trust. Behind the
     * router a request only arrives here for a hostname the platform routes to this script, and
     * its scope came from a SIGNED assertion, so this origin is the desk's own.
     */
    publicOriginOf: (c) => new URL(c.req.url).origin,
    // No mail is sent from here (#3374 B1): `ticket0/submit-signup` queues the confirmation as an
    // email intent in its own transaction, and the kick flags on the signup stub have the router
    // drain it within seconds.
  });

  /**
   * Answer one customer message as this desk's assistant, out of band.
   *
   * Nothing that goes wrong in here is allowed to be silent: the reason is logged, where the
   * platform's observability tail can read it, and recorded on the conversation as a failed turn,
   * where the desk draws it: by the assistant when it can still write, by the widget otherwise.
   */
  async function answerFor(c: C, m: { conversationId: string; messageId: string; body: string }): Promise<void> {
    const env = c.env as DeskEnv;
    const node = nodeFor(c.req.raw, env);
    const where = { scope: node.scopeId, conversation: m.conversationId, message: m.messageId };
    let model = 'unknown';
    try {
      const settings = await door.settings(env, node);
      // A provider the platform holds nothing for ⇒ the extractive model, which quotes the
      // best-matching section and labels itself `offline/extractive`. A desk still answers.
      const chosen = modelFor({
        spec: settings.TICKET0_MODEL as string | undefined,
        host: modelHostFor(env),
        attribution: attributionFor(node),
      });
      model = chosen.label;
      /**
       * WHICH assistant answers: the desk's own policy, read as the widget service. A supervised
       * desk answers as `assistant`, which holds no `conversation:reply-public`, so the answer is
       * recorded as `drafted` for a person to send; an autonomous desk answers as the principal
       * that holds the key. The kernel decides whether it may go out; this only picks who asks.
       */
      const widget = await service(c, 'widget');
      if (!widget) {
        throw new Error('this desk has no widget service principal — provision never minted one, so nothing can answer');
      }
      const { autonomous } = await (widget.scope.invoke('ticket0/assistant-mode', {}) as Promise<{ autonomous: boolean }>);
      const role: ServiceRole = autonomous ? 'assistant-autonomous' : 'assistant';
      const assistant = await service(c, role);
      if (!assistant) {
        // A desk that turned autonomy on before its reconcile minted the principal lands here,
        // recorded as a failure rather than quietly answered by the supervised one.
        throw new Error(
          `this desk has no '${role}' service principal — provision never minted one, so nothing can answer` +
            (autonomous ? ' (autonomy is on; a reconcile mints it)' : ''),
        );
      }
      const outcome = await answerConversation(
        { invoke: (op, input, options) => assistant.scope.invoke(op, input, options) as Promise<never> },
        { conversationId: m.conversationId, messageId: m.messageId, question: m.body },
        chosen,
      );
      // The turn already carries this; the log line is for whoever is tailing the worker.
      if (outcome.outcome === 'failed') {
        console.error('ticket0 assistant: turn failed', { ...where, model, error: outcome.detail });
      }
    } catch (err) {
      const error = errorText(err);
      console.error('ticket0 assistant: could not run', { ...where, model, error });
      // The last resort: the assistant could not write its own failure, so the widget, the
      // principal that just accepted the message, writes it. Best effort.
      try {
        const widget = await service(c, 'widget');
        if (!widget) throw new Error('no widget service principal either');
        await recordAssistantFailure(
          { invoke: (op, input) => widget.scope.invoke(op, input) as Promise<never> },
          { conversationId: m.conversationId, messageId: m.messageId, model, error: err },
        );
      } catch (recordErr) {
        console.error('ticket0 assistant: could not record the failure either', { ...where, model, error: errorText(recordErr) });
      }
    }
  }

  // ── The email relay ────────────────────────────────────────────────────────

  /**
   * What turns a public reply into mail (#935): a sweep that rides `executionCtx.waitUntil` off the
   * request that CREATED the work. Middleware around the declared reply route, registered before
   * the declared operations, so it wraps the handler rather than shadowing it; `await next()`
   * first, so the sweep sees a COMMITTED reply, and a refused one sweeps nothing.
   *
   * A TRIGGER, not the only way a message gets sent: `list-pending-outbound` is defined by the
   * absence of a delivery, so a sweep that never ran leaves the message for the next one.
   */
  app.post('/api/conversations/:conversationId/replies', async (c, next) => {
    await next();
    if (c.res.status >= 400) return;
    // The getter THROWS when there is no execution context (a direct `app.request(…)`, as a test
    // drives an app). Read after `await next()` has set a successful response, that would be a 500,
    // so the absence is caught and nothing else is.
    let post: typeof c.executionCtx;
    try {
      post = c.executionCtx;
    } catch {
      return;
    }
    post.waitUntil(sweepFor(c));
  });

  /**
   * Send this desk's waiting replies, out of band, as the desk's own `relay` principal, which holds
   * `conversation:relay` and nothing else. Nothing in here throws into the response: a failure is
   * logged and the message stays pending, which is the truthful state (`harness/relay.ts`).
   */
  async function sweepFor(c: C): Promise<void> {
    const node = nodeFor(c.req.raw, c.env);
    try {
      const relay = await service(c, 'relay');
      // Null before this desk was reconciled onto a version minting the relay principal (#1172).
      if (!relay) return;
      const settings = await door.settings(c.env, node);
      const sender = senderFor(settings as { RESEND_API_KEY?: string }, globalFetch);
      const report = await sweepOutbound({
        invoke: <T,>(op: string, input: unknown) => relay.scope.invoke(op, input) as Promise<T>,
        sender,
      });
      if (report.failed > 0) {
        console.error('ticket0: relay sweep left messages unsent', { scope: node.scopeId, provider: sender.name, ...report });
      }
    } catch (error) {
      console.error('ticket0: relay sweep failed', { scope: node.scopeId, error: errorText(error) });
    }
  }

  /**
   * Mail arriving (#934): Resend's inbound webhook, received as the desk's `relay`.
   *
   * Inert unless this desk was given BOTH `RESEND_WEBHOOK_SECRET` and `RESEND_API_KEY`: a 404 then,
   * the same answer as a route that does not exist, rather than a door that refuses signatures and
   * so advertises itself. `harness/inbound.ts` holds the rules: verify the Svix signature, re-read
   * the email by id, ingest the re-read.
   */
  app.post('/api/email/inbound', async (c) => {
    const node = nodeFor(c.req.raw, c.env);
    const relay = await service(c, 'relay');
    const settings = await door.settings(c.env, node);
    const config = inboundConfigFor(settings as { RESEND_API_KEY?: string; RESEND_WEBHOOK_SECRET?: string }, globalFetch);
    if (!relay || !config) return problemResponse(c, substratError('not_found', 'not found'));
    try {
      const result = await receiveInbound({
        config,
        headers: c.req.raw.headers,
        body: await c.req.text(),
        invoke: <T,>(op: string, input: unknown) => relay.scope.invoke(op, input) as Promise<T>,
      });
      if (result.status !== 200 || 'ignored' in result.body) {
        console.warn('ticket0: inbound mail not ingested', { scope: node.scopeId, status: result.status, ...result.body });
      } else if ('attachmentsNoted' in result.body && result.body.attachmentsNoted > 0) {
        // Counts only: the bytes were not kept, and the desk's note names the files.
        console.warn('ticket0: inbound mail attachments not stored', {
          scope: node.scopeId,
          messageId: result.body.messageId,
          attachments: result.body.attachmentsNoted,
        });
      }
      return new Response(JSON.stringify(result.body), { status: result.status, headers: { 'content-type': 'application/json' } });
    } catch (error) {
      // The ingest refused. A 500 asks Resend to retry, which is right for a desk that is briefly
      // unavailable and harmless otherwise: the ingest is idempotent.
      console.error('ticket0: inbound mail ingest failed', { scope: node.scopeId, error: errorText(error) });
      return refuseStatus(c, 500, 'ingest failed');
    }
  });

  // ── Live reads (#938) ──────────────────────────────────────────────────────
  //
  // The change feed the inbox and the conversation view hold open (`mountLiveReads`: the Origin
  // gate and the pure host's 501). The session's expiry rides along, so the scope closes the socket
  // when the session ends rather than when somebody closes the tab.
  const liveCaller = async (c: C) => {
    const who = await door.caller(c);
    return who ? { ...who.node, principal: who.principal, ...(who.expiresAt ? { expiresAt: who.expiresAt } : {}) } : null;
  };
  mountLiveReads(app, { live: (c) => door.liveReads(c.env), subscriber: liveCaller });
  // The portal's one-conversation feed, rooted at the conversation's public thread and gated by the
  // customer's own grant (`harness/portal-live.ts`).
  mountPortalLive(app, { live: (c) => door.liveReads(c.env), caller: liveCaller });

  // The OpenAPI document at the root, where the desk has always served it. Session-gated like the
  // rest: the spec enumerates the surface, so it is for signed-in callers.
  app.get('/openapi.json', async (c) => {
    if (!(await door.caller(c))) throw new HTTPException(401, { message: 'unauthorized' });
    return c.json(API_DOCUMENT);
  });
}
