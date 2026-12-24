import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { errorCodeOf, instant, permissionKey, principalId, type CheckSubject } from '@substrat-run/contracts';
import {
  SOURCE_PROCESS_PER_PERSON_PER_HOUR,
  SOURCE_READ_DDL,
  SOURCE_READS_PER_PERSON_PER_HOUR,
  SOURCE_READS_PER_PERSON_PER_MINUTE,
  mintSourceRead,
  type SourceReadVerbDeps,
} from '../src/source-read.js';
import { ulid } from '../src/ulid.js';

/**
 * #4315 (source-item-presign.md §4.2): who may not mint a read proof, and the per-person cap. The
 * shared suite (`sourceReadContractSuite`) drives a person's operation on both hosts; the callers no
 * person stands behind are judged here, before any check or write.
 */
const input = { provider: 'acme.files', connectionId: 'conn-1', itemId: 'team/report.pdf', entity: { entityType: 'file', entityId: 'f1' } };
const reasonOf = (e: unknown): unknown => (e as { extensions?: { reason?: unknown } }).extensions?.reason;
const refusalOf = (p: Promise<unknown>) =>
  p.then(
    () => undefined,
    (e: unknown) => e,
  );

function deps(over: Partial<SourceReadVerbDeps> = {}, recent = 0): { deps: SourceReadVerbDeps; touched: string[] } {
  const touched: string[] = [];
  return {
    touched,
    deps: {
      sql: {
        query: <T>(q: string) => (q.includes('COUNT(*)') ? [{ minute: recent, hour: recent }] : []) as T[],
        exec: (q) => {
          touched.push(q.trim().split(/\s+/).slice(0, 3).join(' '));
          return { changes: 1 };
        },
      },
      subject: { kind: 'principal', id: principalId.parse(ulid()) },
      consumer: false,
      throughAgent: false,
      now: instant.parse('2026-12-24T12:00:00.000Z'),
      check: async (permission) => {
        touched.push(`check ${permission}`);
        return { allowed: true, proof: [] };
      },
      assertWrites: () => undefined,
      minted: [],
      readOf: () => ({ permission: permissionKey.parse('files:read'), entityType: 'file' }),
      ...over,
    },
  };
}

describe('ctx.sourceItems.mintRead refuses a caller with no person behind it, before any check or write', () => {
  it.each<[string, Partial<SourceReadVerbDeps>]>([
    ['a consumer, whose checks allow unconditionally', { consumer: true }],
    ["a schedule or a module's system door", { subject: { kind: 'system', id: 'mod' } as unknown as CheckSubject }],
    ['a capability session', { subject: { kind: 'capability', id: ulid() } as unknown as CheckSubject }],
    ['a connection', { subject: { kind: 'connection', id: ulid() } as unknown as CheckSubject }],
    ['a peer app', { subject: { kind: 'vertical', id: 'peer-app', scope: ulid() } as unknown as CheckSubject }],
    ["a person's call made through the MCP surface", { throughAgent: true }],
  ])('%s', async (_name, over) => {
    const { deps: d, touched } = deps(over);
    const refused = await refusalOf(mintSourceRead(d, input));
    expect(errorCodeOf(refused)).toBe('forbidden');
    expect(reasonOf(refused)).toBe('source_link_delegation');
    expect(touched).toEqual([]);
    expect(d.minted).toEqual([]);
  });
});

