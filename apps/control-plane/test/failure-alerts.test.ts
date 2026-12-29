import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { CloudflareScopeHost } from '@substrat-run/adapter-cloudflare';
import { MockEmailTransport } from '@substrat-run/adapter-email';
import { adminLogEntry, instant, platformActorId, principalId, scopeId, tenantId, type OpsFailureEntry, type SweepRunEntry, type Vertical } from '@substrat-run/contracts';
import { ulid, type OpsFailureInput, type SweepRunInput } from '@substrat-run/kernel';
import { MALFORMED_OPERATION_ID_LOG, supersededUnknowns, withAuditedOutcomes } from '@substrat-run/control-plane-api';
import {
  DIGEST_LOOKBACK_MS,
  DIGEST_OVERLAP_MS,
  SWEEP_INTERVAL_MS,
  failureDigestEmail,
  failureDigestWatermark,
  pairedFailuresMerged,
  parseRecipients,
  sendFailureDigest,
  type DigestMark,
  type DigestMarkStore,
  type FailureDigestOptions,
} from '../src/failure-alerts.js';
import { SCHEDULED_PASS_OBJECT } from '../src/scheduled-pass.js';

/**
 * The staff failure digest (#1416): the scheduled pass's one push. Held to four
 * facts — unset recipient ⇒ nothing sent; failures since the watermark ⇒ ONE mail
 * naming them; nothing since ⇒ no mail; a send that fails is a ledger row, not a
 * thrown pass. The watermark is pinned on a stub admin (every timestamp chosen), and
 * the read shape is proven once against the real adapter, so the filter the phase
 * hands `listOpsFailures` / `listSweepRuns` is one the DO actually honours.
 */

const ACTOR = platformActorId.parse(ulid());
const FROM = { email: 'no-reply@send.substrat.net', name: 'Substrat alerts' };
const T0 = new Date('2026-09-18T10:00:00.000Z');
const FLOOR = new Date(T0.getTime() - SWEEP_INTERVAL_MS).toISOString();

function failure(at: string, message: string, extra: Partial<OpsFailureEntry> = {}): OpsFailureEntry {
  return {
    id: ulid(),
    actor: ACTOR,
    operation: 'deploy.upload',
    stage: 'upload',
    tenantId: null,
    scopeId: null,
    vertical: 'todo',
    version: null,
    status: 502,
    origin: 'provider',
    code: null,
    message,
    reference: null,
    fingerprint: null,
    at: instant.parse(at),
    ...extra,
  };
}

function sweepRun(at: string, kind: SweepRunEntry['kind'] = 'schedule'): SweepRunEntry {
  return {
    id: ulid(),
    kind,
    unit: 'conn-1',
    outcome: 'ok',
    tenantId: null,
    scopeId: null,
    vertical: null,
    version: null,
    operation: 'sweep.connector:scrive',
    eventType: null,
    observedAt: null,
    connectionId: 'conn-1',
    error: null,
    elapsedMs: 12,
    // Every pass that came to its end wrote its totals.
    ...(kind === 'platform-request' && {
      platformRequests: { scopes: 0, drained: 0, done: 0, failed: 0, pending: 0, skipped: 0, unreachable: 0, unsettleable: 0 },
    }),
    at: instant.parse(at),
  };
}

/** A stub ledger: records what the phase asked for, answers with what the test seeded. */
function stubAdmin(seed: { failures?: OpsFailureEntry[]; sweepRuns?: SweepRunEntry[]; apps?: string[] } = {}) {
  const calls = { opsFilters: [] as unknown[], sweepFilters: [] as unknown[], recorded: [] as OpsFailureInput[] };
  const admin: FailureDigestOptions['admin'] = {
    listOpsFailures: async (_actor, filter) => {
      calls.opsFilters.push(filter);
      const since = filter?.since ?? '';
      return (seed.failures ?? []).filter((f) => f.at >= since);
    },
    listSweepRuns: async (_actor, filter) => {
      calls.sweepFilters.push(filter);
      // Newest WRITTEN first — by id, as the adapter orders — never by `at`.
      const rows = [...(seed.sweepRuns ?? [])].filter((r) => !filter?.kind || r.kind === filter.kind).sort((a, b) => (a.id < b.id ? 1 : -1));
      return filter?.limit !== undefined ? rows.slice(0, filter.limit) : rows;
    },
    recordOpsFailure: async (entry) => {
      calls.recorded.push(entry);
    },
    listVerticals: async () => (seed.apps ?? []).map((slug) => ({ slug }) as Vertical),
    auditedOperations: async () => [],
  };
  return { admin, calls };
}

