/**
 * #3473 (K-74): the offline aggregate over saved readiness reports and an independent inventory.
 * Synthetic reports only, typed as the read serves them (`DeliveryReadiness`).
 */
import { describe, expect, it } from 'vitest';
import type { DeliveryReadiness, KindEvidence, ScopeReadiness } from '../src/delivery-readiness-read.js';
import {
  RETIREMENT_INVENTORY_FORMAT,
  pairEvidenceOf,
  retirementEvidence,
  type ReadinessReportFile,
  type RetirementInventory,
} from '../src/delivery-readiness-evidence.js';

const T = 'tenant-a';
const CRM = 'acme/crm';
const BOOKS = 'acme/books';
const AT = '2026-12-05T10:00:00.000Z';

import type { ConfiguredPath } from '../src/delivery-retirement-readiness.js';
const broker = { path: 'broker' } as const;
const scope = (over: Partial<ScopeReadiness> = {}): ScopeReadiness => ({
  scopeId: 'scope-1',
  status: 'active',
  kind: 'install',
  primary: true,
  mode: 'live',
  platformBroker: true,
  configured: { environment: 'production', intents: broker, lake: broker },
  evidence: { read: 3, brokerKick: 3, drain: 0, unattributed: 0, unreadable: 0, limited: false },
  evidenceNotApplicable: null,
  evidenceByKind: { read: 3, limited: false, kinds: [] },
  errors: [],
  ...over,
});
const kind = (over: Partial<KindEvidence>): KindEvidence => ({
  kind: 'provision-reconcile', attribution: 'provision-reconcile', settled: 3, brokerKick: 3, broker: 0, drain: 0, unattributed: 0, unreadable: 0, why: null, ...over,
});

/** A report whose every part is the broker's and complete: F1. Each case changes one thing. */
function report(app: string, over: Partial<DeliveryReadiness> = {}, scopes: ScopeReadiness[] = [scope()]): DeliveryReadiness {
  const sum = (k: 'brokerKick' | 'drain' | 'unattributed' | 'unreadable') => scopes.reduce((n, s) => n + (s.evidence?.[k] ?? 0), 0);
  return {
    tenantId: T,
    app,
    issuer: false,
    verdict: 'broker-configured',
    adapters: 'uniform',
    scopes,
    evidence: { kind: 'provision-reconcile', brokerKick: sum('brokerKick'), drain: sum('drain'), unattributed: sum('unattributed'), unreadable: sum('unreadable') },
    coverage: { complete: true, scopesRead: scopes.length, scopesListed: scopes.length, configured: [], evidence: [] },
    evidenceByKind: { window: 50, kinds: [kind({})], omitted: [] },
    ...over,
  };
}
const file = (body: unknown, over: Partial<ReadinessReportFile> = {}): ReadinessReportFile => ({
  fetchedAt: AT,
  query: { tenantId: T, app: (body as { app?: string })?.app ?? CRM },
  status: 200,
  body,
  ...over,
});
const inventory = (apps: string[], complete = true): RetirementInventory => ({
  format: RETIREMENT_INVENTORY_FORMAT,
  source: 'a directory export, checked by a person',
  asOf: AT,
  complete,
  entries: apps.map((app) => ({ tenantId: T, app })),
});

