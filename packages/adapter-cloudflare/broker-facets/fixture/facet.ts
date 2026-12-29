/**
 * The broker's code as a supervised script would carry it: the platform broker as a facet, bundled
 * into one text var by the suite's config and loaded inert through the Worker Loader. Its waits and
 * its policy are short so a retry comes due inside a test; production's are the kernel's.
 *
 * `probe`, `misuse`, `advance`, `misuseCarried` and `relayProbe` are the fixture's own, forwarded only
 * because the fixture's supervisor names them: what the facet's env and network are, what the
 * supervisor answers a request outside its pins, and a clock the suite moves so a count ship comes due
 * inside a test.
 */
import { env as ambient } from 'cloudflare:workers';
import { scopeId as scopeIdOf, type RelayHandoff } from '@substrat-run/contracts';
import { brokerIdsOf, brokerLakeRows, type BrokerDeliveryEventRecord, type BrokerStateReport } from '@substrat-run/kernel';
import { definePlatformDeliveryBrokerFacet } from '../../src/delivery-broker-facet.js';
import type { BrokerPlatformHandle, BrokerScopeRead } from '../../src/broker-facet-seam.js';
import { RETRY_MS } from './constants.js';

/** How far the broker's clock runs ahead of the wall's: one isolate per broker, so per broker. */
let skewMs = 0;

const Base = definePlatformDeliveryBrokerFacet({
  now: () => Date.now() + skewMs,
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

  /** What the facet's own rows say of a delivery that did not go. */
  async failures() {
    return this.ctx.storage.sql.exec('SELECT message_id AS messageId, last_error AS error, last_status AS status FROM broker_deliveries WHERE last_error IS NOT NULL').toArray();
  }

  /** Move the broker's clock ahead. */
  async advance(ms: number): Promise<void> {
    skewMs += ms;
  }

  /** Each carried write naming something other than this broker, and what the supervisor answered it. */
  async misuseCarried(other: string): Promise<{ what: string; error: string | null }[]> {
    const platform = (this as unknown as { facetPlatform(): BrokerPlatformHandle }).facetPlatform();
    const { tenantId, app } = brokerIdsOf((this.env as { SUBSTRAT_BROKER_NAME?: string }).SUBSTRAT_BROKER_NAME);
    const state = (t: string, a: string) => ({ tenantId: t, app: a, depth: 0, oldestAt: null, oldestAgeMs: 0, pausedReceivers: 0, deadLetters: 0 }) as BrokerStateReport;
    const count = (t: string) => ({ day: '2026-12-06', tenantId: t, scopeId: other, channel: 'intent', receiver: 'live', outcome: 'delivered', n: 1, shipped: 0 }) as const;
    const at = new Date().toISOString();
    const event = (over: Partial<BrokerDeliveryEventRecord>): BrokerDeliveryEventRecord => ({
      seq: 1, at: Date.now(), tenant_id: tenantId, app, environment: null, scope_id: other, channel: 'intent', receiver: 'live',
      message_id: other, trace_id: null, step: 'retry', outcome: 'scheduled', attempts: 1, status: 503, wait_ms: 1, bytes: 1, ...over,
    });
    const tries: [string, () => Promise<unknown>][] = [
      ['telemetry for another tenant', () => platform.telemetry([state(other, app)])],
      ['telemetry for another app', () => platform.telemetry([state(tenantId, 'another-app')])],
      ['telemetry for another environment', () => platform.telemetry([{ ...state(tenantId, app), environment: 'staging' }])],
      ['a count for another tenant', () => platform.shipCounts(brokerLakeRows([count(other)], app, at))],
      ['a count keyed for another app', () => platform.shipCounts(brokerLakeRows([count(tenantId)], 'another-app', at))],
      ['a count keyed for another environment', () => platform.shipCounts(brokerLakeRows([count(tenantId)], app, at, 'staging'))],
      ['a delivery event for another tenant', () => platform.shipDeliveryEvents([event({ tenant_id: other })])],
      ['a delivery event for another app', () => platform.shipDeliveryEvents([event({ app: 'another-app' })])],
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

  /** Each request outside this broker's pins, and what the supervisor answered it. */
  async misuse(tenantId: string, scopeId: string, other: string): Promise<{ what: string; error: string | null }[]> {
    const platform = (this as unknown as { facetPlatform(): BrokerPlatformHandle }).facetPlatform();
    const tries: [string, () => Promise<unknown>][] = [
      ['read a scope no handoff came from', () => platform.scopeState(other, 'intentDeliveryState', 'x')],
      ['drain for another tenant', () => platform.drain({ tenantId: other, scopeId })],
      ['ship a scope no handoff came from', () => platform.ship({ tenantId, scopeId: other })],
      ['deliver a peer call of a scope no handoff came from', () => platform.peerCall({ tenantId, scopeId: other, id: other })],
      ['deliver a peer call for another tenant', () => platform.peerCall({ tenantId: other, scopeId, id: other })],
      ['call a scope method no receiver reads', () => platform.scopeState(scopeId, 'handoffNow' as BrokerScopeRead, 'x')],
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

  /** #3469: the relay's router through the handle, for this broker's tenant and for another, and what each answered. */
  async relayProbe(tenantId: string, scopeId: string, other: string): Promise<{ what: string; value?: unknown; error: string | null }[]> {
    const platform = (this as unknown as { facetPlatform(): BrokerPlatformHandle }).facetPlatform();
    const handoff = (t: string): RelayHandoff => ({
      to: 'billing',
      message: { id: `m-${t}`, kind: 'event', scopeId: scopeIdOf.parse(scopeId), type: 'widget.made', body: {}, committedAt: new Date().toISOString() },
    });
    const tries: [string, () => Promise<unknown>][] = [
      ['subscribers for this tenant', () => platform.relaySubscribers({ tenantId, scopeId, type: 'widget.made' })],
      ['a hop for this tenant', () => platform.relayForward(tenantId, handoff(tenantId))],
      ['subscribers for another tenant', () => platform.relaySubscribers({ tenantId: other, scopeId, type: 'widget.made' })],
      ['a hop for another tenant', () => platform.relayForward(other, handoff(other))],
      ['a delivery for another tenant', () => platform.relayDeliver({ tenantId: other } as Parameters<BrokerPlatformHandle['relayDeliver']>[0])],
      ['a resume for another tenant', () => platform.relayResume({ tenantId: other } as Parameters<BrokerPlatformHandle['relayResume']>[0])],
      ['an export read for another tenant', () => platform.relayExportOne({ tenantId: other } as Parameters<BrokerPlatformHandle['relayExportOne']>[0])],
    ];
    const out: { what: string; value?: unknown; error: string | null }[] = [];
    for (const [what, run] of tries) {
      try {
        out.push({ what, value: await run(), error: null });
      } catch (err) {
        out.push({ what, error: err instanceof Error ? err.message : String(err) });
      }
    }
    return out;
  }
}
