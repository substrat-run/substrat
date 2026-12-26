import { describe, expect, it } from 'vitest';
import { renderToString } from 'react-dom/server';
import { ControlPlaneError } from '@substrat-run/control-plane-api/browser';
import type { AdminLogEntry, Scope, ScopeQueryResult } from '@substrat-run/contracts';
import {
  confirmLines,
  entityOfInput,
  holdersOf,
  holdersSql,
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
  });

  it('finds the outcome row of this revoke, and not its intent, another person’s, another key’s or an older one', () => {
    const request = { principalId: person, permission: 'todo:read', entity };
    const since = '2026-12-26T10:00:00.000Z';
    const log = [
      row('L5', 'intent'),
      row('L4', 'applied', { principalId: other }),
      row('L3', 'applied', { permission: 'todo:write' }),
      row('L2', 'applied', {}, '2026-12-26T09:00:00.000Z'),
      row('L1', 'applied', { changed: true }),
    ];
    expect(recordedRevoke(log, request, since)).toMatchObject({ id: 'L1', phase: 'applied', changed: true });
    expect(recordedRevoke(log.slice(0, 4), request, since)).toBeNull();
    expect(recordedLine(recordedRevoke([row('R', 'refused', { changed: false })], request, since)!)).toMatch(/Recorded as refused: no live grant of it was held, so nothing changed/);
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
      expect(takeBackSays(done)).toEqual({ ok: true, unknown: false, line: expect.stringMatching(/^Taken back\. Recorded as applied: the grant was taken back, 2026-12-26 10:00:05Z \(admin log L1\)\.$/) });
    });

    it('says nothing changed for a grant not held, as the log recorded it', async () => {
      const done = await takeBack(apiOf(async () => ({ changed: false }), [row('L1', 'refused', { changed: false })]), scope, request, now);
      expect(takeBackSays(done)).toMatchObject({ ok: false, unknown: false, line: expect.stringMatching(/^Nothing changed: no live grant of it was held\. Recorded as refused/) });
    });

    it('says refused, never changed, for an app that predates the route (503), and for the route’s own refusals', async () => {
      const app = new ControlPlaneError(503, 'the app serving scope s predates the staff revoke — push the app again. Nothing was revoked.');
      const done = await takeBack(apiOf(async () => Promise.reject(app), [row('L1', 'refused', { error: 'predates' })]), scope, request, now);
      expect(takeBackSays(done)).toMatchObject({ ok: false, unknown: false, line: expect.stringMatching(/^Refused: the app serving scope s predates.*Recorded as refused: predates/) });
      expect(takeBackSays(await takeBack(apiOf(async () => Promise.reject(new ControlPlaneError(404, 'unknown scope')), []), scope, request, now)).unknown).toBe(false);
    });

    it('does not claim an outcome for a call whose answer was lost, and says the list is the evidence', async () => {
      const lost = await takeBack(apiOf(async () => Promise.reject(new ControlPlaneError(502, 'bad gateway')), new Error('log down')), scope, request, now);
      expect(takeBackSays(lost)).toEqual({ ok: false, unknown: true, line: expect.stringMatching(/^Not confirmed: bad gateway\..*The admin log has no outcome row for it/) });
    });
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