/** The worker's two calls in order: watermark before the sweep, digest after it. */
async function runPhase(
  stub: ReturnType<typeof stubAdmin>,
  transport: MockEmailTransport,
  overrides: Partial<FailureDigestOptions> = {},
) {
  const since = await failureDigestWatermark({ admin: stub.admin, actor: ACTOR, passStartedAt: T0 });
  return sendFailureDigest({
    admin: stub.admin,
    actor: ACTOR,
    transport,
    from: FROM,
    recipients: 'ops@example.com',
    since,
    reportErrors: [],
    now: () => new Date(T0.getTime() + 5_000),
    ...overrides,
  });
}

describe('failureDigestWatermark', () => {
  it('is the previous pass\'s own row, whatever else was written after it', async () => {
    const pass = sweepRun('2026-09-18T09:45:30.000Z', 'platform-request');
    const between = (['schedule', 'freshness', 'vertical-events', 'connector-attempt', 'connector'] as const).map((kind, i) => sweepRun(`2026-09-18T09:5${i}:00.000Z`, kind));
    const stub = stubAdmin({ sweepRuns: [pass, ...between] });
    expect(await failureDigestWatermark({ admin: stub.admin, actor: ACTOR, passStartedAt: T0 })).toBe(pass.at);
    expect(stub.calls.sweepFilters).toEqual([{ kind: 'platform-request', limit: 5 }]);
  });

  // A pass that threw sent no digest. Its row has no totals, which is what tells it from one that finished.
  it('looks past the row of a pass that threw to the last one that finished', async () => {
    const finished = sweepRun('2026-09-18T09:46:00.000Z', 'platform-request');
    const threw = { ...sweepRun('2026-09-18T09:52:00.000Z', 'platform-request'), platformRequests: undefined };
    const watermark = (...sweepRuns: SweepRunEntry[]) =>
      failureDigestWatermark({ admin: stubAdmin({ sweepRuns }).admin, actor: ACTOR, passStartedAt: T0 });
    expect(await watermark(finished, threw)).toBe(finished.at);
    expect(await watermark(threw)).toBe(FLOOR);
  });

  it('no sweep-run rows at all: one cron interval before the pass, not forever', async () => {
    const stub = stubAdmin();
    expect(await failureDigestWatermark({ admin: stub.admin, actor: ACTOR, passStartedAt: T0 })).toBe(FLOOR);
  });

  it('a stale row (a missed tick) does not widen the window past the floor', async () => {
    const stub = stubAdmin({ sweepRuns: [sweepRun('2026-09-18T08:00:00.000Z', 'platform-request')] });
    expect(await failureDigestWatermark({ admin: stub.admin, actor: ACTOR, passStartedAt: T0 })).toBe(FLOOR);
  });

  it('a sweep-run read that fails falls back to the floor AND is a ledger row', async () => {
    const stub = stubAdmin();
    stub.admin.listSweepRuns = async () => {
      throw new Error('DO unavailable');
    };
    expect(await failureDigestWatermark({ admin: stub.admin, actor: ACTOR, passStartedAt: T0 })).toBe(FLOOR);
    expect(stub.calls.recorded).toEqual([
      { actor: ACTOR, operation: 'alerts.digest', stage: 'watermark', message: 'DO unavailable' },
    ]);
  });
});

