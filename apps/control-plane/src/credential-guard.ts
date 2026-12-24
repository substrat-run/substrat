import { ConnectorRefusal, credentialBoundFetch, settleConnectionUse, type CredentialBindingViolation, type FetchLike } from '@substrat-run/kernel';
import type { CredentialBindings } from '@substrat-run/contracts';
import type { CredentialGuard, CredentialGuardAt } from '@substrat-run/control-plane-api';

/**
 * D-81 for the first-party connectors (#3640): every `fetch` the control plane hands a first-party
 * connector together with a connection's credential goes through a guard built here, from the
 * registration's `credentialHosts`, judged as the vertical-defined path judges (the kernel's
 * `credentialBoundFetch`).
 *
 * ENFORCED for every provider, with no setting and no exception: a request that carries a bound value
 * somewhere its binding does not admit is refused before it is sent, a redirect is followed by hand and
 * judged hop by hop while a bound value rides, and the refusal is a failed use of the connection, where
 * its health shows uses. Each such request is also one `credential-binding` log line (provider,
 * connection, field, host, method; never the value or the path).
 *
 * Until 2026-12 a setting could narrow it (`CREDENTIAL_BINDING_OBSERVE`, a list of providers only
 * observed), and both environments named Bolagsverket in it while TEST timed its probes both ways. That
 * timing was read on 2026-12-23, and the setting went with the comparison: a value still configured is
 * ignored.
 */

/** The credential's string values: what a request could carry. */
function stringsOf(secret: Readonly<Record<string, unknown>>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(secret)) if (typeof value === 'string') out[key] = value;
  return out;
}

/** One line per refusal, in the shape Workers Logs indexes. */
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
      outcome: 'refused',
      admits: v.binding.hosts,
    }),
  );
}

/**
 * The guard for one provider: `bindingsOf` is the registration's `credentialHosts` for this
 * environment, read for each opened credential (a WooCommerce or Shopify binding names the
 * connection's own store).
 */
export function credentialGuard(provider: string, bindingsOf: (secret: Readonly<Record<string, string>>) => CredentialBindings): CredentialGuard {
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
          outcome: 'unreadable-refused',
          error: e instanceof Error ? e.message : String(e),
        }),
      );
      const refusal = new ConnectorRefusal(`${provider}: the hosts this credential may be sent to could not be read, so nothing is sent with it (D-81)`);
      return async () => {
        await at.recordRefusal?.(settleConnectionUse(provider, 0, { error: refusal }));
        throw refusal;
      };
    }
    const guarded = credentialBoundFetch(fetch, { provider, secret, bindings, enforce: true, onViolation: (v) => logViolation(at, v) });
    if (!at.recordRefusal || guarded === fetch) return guarded;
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
