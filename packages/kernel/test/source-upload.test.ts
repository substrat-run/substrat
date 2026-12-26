import { describe, expect, it } from 'vitest';
import { errorCodeOf, instant, permissionKey, principalId, type CheckSubject } from '@substrat-run/contracts';
import {
  continueSourceUpload,
  mintSourceUpload,
  SOURCE_UPLOAD_STARTS_PER_PERSON_PER_HOUR,
  SOURCE_UPLOAD_STARTS_PER_PERSON_PER_MINUTE,
  redeemSourceUpload,
  sourceWriteTypeAdmitted,
  type SourceUploadRedeemDeps,
  type SourceUploadVerbDeps,
  type SourceWritePolicy,
} from '../src/source-upload.js';
import { ulid } from '../src/ulid.js';

/**
 * #4315 (source-item-presign.md §5.3): who may not start or continue an upload, and the declaration's
 * own ceiling and types. The shared suite (`sourceUploadContractSuite`) drives a person's operation on
 * both hosts; the callers no person stands behind, the MCP surface's mark among them (no host carries
 * it yet), are judged here before any check or write.
 */
const input = {
  provider: 'acme.files',
  connectionId: 'conn-1',
  entity: { entityType: 'folder', entityId: 'f1' },
  directory: 'team',
  name: 'clip.mov',
  size: 10,
  contentType: 'video/quicktime',
  conflict: 'fail' as const,
};
const reasonOf = (e: unknown): unknown => (e as { extensions?: { reason?: unknown } }).extensions?.reason;
const refusalOf = (p: Promise<unknown>) =>
  p.then(
    () => undefined,
    (e: unknown) => e,
  );
const policy: SourceWritePolicy = { permission: permissionKey.parse('files:upload'), entityType: 'folder', maxBytes: 1000, contentTypes: null };