describe('sendFailureDigest', () => {
  it('unset recipient: nothing is read and nothing is sent', async () => {
    const stub = stubAdmin({ failures: [failure('2026-09-18T09:55:00.000Z', 'boom')] });
    const transport = new MockEmailTransport();
    for (const recipients of [undefined, '', '  ', ' , ']) {
      const out = await runPhase(stub, transport, { recipients });
      expect(out).toEqual({ status: 'skipped', reason: 'no-recipient' });
    }
    expect(transport.sent).toHaveLength(0);
    expect(stub.calls.opsFilters).toHaveLength(0);
  });

  it('failures since the previous pass: ONE digest, naming each of them', async () => {
    const previousPass = '2026-09-18T09:45:03.000Z';
    const stub = stubAdmin({
      apps: ['todo', 'acme/crm'],
      sweepRuns: [sweepRun('2026-09-18T09:30:02.000Z', 'platform-request'), sweepRun(previousPass, 'platform-request')],
      failures: [
        failure('2026-09-18T09:40:00.000Z', 'already reported last pass'),
        failure('2026-09-18T09:50:00.000Z', 'the provider answered: no mailbox ada@example.test', { reference: '0f3k9c2m7q1z8x4v', vertical: 'ada-example/crm' }),
        failure('2026-09-18T09:52:00.000Z', 'reference = Ada', { operation: 'sweep.connector:acme.mail', stage: 'sweep', vertical: 'acme/crm', reference: 'Ada', code: 'ada@example.test' as never }),
        failure('2026-09-18T09:53:00.000Z', 'Ada Example said no', { operation: 'sweep.vertical-events:acme/crm', stage: 'sweep' }),
        failure('2026-09-18T09:54:00.000Z', 'Ada Example said no', { operation: 'sweep.vertical-events:ada-example', stage: 'Ada Example said no' }),
        failure('2026-09-18T09:55:00.000Z', 'unknown kind', { operation: 'intent.mail ada@example.test', stage: 'terminal' }),
        failure('2026-09-18T09:56:00.000Z', 'unknown kind', { operation: 'intent.connector:ada-example', stage: 'terminal' }),
        failure('2026-09-18T09:57:00.000Z', 'Ada Example said no', { operation: 'intent.send-email', stage: 'terminal' }),
        failure('2026-09-18T09:58:00.000Z', '<p>Ada Example</p>', {
          operation: 'GET /scopes/:scopeId',
          stage: null,
          status: null,
          origin: 'platform',
          code: 'unavailable',
        }),
        failure('2026-09-18T09:58:10.000Z', 'Ada Example said no', { operation: 'webhook.connector:acme.hub', stage: 'webhook' }),
        failure('2026-09-18T09:58:20.000Z', 'Ada Example said no', { operation: 'webhook.connector:Ada Example', stage: 'webhook' }),
        // Fixed ids, so no random one can spell what the mail must not hold.
      ].map((f, i) => ({ ...f, id: `01K500000000000000000000${String(i).padStart(2, '0')}` })),
    });
    const transport = new MockEmailTransport();
    const out = await runPhase(stub, transport, { recipients: 'ops@example.com, oncall@example.com', consoleUrl: 'https://console.example.com/' });

    expect(out).toMatchObject({ status: 'sent', since: previousPass, failures: 10, reportErrors: 0 });
    expect(stub.calls.opsFilters).toEqual([{ since: previousPass, order: 'asc' }]);

    expect(transport.sent).toHaveLength(1);
    const mail = transport.last!;
    expect(mail.to.map((a) => a.email)).toEqual(['ops@example.com', 'oncall@example.com']);
    expect(mail.from).toEqual(FROM);
    expect(mail.subject).toBe(`[substrat] 10 failures since ${previousPass}`);
    // A row links to its reference. One without, or whose reference is no id, links to its own id.
    const failures = 'https://console.example.com/failures';
    const rows = [
      ['2026-09-18T09:50:00.000Z deploy.upload/upload [502 provider] reference=0f3k9c2m7q1z8x4v', `${failures}/0f3k9c2m7q1z8x4v`],
      // An app the directory holds is named by its slug, and a connection by its provider.
      ['2026-09-18T09:52:00.000Z sweep.connector:acme.mail/sweep vertical=acme/crm [502 unknown provider]', `${failures}/row/01K50000000000000000000002`],
      ['2026-09-18T09:53:00.000Z sweep.vertical-events:acme/crm/sweep vertical=todo [502 provider]', `${failures}/row/01K50000000000000000000003`],
      // An app the directory does not hold is left out, and so is a stage that is no word.
      ['2026-09-18T09:54:00.000Z sweep.vertical-events vertical=todo [502 provider]', `${failures}/row/01K50000000000000000000004`],
      ['2026-09-18T09:55:00.000Z intent.unknown/terminal vertical=todo [502 provider]', `${failures}/row/01K50000000000000000000005`],
      ['2026-09-18T09:56:00.000Z intent.connector/terminal vertical=todo [502 provider]', `${failures}/row/01K50000000000000000000006`],
      ['2026-09-18T09:57:00.000Z intent.send-email/terminal vertical=todo [502 provider]', `${failures}/row/01K50000000000000000000007`],
      ['2026-09-18T09:58:00.000Z GET /scopes/:scopeId vertical=todo [unavailable platform]', `${failures}/row/01K50000000000000000000008`],
      // A delivery that failed names its connection's provider too, and only what reads as one.
      ['2026-09-18T09:58:10.000Z webhook.connector:acme.hub/webhook vertical=todo [502 provider]', `${failures}/row/01K50000000000000000000009`],
      ['2026-09-18T09:58:20.000Z webhook.connector/webhook vertical=todo [502 provider]', `${failures}/row/01K50000000000000000000010`],
    ];
    for (const [said, href] of rows) {
      expect(mail.text).toContain(`  - ${said} ${href}\n`);
      expect(mail.html).toContain(`<li><a href="${href}">${said}</a></li>`);
    }
    // Nothing a failure's text said, no name and no address, and no row the last pass mailed.
    for (const part of [mail.subject, mail.text, mail.html]) expect(part).not.toMatch(/ada|example\.test|mailbox|09:40:00/i);
  });

  it("the pass's own errors ride the digest even when the ledger is empty", async () => {
    const stub = stubAdmin();
    const transport = new MockEmailTransport();
    const out = await runPhase(stub, transport, {
      reportErrors: [
        { kind: 'event-drain', id: 'scope-1', error: 'app refused drain-events (502): <p>Ada Example, ada@example.test</p>', status: 502, code: 'unavailable' },
        { kind: 'vertical-events', id: 'scope-2:ada-example/crm', error: 'Cloudflare said: no', code: 'ada@example.test' as never },
        { kind: 'vertical-events', id: 'scope-3:acme/crm', name: 'acme/crm', error: 'Ada Example has no mailbox' },
        { kind: 'schedule', id: 'scope-4:crm/purge (contact:ada@example.test)', name: 'crm/purge', error: 'Ada Example is in use' },
        { kind: 'scope-row', id: 'ada@example.test', error: 'Cloudflare said: no' },
        { kind: 'cost-rollup', id: '2026-09-17', error: 'Cloudflare said: no' },
        { kind: 'provision-reconcile', id: 'handoff', error: '2 of 5 installs could not be handed over', own: true },
      ],
    });
    expect(out).toMatchObject({ status: 'sent', failures: 0, reportErrors: 7 });
    expect(transport.sent).toHaveLength(1);
    const { subject, text, html } = transport.last!;
    expect(subject).toMatch(/^\[substrat\] 7 failures since [\dTZ:.-]+$/);
    // A reason that is not the sweep's own words stays in the pass's log, and so does every name.
    for (const part of [text, html]) {
      expect(part).toContain('event-drain scope-1 [502 unavailable]');
      expect(part).toContain('vertical-events scope-2 [unknown]');
      expect(part).toContain('vertical-events scope-3 acme/crm');
      expect(part).toContain('schedule scope-4 crm/purge');
      expect(part).toContain('scope-row unknown');
      expect(part).toContain('cost-rollup 2026-09-17');
      expect(part).toContain('provision-reconcile handoff: 2 of 5 installs could not be handed over');
      expect(part).not.toMatch(/ada|example\.test|refused|Cloudflare/i);
    }
  });

  it('nothing since the watermark: no mail', async () => {
    const stub = stubAdmin({
      sweepRuns: [sweepRun('2026-09-18T09:45:03.000Z', 'platform-request')],
      failures: [failure('2026-09-18T09:44:00.000Z', 'older than the previous pass')],
    });
    const transport = new MockEmailTransport();
    const out = await runPhase(stub, transport);
    expect(out).toEqual({ status: 'skipped', reason: 'nothing-to-report' });
    expect(transport.sent).toHaveLength(0);
  });

  it('with no sweep-run rows the window is one cron interval, and the digest says so', async () => {
    const stub = stubAdmin({ failures: [failure('2026-09-18T09:50:00.000Z', 'recent')] });
    const transport = new MockEmailTransport();
    const out = await runPhase(stub, transport);
    expect(out).toMatchObject({ status: 'sent', since: FLOOR });
    expect(stub.calls.opsFilters).toEqual([{ since: FLOOR, order: 'asc' }]);
    expect(transport.last!.subject).toBe(`[substrat] 1 failure since ${FLOOR}`);
  });

  it('a send that fails is a ledger row of its own, never a thrown pass', async () => {
    const stub = stubAdmin({ failures: [failure('2026-09-18T09:50:00.000Z', 'recent')] });
    const transport = new MockEmailTransport({ failWith: 'provider down' });
    const out = await runPhase(stub, transport);
    expect(out).toMatchObject({ status: 'failed', error: 'provider down' });
    // Recorded BEFORE the phase answers — a row still in flight when `scheduled` returns may never land.
    expect(stub.calls.recorded).toEqual([
      { actor: ACTOR, operation: 'alerts.digest', stage: 'send', message: 'provider down' },
    ]);
  });

  it('a recorder that itself fails does not mask the phase answer', async () => {
    const stub = stubAdmin({ failures: [failure('2026-09-18T09:50:00.000Z', 'recent')] });
    stub.admin.recordOpsFailure = async () => {
      throw new Error('ledger down too');
    };
    const transport = new MockEmailTransport({ failWith: 'provider down' });
    await expect(runPhase(stub, transport)).resolves.toMatchObject({ status: 'failed', error: 'provider down' });
  });

  it('a ledger that cannot be read is reported as failed, not mailed as quiet', async () => {
    const stub = stubAdmin();
    stub.admin.listOpsFailures = async () => {
      throw new Error('DO unavailable');
    };
    const transport = new MockEmailTransport();
    const out = await runPhase(stub, transport);
    expect(out).toMatchObject({ status: 'failed', error: 'DO unavailable' });
    expect(transport.sent).toHaveLength(0);
    expect(stub.calls.recorded).toEqual([
      { actor: ACTOR, operation: 'alerts.digest', stage: 'read', message: 'DO unavailable' },
    ]);
  });

  it('reads the real ledger: a failure recorded since the previous sweep run is mailed', async () => {
    const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
    try {
      const marker = `real-ledger-${ulid()}`;
      const run = (kind: SweepRunInput['kind']): SweepRunInput => ({ kind, unit: `unit-${ulid()}`, outcome: 'ok' });
      await host.admin.recordSweepRun(run('platform-request'));
      await host.admin.recordOpsFailure({ actor: ACTOR, operation: marker, message: 'refused' });
      // An app's own schedule outcome, landed by a drain between the two passes.
      await new Promise((r) => setTimeout(r, 2));
      await host.admin.recordSweepRun(run('schedule'));

      // The worker's order: watermark first ("this pass" begins after both rows landed),
      // then the digest. Storage is shared across suites, so assert that OUR row is
      // named, not that it is the only one.
      const since = await failureDigestWatermark({ admin: host.admin, actor: ACTOR, passStartedAt: new Date() });
      const transport = new MockEmailTransport();
      const out = await sendFailureDigest({
        admin: host.admin,
        actor: ACTOR,
        transport,
        from: FROM,
        recipients: 'ops@example.com',
        since,
        reportErrors: [],
      });
      expect(out.status).toBe('sent');
      expect(transport.sent).toHaveLength(1);
      expect(transport.last!.text).toContain(marker);
    } finally {
      await host.close();
    }
  });
});

