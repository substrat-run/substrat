/**
 * Contract suite for `ScopeStub.readTogether` (#4361, RFC live-client §3): many reads over one moment,
 * each answered or refused on its own, and nothing left behind. `read-together.ts` in the kernel holds
 * the rules; what is judged here is that a host's one transaction, its nested ones and its counters
 * carry them, so every case runs on both adapters.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { errorCodeOf, platformActorId, principalId, scopeId, tenantId } from '@substrat-run/contracts';
import { ulid, type ScopeHost, type ScopeStub, type TogetherAnswer, type TogetherRead } from '@substrat-run/kernel';
import { READ_TOGETHER_USE, readTogetherMod } from './read-together-module.js';
import type { ScopeHostFixture } from './scope-host-suite.js';

type Answered = Extract<TogetherAnswer, { result: unknown }>;
const idsOf = (answer: TogetherAnswer) => ((answer as Answered).result as { id: string }[]).map((r) => r.id);

export function readTogetherContractSuite(adapterName: string, makeFixture: () => Promise<ScopeHostFixture>): void {
  describe(`reads asked for together (#4361): ${adapterName}`, () => {
    let fixture: ScopeHostFixture;
    let host: ScopeHost;
    const t1 = tenantId.parse(ulid());
    const alice = principalId.parse(ulid());
    const staff = platformActorId.parse(ulid());

    const freshScope = async (): Promise<ScopeStub> => {
      const s = scopeId.parse(ulid());
      await host.provisionScope(staff, { tenantId: t1, scopeId: s, vertical: 'together-vertical' });
      await host.admin.activateScope(staff, t1, s);
      return host.getScope(alice, t1, s);
    };
    const ask = (stub: ScopeStub, reads: TogetherRead[], limits?: { rows?: number; bytes?: number }) =>
      stub.readTogether!(reads, { limits });
    const count = (id: string): TogetherRead => ({ id, operation: 'together/count', input: { label: id } });

    beforeAll(async () => {
      fixture = await makeFixture();
      host = fixture.host;
      host.registerModule(readTogetherMod);
      await host.admin.createTenant(staff, { id: t1, slug: 'together-tenant', name: 'Together' });
      await host.admin.grantEntitlement(staff, t1, 'together');
      await host.admin.defineRole(staff, t1, { key: 'reader', permissions: [READ_TOGETHER_USE], source: 'vertical' });
      await host.admin.assignRole(staff, { principalId: alice, roleKey: 'reader', node: { tenantId: t1, scopeId: null } });
    });
    afterAll(async () => {
      await fixture.cleanup();
    });

    it('answers every read from one moment, and a refusal or a bad input only as its own answer', async () => {
      const stub = await freshScope();
      const invocationId = ulid();
      const [answers] = await Promise.all([
        stub.readTogether!(
          [
            count('a'),
            { id: 'clock', operation: 'together/clock' },
            { id: 'no', operation: 'together/refused' },
            { id: 'bad', operation: 'together/count', input: {} },
            { id: 'gone', operation: 'together/nowhere' },
            { id: 'clock2', operation: 'together/clock' },
            count('b'),
          ],
          { invocationId },
        ),
        stub.invoke('together/add', { first: 0, count: 3 }),
      ]);
      expect(answers.map((a) => a.id)).toEqual(['a', 'clock', 'no', 'bad', 'gone', 'clock2', 'b']);
      const by = Object.fromEntries(answers.map((a) => [a.id, a])) as Record<string, Answered & { error: unknown }>;
      expect(by['a']!.result).toEqual(by['b']!.result);
      expect(by['clock']!.result).toEqual(by['clock2']!.result);
      expect(['no', 'bad', 'gone'].map((id) => errorCodeOf(by[id]!.error))).toEqual(['permission_denied', 'validation_failed', 'not_found']);
      // K-35: the batch was rolled back, and the refusal is still on record.
      const denials = await host.admin.listDenials(staff, t1, stub.scopeId, { operation: 'together/refused' });
      expect(denials.filter((d) => d.invocationId === invocationId)).toHaveLength(1);
    });

    it('leaves nothing behind, and sends a read that writes to its own route', async () => {
      const stub = await freshScope();
      const answers = await ask(stub, [count('before'), { id: 'w', operation: 'together/noted' }, count('after')]);
      expect(answers[1]).toEqual({ id: 'w', alone: true });
      expect((answers[2] as Answered).result).toEqual({ n: 0 });
      expect(await stub.invoke('together/count', { label: 'x' })).toEqual({ n: 0 });
    });

    it('answers the same token for the same data, and the rows again once they changed', async () => {
      const stub = await freshScope();
      const list = { id: 'l', operation: 'together/list', input: { limit: 2 }, pages: 2 };
      await stub.invoke('together/add', { first: 0, count: 3 });
      const first = (await ask(stub, [list]))[0] as Answered;
      expect(first).toEqual({ id: 'l', result: expect.any(Array), more: false, token: expect.any(String) });
      expect(idsOf(first)).toEqual(['000000', '000001', '000002']);
      expect(await ask(stub, [{ ...list, have: first.token }])).toEqual([{ id: 'l', same: true, token: first.token }]);
      await stub.invoke('together/add', { first: 3, count: 2 });
      const second = (await ask(stub, [{ ...list, have: first.token }]))[0] as Answered;
      expect(idsOf(second)).toEqual(['000000', '000001', '000002', '000003']);
      expect(second.more).toBe(true);
    });

    it('walks past a list’s random stop, so hidden rows never make two answers differ', async () => {
      const stub = await freshScope();
      // Past the walk's private budget (#2074): one run ends with one row, and the next brings two more.
      await stub.invoke('together/add', { first: 0, count: 1 });
      await stub.invoke('together/add', { first: 1, count: 2_005, hidden: true });
      await stub.invoke('together/add', { first: 3_000, count: 1 });
      const visible = { id: 'v', operation: 'together/list-visible', input: { limit: 2 }, pages: 1 };
      const runs = await Promise.all([ask(stub, [visible]), ask(stub, [visible])]);
      expect(idsOf(runs[0]![0]!)).toEqual(['000000', '003000']);
      expect(runs[0]![0]).toMatchObject({ more: true });
      expect(runs[0]).toEqual(runs[1]);
      // Exactly as many rows as were asked for, whether or not a run came to the end of the data: with a
      // row more after them the answer is still the same one.
      await stub.invoke('together/add', { first: 3_001, count: 1 });
      expect(await ask(stub, [visible])).toEqual(runs[0]);
      // A cursor outside a page has nobody to spend it once the batch is over.
      expect(await ask(stub, [{ id: 'f', operation: 'together/first-visible', input: { limit: 1 } }])).toEqual([{ id: 'f', alone: true }]);
    });

    it('says `later` when the allowance is used, and `alone` for a walk that needs more than all of it', async () => {
      const stub = await freshScope();
      await stub.invoke('together/add', { first: 0, count: 30 });
      const list = (id: string, pages: number, limit = 5) => ({ id, operation: 'together/list', input: { limit }, pages });
      // The allowance is drawn between 5 and 10, so `a` uses all of it whatever the draw, in one run.
      const tight = { rows: 10 };
      const [a, b, c] = await ask(stub, [list('a', 1, 10), list('b', 1), count('c')], tight);
      expect(idsOf(a!)).toHaveLength(10);
      expect([b, c]).toEqual([{ id: 'b', later: true }, { id: 'c', later: true }]);
      expect(await ask(stub, [list('big', 6)], tight)).toEqual([{ id: 'big', alone: true }]);
      // By size, the first is always sent: a page that asks again for what did not fit gets somewhere.
      const bySize = await ask(stub, [list('a', 1), list('b', 1)], { bytes: 10 });
      expect(bySize.map((x) => 'later' in x)).toEqual([false, true]);
    });

    it('refuses two reads of one name, and a person whose app holds no entitlement reads nothing', async () => {
      const stub = await freshScope();
      await expect((async () => ask(stub, [count('a'), count('a')]))()).rejects.toThrow(/both named/);
      const other = tenantId.parse(ulid());
      const s = scopeId.parse(ulid());
      await host.admin.createTenant(staff, { id: other, slug: 'together-unpaid', name: 'Unpaid' });
      await host.provisionScope(staff, { tenantId: other, scopeId: s, vertical: 'together-vertical' });
      await host.admin.activateScope(staff, other, s);
      const unpaid = await host.getScope(alice, other, s);
      const [answer] = await ask(unpaid, [count('a')]);
      const alone = await unpaid.invoke('together/count', { label: 'a' }).catch((err: unknown) => err);
      expect((answer as { error: Error }).error.message).toBe((alone as Error).message);
    });

    it('runs under an impersonation session, stamped, and stops when the session ends', async () => {
      const stub = await freshScope();
      const session = await host.admin.beginImpersonation(staff, {
        tenantId: t1, scopeId: stub.scopeId, principal: alice, reason: 'look at a page', mode: 'read-only',
      });
      const asAlice = await host.getImpersonatedScope(session.id, t1, stub.scopeId);
      expect((await ask(asAlice, [count('a')]))[0]).toMatchObject({ result: { n: 0 } });
      await ask(asAlice, [{ id: 'no', operation: 'together/refused' }]);
      const [denial] = await host.admin.listDenials(staff, t1, stub.scopeId, { operation: 'together/refused' });
      expect(JSON.stringify(denial)).toContain(session.id);
      await host.admin.endImpersonation(staff, session.id);
      await expect((async () => ask(asAlice, [count('a')]))()).rejects.toThrow();
    });
  });
}