describe('ctx.sourceItems.mintRead', () => {
  it('checks the declared key on the entity, writes one row, and hands the secret out once', async () => {
    const written: unknown[][] = [];
    const { deps: d, touched } = deps();
    const proof = await mintSourceRead({ ...d, sql: { ...d.sql, exec: (q, p) => (touched.push(q.trim().split(/\s+/)[0]!), written.push([...(p ?? [])]), { changes: 1 }) } }, input);
    expect(proof).toMatchObject({ provider: 'acme.files', connectionId: 'conn-1', itemId: 'team/report.pdf', proof: expect.stringMatching(/^sbsr_[A-Za-z0-9_-]{43}$/) });
    expect(touched).toEqual(['check files:read', 'DELETE', 'INSERT']);
    expect(d.minted).toEqual([proof.proof]);
    // Neither the secret nor the item id is written: only their hashes.
    const insert = written[1]!;
    expect(insert).not.toContain(proof.proof);
    expect(insert).not.toContain(input.itemId);
  });

  it('refuses a provider no module declares a read for, before any check', async () => {
    const { deps: d, touched } = deps({ readOf: () => undefined });
    const refused = await refusalOf(mintSourceRead(d, input));
    expect(errorCodeOf(refused)).toBe('forbidden');
    expect(reasonOf(refused)).toBe('source_read_refused');
    expect(touched).toEqual([]);
  });

  it('refuses another entity type than the declared one, and an item id outside the grammar', async () => {
    for (const bad of [{ ...input, entity: { entityType: 'folder', entityId: 'x' } }, { ...input, itemId: 'team/../secret' }, { ...input, itemId: 'team%2Fx' }]) {
      const { deps: d, touched } = deps();
      expect(errorCodeOf(await refusalOf(mintSourceRead(d, bad)))).toBe('validation_failed');
      expect(touched).toEqual([]);
    }
  });

  it('refuses a caller the key refuses, and writes nothing', async () => {
    const { deps: d, touched } = deps({ check: async () => ({ allowed: false, proof: [], reason: 'no' }) as never });
    const refused = await refusalOf(mintSourceRead(d, input));
    expect(errorCodeOf(refused)).toBe('permission_denied');
    expect(touched).toEqual([]);
  });

  it(`refuses the ${SOURCE_READS_PER_PERSON_PER_MINUTE + 1}th read link of one person in a minute`, async () => {
    const under = deps({}, SOURCE_READS_PER_PERSON_PER_MINUTE - 1);
    await expect(mintSourceRead(under.deps, input)).resolves.toBeDefined();
    const over = deps({}, SOURCE_READS_PER_PERSON_PER_MINUTE);
    const refused = await refusalOf(mintSourceRead(over.deps, input));
    expect(errorCodeOf(refused)).toBe('rate_limited');
    expect(over.touched.filter((t) => t.startsWith('INSERT'))).toEqual([]);
  });
});

describe("one person's hourly share (§4.14)", () => {
  it('stops one person at their share of the hour, in the real table, while another person of the scope is still served', async () => {
    // A tenth of the install's hourly line each, so one member alone cannot bring the install to it.
    expect(SOURCE_READS_PER_PERSON_PER_HOUR * 10).toBeLessThanOrEqual(6000);
    expect(SOURCE_PROCESS_PER_PERSON_PER_HOUR * 10).toBeLessThanOrEqual(3000);
    const db = new DatabaseSync(':memory:');
    db.exec(SOURCE_READ_DDL);
    const now = Date.parse('2026-12-24T12:00:00.000Z');
    const heavy = principalId.parse(ulid());
    const other = principalId.parse(ulid());
    // The heavy person's share, planted over the last hour, never more than a few in any one minute.
    const plant = db.prepare(
      `INSERT INTO _substrat_source_reads (id, token_hash, provider, connection_id, item_hash, entity_type, entity_id, minted_by, audience, inline, minted_at, expires_at)
       VALUES (?, ?, 'acme.files', 'conn-1', 'h', 'file', 'f1', ?, 'browser', 0, ?, ?)`,
    );
    for (let i = 0; i < SOURCE_READS_PER_PERSON_PER_HOUR; i++) {
      const at = new Date(now - 90_000 - i * 5_000).toISOString();
      plant.run(ulid(), `t${i}`, heavy, at, at);
    }
    const sql: SourceReadVerbDeps['sql'] = {
      query: <T>(q: string, p: readonly unknown[] = []) => db.prepare(q).all(...(p as string[])) as T[],
      exec: (q: string, p: readonly unknown[] = []) => ({ changes: Number(db.prepare(q).run(...(p as (string | number)[])).changes) }),
    };
    const as = (id: typeof heavy) => deps({ sql, subject: { kind: 'principal', id }, now: instant.parse(new Date(now).toISOString()) }).deps;

    const refused = await refusalOf(mintSourceRead(as(heavy), input));
    expect(errorCodeOf(refused)).toBe('rate_limited');
    expect((refused as Error).message).toContain('an hour');
    await expect(mintSourceRead(as(other), input)).resolves.toBeDefined();
    // Another use has a share of its own: the heavy person's links do not spend their process calls.
    await expect(mintSourceRead(as(heavy), { ...input, audience: 'process' })).resolves.toBeDefined();
  });
});