/**
 * Passes in a row over one ledger, as the worker runs them: the fallback read when the pass starts, its own
 * row at the drain's end, then the digest. `digest: false` is a pass that died before it.
 */
describe('from one digest to the next', () => {
  const at = (min: number, sec = 0) => new Date(T0.getTime() + (min * 60 + sec) * 1000);
  function plane(opts: { marks?: boolean } = {}) {
    const failures: OpsFailureEntry[] = [];
    const sweepRuns: SweepRunEntry[] = [];
    let mark: DigestMark | null = null;
    const store: DigestMarkStore = { failureDigestMark: async () => mark, keepFailureDigestMark: async (m) => void (mark = m) };
    const stub = stubAdmin({ failures, sweepRuns });
    const transport = new MockEmailTransport();
    return {
      transport,
      mark: () => mark,
      /** `operation` is what the mail names the row by. */
      fail: (when: Date, operation: string) => void failures.push(failure(when.toISOString(), 'refused', { operation })),
      row: (when: Date, kind: SweepRunEntry['kind']) => void sweepRuns.push(sweepRun(when.toISOString(), kind)),
      timesMailed: (operation: string) => transport.sent.filter((m) => m.text.includes(operation)).length,
      async pass(startedAt: Date, over: { digest?: false; transport?: MockEmailTransport; ending?: () => void; ledgerDown?: true } = {}) {
        const since = await failureDigestWatermark({ admin: stub.admin, actor: ACTOR, passStartedAt: startedAt });
        sweepRuns.push(sweepRun(new Date(startedAt.getTime() + 60_000).toISOString(), 'platform-request'));
        over.ending?.();
        if (over.digest === false) return undefined;
        return sendFailureDigest({
          admin: over.ledgerDown ? { ...stub.admin, listOpsFailures: async () => { throw new Error('ledger down'); } } : stub.admin,
          actor: ACTOR, transport: over.transport ?? transport, from: FROM, recipients: 'ops@example.com', since, reportErrors: [],
          ...(opts.marks === false ? {} : { marks: store }),
          now: () => new Date(startedAt.getTime() + 120_000),
        });
      },
    };
  }

  it('a failure filed between two passes is mailed once, with an app\'s schedule row after it', async () => {
    const p = plane();
    await p.pass(at(0), { ending: () => p.fail(at(1, 30), 'filed between the row and the digest') });
    p.fail(at(5), 'filed between the passes');
    p.row(at(9), 'schedule');
    await p.pass(at(15));
    await p.pass(at(30));
    expect(p.timesMailed('filed between the row and the digest')).toBe(1);
    expect(p.timesMailed('filed between the passes')).toBe(1);
    expect(p.transport.sent).toHaveLength(2);
  });

  it('two passes close together mail nothing twice, and a row that landed after the first read is not lost', async () => {
    const p = plane();
    p.fail(at(1), 'seen by the first');
    await p.pass(at(0));
    // Stamped before the first digest read the ledger, landed after it.
    p.fail(at(1, 59), 'landed late');
    await p.pass(at(1));
    expect(p.timesMailed('seen by the first')).toBe(1);
    expect(p.timesMailed('landed late')).toBe(1);
  });

  it('the first digest reaches no further than the previous pass, and leaves a mark though it had nothing to say', async () => {
    const p = plane();
    p.fail(at(-300), 'hours old, never mailed');
    p.row(at(-14), 'platform-request');
    expect(await p.pass(at(0))).toEqual({ status: 'skipped', reason: 'nothing-to-report' });
    expect(p.mark()).toEqual({ at: at(2).toISOString(), seen: [] });
    p.fail(at(5), 'the first after it');
    await p.pass(at(15));
    expect(p.transport.sent).toHaveLength(1);
    expect(p.transport.last!.text).not.toContain('hours old');
  });

  it('a pass that died before its digest, and one whose mail was refused, leave their window to the next', async () => {
    const p = plane();
    await p.pass(at(0));
    p.fail(at(5), 'filed before the pass that died');
    await p.pass(at(15), { digest: false });
    p.fail(at(20), 'filed after it');
    expect(await p.pass(at(30), { transport: new MockEmailTransport({ failWith: 'mail down' }) })).toMatchObject({ status: 'failed' });
    expect(await p.pass(at(45))).toMatchObject({ status: 'sent', failures: 2 });
    expect(p.transport.sent).toHaveLength(1);
    await p.pass(at(60));
    expect(p.transport.sent).toHaveLength(1);
  });

  it.each(['its mail refused', 'its ledger read failed'])('the first digest ever, %s, leaves its window to the next', async (how) => {
    const p = plane();
    p.row(at(-14), 'platform-request');
    p.fail(at(-5), 'filed before the first pass');
    expect(await p.pass(at(0), how === 'its mail refused' ? { transport: new MockEmailTransport({ failWith: 'mail down' }) } : { ledgerDown: true })).toMatchObject({ status: 'failed' });
    await p.pass(at(15));
    await p.pass(at(30));
    expect(p.timesMailed('filed before the first pass')).toBe(1);
  });

  it('after days without a digest one mail reaches back a day, not to the last one', async () => {
    const p = plane();
    await p.pass(at(0));
    const back = 3 * DIGEST_LOOKBACK_MS / 60_000;
    p.fail(at(30), 'days old');
    p.fail(at(back - 60), 'an hour old');
    expect(await p.pass(at(back))).toMatchObject({ status: 'sent', failures: 1 });
    expect(p.transport.last!.text).not.toContain('days old');
  });

  it('with no mark kept, a schedule row after a failure still does not hide it', async () => {
    const p = plane({ marks: false });
    await p.pass(at(0));
    p.fail(at(5), 'filed between the passes');
    p.row(at(9), 'schedule');
    await p.pass(at(15));
    expect(p.timesMailed('filed between the passes')).toBe(1);
  });

  it('a mark that cannot be read starts the window at the previous pass, and is not overwritten', async () => {
    const stub = stubAdmin({ failures: [failure('2026-09-18T09:50:00.000Z', 'recent')] });
    let kept = 0;
    const marks: DigestMarkStore = { failureDigestMark: async () => { throw new Error('object down'); }, keepFailureDigestMark: async () => void (kept += 1) };
    const transport = new MockEmailTransport();
    expect(await runPhase(stub, transport, { marks })).toMatchObject({ status: 'sent', since: FLOOR });
    expect(kept).toBe(0);
  });

  it('the overlap is shorter than a cron interval, and the real object keeps the later mark', async () => {
    expect(DIGEST_OVERLAP_MS).toBeLessThan(SWEEP_INTERVAL_MS);
    const ns = (env as unknown as { PLATFORM_DRAIN_KICK: DurableObjectNamespace }).PLATFORM_DRAIN_KICK;
    const object = ns.get(ns.idFromName(SCHEDULED_PASS_OBJECT)) as unknown as DigestMarkStore;
    expect(await object.failureDigestMark()).toBeNull();
    await object.keepFailureDigestMark({ at: at(5).toISOString(), seen: ['b'] });
    await object.keepFailureDigestMark({ at: at(4).toISOString(), seen: ['a'] });
    expect(await object.failureDigestMark()).toEqual({ at: at(5).toISOString(), seen: ['b'] });
    // And a digest reads and keeps it there.
    const landed = failure(at(7).toISOString(), 'after the mark');
    const transport = new MockEmailTransport();
    expect(await runPhase(stubAdmin({ failures: [landed] }), transport, { marks: object, now: () => at(9) })).toMatchObject({ status: 'sent', since: at(5).toISOString(), failures: 1 });
    expect(await object.failureDigestMark()).toEqual({ at: at(9).toISOString(), seen: [landed.id] });
  });
});

