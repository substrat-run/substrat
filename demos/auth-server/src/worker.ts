/**
 * The auth-server as a Cloudflare Worker: a Better Auth OIDC provider.
 *
 * Unlike a kernel vertical, this composes no engines and has no ScopeDO — its whole
 * domain (users, sessions, OAuth clients, tokens, JWKS) is owned by Better Auth inside
 * the issuer DO. It runs in two shapes:
 *
 *   - STANDALONE: its own worker + hostname, one fixed-name issuer DO (`wrangler dev` /
 *     a self-managed deploy with `PUBLIC_ORIGIN` + `ADMIN_*` env).
 *   - HOSTED: pushed to the platform's dispatch namespace and installed per team — the
 *     router asserts the scope, and each installed app is its OWN issuer DO.
 *
 * This file is only the Cloudflare seam: it exports the DO class (which must live in the
 * deploying script) and the Hono app. The whole HTTP surface — routing to the right
 * issuer, the `/api` surface, the K-31 `/internal/*` platform verbs, the inlined admin
 * SPA — lives in `app.ts`, which is node-testable because it never imports
 * `cloudflare:workers`.
 *
 * Local run:  wrangler dev
 */
import { defineDeliveryBrokerDO } from '@substrat-run/adapter-cloudflare/delivery-broker';
import { PLATFORM_DELIVERY_BROKER_KEY } from '@substrat-run/contracts';
import type { DeliveryWitness, HandoffMarks, WitnessReader } from '@substrat-run/kernel';
import { AuthServerDO } from './auth-do.js';
import app from './routes.js';

/**
 * K-74, A5 (#3695): the delivery broker a hosted issuer's deployment runs, in shadow only.
 *
 * The uploader supplies a pushed app's broker class (`SubstratDeliveryBrokerDO`, bound as
 * `SUBSTRAT_DELIVERY_BROKER`) when the bundle registers a broker for it to forward to, which a
 * kernel vertical's `defineScopeDO` does. auth-server has no scope object, so it registers its own
 * here, under the same key, built from the same adapter's `defineDeliveryBrokerDO`:
 *
 * - **the recorder alone** (`shadow`): every message is owed to the recorder, which writes ids and
 *   times into the broker's own database and calls nothing. There is no live receiver: the drain is
 *   the only path that sends the issuer's mail, whatever the platform's switch says.
 * - **the witness is the issuer's journal** (`AuthServerDO.deliveryWitness`), read at comparison
 *   time from the issuer object the scope id names, which is how the hosted worker addresses it.
 *
 * The adapter imports `cloudflare:workers`, so the registration lives in this entry
 * and `routes.ts` stays node-testable.
 */
interface IssuerBrokerEnv {
  AUTH?: { idFromName(name: string): unknown; get(id: unknown): unknown };
}

interface IssuerWitnessRpc {
  deliveryWitness(after: HandoffMarks, before: string, limit: number, since?: string): Promise<DeliveryWitness[]>;
}

/** The issuer's broker class: the recorder, and the journal as the comparison's witness. */
function defineIssuerDeliveryBrokerDO() {
  return defineDeliveryBrokerDO<IssuerBrokerEnv>({
    shadow: true,
    witness: (env): WitnessReader => (scope, before, limit, since) => {
      const ns = env.AUTH;
      if (!ns) throw new Error('the issuer broker reads its witness through the AUTH namespace, and this script binds none');
      const issuer = ns.get(ns.idFromName(scope.scopeId)) as IssuerWitnessRpc;
      return issuer.deliveryWitness(scope.start, before, limit, ...(since === undefined ? [] : [since]));
    },
  });
}

/**
 * Register the issuer's broker for the platform's supplied class to forward to. The first
 * registration in an isolate wins, as `registerPlatformDeliveryBroker`'s does.
 */
function registerIssuerDeliveryBroker(): void {
  const slot = globalThis as unknown as Record<symbol, (() => unknown) | undefined>;
  const key = Symbol.for(PLATFORM_DELIVERY_BROKER_KEY);
  if (slot[key]) return;
  let made: unknown;
  slot[key] = () => (made ??= defineIssuerDeliveryBrokerDO());
}

registerIssuerDeliveryBroker();

export { AuthServerDO };
export default app;