describe('one report, judged on its own (#3473)', () => {
  it('does not hold a pair unproven for a kind a person settles on a consent page: no drain or broker kick delivers it, so no path can ever be recorded', () => {
    const credential = kind({ kind: 'connect-credential', attribution: 'consent-page', settled: 1, brokerKick: 0, unattributed: 1, why: 'settled by the consent page a person visits, never by a drain or a broker kick' });
    const p = pairEvidenceOf(file(report(CRM, { evidenceByKind: { window: 50, kinds: [kind({}), credential], omitted: [] } })));
    expect(p.intents.verdict).toBe('consistent');
    expect(p.limits.join()).toMatch(/connect-credential: 1 settled row exempt/);
    // Only the two names: a report calling another kind consent-page is not believed.
    const other = kind({ kind: 'some-kind', attribution: 'consent-page', settled: 1, brokerKick: 0, unattributed: 1, why: 'x' });
    expect(pairEvidenceOf(file(report(CRM, { evidenceByKind: { window: 50, kinds: [kind({}), other], omitted: [] } }))).intents.verdict).toBe('unproven');
    // A kind whose writer records no path at all stays unproven: that is a gap in the evidence, not a rule.
    const none = kind({ kind: 'some-kind', attribution: 'none', settled: 2, brokerKick: 0, unattributed: 2, why: 'this kind\'s receipt records no delivery path' });
    expect(pairEvidenceOf(file(report(CRM, { evidenceByKind: { window: 50, kinds: [kind({}), none], omitted: [] } }))).intents.verdict).toBe('unproven');
  });

  it("counts a copy's record kinds as a requirement of its own: no outward effect, but only the drain handles model-usage and sweep-runs (#2005)", () => {
    const copy = scope({
      scopeId: 'scope-copy',
      kind: 'preview',
      primary: false,
      mode: 'off',
      configured: { environment: null, intents: { path: 'drain', why: 'copy-record-kinds' }, lake: { path: 'drain', why: 'hands-off-nothing' } },
      evidence: null,
      evidenceNotApplicable: 'a copy',
      evidenceByKind: null,
    });
    const p = pairEvidenceOf(file(report(CRM, {}, [scope(), copy])));
    expect(p.intents.verdict).toBe('blocked');
    expect(p.intents.reasons.join()).toMatch(/drain:copy-record-kinds/);
    expect(p.limits.join()).toMatch(/model-usage and sweep-runs records still need the old path or its replacement/);
    expect(p.coverage.copies).toBe(1);
  });

  it('does not hold a pair for an inactive install on a version with the hand-off, and does on an older one', () => {
    const paused = (intents: ConfiguredPath) => scope({ scopeId: 'scope-paused', status: 'suspended', evidence: null, evidenceNotApplicable: 'an inactive install: its journal is not read', evidenceByKind: null, configured: { environment: 'production', intents, lake: broker } });
    expect(pairEvidenceOf(file(report(CRM, {}, [scope(), paused(broker)]))).intents.verdict).toBe('consistent');
    const old = pairEvidenceOf(file(report(CRM, {}, [scope(), paused({ path: 'drain', why: 'inactive-needs-old-path' })])));
    expect(old.intents.verdict).toBe('blocked');
    expect(old.intents.reasons.join()).toMatch(/inactive-needs-old-path/);
    expect(old.limits.join()).toMatch(/inactive, needs the old path when it resumes/);
  });

  it('refuses a report hiding an active install, or one with no status, behind "not applicable"', () => {
    const hidden = { evidence: null, evidenceNotApplicable: 'an inactive install: its journal is not read', evidenceByKind: null };
    for (const row of [scope({ ...hidden }), { ...scope({ ...hidden, status: 'suspended' }), status: undefined } as never, scope({ ...hidden, status: 'actve' })]) {
      expect(pairEvidenceOf(file(report(CRM, {}, [row])))).toMatchObject({ report: 'unreadable' });
    }
    expect(pairEvidenceOf(file(report(CRM, {}, [scope({ ...hidden, status: 'archived' })]))).report).toBe('read');
  });

  it('does not hold a pair for a version with no kernel scope, and holds it when the scope host answered anyway', () => {
    const none = { path: 'none', why: 'no-kernel-scope' } as unknown as ConfiguredPath;
    const exempt = (over = {}) => scope({ scopeId: 'scope-trial', evidence: null, evidenceNotApplicable: 'no kernel scope (recorded by the platform from the upload)', evidenceByKind: null, configured: { environment: 'production', intents: none, lake: none }, ...over });
    const p = pairEvidenceOf(file(report(CRM, { evidenceByKind: { window: 50, kinds: [], omitted: [] } }, [exempt()])));
    expect(p.intents.verdict).not.toBe('blocked');
    expect(p.intents.reasons.join()).not.toMatch(/off the broker|unknown configured path/);
    expect(p.limits.join()).toMatch(/1 scope with no kernel scope .*nothing to deliver/);
    const wrong = pairEvidenceOf(file(report(CRM, {}, [exempt({ errors: ['recorded as carrying no kernel scope, but its scope host answers the journal read'] })])));
    expect(wrong.intents.verdict).toBe('unproven');
  });

  it('reads a complete all-broker report as consistent for the intents, and the lake as configured only', () => {
    const p = pairEvidenceOf(file(report(CRM)));
    expect(p.intents).toMatchObject({ verdict: 'consistent', reasons: [], configured: { broker: 1 }, receipts: { brokerKick: 3, drain: 0 } });
    expect(p.lake).toMatchObject({ verdict: 'unproven', configured: { broker: 1 } });
    expect(p.lake.reasons.join()).toMatch(/no evidence of who shipped/);
  });

  it('D-90 (§5): counts a queued peer call the broker delivered itself as the broker\'s, and reads a report from before the count as none', () => {
    const peer = kind({ kind: 'peer-invoke', attribution: 'peer-invoke', settled: 2, brokerKick: 0, broker: 2 });
    const evidence = { read: 0, brokerKick: 0, drain: 0, unattributed: 0, unreadable: 0, limited: false };
    const only = scope({ evidence, evidenceByKind: { read: 2, limited: false, kinds: [peer] } });
    expect(pairEvidenceOf(file(report(CRM, { evidenceByKind: { window: 50, kinds: [peer], omitted: [] } }, [only]))).intents).toMatchObject({ verdict: 'consistent', reasons: [] });
    // A saved report from before `broker` was counted parses, and its rows count no broker delivery.
    const { broker: _b, ...before } = peer;
    const old = scope({ evidence, evidenceByKind: { read: 2, limited: false, kinds: [before as KindEvidence] } });
    expect(pairEvidenceOf(file(report(CRM, { evidenceByKind: { window: 50, kinds: [before as KindEvidence], omitted: [] } }, [old]))).intents).toMatchObject({
      verdict: 'unproven',
      reasons: expect.arrayContaining(['no receipt attributes a broker kick']),
    });
  });

  it('blocks on each definite fact that the drain is still a path, and keeps the reason', () => {
    const cases: [string, DeliveryReadiness, RegExp][] = [
      ['a drain receipt beside a broker configuration', report(CRM, {}, [scope({ evidence: { read: 3, brokerKick: 2, drain: 1, unattributed: 0, unreadable: 0, limited: false } })]), /receipts name the drain/],
      ['a scope not switched', report(CRM, {}, [scope({ configured: { environment: 'production', intents: { path: 'drain', why: 'not-switched' }, lake: { path: 'drain', why: 'not-switched' } } })]), /drain:not-switched/],
      ['a scope in shadow', report(CRM, {}, [scope({ configured: { environment: 'production', intents: { path: 'drain', why: 'shadow-only' }, lake: broker } })]), /drain:shadow-only/],
      ['a team issuer', report('substrat/auth-server', { issuer: true, verdict: 'unsupported' }, [scope({ configured: { environment: null, intents: { path: 'unsupported', why: 'issuer-mail-shadow-only' }, lake: { path: 'unknown', why: 'issuer-runs-no-scope' } }, evidence: null })]), /team issuer/],
    ];
    for (const [name, body, says] of cases) {
      const p = pairEvidenceOf(file(body));
      expect(p.intents.verdict, name).toBe('blocked');
      expect(p.intents.reasons.join('\n'), name).toMatch(says);
    }
    expect(pairEvidenceOf(file(cases[3]![1])).limits.join()).toMatch(/does not verify the receiver binding/);
  });

  // K-74: an issuer whose mail is configured to the broker and acknowledged by the issuer is judged by its mail receipts.
  it('judges an acknowledged issuer by its send-email receipts, and needs one broker kick among them', () => {
    const mail = (brokerKick: number) => kind({ kind: 'send-email', attribution: 'send-email', settled: brokerKick, brokerKick });
    const issuer = (brokerKick: number) => report(
      'substrat/auth-server',
      { issuer: true, evidence: { kind: 'provision-reconcile', brokerKick: 0, drain: 0, unattributed: 0, unreadable: 0 }, evidenceByKind: { window: 50, kinds: [mail(brokerKick)], omitted: [] } },
      [scope({ configured: { environment: null, intents: broker, lake: { path: 'unknown', why: 'issuer-runs-no-scope' } }, evidence: null, evidenceByKind: { read: brokerKick, limited: false, kinds: [mail(brokerKick)] } })],
    );
    const kicked = pairEvidenceOf(file(issuer(2)));
    expect([kicked.intents.verdict, kicked.limits.join()]).toEqual(['consistent', expect.stringMatching(/acknowledged the live mail receiver/)]);
    expect(pairEvidenceOf(file(issuer(0))).intents).toMatchObject({ verdict: 'unproven', reasons: expect.arrayContaining(['no receipt attributes a broker kick']) });
    // Install by install: a second install with no kick, or whose window was not read, is not proven
    // by the first install's receipts.
    const install = (scopeId: string, brokerKick: number | null) => scope({
      scopeId,
      configured: { environment: null, intents: broker, lake: { path: 'unknown', why: 'issuer-runs-no-scope' } },
      evidence: null,
      evidenceByKind: brokerKick === null ? null : { read: brokerKick, limited: false, kinds: [mail(brokerKick)] },
    });
    const two = (second: number | null) => ({
      ...issuer(2),
      scopes: [install('scope-1', 2), install('scope-2', second)],
      coverage: { complete: true, scopesRead: 2, scopesListed: 2, configured: [], evidence: [] },
    });
    expect(pairEvidenceOf(file(two(1))).intents.verdict).toBe('consistent');
    expect(pairEvidenceOf(file(two(0))).intents).toMatchObject({
      verdict: 'unproven',
      reasons: expect.arrayContaining(['scope scope-2: no send-email receipt in its window attributes a broker kick']),
    });
    expect(pairEvidenceOf(file(two(null))).intents).toMatchObject({
      verdict: 'unproven',
      reasons: expect.arrayContaining(['scope scope-2: its send-email window was not read']),
    });
  });

  it('reads every gap, cut, unknown and unattributed row as unproven, never as consistent', () => {
    const limited = { read: 50, brokerKick: 50, drain: 0, unattributed: 0, unreadable: 0, limited: true };
    const cases: [string, DeliveryReadiness, RegExp][] = [
      ['a scope limit', report(CRM, { coverage: { complete: false, scopesRead: 25, scopesListed: 30, configured: ['scope limit: 25 of 30'], evidence: [] } }), /25 of 30/],
      ['coverage marked incomplete without details', report(CRM, { coverage: { complete: false, scopesRead: 1, scopesListed: 1, configured: [], evidence: [] } }), /report marks coverage incomplete/],
      ['a receipt limit', report(CRM, {}, [scope({ evidence: limited })]), /cut at the read's limit/],
      ['unattributed receipts', report(CRM, {}, [scope({ evidence: { read: 4, brokerKick: 3, drain: 0, unattributed: 1, unreadable: 0, limited: false } })]), /1 provision-reconcile receipts record no path/],
      ['unreadable receipts', report(CRM, {}, [scope({ evidence: { read: 4, brokerKick: 3, drain: 0, unattributed: 0, unreadable: 1, limited: false } })]), /1 provision-reconcile receipts unreadable/],
      ['a kind whose writer records no path', report(CRM, { evidenceByKind: { window: 50, kinds: [kind({}), kind({ kind: 'notify', attribution: 'none', brokerKick: 0, unattributed: 2, why: 'records none' })], omitted: [] } }), /notify: 2 settled rows unattributed/],
      ['a live named environment', report(CRM, { verdict: 'unknown' }, [scope({ configured: { environment: 'staging', intents: { path: 'unknown', why: 'environment-adapter-unrecorded' }, lake: { path: 'unknown', why: 'environment-adapter-unrecorded' } } })]), /unknown:environment-adapter-unrecorded/],
      ['mixed adapters', report(CRM, { adapters: 'mixed', verdict: 'unknown' }), /mixed adapters/],
      ['a configuration not read', report(CRM, {}, [scope({ configured: null })]), /configuration not read/],
      ['a broker decision not read', report(CRM, {}, [scope({ platformBroker: 'unread' })]), /broker decision not read/],
      ['an install whose per-kind window threw after its broker kicks were read', report(CRM, { evidenceByKind: { window: 50, kinds: [], omitted: ['scope scope-1: journal: timeout'] } }, [scope({ evidenceByKind: null })]), /scope scope-1: settled-intent window not read/],
      ['an install whose own window is empty, beside one with receipts', report(CRM, {}, [scope(), scope({ scopeId: 'scope-2', evidence: { read: 0, brokerKick: 0, drain: 0, unattributed: 0, unreadable: 0, limited: false }, evidenceByKind: { read: 0, limited: false, kinds: [] } })]), /scope scope-2: no receipt in its window/],
      ['no receipt at all', report(CRM, {}, [scope({ evidence: { read: 0, brokerKick: 0, drain: 0, unattributed: 0, unreadable: 0, limited: false } })]), /no receipt attributes a broker kick/],
    ];
    for (const [name, body, says] of cases) {
      const over = name === 'no receipt at all' ? { ...body, evidenceByKind: { ...body.evidenceByKind, kinds: [] } } : body;
      const p = pairEvidenceOf(file(over));
      expect(p.intents.verdict, name).toBe('unproven');
      expect([...p.intents.reasons, ...p.coverage.gaps].join('\n'), name).toMatch(says);
    }
    expect(pairEvidenceOf(file(cases.find(([n]) => n === 'a live named environment')![1])).limits.join()).toMatch(/named environment/);
  });

  it('lists a preview or fork whose journal is not evidence without counting it as a gap', () => {
    const copy = scope({ scopeId: 'scope-2', kind: 'preview', primary: false, evidence: null, evidenceByKind: null, evidenceNotApplicable: 'not an install' });
    const p = pairEvidenceOf(file(report(CRM, {}, [scope(), copy])));
    expect(p.intents.verdict).toBe('consistent');
    expect(p.coverage).toMatchObject({ copies: 1, gaps: [], complete: true });
  });

  it('never drops a failed, unreadable or mismatched answer: each is unproven and says which', () => {
    expect(pairEvidenceOf(file('upstream error', { status: 502 }))).toMatchObject({ report: 'failed', intents: { verdict: 'unproven' } });
    expect(pairEvidenceOf(file({ tenantId: T, app: CRM }))).toMatchObject({ report: 'unreadable', intents: { verdict: 'unproven' } });
    expect(pairEvidenceOf(file(report(BOOKS), { query: { tenantId: T, app: CRM } }))).toMatchObject({ report: 'mismatched', intents: { verdict: 'unproven' } });
  });

  it.each([
    ['missing install applicability', { ...scope(), evidenceNotApplicable: undefined, evidence: null, evidenceByKind: null }],
    ['install claiming the copy exemption', { ...scope(), evidenceNotApplicable: 'not an install', evidence: null, evidenceByKind: null }],
    ['missing receipt count', { ...scope(), evidence: { ...scope().evidence, brokerKick: undefined } }],
    ['negative receipt count', { ...scope(), evidence: { ...scope().evidence, drain: -1 } }],
    ['malformed per-kind row', { ...scope(), evidenceByKind: { ...scope().evidenceByKind, kinds: [null] } }],
  ])('does not confirm a pair with %s in one install', (_, badScope) => {
    const body = report(CRM, {}, [scope(), scope({ scopeId: 'scope-2' })]);
    const r = retirementEvidence(inventory([CRM]), [file({ ...body, scopes: [body.scopes[0], { ...badScope, scopeId: 'scope-2' }] })]);
    expect(r.intents).toBe('unproven');
    expect(r.pairs[0]).toMatchObject({ report: 'unreadable', intents: { verdict: 'unproven' } });
  });

  it('reports a malformed aggregate per-kind row as unreadable', () => {
    const body = report(CRM);
    expect(pairEvidenceOf(file({ ...body, evidenceByKind: { ...body.evidenceByKind, kinds: [null] } })))
      .toMatchObject({ report: 'unreadable', intents: { verdict: 'unproven' } });
  });
});

describe('the aggregate over an inventory (#3473)', () => {
  it('is consistent only for a complete, non-empty inventory whose every pair is, and never more than unproven for the lake', () => {
    const e = retirementEvidence(inventory([CRM, BOOKS]), [file(report(CRM)), file(report(BOOKS))]);
    expect({ intents: e.intents, lake: e.lake, reasons: e.reasons }).toEqual({ intents: 'consistent', lake: 'unproven', reasons: [] });
    expect(e.window).toEqual({ from: AT, to: AT });
    expect(e.claim).toMatch(/within the observed and attributed receipt windows/);
  });

  it('reads unproven for each way the reports do not cover the inventory', () => {
    const cases: [string, unknown, ReadinessReportFile[], RegExp][] = [
      ['an expected pair without a report', inventory([CRM, BOOKS]), [file(report(CRM))], /1 expected pair without exactly one readable report/],
      ['an inventory naming a pair twice', inventory([CRM, CRM]), [file(report(CRM))], /names tenant-a acme\/crm twice/],
      ['a report outside the inventory', inventory([CRM]), [file(report(CRM)), file(report(BOOKS))], /1 report for a pair the inventory does not name/],
      ['a failed read', inventory([CRM]), [file('timeout', { status: 504 })], /without exactly one readable report/],
      ['two reports for one pair, even agreeing', inventory([CRM]), [file(report(CRM)), file(report(CRM), { fetchedAt: '2026-12-05T11:00:00.000Z' })], /without exactly one readable report/],
      ['an empty inventory', inventory([]), [], /names no pair/],
      ['an inventory not vouched complete', inventory([CRM], false), [file(report(CRM))], /does not vouch/],
      ['not an inventory', { entries: [] }, [file(report(CRM))], /not a broker-retirement-inventory\/1 inventory/],
    ];
    for (const [name, inv, files, says] of cases) {
      const e = retirementEvidence(inv, files);
      expect(e.intents, name).toBe('unproven');
      expect(e.reasons.join('\n'), name).toMatch(says);
    }
    expect(retirementEvidence(inventory([CRM]), [file(report(CRM)), file(report(CRM))]).pairs[0]!.report).toBe('duplicate');
  });

  it('is blocked when any pair is, whatever else is missing, and still shows every other pair', () => {
    const notSwitched = report(BOOKS, {}, [scope({ configured: { environment: 'production', intents: { path: 'drain', why: 'not-switched' }, lake: { path: 'drain', why: 'not-switched' } } })]);
    const e = retirementEvidence(inventory([CRM, BOOKS, 'acme/notes'], false), [file(report(CRM)), file(notSwitched)]);
    expect({ intents: e.intents, lake: e.lake }).toEqual({ intents: 'blocked', lake: 'blocked' });
    expect(e.pairs.map((p) => [p.app, p.report, p.intents.verdict])).toEqual([
      [CRM, 'read', 'consistent'],
      [BOOKS, 'read', 'blocked'],
      ['acme/notes', 'missing', 'unproven'],
    ]);
    expect(e.reasons[0]).toMatch(/1 pair\(s\) blocked/);
  });

  it('keeps intent and lake blockers from duplicate reports without choosing one report', () => {
    const intentsBlocked = report(CRM, {}, [scope({ evidence: { read: 3, brokerKick: 2, drain: 1, unattributed: 0, unreadable: 0, limited: false } })]);
    const lakeBlocked = report(CRM, {}, [scope({ configured: { environment: 'production', intents: broker, lake: { path: 'drain', why: 'lake-not-switched' } } })]);
    const e = retirementEvidence(inventory([CRM]), [file(intentsBlocked), file(lakeBlocked)]);
    expect({ intents: e.intents, lake: e.lake, claim: e.claim }).toEqual({ intents: 'blocked', lake: 'blocked', claim: null });
    expect(e.pairs[0]).toMatchObject({ report: 'duplicate', fetchedAt: null, intents: { receipts: null } });
    expect(e.pairs[0]!.intents.reasons.join('\n')).toMatch(/receipts name the drain/);
    expect(e.pairs[0]!.lake.reasons.join('\n')).toMatch(/lake-not-switched/);
  });
});