describe('a withheld failure in the digest (#2540)', () => {
  it('pairs only a tenant row and a tenant-less row sharing reference, operation and instant', () => {
    const at = '2026-09-18T09:55:00.000Z';
    const t = tenantId.parse(ulid());
    const answered = failure(at, 'the step failed (reference r1)', { tenantId: t, reference: 'r1' });
    const text = failure(at, 'what the upstream said', { reference: 'r1' });
    const alone = failure(at, 'another failure, no pair', { tenantId: t, reference: 'r2' });
    const elsewhen = failure('2026-09-18T09:56:00.000Z', 'same reference, another instant', { tenantId: t, reference: 'r1' });
    expect(
      pairedFailuresMerged([answered, text, alone, elsewhen]).map((r) => [r.tenantId, r.message]),
    ).toEqual([
      [t, 'what the upstream said'],
      [t, 'another failure, no pair'],
      [t, 'same reference, another instant'],
    ]);
  });

  // #3235: a connector sweep files one pair per failed binding, all under the pass's reference.
  it('pairs two bindings filed in the same instant under one reference by their scope', () => {
    const at = '2026-09-18T09:55:00.000Z';
    const t = tenantId.parse(ulid());
    const [s1, s2] = [scopeId.parse(ulid()), scopeId.parse(ulid())];
    const rows = [
      failure(at, 'did not land in this app (reference r1)', { tenantId: t, reference: 'r1', scopeId: s1 }),
      failure(at, 'scope one: refused', { reference: 'r1', scopeId: s1 }),
      failure(at, 'did not land in this app (reference r1)', { tenantId: t, reference: 'r1', scopeId: s2 }),
      failure(at, 'scope two: refused', { reference: 'r1', scopeId: s2 }),
    ];
    expect(pairedFailuresMerged(rows).map((r) => [r.tenantId, r.scopeId, r.message])).toEqual([
      [t, s1, 'scope one: refused'],
      [t, s2, 'scope two: refused'],
    ]);
  });

  it('pairs two pairs that share every key one to one, so the digest counts two', () => {
    const at = '2026-09-18T09:55:00.000Z';
    const t = tenantId.parse(ulid());
    const s1 = scopeId.parse(ulid());
    const rows = [
      failure(at, 'did not land (reference r1)', { tenantId: t, reference: 'r1', scopeId: s1 }),
      failure(at, 'landing refused', { reference: 'r1', scopeId: s1 }),
      failure(at, 'did not land (reference r1)', { tenantId: t, reference: 'r1', scopeId: s1 }),
      failure(at, 'poll refused', { reference: 'r1', scopeId: s1 }),
    ];
    expect(pairedFailuresMerged(rows).map((r) => [r.tenantId, r.message])).toEqual([
      [t, 'landing refused'],
      [t, 'poll refused'],
    ]);
  });

  it('lists a pair recorded on the real ledger once, by its reference, under its tenant', async () => {
    const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
    try {
      const t = tenantId.parse(ulid());
      const reference = `pair${ulid().toLowerCase()}`;
      const since = new Date(Date.now() - 1_000).toISOString();
      await host.admin.recordOpsFailure({
        actor: ACTOR,
        operation: 'promote.serve',
        tenantId: t,
        message: `the serve failed (reference ${reference})`,
        detail: `upstream text for ${reference}`,
        reference,
      });
      // The ledger holds both rows; the tenant's says only what was answered.
      const rows = await host.admin.listOpsFailures(ACTOR, { reference });
      expect(rows.map((r) => [r.tenantId, r.message])).toEqual([
        [t, `the serve failed (reference ${reference})`],
        [null, `upstream text for ${reference}`],
      ]);
      const transport = new MockEmailTransport();
      const out = await sendFailureDigest({ admin: host.admin, actor: ACTOR, transport, from: FROM, recipients: 'ops@example.com', since, reportErrors: [] });
      expect(out.status).toBe('sent');
      const mail = transport.last!.text;
      expect(mail.split(`reference=${reference}`)).toHaveLength(2);
      expect(mail).toContain(`tenant=${t}`);
      expect(mail).not.toMatch(/upstream text|the serve failed/);
    } finally {
      await host.close();
    }
  });
});

