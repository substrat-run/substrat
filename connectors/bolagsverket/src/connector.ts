import type { ConnectionCredential, ConnectionProbe } from '@substrat-run/contracts';
import { deadlineFetch, type ConnectionContext, type FetchLike } from '@substrat-run/kernel';
import { BolagsverketApi } from './api.js';
import { BOLAGSVERKET_READ_SCOPE, bolagsverketCredential, type BolagsverketConfig, type BolagsverketCredential } from './config.js';
import { BolagsverketError } from './errors.js';
import type { Fetch } from './token.js';

/**
 * The connection-level half of the connector (#2855): the two probes and the credential summary.
 *
 * The credential is the tenant's own: a client id and secret Bolagsverket issued to them,
 * pasted into the dashboard's door and sealed in a per-tenant connection. The provider's
 * 60-a-minute limit is per client, so each tenant's traffic is metered on its own pair.
 *
 * Nothing here is handed the platform (#3377): a probe of a stored pair is handed one
 * connection's worth of it, a `ConnectionContext` the platform opened, whose `fetch` the platform
 * records as that connection's uses. The control plane calls these over the one call contract
 * (D-73), in its own process or through the connector's script (`remote.ts`).
 */

export const BOLAGSVERKET_PROVIDER = 'bolagsverket';

/**
 * The standing grants a connection needs: none. A lookup lands through the operation a
 * vertical declares in its `connections` landing, and the platform grants that declaration's
 * key to the connection, so there is no key every Bolagsverket connection holds.
 */
export const BOLAGSVERKET_CONNECTION_GRANTS = [] as const;

/** What a probe of a stored pair takes beside its connection: the deployment's configuration. */
export interface BolagsverketProbeOptions extends BolagsverketConfig {
  timeoutMs?: number;
}

/** A candidate's probe, which has no connection yet, is handed the `fetch` it calls through. */
export interface BolagsverketConnectorOptions extends BolagsverketProbeOptions {
  fetch: FetchLike;
}

/** Probe a pasted credential before it is stored. Touches no connection and records no health. */
export async function probeBolagsverketSecret(
  secret: Record<string, string>,
  options: BolagsverketConnectorOptions,
): Promise<ConnectionProbe> {
  const parsed = bolagsverketCredential.safeParse(secret);
  if (!parsed.success) {
    return {
      ok: false,
      // Incomplete is a refusal: the provider would turn it away, and a round trip to hear
      // so tells nobody anything.
      refused: true,
      accountRef: null,
      accountLabel: null,
      facts: [],
      error: `incomplete Bolagsverket credential: ${parsed.error.issues.map((i) => i.path.join('.')).join(', ')}`,
    };
  }
  return probeWith(parsed.data, deadlineFetch(options.fetch, options.timeoutMs ?? 15_000), options);
}

/**
 * Probe the credential a live connection holds, as the platform opened it. Verifying is a use,
 * so the platform records each call `ctx.fetch` makes against the connection.
 *
 * A stored pair that does not read as one throws: it is the platform's fault (an unopenable
 * credential), never the tenant's credential being refused.
 */
export async function probeBolagsverketConnection(ctx: Pick<ConnectionContext, 'secret' | 'fetch'>, options: BolagsverketProbeOptions): Promise<ConnectionProbe> {
  return probeWith(bolagsverketCredential.parse(ctx.secret), deadlineFetch(ctx.fetch, options.timeoutMs ?? 15_000), options);
}

/**
 * Token plus ping, with no 429 retry: a probe answers a person at a form, and a rate limit
 * says nothing about the credential. The token carries no account, so the probe names the
 * environment and the granted scopes, and `accountRef` stays `null`.
 */
async function probeWith(
  credential: BolagsverketCredential,
  fetch: Fetch,
  options: BolagsverketProbeOptions,
): Promise<ConnectionProbe> {
  const api = new BolagsverketApi(credential, fetch, { ...options, maxRateLimitRetries: 0 });
  try {
    const { environment, scopes } = await api.ping();
    const facts = [
      { label: 'Environment', value: environment },
      { label: 'Scopes', value: scopes.length > 0 ? scopes.join(' ') : '—' },
    ];
    // A ping-only client tests green on the ping and then fails every lookup, so a client
    // without the read scope is not a working connection.
    if (!scopes.includes(BOLAGSVERKET_READ_SCOPE)) {
      return {
        ok: false,
        refused: true,
        accountRef: null,
        accountLabel: null,
        facts: [...facts, { label: 'Lookups', value: `not granted: the client lacks ${BOLAGSVERKET_READ_SCOPE}` }],
        error: `the Bolagsverket client was not granted ${BOLAGSVERKET_READ_SCOPE}, so it cannot look organisations up`,
      };
    }
    return { ok: true, refused: false, accountRef: null, accountLabel: null, facts, error: null };
  } catch (err) {
    return {
      ok: false,
      refused: err instanceof BolagsverketError && err.refused,
      accountRef: null,
      accountLabel: null,
      facts: [],
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * The stored credential, reduced: the client id names the integration, the secret stays masked.
 * Handed the credential the platform opened; it reads nothing else.
 */
export function bolagsverketCredentialSummary(secret: Readonly<Record<string, unknown>>): ConnectionCredential {
  const pair = bolagsverketCredential.parse(secret);
  return {
    fields: [
      { key: 'clientId', label: 'Client ID', value: pair.clientId, masked: false },
      { key: 'clientSecret', label: 'Client secret', value: pair.clientSecret.length < 8 ? '••••••••' : `••••••••${pair.clientSecret.slice(-4)}`, masked: true },
    ],
  };
}

/**
 * The poll floor every registration has. A binding only says where a lookup's answer lands,
 * and the dispatch lands it, so there is nothing to re-read and the provider is not called.
 */
export async function sweepBolagsverket(): Promise<{ found: number; failed: never[] }> {
  return { found: 0, failed: [] };
}
