import { describe, expect, it } from 'vitest';
import { renderToString } from 'react-dom/server';
import { ControlPlaneError } from '@substrat-run/control-plane-api/browser';
import type { AdminLogEntry, Scope, ScopeQueryResult } from '@substrat-run/contracts';
import {
  confirmLines,
  entityOfInput,
  holdersCutNotice,
  namedResult,
  visibleResult,
  holdersOf,
  holdersSql,
  HOLDERS_LIMIT,
  readHolders,
  singleFlight,
  recordedLine,
  recordedRevoke,
  revokeRequestOf,
  takeBack,
  takeBackSays,
} from '../src/lib/entity-grants';
import { createApi } from '../src/lib/api';
import { EntityGrantsCard } from '../src/patterns/EntityGrantsCard';

const person = '01J0000000000000000000PRSN';
const other = '01J0000000000000000000OTHR';
const entity = { entityType: 'list', entityId: '01J0000000000000000000LIST' };
const scope = { tenantId: '01J0000000000000000000TEAM', id: '01J0000000000000000000SCPE', slug: 'main' } as unknown as Scope;

const result = (rows: unknown[][]): ScopeQueryResult => ({ columns: ['subject', 'relation', 'expires_at'], rows, truncated: false });
const row = (id: string, phase: string, over: Record<string, unknown> = {}, at = '2026-12-26T10:00:05.000Z') =>
  ({ id, at, action: 'revokeEntityGrant', after: { principalId: person, permission: 'todo:read', entity, operationId: 'op1', phase, ...over } }) as unknown as AdminLogEntry;