describe('the digest and a settled `unknown` (#2064)', () => {
  it('mails an `unknown` outcome, and drops it once a real outcome has superseded it — on the real ledger', async () => {
    const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
    try {
      const t = tenantId.parse(ulid());
      const s = scopeId.parse(ulid());
      const operationId = ulid();
      const base = { tenantId: t, scopeId: s, operationId, from: principalId.parse(ulid()), to: principalId.parse(ulid()) };
      const since = new Date(Date.now() - 1_000).toISOString();
      await host.admin.recordOwnerTransfer(ACTOR, { ...base, phase: 'intent' });
      const [intent] = await host.admin.auditLog(ACTOR, { tenantId: t, action: 'transferOwner', order: 'desc', limit: 1 });
      expect(await host.admin.settleUnrecordedOutcome(ACTOR, { intentId: intent!.id, error: 'no outcome was recorded' })).toBe(true);
      // A marker of our own, so each digest has something to send in shared storage.
      const digest = async () => {
        await host.admin.recordOpsFailure({ actor: ACTOR, operation: 'deploy.upload', message: `marker-${ulid()}` });
        const transport = new MockEmailTransport();
        const out = await sendFailureDigest({ admin: host.admin, actor: ACTOR, transport, from: FROM, recipients: 'ops@example.com', since, reportErrors: [] });
        expect(out.status).toBe('sent');
        return transport.last!.text;
      };

      // Unresolved: the digest names the operation.
      expect(await digest()).toContain(operationId);
      // The request's real outcome lands after all; the latest outcome row wins, so the next
      // digest has nothing left to say about it.
      await host.admin.recordOwnerTransfer(ACTOR, { ...base, phase: 'applied', outcome: 'transferred', fromRevoked: true });
      expect(await digest()).not.toContain(operationId);
    } finally {
      await host.close();
    }
  });
});

