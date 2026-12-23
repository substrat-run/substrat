import { ConnectorRefusal, credentialBoundFetch, settleConnectionUse, type CredentialBindingViolation, type FetchLike } from '@substrat-run/kernel';
import type { CredentialBindings } from '@substrat-run/contracts';
import type { CredentialGuard, CredentialGuardAt } from '@substrat-run/control-plane-api';

/**
 * D-81 for the first-party connectors (#3640): every `fetch` the control plane hands a first-party
 * connector together with a connection's credential goes through a guard built here, from the
 * registration's `credentialHosts`, judged as the vertical-defined path judges (the kernel's
 * `credentialBoundFetch`).
 *
 * ENFORCED for every provider: a request that carries a bound value somewhere its binding does not
 * admit is refused before it is sent, a redirect is followed by hand and judged hop by hop while a
 * bound value rides, and the refusal is a failed use of the connection, where its health shows uses.
 * Each such request is also one `credential-binding` log line (provider, connection, field, host,
 * method; never the value or the path).
 *
 * The exception is named, never the rule: a provider listed in `CREDENTIAL_BINDING_OBSERVE` is only
 * OBSERVED, every request sent exactly as before, the runtime following its redirects, with the same
 * line for each request enforcing would refuse (a `hop: "redirect"` line says the runtime followed a
 * redirect off the bound host with the value on the request that started it). Leaving the setting out
 * enforces every provider, a new one included; there is no wildcard. Until 2026-12 the switch ran the
 * other way (`CREDENTIAL_BINDING_ENFORCE`, a list of enforced providers), and both environments
 * enforced every provider but Bolagsverket, whose probes TEST times both ways (`PROBE_CONNECTOR_HOP`),
 * a comparison enforcing turns off.
 */

export interface CredentialGuardEnv {
  /**
   * Providers whose first-party connector's credential binding is only OBSERVED, comma-separated
   * (`bolagsverket`). Every other provider is enforced. Unset or empty: every provider is enforced.
   * A `*` names no provider: the rule cannot be turned off for all at once.
   */
  CREDENTIAL_BINDING_OBSERVE?: string;
}

/** Whether `provider`'s binding is enforced in this environment: always, unless it is named to be observed. */
export function enforcesCredentialBinding(env: CredentialGuardEnv, provider: string): boolean {
  const observed = (env.CREDENTIAL_BINDING_OBSERVE ?? '').split(',').map((p) => p.trim()).filter(Boolean);
  return !observed.includes(provider);
}

/** The credential's string values: what a request could carry. */
function stringsOf(secret: Readonly<Record<string, unknown>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(secret)) if (typeof value === 'string') out[key] = value;
  return out;
}

/** One line per violation, observed or refused, in the shape Workers Logs indexes. */
function logViolation(at: CredentialGuardAt, v: CredentialBindingViolation): void {
  console.warn(
    JSON.stringify({
      connector: 'credential-binding',
      provider: v.provider,
      connectionId: at.connectionId,
      field: v.field,
      host: v.host,
      method: v.method,
      hop: v.hop,
      outcome: v.refused ? 'refused' : 'observed',
      admits: v.binding.hosts,
    }),
  );
}

/**
 * The guard for one provider: `bindingsOf` is the registration's `credentialHosts` for this
 * environment, read for each opened credential (a WooCommerce or Shopify binding names the
 * connection's own store).
 */
export function credentialGuard(env: CredentialGuardEnv, provider: string, bindingsOf: (secret: Readonly<Record<string, string>>) => CredentialBindings): CredentialGuard {
  const enforce = enforcesCredentialBinding(env, provider);
  return (fetch: FetchLike, at: CredentialGuardAt): FetchLike => {
    const secret = stringsOf(at.secret);
    let bindings: CredentialBindings;
    try {
      bindings = bindingsOf(secret);
    } catch (e) {
      // A configured host outside the outbound grammar (a `localhost` stub) has no binding to judge by.
      console.warn(
        JSON.stringify({
          connector: 'credential-binding',
          provider,
          connectionId: at.connectionId,
          outcome: enforce ? 'unreadable-refused' : 'unreadable-observed',
          error: e instanceof Error ? e.message : String(e),
        }),
      );
      if (!enforce) return fetch;
      const refusal = new ConnectorRefusal(`${provider}: the hosts this credential may be sent to could not be read, so nothing is sent with it (D-81)`);
      return async () => {
        await at.recordRefusal?.(settleConnectionUse(provider, 0, { error: refusal }));
        throw refusal;
      };
    }
    const guarded = credentialBoundFetch(fetch, { provider, secret, bindings, enforce, onViolation: (v) => logViolation(at, v) });
    if (!enforce || !at.recordRefusal || guarded === fetch) return guarded;
    const record = at.recordRefusal;
    return async (input, init) => {
      const started = Date.now();
      try {
        return await guarded(input, init);
      } catch (error) {
        // Only the guard's own refusal: anything else reached the recorder beneath it.
        if (error instanceof Error && error.name === 'CredentialBindingRefusal') {
          await record(settleConnectionUse(provider, Math.max(0, Date.now() - started), { error }));
        }
        throw error;
      }
    };
  };
}
