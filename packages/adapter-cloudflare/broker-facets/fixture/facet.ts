/**
 * The broker's code as a supervised script would carry it: the platform broker as a facet, bundled
 * into one text var by the suite's config and loaded inert through the Worker Loader. Its waits and
 * its policy are short so a retry comes due inside a test; production's are the kernel's.
 *
 * `probe` and `misuse` are the fixture's own, forwarded only because the fixture's supervisor names
 * them: what the facet's env and network are, and what the supervisor answers a request outside its pins.
 */
import { env as ambient } from 'cloudflare:workers';
import { definePlatformDeliveryBrokerFacet } from '../../src/delivery-broker-facet.js';
import type { BrokerPlatformHandle, BrokerScopeRead } from '../../src/broker-facet-seam.js';
import { RETRY_MS } from './constants.js';

const Base = definePlatformDeliveryBrokerFacet({
  settleWaitsMs: [10],
  livePolicy: { backoff: { initialMs: RETRY_MS, multiplier: 1, maxMs: RETRY_MS }, jitter: 0 },
});

export class BrokerFacet extends Base {
  /** A fresh value per construction: a reload is a new instance. */
  readonly #instance = crypto.randomUUID();

  async probe(): Promise<{ envKeys: string[]; ambientEnvKeys: string[]; fetchError: string | null; instance: string }> {
    let fetchError: string | null = null;
    try {
      await fetch('https://example.com/');
    } catch (err) {
      fetchError = err instanceof Error ? err.message : String(err);
    }
    return {
      envKeys: Object.keys(this.env as object),
      ambientEnvKeys: Object.keys((ambient ?? {}) as object),
      fetchError,
      instance: this.#instance,
    };
  }

  /** Each request outside this broker's pins, and what the supervisor answered it. */
  async misuse(tenantId: string, scopeId: string, other: string): Promise<{ what: string; error: string | null }[]> {
    const platform = (this as unknown as { facetPlatform(): BrokerPlatformHandle }).facetPlatform();
    const tries: [string, () => Promise<unknown>][] = [
      ['read a scope no handoff came from', () => platform.scopeState(other, 'intentDeliveryState', 'x')],
      ['witness a scope no handoff came from', () => platform.witness(other, {}, 'z', 1)],
      ['drain for another tenant', () => platform.drain({ tenantId: other, scopeId })],
      ['ship a scope no handoff came from', () => platform.ship({ tenantId, scopeId: other })],
      ['call a scope method no receiver reads', () => platform.scopeState(scopeId, 'deliveryWitness' as BrokerScopeRead, 'x')],
    ];
    const out: { what: string; error: string | null }[] = [];
    for (const [what, run] of tries) {
      try {
        await run();
        out.push({ what, error: null });
      } catch (err) {
        out.push({ what, error: err instanceof Error ? err.message : String(err) });
      }
    }
    return out;
  }
}