describe('a legacy malformed operation id on the hosted directory (#2064)', () => {
  it('is returned raw by the admin-log resolution and kept by the digest, while its well-formed twin is resolved', async () => {
    const host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE });
    try {
      const t = tenantId.parse(ulid());
      const s = scopeId.parse(ulid());
      const from = principalId.parse(ulid());
      const to = principalId.parse(ulid());
      const twin = ulid();
      const at = new Date().toISOString();
      // Rows written before the contract held ids to well-formed text, straight into the directory.
      await runInDurableObject(env.CONTROL_PLANE.get(env.CONTROL_PLANE.idFromName('control-plane')), (_instance, state) => {
        for (const id of ['op\uD800', twin]) {
          for (const [phase, extra] of [['intent', {}], ['applied', { outcome: 'transferred', fromRevoked: true }]] as const) {
            state.storage.sql.exec(
              'INSERT INTO _substrat_admin_log (id, actor, action, tenant_id, scope_id, vertical, before, after, at) VALUES (?, ?, ?, ?, ?, NULL, NULL, ?, ?)',
              ulid(), ACTOR, 'transferOwner', t, s, JSON.stringify({ phase, operationId: id, from, to, ...extra }), at,
            );
          }
        }
      });
      const logged: unknown[][] = [];
      const logError = (m: string, f: Record<string, unknown>) => logged.push([m, f]);
      const page = await host.admin.auditLog(ACTOR, { tenantId: t, action: 'transferOwner' });
      const resolved = await withAuditedOutcomes(host.admin, ACTOR, page, logError);
      // Through the wire, against the exported schema.
      const entries = (JSON.parse(JSON.stringify(resolved)) as unknown[]).map((e) => adminLogEntry.parse(e));
      const legacy = entries.filter((e) => (e.after as { operationId: string }).operationId === 'op\uD800');
      expect(legacy).toHaveLength(2);
      expect(legacy.every((e) => e.audited === undefined)).toBe(true);
      expect(entries.filter((e) => e.audited?.operationId === twin).map((e) => e.audited?.outcome)).toEqual(['applied', 'applied']);
      expect(logged).toEqual([[MALFORMED_OPERATION_ID_LOG, { reader: 'admin-log', count: 2, rows: legacy.map((e) => e.id) }]]);

      logged.length = 0;
      const unknownOf = (reference: string) =>
        failure(at, `operation ${reference}`, { operation: 'audit.transferOwner', stage: 'outcome-unknown', tenantId: t, scopeId: s, reference });
      const [legacyFailure, twinFailure] = [unknownOf('op\uD800'), unknownOf(twin)];
      expect(await supersededUnknowns(host.admin, ACTOR, [legacyFailure!, twinFailure!], logError)).toEqual(new Set([twinFailure!.id]));
      expect(logged).toEqual([[MALFORMED_OPERATION_ID_LOG, { reader: 'digest', count: 1, rows: [legacyFailure!.id] }]]);
    } finally {
      await host.close();
    }
  });
});