describe('the console door on one record’s grants (#4586)', () => {
  it('names an entity as the permission graph spells it, and refuses what it cannot be', () => {
    expect(entityOfInput(' list ', ` ${entity.entityId} `)).toEqual({ entity });
    expect(entityOfInput('', 'x')).toEqual({ reason: 'Name the entity by its type and its id.' });
    // A kernel namespace is a scope-wide grant, never a record: the door cannot even aim at one.
    expect('reason' in entityOfInput('scope', 'x')).toBe(true);
    expect('reason' in entityOfInput('li:st', 'x')).toBe(true);
  });

  it('reads only the live person-or-other grants of that one object, with its id quoted, never concatenated raw', () => {
    const sql = holdersSql({ entityType: 'list', entityId: "x'OR'1'='1" });
    expect(sql).toContain("object = 'list:x''OR''1''=''1'");
    // An id with whitespace is no entity at all.
    expect('reason' in entityOfInput('list', 'a b')).toBe(true);
    expect(sql).toContain("relation LIKE 'granted:%' AND revoked_at IS NULL");
    expect(sql.length).toBeLessThan(10_000);
    // The cut is the statement's own, not left to the route's cap.
    expect(sql).toContain(`LIMIT ${HOLDERS_LIMIT}`);
  });

  it('lists holders, and offers the take-back only for a person’s grant', () => {
    const holders = holdersOf(result([[`principal:${person}`, 'granted:todo:read', null], ['org:acme', 'granted:todo:read', '2020-01-01T00:00:00.000Z'], [5, 'granted:x', null], [`principal:${other}`, 'role:admin', null]]));
    expect(holders.map((h) => [h.subject, h.permission, h.principal])).toEqual([
      [`principal:${person}`, 'todo:read', person],
      ['org:acme', 'todo:read', null],
    ]);
    expect(revokeRequestOf(holders[0]!, entity)).toEqual({ principalId: person, permission: 'todo:read', entity });
    expect(revokeRequestOf(holders[1]!, entity)).toBeNull();
    // A result of another shape says nothing rather than something wrong.
    expect(holdersOf({ columns: ['x'], rows: [['y']], truncated: false })).toEqual([]);
  });

  it('says in the confirmation what goes and what stays', () => {
    const [holder] = holdersOf(result([[`principal:${person}`, 'granted:todo:read', null]]));
    const { title, description } = confirmLines(holder!, entity, 'main');
    expect(title).toBe(`Take todo:read on list:${entity.entityId} back?`);
    expect(description).toMatch(new RegExp(`${person} loses todo:read on list:${entity.entityId} in main at once`));
    expect(description).toMatch(/Only this one grant goes/);
    expect(description).toMatch(/admin log/);
    expect(description).toMatch(/nothing is revoked and you are told so/);
    expect(description).not.toMatch(/lapsed/);
    const [gone] = holdersOf(result([[`principal:${person}`, 'granted:todo:read', '2020-01-01T00:00:00.000Z']]));
    expect(confirmLines(gone!, entity, 'main', '2026-12-26T00:00:00.000Z').description).toMatch(/has lapsed \(2020-01-01T00:00:00.000Z\) and holds nothing/);
  });

  it('finds the outcome row of this revoke, and not its intent, another person’s, another key’s or an older one', () => {
    const request = { principalId: person, permission: 'todo:read', entity };
    const since = '2026-12-26T10:00:00.000Z';
    const log = [
      row('L5', 'intent'),
      row('L4', 'applied', { principalId: other }),
      row('L3', 'applied', { permission: 'todo:write' }),
      row('L3b', 'applied', { entity: { entityType: 'list', entityId: 'ANOTHERLIST' } }),
      row('L3c', 'applied', { entity: { entityType: 'note', entityId: entity.entityId } }),
      row('L2', 'applied', {}, '2026-12-26T09:00:00.000Z'),
      row('L1', 'applied', { changed: true }),
    ];
    expect(recordedRevoke(log, request, since)).toMatchObject({ id: 'L1', phase: 'applied', changed: true });
    expect(recordedRevoke(log.slice(0, 6), request, since)).toBeNull();
    expect(recordedLine(recordedRevoke([row('R', 'refused', { changed: false })], request, since)!)).toMatch(/records it as refused: no live grant of it was held, so nothing changed/);
    expect(recordedLine(recordedRevoke([row('R', 'refused', { error: 'the app predates it' })], request, since)!)).toMatch(/refused: the app predates it. Nothing was revoked/);
  });

  describe('the revoke, through the audited route, shown as recorded', () => {
    const request = { principalId: person as never, permission: 'todo:read' as never, entity };
    const apiOf = (revoke: () => Promise<{ changed: boolean }>, log: AdminLogEntry[] | Error) => ({
      revokeEntityGrant: (async () => revoke()) as never,
      adminLog: (async () => {
        if (log instanceof Error) throw log;
        return { entries: log, nextCursor: null };
      }) as never,
    });
    const now = () => Date.parse('2026-12-26T10:00:02.000Z');

    it('reports a grant taken back with the outcome row the log wrote', async () => {
      const done = await takeBack(apiOf(async () => ({ changed: true }), [row('L1', 'applied', { changed: true })]), scope, request, now);
      expect(takeBackSays(done)).toEqual({ ok: true, unknown: false, line: expect.stringMatching(/^Taken back\. The newest admin-log row for this grant since the attempt \(it may be another person's\) records it as applied: the grant was taken back, 2026-12-26 10:00:05Z \(admin log L1\)\.$/) });
    });

    it('says nothing changed for a grant not held, as the log recorded it', async () => {
      const done = await takeBack(apiOf(async () => ({ changed: false }), [row('L1', 'refused', { changed: false })]), scope, request, now);
      expect(takeBackSays(done)).toMatchObject({ ok: false, unknown: false, line: expect.stringMatching(/^Nothing changed: no live grant of it was held\. The newest admin-log row.* records it as refused/) });
    });

    const problem = (status: number, code: string, message: string) =>
      new ControlPlaneError(status, message, undefined, { body: JSON.stringify({ type: 'about:blank', title: message, status, code }) });

    it('says refused, never changed, for the control plane’s own refusals: an app that predates the route, and a no before the write', async () => {
      const app = problem(503, 'unavailable', 'the app serving scope s predates the staff revoke — push the app again. Nothing was revoked.');
      const done = await takeBack(apiOf(async () => Promise.reject(app), [row('L1', 'refused', { error: 'predates' })]), scope, request, now);
      expect(takeBackSays(done)).toMatchObject({ ok: false, unknown: false, line: expect.stringMatching(/^Refused: the app serving scope s predates.*records it as refused: predates/) });
      for (const [status, code] of [[404, 'not_found'], [403, 'forbidden'], [422, 'validation_failed']] as const) {
        expect(takeBackSays(await takeBack(apiOf(async () => Promise.reject(problem(status, code, 'no')), []), scope, request, now)).unknown).toBe(false);
      }
    });

    it('does not call a status relayed from the app a refusal: it carries no problem code, and the revoke may have landed', async () => {
      for (const status of [503, 409, 429, 400, 501]) {
        const relayed = new ControlPlaneError(status, 'app said so');
        const says = takeBackSays(await takeBack(apiOf(async () => Promise.reject(relayed), []), scope, request, now));
        expect(says).toMatchObject({ ok: false, unknown: true, line: expect.stringMatching(/^Not confirmed: app said so\./) });
      }
    });

    it('does not claim an outcome for a call whose answer was lost, and says the list is the evidence', async () => {
      const lost = await takeBack(apiOf(async () => Promise.reject(new ControlPlaneError(502, 'bad gateway')), new Error('log down')), scope, request, now);
      expect(takeBackSays(lost)).toEqual({ ok: false, unknown: true, line: expect.stringMatching(/^Not confirmed: bad gateway\..*The admin log has no outcome row for it/) });
    });
  });

  describe('the wording that could mislead', () => {
    const request = { principalId: person as never, permission: 'todo:read' as never, entity };
    const log = (rows: AdminLogEntry[]) => ({ revokeEntityGrant: (async () => ({ changed: true })) as never, adminLog: (async () => ({ entries: rows, nextCursor: null })) as never });
    const now = () => Date.parse('2026-12-26T10:00:02.000Z');

    it('says the log row is the newest for the same grant, which may be another person’s, and never sets a contradicting row beside the route’s answer', async () => {
      // This attempt's answer is changed:true; the newest row for the grant is someone else's refusal.
      const own = await takeBack(log([row('L9', 'refused', { changed: false })]), scope, request, now);
      const says = takeBackSays(own).line;
      expect(says).toMatch(/^Taken back\./);
      expect(says).not.toMatch(/records it as refused|nothing changed|Nothing was revoked/);
      expect(says).toContain('may be another person');
      // The other way round: nothing changed, and the newest row is someone else's applied revoke.
      const none = await takeBack({ revokeEntityGrant: (async () => ({ changed: false })) as never, adminLog: log([row('L8', 'applied', { changed: true })]).adminLog }, scope, request, now);
      expect(takeBackSays(none).line).not.toMatch(/records it as applied|the grant was taken back,/);
      // Agreeing rows are shown, with the hedge.
      const agree = await takeBack(log([row('L1', 'applied', { changed: true })]), scope, request, now);
      expect(takeBackSays(agree).line).toContain('(it may be another person\'s) records it as applied');
    });

    it('does not call a list of exactly the limit definitely cut, and calls the plane’s own cut definite', async () => {
      const full = await readHolders({ queryScope: (async () => result(Array.from({ length: HOLDERS_LIMIT }, (_, i) => [`principal:${person}`, `granted:k:${i}`, null]))) as never }, scope, entity);
      if (full.kind !== 'ready') throw new Error('read');
      expect(full).toMatchObject({ truncated: true, cutByPlane: false });
      expect(holdersCutNotice(full)).toBe(` Shows ${HOLDERS_LIMIT} rows, the most one read takes: the list may be incomplete.`);
      expect(holdersCutNotice(full)).not.toMatch(/^ Cut at/);
      const cut = await readHolders({ queryScope: (async () => ({ ...result([[`principal:${person}`, 'granted:k:1', null]]), truncated: true })) as never }, scope, entity);
      expect(cut).toMatchObject({ truncated: true, cutByPlane: true });
      expect(holdersCutNotice(cut as never)).toBe(` Cut at ${HOLDERS_LIMIT} rows.`);
      expect(holdersCutNotice({ truncated: false, cutByPlane: false })).toBe('');
    });

    it('says the list was read just now only when the reload succeeded, and that the grants could not be checked when it did not', async () => {
      const lost = await takeBack({ revokeEntityGrant: (async () => Promise.reject(new ControlPlaneError(502, 'bad gateway'))) as never, adminLog: log([]).adminLog }, scope, request, now);
      expect(takeBackSays(lost, true).line).toContain('The list above was read just now and shows what is held.');
      const unread = takeBackSays(lost, false).line;
      expect(unread).toContain('The current grants could not be checked');
      expect(unread).not.toContain('read just now');
    });
  });

  it('names the grant in the take-back line and shows it only under the record it was about, not under another look-up', () => {
    const named = namedResult({ principalId: person, permission: 'todo:read', entity }, { ok: true, line: 'Taken back.' });
    expect(named.line).toBe(`todo:read for ${person} on ${entity.entityType}:${entity.entityId}: Taken back.`);
    expect(visibleResult(named, { kind: 'ready', entity })).toBe(named);
    expect(visibleResult(named, { kind: 'ready', entity: { entityType: entity.entityType, entityId: 'another' } })).toBeNull();
    expect(visibleResult(named, { kind: 'loading' })).toBeNull();
    expect(visibleResult(named, { kind: 'error' })).toBe(named); // the reload after a take-back failed: the sentence is what is left to read
    expect(visibleResult(null, { kind: 'ready', entity })).toBeNull();
  });

  it('puts a lost answer and a list that could not be read together on the screen as one sentence', async () => {
    const request = { principalId: person as never, permission: 'todo:read' as never, entity };
    const lost = await takeBack({ revokeEntityGrant: (async () => Promise.reject(new ControlPlaneError(502, 'bad gateway'))) as never, adminLog: (async () => ({ entries: [], nextCursor: null })) as never }, scope, request, () => Date.parse('2026-12-26T10:00:02.000Z'));
    const reload = await readHolders({ queryScope: (async () => Promise.reject(new ControlPlaneError(503, 'down'))) as never }, scope, entity);
    expect(reload.kind).toBe('error');
    const shown = visibleResult(namedResult(request, takeBackSays(lost, reload.kind === 'ready')), reload);
    expect(shown?.line).toContain('The current grants could not be checked');
    expect(shown?.line).not.toContain('read just now');
  });

  it('shows a refused read of the holders as a refusal, never as nobody holding anything', async () => {
    const refused = await readHolders({ queryScope: (async () => Promise.reject(new ControlPlaneError(403, 'You may not run SQL here.'))) as never }, scope, entity);
    expect(refused).toEqual({ kind: 'error', message: 'You may not run SQL here.' });
    const empty = await readHolders({ queryScope: (async () => result([])) as never }, scope, entity);
    expect(empty).toMatchObject({ kind: 'ready', holders: [], truncated: false });
    // A full page says it was cut.
    const full = await readHolders({ queryScope: (async () => result(Array.from({ length: HOLDERS_LIMIT }, (_, i) => [`principal:${person}`, `granted:k:${i}`, null]))) as never }, scope, entity);
    expect(full).toMatchObject({ kind: 'ready', truncated: true });
  });

  it('drops a second click made while a revoke is running, and takes the next one after', async () => {
    const once = singleFlight();
    let release!: () => void;
    let runs = 0;
    const job = () => {
      runs++;
      return new Promise<string>((resolve) => (release = () => resolve('done')));
    };
    const first = once(job);
    expect(await once(job)).toBeUndefined();
    release();
    expect(await first).toBe('done');
    expect(runs).toBe(1);
    const next = once(job);
    release();
    expect(await next).toBe('done');
    expect(runs).toBe(2);
  });

  it('draws the card with its two fields and nothing it has not read', () => {
    const html = renderToString(<EntityGrantsCard api={createApi(null)} scope={scope} onToast={() => {}} />).replaceAll('<!-- -->', '');
    for (const s of ['Access on one record', 'Entity type', 'Entity id', 'Show who holds access']) expect(html).toContain(s);
    expect(html).not.toContain('Take back');
  });

  it('asks for a scope’s rows through the SQL route, and takes a grant back through the entity-grants route', async () => {
    const calls: { url: string; method?: string; body: unknown }[] = [];
    const original = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), method: init?.method, body: JSON.parse(String(init?.body)) });
      return Response.json(String(input).endsWith('/query') ? result([]) : { changed: true });
    }) as typeof fetch;
    try {
      const api = createApi(null);
      await api.queryScope(scope.tenantId, scope.id, { sql: holdersSql(entity) });
      await api.revokeEntityGrant(scope.tenantId, scope.id, { principalId: person as never, permission: 'todo:read' as never, entity });
    } finally {
      globalThis.fetch = original;
    }
    expect(calls.map((c) => [c.method, c.url.replace(/^.*\/tenants/, '/tenants')])).toEqual([
      ['POST', `/tenants/${scope.tenantId}/scopes/${scope.id}/query`],
      ['DELETE', `/tenants/${scope.tenantId}/scopes/${scope.id}/entity-grants`],
    ]);
  });
});
