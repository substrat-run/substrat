import { env } from 'cloudflare:test';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { CloudflareScopeHost, type ConnectorDelegation } from '@substrat-run/adapter-cloudflare';
import { DEV_ACTOR_HEADER } from '@substrat-run/control-plane-api';
import { migrationDigestOf, platformActorId, principalId, scopeId, tenantId, type ConnectionId } from '@substrat-run/contracts';
import { globalFetch, readSweepMarker, runConnectorSweep, setSweepFailing, ulid, webCryptoSecretBox } from '@substrat-run/kernel';
import worker from '../src/worker.js';
import { connectionBindersFor, connectorSweepEveryMinutesFor, connectorSweepersFor } from '../src/connectors.js';
import { warmControlPlane } from './do-warmup.js';

/**
 * The iCal connector as a person uses it (#3562), end to end over the control plane's own code, on a
 * synthetic feed (no test calls a real calendar):
 *
 * 1. **Save.** The dashboard's door posts the secret address to the worker's
 *    `POST /api/tenants/:t/connections`, which asks the registered candidate probe before storing.
 * 2. **Test connection.** `POST …/verify` runs the registered probe on the stored address.
 * 3. **Sweep.** The kernel's `runConnectorSweep` over that connection with the registered sweepers
 *    and binders, as one connection's sweep runs (`sweepOwnConnection`): the running version's
 *    declared landing grants and binds the install, and the events land through the app's operation.
 * 4. **Revalidation.** The next pass is a `304` and lands nothing; a changed feed lands only what
 *    changed, a removal included.
 * 5. **Reset and reconnect.** A reset address fails the pass as a refusal; pasting the new address
 *    rotates the same connection, its binding stays, and nothing that did not change lands again.
 *
 * Throughout, the address (which IS the credential) is in no answer, stored record, landing, ledger
 * row or log line. Only the app's deployment is stood in: a landing crosses `connectorDelegation`,
 * and the stand-in delivers it only under a grant the platform gave the connection, as the app does.
 */