describe('parseRecipients', () => {
  it('splits on commas, trims, and drops empties', () => {
    expect(parseRecipients('a@x.io, b@y.io ,,')).toEqual(['a@x.io', 'b@y.io']);
    expect(parseRecipients(undefined)).toEqual([]);
  });
});

describe('failureDigestEmail', () => {
  it('caps the listing and escapes the html part', () => {
    const failures = Array.from({ length: 60 }, (_, i) =>
      failure('2026-09-18T09:50:00.000Z', 'refused', { operation: `<b>failure ${i}</b>` }),
    );
    const msg = failureDigestEmail({
      to: ['ops@example.com'],
      from: FROM,
      since: '2026-09-18T09:45:00.000Z',
      until: '2026-09-18T10:00:00.000Z',
      failures,
      reportErrors: [],
      apps: new Set(),
      consoleUrl: 'https://console.example.com',
    });
    expect(msg.subject).toBe('[substrat] 60 failures since 2026-09-18T09:45:00.000Z');
    expect(msg.text).toContain('… and 10 more');
    expect(msg.html).toContain('&lt;b&gt;failure 0&lt;/b&gt;');
    expect(msg.html).not.toContain('<b>failure 0</b>');
    expect(msg.html).toContain('href="https://console.example.com"');
  });
});
