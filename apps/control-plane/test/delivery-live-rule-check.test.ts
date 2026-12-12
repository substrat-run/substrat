import { describe, expect, it } from 'vitest';
import type { BrokerRetirementVerdict } from '@substrat-run/adapter-cloudflare';
import type { Scope } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { liveRuleCheck } from '../src/delivery-live-rule-check.js';

const [a, b] = [ulid(), ulid()];
const ISSUER = 'acme/auth-server';
const scope = (tenantId: string, vertical: string, over: Partial<Scope> = {}): Scope =>
  ({ id: ulid(), tenantId, vertical, status: 'active', kind: 'install', forkedFrom: null, slug: vertical.split('/')[1], ...over }) as Scope;

/** Each app's verdict, and how many times one was read. */
const judgeOf = (verdicts: Record<string, BrokerRetirementVerdict>, routedIssuer: string | null = ISSUER) => {
  const reads: string[] = [];
  return {
    reads,
    judge: {
      verdictOf: async (s: Scope) => (reads.push(s.vertical!), verdicts[s.vertical!] ?? 'unreadable'),
      isIssuer: (app: string) => app === ISSUER,
      routedIssuer: routedIssuer ?? undefined,
    },
  };
};

describe('K-74: what deleting DELIVERY_BROKER_LIVE changes', () => {
  const verdicts = { 'acme/crm': 'leaves', 'acme/books': 'withoutSweepHandOff', 'acme/old': 'withoutBroker' } as const;
  const fleet = [
    scope(a, 'acme/crm'),
    scope(a, 'acme/crm'),
    scope(a, 'acme/books'),
    scope(b, 'acme/books'),
    scope(b, 'acme/old'),
    scope(a, ISSUER),
    scope(b, ISSUER),
    // Not judged: a preview, a fork, an archived scope.
    scope(a, 'acme/old', { kind: 'preview', slug: 'old--staging' }),
    scope(a, 'acme/old', { forkedFrom: ulid() as never }),
    scope(a, 'acme/old', { status: 'archived' }),
  ];

  it('under `all` and the issuer’s pair, names what an exact pair kept live unjudged, and the issuer of another tenant', async () => {
    const { judge, reads } = judgeOf(verdicts);
    const r = await liveRuleCheck(`all,${a}:${ISSUER},${b}:acme/old`, fleet, judge);
    expect(r).toEqual({
      scopes: 7,
      wasLive: 4,
      isLive: 4,
      stops: [{ tenantId: b, app: 'acme/old', verdict: 'withoutBroker', scopes: 1 }],
      starts: [{ tenantId: b, app: ISSUER, verdict: 'issuer', scopes: 1 }],
      reads: 3,
    });
    // One read per app and version; the issuer is asked nothing.
    expect(reads.sort()).toEqual(['acme/books', 'acme/crm', 'acme/old']);
  });

  it('under a tenant list, a named tenant’s apps stop unless they leave, and an unnamed one that leaves starts', async () => {
    const { judge } = judgeOf(verdicts);
    const r = await liveRuleCheck(b, [scope(a, 'acme/crm'), scope(b, 'acme/crm'), scope(b, 'acme/books')], judge);
    expect(r).toMatchObject({
      wasLive: 2,
      isLive: 2,
      stops: [{ tenantId: b, app: 'acme/books', verdict: 'withoutSweepHandOff', scopes: 1 }],
      starts: [{ tenantId: a, app: 'acme/crm', verdict: 'leaves', scopes: 1 }],
    });
  });

  it('keeps the issuer drain-only where its mail is not routed, whatever the value names', async () => {
    const { judge } = judgeOf(verdicts, null);
    expect(await liveRuleCheck(`all,${a}:${ISSUER}`, [scope(a, ISSUER)], judge)).toMatchObject({ wasLive: 0, isLive: 0, stops: [], starts: [] });
  });

  it('refuses a value the control plane would have read as off, and counts a failed verdict as unreadable', async () => {
    const { judge } = judgeOf(verdicts);
    await expect(liveRuleCheck(`off,${a}:acme/crm`, fleet, judge)).rejects.toThrow(/DELIVERY_BROKER_LIVE: off must stand alone/);
    const failing = { ...judge, verdictOf: async () => Promise.reject(new Error('registry down')) };
    expect(await liveRuleCheck(`${a}:acme/crm`, [scope(a, 'acme/crm')], failing)).toMatchObject({
      stops: [{ tenantId: a, app: 'acme/crm', verdict: 'unreadable', scopes: 1 }],
    });
  });
});