describe('an iCal calendar, connected, tested and swept as a person does it (#3562)', () => {
  const staff = platformActorId.parse(ulid());
  const admin = principalId.parse(ulid());
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  const slug = `agenda-${t.slice(-8).toLowerCase()}`;
  const OPERATION = 'calendar/record-event';
  const PERMISSION = 'calendar:record';
  const TOKEN = 'private-4d1c9e0b7a2f3e5d8c6b1a0f9e8d7c6b';
  const RESET_TOKEN = 'private-9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d';
  const addressOf = (token: string) => `https://calendar.google.com/calendar/ical/team%40example.com/${token}/basic.ics`;
  const ADDRESS = addressOf(TOKEN);
  const NEW_ADDRESS = addressOf(RESET_TOKEN);

  const event = (uid: string, lines: string[]) => ['BEGIN:VEVENT', `UID:${uid}`, ...lines, 'END:VEVENT'];
  const feedOf = (events: string[][]) =>
    ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Example//Synthetic feed//EN', 'X-WR-CALNAME:Team calendar', 'X-WR-TIMEZONE:Europe/Stockholm', ...events.flat(), 'END:VCALENDAR', ''].join('\r\n');
  const STANDUP = (summary: string) =>
    event('standup@example.com', ['DTSTART;TZID=Europe/Stockholm:20261203T091500', 'DTEND;TZID=Europe/Stockholm:20261203T093000', 'RRULE:FREQ=WEEKLY;BYDAY=TH', `SUMMARY:${summary}`]);
  const HOLIDAY = event('holiday@example.com', ['DTSTART;VALUE=DATE:20261224', 'DTEND;VALUE=DATE:20261225', 'SUMMARY:Christmas Eve']);
  const REVIEW = event('review@example.com', ['DTSTART:20261210T130000Z', 'DTEND:20261210T140000Z', 'SUMMARY:Quarter review']);

  /**
   * The calendar's server. Each address has its own feed and version; a request whose
   * `If-None-Match` names the current version is a `304`; an address it does not hold is a `404`,
   * which is what a reset address answers. Anything else goes on to the runtime's own fetch.
   */
  const feeds = new Map<string, { body: string; etag: string }>();
  const asked: { url: string; headers: Record<string, string> }[] = [];
  const passThrough = globalThis.fetch;
  const server = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (!url.startsWith('https://calendar.google.com/')) return passThrough(input, init);
    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    asked.push({ url, headers });
    const feed = feeds.get(url);
    if (!feed) return new Response('Not Found', { status: 404 });
    if (headers['if-none-match'] === feed.etag) return new Response(null, { status: 304 });
    return new Response(feed.body, { status: 200, headers: { 'content-type': 'text/calendar', etag: feed.etag, 'last-modified': 'Tue, 01 Dec 2026 08:00:00 GMT' } });
  }) as typeof fetch;

  /** The app's deployment, stood in: it keeps the grants it is handed and lands only under one. */
  const granted: { connectionId: string; scopeId: string; permission: string }[] = [];
  const landed: { connectionId: string; scopeId: string; operation: string; input: Record<string, unknown> }[] = [];
  const app: ConnectorDelegation = {
    grants: async (a) => granted.filter((g) => g.scopeId === a.scopeId).map(({ connectionId, permission }) => ({ connectionId, permission: permission as never })),
    grant: async (a) => {
      if (!granted.some((g) => g.connectionId === a.connectionId && g.scopeId === a.scopeId && g.permission === a.permission)) {
        granted.push({ connectionId: a.connectionId, scopeId: a.scopeId, permission: a.permission });
      }
    },
    invoke: async (a) => {
      if (!granted.some((g) => g.connectionId === a.connectionId && g.scopeId === a.scopeId && g.permission === PERMISSION)) {
        throw new Error(`forbidden: connection ${a.connectionId} does not hold ${PERMISSION}`);
      }
      landed.push({ connectionId: a.connectionId, scopeId: a.scopeId, operation: a.operation, input: a.input as Record<string, unknown> });
      return { ok: true };
    },
    uploadAttachment: async () => {
      throw new Error('no attachment in this test');
    },
    openAttachment: async () => {
      throw new Error('no attachment in this test');
    },
  };

  // The worker's own box (vitest.config.ts binds the key), so what the route sealed opens here.
  const secretBox = () => webCryptoSecretBox('sb1', Uint8Array.from(atob(env.SECRET_BOX_KEY!), (ch) => ch.charCodeAt(0)));
  const directory = () => new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE, secretBox: secretBox() });
  /** The host a sweep runs on: the worker's, with the app's deployment stood in behind its delegation. */
  const sweepHost = () => new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE, secretBox: secretBox(), connectorDelegation: app });

  /** A dashboard (or console) call to the worker's own API, as the signed-in tenant admin. */
  const api = async (method: string, path: string, body?: object) => {
    const res = await worker.fetch(
      new Request(`https://cp.test/api/tenants/${t}${path}`, {
        method,
        headers: { 'content-type': 'application/json', [DEV_ACTOR_HEADER]: staff },
        ...(body ? { body: JSON.stringify(body) } : {}),
      }),
      env as never,
    );
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };
  const save = (url: string) => api('POST', '/connections', { scopeId: s, provider: 'ics', secret: { url }, createdBy: admin });

  /**
   * One connection's sweep, as its own object runs it: the pass's options, this connection alone.
   * The registered cadence (30 minutes) is held against the wall clock, so a pass in this test is
   * either `waited` (the cadence applied, moments after the last) or due (as one 30 minutes later).
   */
  const recordedRuns: unknown[] = [];
  const recordedFailures: unknown[] = [];
  const sweep = async (connectionId: ConnectionId, opts: { waited?: true } = {}) => {
    const host = sweepHost();
    const connection = (await host.admin.listConnections(staff, { tenantId: t, provider: 'ics' })).find((c) => c.id === connectionId)!;
    const writes: Promise<unknown>[] = [];
    const report = await runConnectorSweep(host, {
      actor: staff,
      fetch: globalFetch,
      sweepers: connectorSweepersFor({}),
      ...(opts.waited ? { sweepEveryMinutes: connectorSweepEveryMinutesFor() } : {}),
      connectionLandings: { read: (v, versionId) => host.versionConnectionLandings(v, versionId), binders: connectionBindersFor({}) },
      recordSweepRun: async (e) => {
        recordedRuns.push(e);
        writes.push(host.admin.recordSweepRun(e));
      },
      recordFailure: (e) => {
        recordedFailures.push(e);
        writes.push(host.admin.recordOpsFailure({ actor: staff, ...e }));
      },
      connections: [connection],
      concurrency: 1,
    });
    await Promise.all(writes);
    return report;
  };

  /** Fail if the address, by either token, is anywhere in `value`, raw or encoded. */
  const holdsNoAddress = (what: string, value: unknown) => {
    const text = JSON.stringify(value) ?? '';
    for (const token of [TOKEN, RESET_TOKEN]) {
      for (const spelling of [token, encodeURIComponent(token), encodeURIComponent(addressOf(token))]) expect(text, what).not.toContain(spelling);
    }
  };

  beforeAll(async () => {
    await warmControlPlane(env.CONTROL_PLANE);
    const host = directory();
    await host.admin.createTenant(staff, { id: t, slug: `ics-${t.toLowerCase()}`, name: 'Calendar tenant' });
    await host.admin.registerVertical(staff, { slug, name: 'Agenda', source: 'cli' });
    await host.provisionScope(staff, { tenantId: t, scopeId: s, vertical: slug });
    await host.admin.activateScope(staff, t, s);
    // The app's running version lands iCal on every install, through its own operation.
    const id = ulid();
    const migrations = [{ moduleId: 'fixture', version: '0001-fixture', sql: '-- agenda' }];
    await host.admin.publishVersion(staff, {
      id,
      verticalSlug: slug,
      version: `1.0.${id.toLowerCase()}`,
      manifestDigest: `m-${id}`,
      permissionDigest: 'p',
      migrationDigest: await migrationDigestOf({ doClasses: [], migrations }),
      deploymentRef: `${slug}-serving`,
      manifestJson: JSON.stringify({
        migrations,
        registry: {
          permissions: [{ key: PERMISSION, description: 'land a calendar event', declaredBy: ['@agenda/calendar'] }],
          roles: [],
          entityGrants: [],
          connections: [{ provider: 'ics', operation: OPERATION, permission: PERMISSION, declaredBy: ['@agenda/calendar'] }],
        },
      }),
    });
    await host.admin.admitVersion(staff, id).catch(() => undefined); // a private one self-admits
    await host.admin.bindScopeVersion(staff, t, s, id);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  // The directory outlives this file, and other files run the worker's whole scheduled pass with the
  // runtime's own fetch: a connection left live here would have that pass call a real calendar host.
  afterAll(async () => {
    const host = directory();
    for (const c of await host.admin.listConnections(staff, { tenantId: t, provider: 'ics' })) await host.admin.revokeConnection(staff, c.id);
  });

  it('saves only an address the calendar answers, and stores nothing for one it refuses', async () => {
    vi.stubGlobal('fetch', server);
    feeds.clear();
    // Nothing answers at the address: a reset (or mistyped) one is a 404, refused before anything is stored.
    const reset = await save(ADDRESS);
    expect(reset.status).toBe(422);
    expect(reset.body).toMatchObject({ detail: expect.stringMatching(/answered 404/), probe: { ok: false, refused: true } });
    // An address the platform will not call is refused before anything is sent.
    const before = asked.length;
    const local = await save('https://calendar.internal/private.ics');
    expect(local.status).toBe(422);
    expect(local.body).toMatchObject({ detail: expect.stringMatching(/private network host/) });
    expect(asked.length).toBe(before);
    expect(await directory().admin.listConnections(staff, { tenantId: t, provider: 'ics' })).toEqual([]);
    holdsNoAddress('the refusals', [reset, local]);
  });

  it('connects, tests, lands, revalidates, survives a reset address, and never shows the address', async () => {
    vi.stubGlobal('fetch', server);
    feeds.clear();
    feeds.set(ADDRESS, { body: feedOf([STANDUP('Stand-up'), HOLIDAY]), etag: '"v1"' });

    // 1. The dashboard's door saves it. The answer names the calendar, never the address.
    const saved = await save(ADDRESS);
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({ created: true, probe: { ok: true, accountLabel: 'Team calendar' } });
    const connectionId = saved.body.connectionId as ConnectionId;

    // 2. Test connection, and the console's reads of the stored credential.
    const verified = await api('POST', `/connections/${connectionId}/verify`);
    expect(verified.body).toMatchObject({ ok: true, accountLabel: 'Team calendar' });
    expect(verified.body.facts).toEqual(expect.arrayContaining([{ label: 'Events', value: '2, 1 repeating' }, { label: 'Service', value: 'Google Calendar' }]));
    const credential = await api('GET', `/connections/${connectionId}/credential`);
    expect(credential.body).toEqual({ fields: [{ key: 'url', label: 'Secret address', value: 'https://calendar.google.com/••••••••', masked: true }] });
    const hosts = await api('GET', `/connections/${connectionId}/credential-hosts`);
    expect(hosts.body).toMatchObject({ fields: [{ field: 'url', hosts: ['calendar.google.com'], methods: ['GET'] }] });

    // 3. The first pass grants and binds the install its version declares, then lands both events.
    const first = await sweep(connectionId);
    expect(first).toMatchObject({ connectionsSwept: 1, connectionLandings: { granted: 1, bound: 1, failed: 0 }, errors: [] });
    expect(granted).toEqual([{ connectionId, scopeId: s, permission: PERMISSION }]);
    expect(landed.map((l) => [l.scopeId, l.operation, l.input.change, l.input.eventId])).toEqual(
      expect.arrayContaining([
        [s, OPERATION, 'upsert', 'standup@example.com'],
        [s, OPERATION, 'upsert', 'holiday@example.com'],
      ]),
    );
    expect(landed).toHaveLength(2);
    const standup = landed.find((l) => l.input.eventId === 'standup@example.com')!.input;
    expect(standup).toMatchObject({
      connectionId,
      calendarName: 'Team calendar',
      title: 'Stand-up',
      start: { dateTime: '2026-12-03T09:15:00+01:00', timeZone: 'Europe/Stockholm' },
      recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=TH'],
    });
    expect(landed.find((l) => l.input.eventId === 'holiday@example.com')!.input).toMatchObject({ allDay: true, start: { date: '2026-12-24' }, end: { date: '2026-12-25' } });
    // The console's list of the binding, with its health. (Its `permissionHeld` is read from the
    // app's deployment through the worker's own delegation, which this pool does not bind; the grant
    // the stand-in was handed is asserted above.)
    const bindings = await api('GET', `/connections/${connectionId}/bindings`);
    expect(bindings.body).toEqual([expect.objectContaining({ scopeId: s, operation: OPERATION, permission: PERMISSION, health: { caughtUp: true, stalled: [], skipped: [], skippedTotal: 0 } })]);

    // 4. The cadence: a pass moments later sends nothing at all.
    const sent = asked.length;
    expect(await sweep(connectionId, { waited: true })).toMatchObject({ connectionsSwept: 0, connectionsSkipped: 1, errors: [] });
    expect(asked.length).toBe(sent);
    // Revalidation: once due, an unchanged calendar is one conditional GET answered 304, and lands nothing.
    await sweep(connectionId);
    expect(asked.slice(sent)).toEqual([{ url: ADDRESS, headers: expect.objectContaining({ 'if-none-match': '"v1"', 'if-modified-since': 'Tue, 01 Dec 2026 08:00:00 GMT' }) }]);
    expect(landed).toHaveLength(2);
    // A changed calendar lands what changed and no more: one renamed, one new, one gone.
    feeds.set(ADDRESS, { body: feedOf([STANDUP('Daily stand-up'), REVIEW]), etag: '"v2"' });
    await sweep(connectionId);
    expect(landed.slice(2).map((l) => [l.input.change, l.input.eventId])).toEqual(
      expect.arrayContaining([
        ['upsert', 'standup@example.com'],
        ['upsert', 'review@example.com'],
        ['removed', 'holiday@example.com'],
      ]),
    );
    expect(landed).toHaveLength(5);

    // 5. Its owner resets the address: the old one answers 404, and the pass fails as a refusal.
    feeds.delete(ADDRESS);
    feeds.set(NEW_ADDRESS, { body: feedOf([STANDUP('Daily stand-up'), REVIEW]), etag: '"w1"' });
    const failuresBefore = recordedFailures.length;
    const refused = await sweep(connectionId);
    expect(refused).toMatchObject({ connectionsSwept: 1, errors: [] });
    expect(landed).toHaveLength(5);
    // The connection's ledger row fails, and the app's Failures view says what to do, under a reference.
    const said = /the calendar address answered 404: it was reset, removed or is not a secret address — copy the secret address in iCal format again and reconnect/;
    expect(recordedRuns.at(-1)).toMatchObject({ connectionId, outcome: 'failed', error: expect.stringMatching(said) });
    expect(recordedFailures.slice(failuresBefore)).toEqual([expect.objectContaining({ tenantId: t, scopeId: s, operation: 'sweep.connector:ics', message: expect.stringMatching(said) })]);
    const stale = await api('POST', `/connections/${connectionId}/verify`);
    expect(stale.body).toMatchObject({ ok: false, refused: true, error: expect.stringMatching(/answered 404/) });
    // Pasting the new address rotates the same connection; its binding stays, and the calendar,
    // unchanged since the last pass, lands nothing again.
    // A sweep waiting out its failures: storing the new address ends the wait at once.
    const waiting = { id: connectionId, tenantId: t };
    await setSweepFailing(directory(), waiting, { count: 3, at: new Date().toISOString(), notBefore: new Date(Date.now() + 3_600_000).toISOString(), against: 'x' });
    const rotated = await save(NEW_ADDRESS);
    await vi.waitFor(async () => expect((await readSweepMarker(directory(), waiting)).marker?.failing).toBeUndefined());
    expect(rotated.body).toMatchObject({ created: false, connectionId });
    await sweep(connectionId);
    expect(asked.at(-1)!.url).toBe(NEW_ADDRESS);
    expect(landed).toHaveLength(5);
    const after = await api('GET', `/connections/${connectionId}/bindings`);
    expect(after.body).toEqual([expect.objectContaining({ scopeId: s, health: expect.objectContaining({ caughtUp: true }) })]);

    // Nothing the platform answered, stored, landed or recorded along the way holds the address.
    const host = directory();
    const listed = await api('GET', '/connections');
    const state = await host.admin.listConnectorState(connectionId);
    const runs = await host.admin.listSweepRuns(staff, { tenantId: t, connectionId });
    const failures = await host.admin.listOpsFailures(staff, { tenantId: t });
    expect(runs.length).toBeGreaterThan(0);
    for (const [what, value] of Object.entries({ saved, verified, credential, hosts, bindings, stale, rotated, after, listed, landed, state, runs, failures, recordedRuns, recordedFailures, refused })) {
      holdsNoAddress(what, value);
    }
  });
});