function deps(over: Partial<SourceUploadVerbDeps> = {}): { deps: SourceUploadVerbDeps; touched: string[] } {
  const touched: string[] = [];
  return {
    touched,
    deps: {
      sql: {
        query: <T>(q: string) => {
          touched.push(q.trim().split(/\s+/)[0]!);
          return (q.includes('COUNT(*)') ? [{ n: 0, bytes: 0 }] : []) as T[];
        },
        exec: (q) => {
          touched.push(q.trim().split(/\s+/)[0]!);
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
      writeOf: () => policy,
      ...over,
    },
  };
}

describe('ctx.sourceItems refuses an upload with no person behind it, before any check or write', () => {
  it.each<[string, Partial<SourceUploadVerbDeps>]>([
    ['a consumer, whose checks allow unconditionally', { consumer: true }],
    ["a schedule or a module's system door", { subject: { kind: 'system', id: 'mod' } as unknown as CheckSubject }],
    ['a capability session', { subject: { kind: 'capability', id: ulid() } as unknown as CheckSubject }],
    ['a connection', { subject: { kind: 'connection', id: ulid() } as unknown as CheckSubject }],
    ['a peer app', { subject: { kind: 'vertical', id: 'peer-app', scope: ulid() } as unknown as CheckSubject }],
    ["a person's call made through the MCP surface", { throughAgent: true }],
  ])('%s', async (_name, over) => {
    for (const attempt of [(d: SourceUploadVerbDeps) => mintSourceUpload(d, input), (d: SourceUploadVerbDeps) => continueSourceUpload(d, ulid(), 'abort')]) {
      const { deps: d, touched } = deps(over);
      const refused = await refusalOf(attempt(d));
      expect(errorCodeOf(refused)).toBe('forbidden');
      expect(reasonOf(refused)).toBe('source_link_delegation');
      expect(touched).toEqual([]);
      expect(d.minted).toEqual([]);
    }
  });
});

describe('ctx.sourceItems.mintUpload: starts per person', () => {
  const withStarts = (minute: number, hour: number) => {
    const { deps: d, touched } = deps();
    return { touched, d: { ...d, sql: { ...d.sql, query: (<T>(q: string) => (q.includes('SUM(CASE') ? [{ minute, hour }] : q.includes('COUNT(*)') ? [{ n: 0, bytes: 0 }] : []) as T[]) } as SourceUploadVerbDeps['sql'] } };
  };
  it.each([
    ['a minute', SOURCE_UPLOAD_STARTS_PER_PERSON_PER_MINUTE, 1],
    ['an hour', 0, SOURCE_UPLOAD_STARTS_PER_PERSON_PER_HOUR],
  ])('refuses %s over the line with rate_limited, and opens nothing', async (_w, minute, hour) => {
    const { d, touched } = withStarts(minute, hour);
    const refused = await refusalOf(mintSourceUpload(d, input));
    expect(errorCodeOf(refused)).toBe('rate_limited');
    expect(touched).not.toContain('INSERT');
    expect(d.minted).toEqual([]);
  });
  it('admits one start under both lines', async () => {
    const { d } = withStarts(SOURCE_UPLOAD_STARTS_PER_PERSON_PER_MINUTE - 1, SOURCE_UPLOAD_STARTS_PER_PERSON_PER_HOUR - 1);
    await expect(mintSourceUpload(d, input)).resolves.toMatchObject({ step: 'start' });
  });
});

describe('ctx.sourceItems.mintUpload', () => {
  it('checks the declared key, opens a session and proves its start, writing neither the secret nor the name', async () => {
    const written: unknown[][] = [];
    const { deps: d, touched } = deps();
    const proof = await mintSourceUpload({ ...d, sql: { ...d.sql, exec: (q, p) => (touched.push(q.trim().split(/\s+/)[0]!), written.push([...(p ?? [])]), { changes: 1 }) } }, input);
    expect(proof).toMatchObject({ step: 'start', proof: expect.stringMatching(/^sbsu_[A-Za-z0-9_-]{43}$/) });
    expect(touched).toEqual(['check files:upload', 'DELETE', 'SELECT', 'SELECT', 'INSERT', 'DELETE', 'INSERT']);
    expect(d.minted).toEqual([proof.proof]);
    const text = JSON.stringify(written);
    for (const leaked of [proof.proof, input.name, input.directory]) expect(text).not.toContain(leaked);
  });

  it("refuses a size over the declaration's own ceiling, under the platform's", async () => {
    const { deps: d, touched } = deps();
    const refused = await refusalOf(mintSourceUpload(d, { ...input, size: 1001 }));
    expect(reasonOf(refused)).toBe('source_upload_too_large');
    expect(touched).toEqual([]);
  });

  it('refuses, under the rename rule, a name whose renamed form would pass 255 bytes, before any check', async () => {
    const { deps: d, touched } = deps();
    const refused = await refusalOf(mintSourceUpload(d, { ...input, name: `${'x'.repeat(245)}.mov`, conflict: 'rename' }));
    expect(reasonOf(refused)).toBe('source_name_refused');
    expect(touched).toEqual([]);
  });

  it('refuses a provider no module declares an upload for, before any check', async () => {
    const { deps: d, touched } = deps({ writeOf: () => undefined });
    const refused = await refusalOf(mintSourceUpload(d, input));
    expect(errorCodeOf(refused)).toBe('forbidden');
    expect(reasonOf(refused)).toBe('source_write_refused');
    expect(touched).toEqual([]);
  });
});

describe('sourceWriteTypeAdmitted', () => {
  it('admits any well-formed passive type with no list, and no active one', () => {
    expect(sourceWriteTypeAdmitted({ contentTypes: null }, 'video/quicktime')).toBe(true);
    expect(sourceWriteTypeAdmitted({ contentTypes: null }, 'Video/QuickTime; codecs=x')).toBe(true);
    for (const active of ['text/html', 'image/svg+xml', 'application/xhtml+xml', 'text/javascript']) {
      expect(sourceWriteTypeAdmitted({ contentTypes: null }, active), active).toBe(false);
    }
    expect(sourceWriteTypeAdmitted({ contentTypes: null }, 'image/png,text/html')).toBe(false);
  });

  it('admits an active type only by an exact entry', () => {
    expect(sourceWriteTypeAdmitted({ contentTypes: ['image/*'] }, 'image/svg+xml')).toBe(false);
    expect(sourceWriteTypeAdmitted({ contentTypes: ['image/*', 'image/svg+xml'] }, 'image/svg+xml')).toBe(true);
  });
});

describe('redeemSourceUpload', () => {
  // The continue verb refuses to mint a later step for anyone but the minter; a proof row that reaches
  // the table another way (here, planted) must still not move someone else's upload on.
  const alice = ulid();
  const bob = ulid();
  const sessionId = ulid();
  const now = instant.parse('2026-12-24T12:00:00.000Z');
  function world(step: 'parts' | 'abort') {
    const spent: unknown[] = [];
    const session = {
      id: sessionId,
      provider: 'acme.files',
      connection_id: 'conn-1',
      entity_type: 'folder',
      entity_id: 'f1',
      minted_by: alice,
      target_hash: 'h',
      conflict: 'fail',
      size: 10,
      content_type: 'video/quicktime',
      max_bytes: 1000,
      status: 'open',
      plan: null,
      opened_at: '2026-12-24T11:00:00.000Z',
      expires_at: '2026-12-25T11:00:00.000Z',
    };
    const proof = { id: 'p1', session_id: sessionId, step, minted_by: bob, expires_at: '2026-12-24T12:01:00.000Z', redeemed_at: null };
    const deps: SourceUploadRedeemDeps = {
      sql: {
        query: <T>(q: string, p?: readonly unknown[]) => {
          if (q.includes('FROM _substrat_source_upload_proofs')) return [proof] as T[];
          if (q.includes('FROM _substrat_source_uploads')) return [session] as T[];
          if (q.startsWith('UPDATE _substrat_source_upload_proofs')) return (spent.push(p), [{ id: proof.id }]) as T[];
          return [] as T[];
        },
        exec: () => ({ changes: 1 }),
      },
      now,
      queue: async (work) => work(),
      writeOf: () => policy,
      checkAs: async () => true,
    };
    return { deps, spent };
  }
  const expectFor = (step: 'parts' | 'abort') => ({ provider: 'acme.files', connectionId: 'conn-1', sessionId, step });
  const secret = `sbsu_${'a'.repeat(43)}`;

  it("refuses a later step proved by someone other than the session's minter, and spends nothing; an abort by them redeems", async () => {
    const parts = world('parts');
    const e = await refusalOf(redeemSourceUpload(parts.deps, secret, expectFor('parts')));
    expect(errorCodeOf(e)).toBe('forbidden');
    expect(reasonOf(e)).toBe('source_upload_refused');
    expect(parts.spent).toEqual([]);

    const abort = world('abort');
    await expect(redeemSourceUpload(abort.deps, secret, expectFor('abort'))).resolves.toMatchObject({ step: 'abort', mintedBy: bob, sessionMintedBy: alice });
    expect(abort.spent).toHaveLength(1);
  });
});
