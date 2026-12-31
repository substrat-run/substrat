/**
 * The fixture's two connectors: host code, never module code. `substrat.connectors` in package.json names this
 * file, and `substrat push` imports it as data, so it reads no live host.
 *
 * - `fixture.hook` takes a provider's webhook. It declares `webhook: { scheme: 'github', secretField }`: the
 *   platform verifies the call's signature with the signing secret a person typed (the secret is withheld from
 *   this code on every call) and answers the provider before `handle` runs. `handle` lands ONE row per bound
 *   scope, by the delivery's id, through the module's `callbacks/land`.
 * - `fixture.idp` is connected by a consent round the platform runs (`oauth`, no credential in this code). The
 *   provider's host is the one entry of package.json `substrat.outbound` (a placeholder that resolves nowhere until
 *   it is edited, so the module still checks out). The app's OAuth client is the platform's, never this app's.
 *
 * Nothing here is a credential, an account or a real provider.
 */
import { ConnectorRefusal, type FetchLike } from '@substrat-run/kernel';
import { CREDENTIAL_REF_HEADER, credentialRefHeader } from '@substrat-run/contracts';
import { defineConnectors, injectedConnector } from '@substrat-run/vertical-host/connectors';
import pkg from '../package.json' with { type: 'json' };

/**
 * The provider host of the OAuth connector: the one host `substrat.outbound` lists, read from package.json, which both runs
 * see (the push reads this module in Node; the deployed worker bundles it). Edit that one entry before the push.
 * With none listed there is NO `fixture.idp` at all, never a stand-in host: the round is refused, and the app says so.
 */
export const OAUTH_HOST: string | undefined = pkg.substrat.outbound[0];

const IDP = 'fixture.idp';

export const connectors = defineConnectors({
  'fixture.hook': {
    label: 'Fixture hook',
    description: "A provider that calls back: the platform verifies the call's signature and lands one row.",
    fields: [{ key: 'signingSecret', label: 'Webhook signing secret', secret: true, sentTo: { hosts: [] } }],
    grants: ['callbacks:land'],
    // It names no remote account: the one it reports is this fixture's own.
    async probeCandidate() {
      return { ok: true, accountRef: 'fixture-hook', accountLabel: 'Fixture hook' };
    },
    async probe() {
      return { ok: true, accountRef: 'fixture-hook', accountLabel: 'Fixture hook' };
    },
    webhook: {
      scheme: 'github',
      secretField: 'signingSecret',
      async handle(ctx, delivery) {
        // One input per bound scope, safe to repeat: the landing keys its row by the delivery's id.
        return { scopes: ctx.bindings.map((b) => ({ scopeId: b.scopeId, land: [{ deliveryId: delivery.id, event: delivery.headers['x-github-event'] ?? 'unknown' }] })) };
      },
    },
  },

  ...(OAUTH_HOST === undefined ? {} : { [IDP]: injectedConnector({
    label: 'Fixture identity provider',
    description: 'A provider the platform connects by a consent round and whose token it renews.',
    fields: [{ key: 'accessToken', label: 'Access token', secret: true, sentTo: { hosts: [OAUTH_HOST] }, injectAs: { as: 'bearer' } }],
    grants: [],
    oauth: {
      authorizeUrl: `https://${OAUTH_HOST}/authorize`,
      tokenUrl: `https://${OAUTH_HOST}/token`,
      scopes: ['profile'],
      accessField: 'accessToken',
    },
    // Both name the account the token belongs to (the connection is keyed on it). The platform injects the token
    // at the exit: the code names the credential and never holds it.
    async probeCandidate(_typed, { fetch }) {
      return whoAmI(OAUTH_HOST, fetch);
    },
    async probe(ctx) {
      return whoAmI(OAUTH_HOST, ctx.fetch);
    },
  }) }),
});

async function whoAmI(host: string, fetch: FetchLike) {
  const res = await fetch(`https://${host}/userinfo`, { headers: { [CREDENTIAL_REF_HEADER]: credentialRefHeader({ provider: IDP, field: 'accessToken' }) } });
  if (!res.ok) throw new ConnectorRefusal(`the provider answered ${res.status}`);
  const who = (await res.json()) as { sub?: unknown };
  if (typeof who.sub !== 'string' || who.sub === '') throw new ConnectorRefusal('the provider named no account');
  return { ok: true, accountRef: who.sub, accountLabel: who.sub };
}
