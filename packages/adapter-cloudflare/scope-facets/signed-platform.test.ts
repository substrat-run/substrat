/**
 * #3466, Track B row 25: the supervisor holds the control plane's own calls to its signature. In local
 * workerd, through the platform's own `CloudflareScopeHost`, against a supervised scope with
 * `SUBSTRAT_SUPERVISOR_SIGNED_PLATFORM` on (`SignedRelayScopeDO`, fixture/worker.ts), signed as the
 * control plane signs a call to the door (`platformSignedFetch`: a version 2 `call`, issuer and actor
 * `platform`, naming the tenant, the scope and the app).
 *
 * What it holds, for the methods `PLATFORM_SIGNED_SCOPE_CALLS` names:
 *   - a call with no proof (the app's own code holds the scope namespace) is refused for now;
 *   - exactly the control plane's call, through a door route that reaches the method, for this
 *     deployment, tenant and scope, runs once; its replay is refused;
 *   - another deployment (audience), tenant or scope, a route that does not reach the method, the router's signature
 *     and a body changed after signing are refused, finally;
 *   - before any platform call pinned the scope's tenant, the signed tenant is admitted.
 * A method the table does not name runs as before (the provisioning and the invoke below).
 *
 * Every scope is fresh: storage carries across `it`s in this pool.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it, vi } from 'vitest';
import { SUPERVISOR_VERIFIES_SIGNED_KEY, jsonTables, platformActorId, principalId, scopeId, tenantId, type ScopeId, type SignedPlatformProof, type TenantId } from '@substrat-run/contracts';
import { importWireSigningKey, signWireEnvelope } from '@substrat-run/contracts/wire-signing';
import { ulid, WIRE_NONCE_LEDGER, type ScopeStoreRunner } from '@substrat-run/kernel';
import { MODULES, OWNER_ROLE_KEY, ROLES, permissions } from './fixture/module.js';
import { CloudflareScopeHost } from '../src/host.js';
import { PLATFORM_HELD_SCOPE_METHODS, PLATFORM_READ_TWINS } from '../src/supervisor-identity.js';
import { PLATFORM_ROLES } from './fixture/platform-module.js';
import { PLATFORM_APP, platformHost, SIGNED_RELAY_AUDIENCE, type SignedRelayEnv } from './fixture/worker.js';

import { ROWS } from './signed-rows.js';
import { CELLS, e, exportCall, deleteCall, FINALLY, FOR_NOW, freshScope, host, owner, post, signed } from './signed-support.js';

/** A store runner that records each reserved call, as the store suite's does. */
const recordingRunner = (log: string[]): ScopeStoreRunner => ({
  driver: 'counter',
  async start() {},
  async stop() {},
  async invoke(address, request) {
    log.push(`${request.operation} ${address.vertical}/${address.scopeId}`);
    return { result: {} };
  },
});

describe("the control plane's calls, held at the supervisor (#3466, Track B row 25)", () => {
  it('says in the script that its supervisor verifies, which the uploader reads before it switches one on', () => {
    expect((globalThis as unknown as Record<symbol, unknown>)[Symbol.for(SUPERVISOR_VERIFIES_SIGNED_KEY)]).toBe(true);
  });

  it("runs exactly the control plane's signed call once, and refuses the same method unsigned or replayed", async () => {
    const { t, s } = await freshScope();
    await expect(host.exportScopeLocal(s)).rejects.toThrow(FOR_NOW);
    const proof = await signed(t, s, exportCall(s));
    const tables = await host.withPlatformProof(proof).exportScopeLocal(s);
    expect(tables.map((table) => table.name)).toContain('fixture_notes');
    await expect(host.withPlatformProof(proof).exportScopeLocal(s)).rejects.toThrow(FINALLY);
  });

  it('refuses a call signed for another instance, route, issuer or body, finally', async () => {
    const { t, s } = await freshScope();
    const refusals: [string, Promise<SignedPlatformProof>, RegExp][] = [
      ['another scope', signed(t, s, exportCall(s), { scopeId: ulid() }), FINALLY],
      ['another tenant', signed(t, s, exportCall(s), { tenantId: ulid() }), FINALLY],
      ["another deployment's audience", signed(t, s, exportCall(s), { aud: 'dispatch-another-app' }), FINALLY],
      ['a route that does not reach the method', signed(t, s, { method: 'POST', target: '/internal/rewind', body: '{}' }), FINALLY],
      ["the router's signature", signed(t, s, exportCall(s), { iss: 'router' }), FINALLY],
    ];
    for (const [why, proof, refused] of refusals) {
      await expect(host.withPlatformProof(await proof).exportScopeLocal(s), why).rejects.toThrow(refused);
    }
    const changed = await signed(t, s, deleteCall(t, s), { bodyReceived: JSON.stringify({ scopeId: s, tenantId: t, more: 1 }) });
    await expect(host.withPlatformProof(changed).deleteScopeLocal(s, t)).rejects.toThrow(FINALLY);
    // Nothing was exported or destroyed: the scope still answers its own reads.
    expect(await (await host.getScope(owner, t, s)).invoke('facets/touch', { noteId: 'after' })).toBeDefined();
  });

  it("holds a call's arguments to its signed body, refusing others before the nonce is spent", async () => {
    const { t, s } = await freshScope();
    // A redaction of another person than the signed one; the signed one is then admitted on the same proof.
    const redact = await signed(t, s, post('/internal/redact-subject', { scopeId: s, subjectId: 'person-a' }));
    await expect(host.withPlatformProof(redact).redactSubjectLocal(s, 'person-b')).rejects.toThrow(FINALLY);
    await host.withPlatformProof(redact).redactSubjectLocal(s, 'person-a');
    // A rewind to another bookmark, or forced; the signed one gets past the supervisor, to the facet's
    // own refusal: of a rewind across the erasure just made (#37), which it judges before the bookmark.
    const rewind = await signed(t, s, post('/internal/rewind', { scopeId: s, bookmark: 'bm-1', force: false, tenantId: t }));
    // Each a definite refusal (`REWIND_REFUSED`), so the host drops the switch-hold claim it wrote for it.
    const definite = (refusal: RegExp) => new RegExp(`^rewind refused: .*${refusal.source}`);
    await expect(host.withPlatformProof(rewind).rewindScopeLocal(s, 'bm-2', { tenantId: t })).rejects.toThrow(definite(FINALLY));
    await expect(host.withPlatformProof(rewind).rewindScopeLocal(s, 'bm-1', { force: true, tenantId: t })).rejects.toThrow(definite(FINALLY));
    await expect(host.withPlatformProof(null).rewindScopeLocal(s, 'bm-1', { tenantId: t })).rejects.toThrow(definite(FOR_NOW));
    await expect(host.withPlatformProof(rewind).rewindScopeLocal(s, 'bm-1', { tenantId: t })).rejects.toThrow(/^rewind refused: a subject erasure reached this scope/);
    // On a scope with no erasure, the same signed rewind meets the facet's refusal of a bookmark it never recorded.
    const clean = await freshScope();
    const cleanRewind = await signed(clean.t, clean.s, post('/internal/rewind', { scopeId: clean.s, bookmark: 'bm-1', force: false, tenantId: clean.t }));
    await expect(host.withPlatformProof(cleanRewind).rewindScopeLocal(clean.s, 'bm-1', { tenantId: clean.t })).rejects.toThrow(/rewind refused: unknown bookmark/);
    // A restore's dump travels once, in the signed body: a call that carries a dump of its own (the
    // app's code asking the supervisor itself) is refused; the host's, which leaves it out, loads the signed one.
    const tables = await host.withPlatformProof(await signed(t, s, exportCall(s))).exportScopeLocal(s);
    const restore = await signed(t, s, post('/internal/restore', { tenantId: t, scopeId: s, tables }));
    const supervisor = e.SIGNED_RELAY_SCOPE.get(e.SIGNED_RELAY_SCOPE.idFromName(s)) as unknown as {
      serveSigned(method: string, args: unknown[], routedUnder: number | null, proof: unknown): Promise<unknown>;
    };
    await expect(() => supervisor.serveSigned('importDumpChecked', [tables.slice(1), s, { provisionedFor: t }], null, restore)).rejects.toThrow(FINALLY);
    // The load's own option that says the attachment text follows is held to the body too: a call asking for
    // it when the control plane did not sign it (or the other way) is refused before the nonce is spent.
    await expect(host.withPlatformProof(restore).restoreScopeLocal(s, tables, { tenantId: t, carriesAttachmentText: true })).rejects.toThrow(FINALLY);
    const carrying = await signed(t, s, post('/internal/restore', { tenantId: t, scopeId: s, tables, carriesAttachmentText: true }));
    await expect(host.withPlatformProof(carrying).restoreScopeLocal(s, tables, { tenantId: t })).rejects.toThrow(FINALLY);
    // As an older door hands on a load whose move it does not know. The refusal says what to do about it.
    const awaiting = await signed(t, s, post('/internal/restore', { tenantId: t, scopeId: s, tables, loadStamp: 'l', awaits: 'm' }));
    await expect(host.withPlatformProof(awaiting).restoreScopeLocal(s, tables, { tenantId: t, loadStamp: 'l' })).rejects.toThrow(/older @substrat-run\/vertical-host .* update both to the same release/);
    expect((await host.withPlatformProof(carrying).restoreScopeLocal(s, tables, { tenantId: t, carriesAttachmentText: true })).tables).toBe(tables.length);
    expect((await host.withPlatformProof(restore).restoreScopeLocal(s, tables, { tenantId: t })).tables).toBe(tables.length);
    // The subjects the directory has erased, owed by the load, are held to the body the same way: the signed list
    // is taken, a list the body does not name or another one is refused, and so is one left out though signed.
    const owedList = ['subject-1', 'subject-2'];
    const owing = await signed(t, s, post('/internal/restore', { tenantId: t, scopeId: s, tables, owedErasures: owedList }));
    await expect(host.withPlatformProof(restore).restoreScopeLocal(s, tables, { tenantId: t, owedErasures: owedList })).rejects.toThrow(FINALLY);
    await expect(host.withPlatformProof(owing).restoreScopeLocal(s, tables, { tenantId: t, owedErasures: ['subject-1'] })).rejects.toThrow(FINALLY);
    await expect(host.withPlatformProof(owing).restoreScopeLocal(s, tables, { tenantId: t })).rejects.toThrow(FINALLY);
    expect(await host.withPlatformProof(owing).restoreScopeLocal(s, tables, { tenantId: t, owedErasures: owedList })).toMatchObject({ tables: tables.length, erasuresOwed: 2 });
    // A longer list goes ahead staged, and the load names its stage: the signed stage is taken, and no other.
    const owedStage = ulid();
    const staging = await signed(t, s, post('/internal/owe-erasures', { scopeId: s, tenantId: t, stageId: owedStage, subjects: owedList }));
    expect(await host.withPlatformProof(staging).stageOwedErasuresLocal(s, owedStage, owedList)).toEqual({ staged: 2 });
    const staged = await signed(t, s, post('/internal/restore', { tenantId: t, scopeId: s, tables, owedStage }));
    await expect(host.withPlatformProof(staged).restoreScopeLocal(s, tables, { tenantId: t, owedStage: ulid() })).rejects.toThrow(FINALLY);
    await expect(host.withPlatformProof(staged).restoreScopeLocal(s, tables, { tenantId: t, owedErasures: owedList })).rejects.toThrow(FINALLY);
    expect((await host.withPlatformProof(staged).restoreScopeLocal(s, tables, { tenantId: t, owedStage })).tables).toBe(tables.length);
    // A person's reason to load past a schema loss is held to the body too, and once signed it loads a dump
    // that cannot say what its tables had.
    const unsaid = tables.map(({ objects: _objects, objectKinds: _kinds, ...table }) => table);
    const plain = await signed(t, s, post('/internal/restore', { tenantId: t, scopeId: s, tables: unsaid }));
    await expect(host.withPlatformProof(plain).restoreScopeLocal(s, unsaid, { tenantId: t })).rejects.toThrow(/load refused: the dump does not say/);
    const reason = { reason: 'support: the export predates objects' };
    const unsigned = await signed(t, s, post('/internal/restore', { tenantId: t, scopeId: s, tables: unsaid }));
    await expect(host.withPlatformProof(unsigned).restoreScopeLocal(s, unsaid, { tenantId: t, acceptSchemaLoss: reason })).rejects.toThrow(FINALLY);
    const accepted = await signed(t, s, post('/internal/restore', { tenantId: t, scopeId: s, tables: unsaid, acceptSchemaLoss: reason }));
    expect((await host.withPlatformProof(accepted).restoreScopeLocal(s, unsaid, { tenantId: t, acceptSchemaLoss: reason })).tables).toBe(tables.length);
  });

  it('loads the cells JSON has no form for from a signed restore, whole and staged', async () => {
    const source = await freshScope();
    const tables = [...(await host.withPlatformProof(await signed(source.t, source.s, exportCall(source.s))).exportScopeLocal(source.s)), CELLS];
    const cellsOf = async ({ t, s }: { t: TenantId; s: ScopeId }) => {
      const dump = await host.withPlatformProof(await signed(t, s, exportCall(s))).exportScopeLocal(s);
      return dump.find((table) => table.name === CELLS.name)?.rows.map(([id, v]) => [id, v instanceof ArrayBuffer ? new Uint8Array(v) : v]);
    };

    const whole = await freshScope();
    const restore = await signed(whole.t, whole.s, post('/internal/restore', { tenantId: whole.t, scopeId: whole.s, tables: jsonTables(tables) }));
    await host.withPlatformProof(restore).restoreScopeLocal(whole.s, tables, { tenantId: whole.t });
    expect(await cellsOf(whole)).toEqual(CELLS.rows);

    // In a page, and in the batch of changes after it.
    const { t, s } = await freshScope();
    const batch = [{ ...CELLS, rows: [['late', new Uint8Array([7])]], rowids: [5], deleted: [] }];
    const paged = tables.map((table) => (table === CELLS ? { ...CELLS, rowids: [1, 2, 3, 4] } : table));
    const stage = await signed(t, s, post('/internal/stage', { scopeId: s, stageId: 'stage-1', seq: 0, tables: jsonTables(paged) }));
    expect(await host.withPlatformProof(stage).stageScopePageLocal(s, 'stage-1', 0, paged)).toEqual({ staged: true });
    const changes = await signed(t, s, post('/internal/stage-changes', { scopeId: s, stageId: 'stage-1', seq: 1, tables: jsonTables(batch) }));
    expect(await host.withPlatformProof(changes).stageScopeChangesLocal(s, 'stage-1', 1, batch)).toEqual({ staged: true });
    const commit = await signed(t, s, post('/internal/restore-staged', { tenantId: t, scopeId: s, stageId: 'stage-1' }));
    await host.withPlatformProof(commit).restoreStagedScopeLocal(s, 'stage-1', { tenantId: t });
    expect(await cellsOf({ t, s })).toEqual([...CELLS.rows, ...batch[0]!.rows]);
  });

  it("logs the clock as the reason when the only fault is a time the host stamped, out of the margin of the supervisor's clock", async () => {
    const { t, s } = await freshScope();
    const row = ROWS.find((r) => r.method === 'importDumpChecked')!;
    const proof = await signed(t, s, row.call(t, s));
    const args = row.args(t, s);
    const options = args[2] as { switchOff: { at: string } };
    options.switchOff = { ...options.switchOff, at: new Date(Date.now() - 10 * 60 * 1000).toISOString() };
    const supervisor = e.SIGNED_RELAY_SCOPE.get(e.SIGNED_RELAY_SCOPE.idFromName(s)) as unknown as {
      serveSigned(method: string, args: unknown[], routedUnder: number | null, proof: unknown): Promise<unknown>;
    };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await expect(() => supervisor.serveSigned('importDumpChecked', args, null, proof)).rejects.toThrow(FINALLY);
      const lines = warn.mock.calls.map((call) => String(call[0])).filter((line) => line.includes('signed-platform-refused'));
      expect(lines.map((line) => JSON.parse(line))).toEqual([expect.objectContaining({ method: 'importDumpChecked', reason: 'clock' })]);
    } finally {
      warn.mockRestore();
    }
  });

  it('keeps no nonce for a read twin, and spends one for every other call, a GET that stamps or opens something included', async () => {
    const { t, s } = await freshScope();
    const nonces = () =>
      runInDurableObject(e.SIGNED_RELAY_SCOPE.get(e.SIGNED_RELAY_SCOPE.idFromName(s)), async (_i, state) => {
        const sql = state.storage.sql;
        if (sql.exec(`SELECT 1 FROM sqlite_master WHERE name = ?`, WIRE_NONCE_LEDGER).toArray().length === 0) return 0;
        return (sql.exec(`SELECT COUNT(*) AS c FROM ${WIRE_NONCE_LEDGER}`).toArray()[0] as { c: number }).c;
      });
    const before = await nonces();
    // A read twin: admitted again with the same proof, and nothing written either time.
    const read = await signed(t, s, { method: 'GET', target: `/internal/tables?scopeId=${s}` });
    await host.withPlatformProof(read).introspectScopeTables(s);
    await host.withPlatformProof(read).introspectScopeTables(s);
    expect(await nonces()).toBe(before);
    // A page that stamps the load, or opens a capture, answers a GET and is not a read twin: its proof is spent once.
    const page = await signed(t, s, { method: 'GET', target: `/internal/export-page?scopeId=${s}&stamp=1&capture=cp1` });
    await host.withPlatformProof(page).exportScopePageLocal(s, null, { stamp: true, capture: 'cp1' });
    await expect(host.withPlatformProof(page).exportScopePageLocal(s, null, { stamp: true, capture: 'cp1' })).rejects.toThrow(FINALLY);
    expect(await nonces()).toBe(before + 1);
    // A write: its nonce is spent, so the proof is admitted once.
    const redact = await signed(t, s, post('/internal/redact-subject', { scopeId: s, subjectId: 'person-a' }));
    await host.withPlatformProof(redact).redactSubjectLocal(s, 'person-a');
    expect(await nonces()).toBe(before + 2);
    await expect(host.withPlatformProof(redact).redactSubjectLocal(s, 'person-a')).rejects.toThrow(FINALLY);
  });

  it('refuses a GET that names no scope, for each held route', async () => {
    const { t, s } = await freshScope();
    const supervisor = e.SIGNED_RELAY_SCOPE.get(e.SIGNED_RELAY_SCOPE.idFromName(s)) as unknown as {
      serveSigned(method: string, args: unknown[], routedUnder: number | null, proof: unknown): Promise<unknown>;
    };
    const gets = ROWS.filter((row) => row.call(t, s).method === 'GET');
    expect(gets.length).toBeGreaterThan(10);
    for (const row of gets) {
      const call = row.call(t, s);
      const url = new URL(call.target, 'https://door.invalid');
      url.searchParams.delete('scopeId');
      const proof = await signed(t, s, { method: 'GET', target: `${url.pathname}${url.search}` });
      await expect(() => supervisor.serveSigned(row.method, row.args(t, s), null, proof), row.method).rejects.toThrow(FINALLY);
    }
  });

  it('spends the nonce of a settle: the same signed settle is refused when made again, after a re-drive as before it', async () => {
    const { t, s } = await freshScope();
    const id = (await (await host.getScope(owner, t, s)).invoke('facets/request', { slug: 'replayed' })) as string;
    const settle = await signed(t, s, post('/internal/platform-requests/settle', { tenantId: t, scopeId: s, id, status: 'failed' }));
    const settleAgain = () => host.withPlatformProof(settle).settlePlatformRequest(t, s, id as never, { status: 'failed' });
    await expect(settleAgain()).resolves.toBeUndefined();
    // The row is idempotent (it settles only a pending one), so the nonce is what keeps an old outcome from
    // being applied again to a request a re-drive has put back to pending: the proof is refused whatever the row.
    const retry = await signed(t, s, post('/internal/platform-requests/retry', { tenantId: t, scopeId: s, id }));
    await host.withPlatformProof(retry).retryPlatformRequestLocal(t, s, id as never);
    await expect(settleAgain()).rejects.toThrow(FINALLY);
    await expect(host.withPlatformProof(retry).retryPlatformRequestLocal(t, s, id as never)).rejects.toThrow(FINALLY);
  });

  it("holds the attachment text a carry reads and takes to the control plane's signed call (#5260)", async () => {
    const { t, s } = await freshScope();
    const read = (after: string | null) => ({ method: 'GET' as const, target: `/internal/attachment-text?scopeId=${s}${after === null ? '' : `&after=${after}`}` });
    // Unsigned, the app's own code is refused; the signed read runs once, for the page it was signed for.
    await expect(host.withPlatformProof(null).exportAttachmentTextPageLocal(s, null)).rejects.toThrow(FOR_NOW);
    const proof = await signed(t, s, read(null));
    await expect(host.withPlatformProof(proof).exportAttachmentTextPageLocal(s, 'other')).rejects.toThrow(FINALLY);
    expect(await host.withPlatformProof(proof).exportAttachmentTextPageLocal(s, null)).toEqual({ rows: [], next: null, followed: true });
    // The take is held to its signed rows and fence: other rows, or another `last`, are refused before the nonce is spent.
    const take = await signed(t, s, post('/internal/attachment-text', { scopeId: s, rows: [], first: true, last: true }));
    await expect(host.withPlatformProof(take).takeAttachmentTextLocal(s, [], { first: true, last: false })).rejects.toThrow(FINALLY);
    const row = { attachmentId: ulid(), status: 'pending' as const, extractor: null, body: null, bodyBytes: null, truncated: false, detail: null, updatedAt: '2026-01-01T00:00:00.000Z' };
    await expect(host.withPlatformProof(take).takeAttachmentTextLocal(s, [row], { first: true, last: true })).rejects.toThrow(FINALLY);
    const marker = { loadStamp: null, revision: null };
    await expect(host.withPlatformProof(take).takeAttachmentTextLocal(s, [], { first: true, last: true, expect: marker })).rejects.toThrow(FINALLY);
    await expect(host.withPlatformProof(null).takeAttachmentTextLocal(s, [], { first: true, last: true })).rejects.toThrow(FOR_NOW);
    expect(await host.withPlatformProof(take).takeAttachmentTextLocal(s, [], { first: true, last: true })).toMatchObject({ taken: 0 });
    // A route that does not reach the method does not carry it.
    const other = await signed(t, s, post('/internal/rewind', { scopeId: s, rows: [], first: true, last: true }));
    await expect(host.withPlatformProof(other).takeAttachmentTextLocal(s, [], { first: true, last: true })).rejects.toThrow(FINALLY);
  });

  it("holds the older transfer routes to the control plane's signed call: a page read, staged and restored, and the marker", async () => {
    const { t, s } = await freshScope();
    const read = (extra = '') => ({ method: 'GET' as const, target: `/internal/export-page?scopeId=${s}${extra}` });
    // Unsigned, the app's own code is refused; the signed read runs once, for the arguments it was signed for.
    await expect(host.withPlatformProof(null).exportScopePageLocal(s, null, { stamp: true })).rejects.toThrow(FOR_NOW);
    const pageProof = await signed(t, s, read('&stamp=1'));
    await expect(host.withPlatformProof(pageProof).exportScopePageLocal(s, null)).rejects.toThrow(FINALLY);
    await expect(host.withPlatformProof(pageProof).exportScopePageLocal(s, 'elsewhere', { stamp: true })).rejects.toThrow(FINALLY);
    await expect(host.withPlatformProof(pageProof).exportScopePageLocal(s, null, { stamp: true, capture: 'c1' })).rejects.toThrow(FINALLY);
    const page = await host.withPlatformProof(pageProof).exportScopePageLocal(s, null, { stamp: true });
    expect(page.tables.map((table) => table.name)).toContain('fixture_notes');
    // A route that does not reach the method does not carry it.
    const wrongRoute = await signed(t, s, { method: 'GET', target: `/internal/load-marker?scopeId=${s}` });
    await expect(host.withPlatformProof(wrongRoute).exportScopePageLocal(s, null)).rejects.toThrow(FINALLY);

    // The marker: unsigned refused, signed once.
    await expect(host.withPlatformProof(null).loadMarkerLocal(s)).rejects.toThrow(FOR_NOW);
    const marker = await signed(t, s, { method: 'GET', target: `/internal/load-marker?scopeId=${s}` });
    expect(await host.withPlatformProof(marker).loadMarkerLocal(s)).toMatchObject({ loadStamp: page.loadStamp });

    // The stage and the restore from it, into another scope of the tenant.
    const d = scopeId.parse(ulid());
    await host.provisionScopeLocal({ tenantId: t, scopeId: d, owner, roles: PLATFORM_ROLES, ownerRoleKey: OWNER_ROLE_KEY });
    const stageBody = { scopeId: d, stageId: 'stage-1', seq: 0, tables: page.tables };
    await expect(host.withPlatformProof(null).stageScopePageLocal(d, 'stage-1', 0, page.tables)).rejects.toThrow(FOR_NOW);
    const stage = await signed(t, d, post('/internal/stage', stageBody));
    await expect(host.withPlatformProof(stage).stageScopePageLocal(d, 'stage-2', 0, page.tables)).rejects.toThrow(FINALLY);
    await expect(host.withPlatformProof(stage).stageScopePageLocal(d, 'stage-1', 1, page.tables)).rejects.toThrow(FINALLY);
    await expect(host.withPlatformProof(stage).stageScopePageLocal(d, 'stage-1', 0, page.tables.slice(1))).rejects.toThrow(FINALLY);
    expect(await host.withPlatformProof(stage).stageScopePageLocal(d, 'stage-1', 0, page.tables)).toEqual({ staged: true });
    const wrongStage = await signed(t, d, post('/internal/stage-changes', { ...stageBody, seq: 1, tables: [] }));
    await expect(host.withPlatformProof(wrongStage).stageScopePageLocal(d, 'stage-1', 1, [])).rejects.toThrow(FINALLY);
    const changes = await signed(t, d, post('/internal/stage-changes', { ...stageBody, seq: 1, tables: [] }));
    expect(await host.withPlatformProof(changes).stageScopeChangesLocal(d, 'stage-1', 1, [])).toEqual({ staged: true });
    const restore = await signed(t, d, post('/internal/restore-staged', { tenantId: t, scopeId: d, stageId: 'stage-1' }));
    await expect(host.withPlatformProof(null).restoreStagedScopeLocal(d, 'stage-1', { tenantId: t })).rejects.toThrow(FOR_NOW);
    await expect(host.withPlatformProof(restore).restoreStagedScopeLocal(d, 'stage-2', { tenantId: t })).rejects.toThrow(FINALLY);
    expect((await host.withPlatformProof(restore).restoreStagedScopeLocal(d, 'stage-1', { tenantId: t })).tables).toBe(page.tables.length);
    expect(await (await host.getScope(owner, t, d)).invoke('facets/count', {})).toBe(1);

    // A capture's batch of changes is held to its copy and sequence.
    const batch = await signed(t, s, post('/internal/export-changes', { scopeId: s, copyId: 'c1', seq: 1 }));
    await expect(host.withPlatformProof(null).exportScopeChangesLocal(s, 'c1', 1)).rejects.toThrow(FOR_NOW);
    await expect(host.withPlatformProof(batch).exportScopeChangesLocal(s, 'c2', 1)).rejects.toThrow(FINALLY);
    await expect(host.withPlatformProof(batch).exportScopeChangesLocal(s, 'c1', 1)).rejects.not.toThrow(FINALLY);
  });

  it("holds what a carry leaves behind, and the copies let go of, to the control plane's signed call", async () => {
    const { t, s } = await freshScope();
    const get = (path: string) => ({ method: 'GET' as const, target: `${path}?scopeId=${s}` });
    // The kept-copy read: unsigned refused, signed once, and a route that does not reach it refused.
    await expect(host.withPlatformProof(null).keptCopyLocal(s)).rejects.toThrow(FOR_NOW);
    const kept = await signed(t, s, get('/internal/kept-copy'));
    expect(await host.withPlatformProof(kept).keptCopyLocal(s)).toBeNull();
    const wrongRoute = await signed(t, s, get('/internal/load-marker'));
    await expect(host.withPlatformProof(wrongRoute).keptCopyLocal(s)).rejects.toThrow(FINALLY);

    // A capture that is not open and a stage that is not held end as nothing; asked for another, refused.
    const end = await signed(t, s, post('/internal/capture/end', { scopeId: s, copyId: 'c1' }));
    await expect(host.withPlatformProof(null).endScopeCaptureLocal(s, 'c1')).rejects.toThrow(FOR_NOW);
    await expect(host.withPlatformProof(end).endScopeCaptureLocal(s, 'c2')).rejects.toThrow(FINALLY);
    expect(await host.withPlatformProof(end).endScopeCaptureLocal(s, 'c1')).toEqual({ ended: false });
    const discard = await signed(t, s, post('/internal/stage/discard', { scopeId: s, stageId: 'st1' }));
    await expect(host.withPlatformProof(discard).discardStagedScopeLocal(s, 'st2')).rejects.toThrow(FINALLY);
    expect(await host.withPlatformProof(discard).discardStagedScopeLocal(s, 'st1')).toEqual({ discarded: false });

    // A kept copy released or discarded: each argument is the signed one, and the load stamp is part of it.
    const release = await signed(t, s, post('/internal/kept-copy/release', { scopeId: s, revision: 'r1', loadStamp: 'l1' }));
    await expect(host.withPlatformProof(release).releaseKeptCopyLocal(s, 'r2', undefined, 'l1')).rejects.toThrow(FINALLY);
    await expect(host.withPlatformProof(release).releaseKeptCopyLocal(s, 'r1')).rejects.toThrow(FINALLY);
    expect(await host.withPlatformProof(release).releaseKeptCopyLocal(s, 'r1', undefined, 'l1')).toEqual({ refused: 'not-kept' });
    const away = { carriedTo: 'another-script', at: '2026-01-01T00:00:00.000Z' };
    const discardKept = await signed(t, s, post('/internal/kept-copy/discard', { scopeId: s, revision: 'r1', ...away }));
    await expect(host.withPlatformProof(discardKept).discardKeptCopyLocal(s, 'r1', { to: 'elsewhere', at: away.at })).rejects.toThrow(FINALLY);
    expect(await host.withPlatformProof(discardKept).discardKeptCopyLocal(s, 'r1', { to: away.carriedTo, at: away.at })).toEqual({ refused: 'not-kept' });

    // The wipe: the stamp, the revision fence, the tombstone and whether it protects a changed copy are each the signed one.
    const wipeBody = { scopeId: s, expectLoadStamp: null, expectRevision: 'r1', protectIfChanged: true, ...away };
    const wipe = await signed(t, s, post('/internal/wipe-carried', wipeBody));
    await expect(host.withPlatformProof(null).wipeCarriedLocal(s, null, { to: away.carriedTo, at: away.at }, {})).rejects.toThrow(FOR_NOW);
    const asked = { expectRevision: 'r1', protectIfChanged: true };
    await expect(host.withPlatformProof(wipe).wipeCarriedLocal(s, 'other', { to: away.carriedTo, at: away.at }, asked)).rejects.toThrow(FINALLY);
    await expect(host.withPlatformProof(wipe).wipeCarriedLocal(s, null, { to: away.carriedTo, at: away.at }, { expectRevision: 'r1' })).rejects.toThrow(FINALLY);
    await expect(host.withPlatformProof(wipe).wipeCarriedLocal(s, null, { to: 'elsewhere', at: away.at }, asked)).rejects.toThrow(FINALLY);
    await expect(host.withPlatformProof(wipe).wipeCarriedLocal(s, null, { to: away.carriedTo, at: away.at }, { ...asked, protectIfChanged: false })).rejects.toThrow(FINALLY);
    // The signed one runs: the store has moved since revision `r1`, so the wipe refuses (false) and destroys nothing.
    expect(await host.withPlatformProof(wipe).wipeCarriedLocal(s, null, { to: away.carriedTo, at: away.at }, asked)).toBe(false);
    expect(await (await host.getScope(owner, t, s)).invoke('facets/touch', { noteId: 'after' })).toBeDefined();
  });

  it('closes the sockets of a supervised scope the signed wipe tombstoned, and keeps them when it refused', async () => {
    const away = { carriedTo: 'another-script', at: '2026-01-01T00:00:00.000Z' };
    const subscribe = async (t: TenantId, s: ScopeId) => {
      const response = await host.liveReads.subscribe({
        tenantId: t,
        scopeId: s,
        principal: owner,
        request: new Request('https://app.test/live', { headers: { upgrade: 'websocket', connection: 'Upgrade' } }),
      });
      const ws = response.webSocket!;
      const closes: number[] = [];
      ws.accept();
      ws.addEventListener('close', (event) => closes.push((event as CloseEvent).code));
      return closes;
    };
    // A wipe the store's revision refuses (it keeps the copy) leaves the scope served here, and its socket open.
    const a = await freshScope();
    const open = await subscribe(a.t, a.s);
    const refused = await signed(a.t, a.s, post('/internal/wipe-carried', { scopeId: a.s, expectLoadStamp: null, expectRevision: 'r1', protectIfChanged: true, ...away }));
    expect(await host.withPlatformProof(refused).wipeCarriedLocal(a.s, null, { to: away.carriedTo, at: away.at }, { expectRevision: 'r1', protectIfChanged: true })).toBe(false);
    await new Promise((r) => setTimeout(r, 100));
    expect(open).toEqual([]);
    // One that tombstones the scope closes it: the supervised scope is no longer served here.
    const b = await freshScope();
    const closes = await subscribe(b.t, b.s);
    const marked = await signed(b.t, b.s, { method: 'GET', target: `/internal/load-marker?scopeId=${b.s}` });
    const stamp = (await host.withPlatformProof(marked).loadMarkerLocal(b.s))?.loadStamp ?? null;
    const wipe = await signed(b.t, b.s, post('/internal/wipe-carried', { scopeId: b.s, expectLoadStamp: stamp, ...away }));
    expect(await host.withPlatformProof(wipe).wipeCarriedLocal(b.s, stamp, { to: away.carriedTo, at: away.at }, {})).toBe(true);
    await vi.waitFor(() => expect(closes).toEqual([1012]), { timeout: 10_000 });
  });

  it("leaves the app's own revoke and re-drive on its own host working, where the platform's routes want the signed call", async () => {
    const { t, s } = await freshScope();
    const staff = platformActorId.parse(ulid());
    const capability = ulid() as never;
    // The platform's door, called with no proof, is refused; the app's own code on its own host is not.
    await expect(host.revokeCapabilityLocal(s, capability, staff, t)).rejects.toThrow(FOR_NOW);
    expect(await host.revokeOwnCapabilityLocal(s, capability, staff)).toBeNull();
    await expect(host.retryExecutorDeliveryLocal(t, s, 'e1', 'x1')).rejects.toThrow(FOR_NOW);
    expect(await host.retryOwnExecutorDeliveryLocal(t, s, 'e1', 'x1')).toBe(false);
  });

  it("holds a lifecycle, one entity grant's revoke and one capability's revoke to the control plane's signed call", async () => {
    const { t, s } = await freshScope();
    const staff = platformActorId.parse(ulid());
    const lifecycle = { scope: 'active', tenant: 'active', at: '2026-10-01T00:00:00.000Z', revision: { epoch: 0, scope: 1, tenant: 0 } } as const;
    const later = { ...lifecycle, revision: { epoch: 0, scope: 2, tenant: 0 } };
    const delivery = await signed(t, s, post('/internal/lifecycle', { scopeId: s, lifecycle, tenantId: t }));
    await expect(host.withPlatformProof(null).setLifecycleLocal(s, lifecycle as never, t)).rejects.toThrow(FOR_NOW);
    await expect(host.withPlatformProof(delivery).setLifecycleLocal(s, later as never, t)).rejects.toThrow(FINALLY);
    await expect(host.withPlatformProof(delivery).setLifecycleLocal(s, lifecycle as never)).rejects.toThrow(FINALLY);
    expect(await host.withPlatformProof(delivery).setLifecycleLocal(s, lifecycle as never, t)).toBeDefined();

    const grant = { tenantId: t, scopeId: s, principalId: owner, permission: 'fixture:read', entity: { entityType: 'note', entityId: 'n1' }, actor: staff };
    const revoke = await signed(t, s, post('/internal/entity-grants/revoke', grant));
    const other = { ...grant, entity: { entityType: 'note', entityId: 'n2' } };
    await expect(host.withPlatformProof(null).revokeEntityGrantLocal(grant as never)).rejects.toThrow(FOR_NOW);
    await expect(host.withPlatformProof(revoke).revokeEntityGrantLocal(other as never)).rejects.toThrow(FINALLY);
    await expect(host.withPlatformProof(revoke).revokeEntityGrantLocal({ ...grant, permission: 'fixture:write' } as never)).rejects.toThrow(FINALLY);
    await expect(host.withPlatformProof(revoke).revokeEntityGrantLocal({ ...grant, actor: platformActorId.parse(ulid()) } as never)).rejects.toThrow(FINALLY);
    expect(await host.withPlatformProof(revoke).revokeEntityGrantLocal(grant as never)).toEqual({ changed: false });

    const capability = ulid() as never;
    const gone = await signed(t, s, post('/internal/capabilities/revoke', { scopeId: s, capabilityId: capability, actor: staff }));
    await expect(host.withPlatformProof(null).revokeCapabilityLocal(s, capability, staff, t)).rejects.toThrow(FOR_NOW);
    await expect(host.withPlatformProof(gone).revokeCapabilityLocal(s, ulid() as never, staff, t)).rejects.toThrow(FINALLY);
    await expect(host.withPlatformProof(gone).revokeCapabilityLocal(s, capability, platformActorId.parse(ulid()), t)).rejects.toThrow(FINALLY);
    expect(await host.withPlatformProof(gone).revokeCapabilityLocal(s, capability, staff, t)).toBeNull();

    // The reads of one scope: unsigned refused, the signed arguments answered once, any other refused.
    const at = (path: string, query = '') => ({ method: 'GET' as const, target: `${path}?scopeId=${s}${query}` });
    await expect(host.withPlatformProof(null).introspectScopeTables(s)).rejects.toThrow(FOR_NOW);
    const tablesRead = await signed(t, s, at('/internal/tables'));
    expect((await host.withPlatformProof(tablesRead).introspectScopeTables(s)).length).toBeGreaterThan(0);
    const pageOf = (table: string, limit: number, offset: number) => ({ table, limit, offset });
    const tablePage = await signed(t, s, at('/internal/tables/_substrat_tuples', '&limit=5&offset=0&held=1'));
    await expect(host.withPlatformProof(tablePage).introspectScopeTable(s, pageOf('_substrat_tuples', 6, 0))).rejects.toThrow(FINALLY);
    await expect(host.withPlatformProof(tablePage).introspectScopeTable(s, pageOf('_substrat_outbox', 5, 0))).rejects.toThrow(FINALLY);
    expect((await host.withPlatformProof(tablePage).introspectScopeTable(s, pageOf('_substrat_tuples', 5, 0))).rows).toBeDefined();
    const sqlRead = await signed(t, s, post('/internal/query', { scopeId: s, sql: 'SELECT 1 AS one' }));
    await expect(host.withPlatformProof(sqlRead).introspectScopeQuery(s, { sql: 'SELECT 2 AS two' })).rejects.toThrow(FINALLY);
    expect((await host.withPlatformProof(sqlRead).introspectScopeQuery(s, { sql: 'SELECT 1 AS one' })).rows).toHaveLength(1);
    const story = await signed(t, s, at('/internal/history', '&entityType=note&entityId=n1&limit=5'));
    await expect(host.withPlatformProof(story).entityHistoryLocal(s, { entityType: 'note', entityId: 'n2', limit: 5 })).rejects.toThrow(FINALLY);
    expect((await host.withPlatformProof(story).entityHistoryLocal(s, { entityType: 'note', entityId: 'n1', limit: 5 }))).toBeDefined();
    const applied = await signed(t, s, at('/internal/migrations'));
    expect(Array.isArray(await host.withPlatformProof(applied).appliedMigrationsLocal(s))).toBe(true);
    await expect(host.withPlatformProof(applied).databaseSizeLocal(s)).rejects.toThrow(FINALLY);
    const size = await signed(t, s, at('/internal/database-size'));
    expect(await host.withPlatformProof(size).databaseSizeLocal(s)).toBeGreaterThan(0);
    const marks = await signed(t, s, at('/internal/bookmarks'));
    await expect(host.withPlatformProof(null).migrationBookmarksLocal(s)).rejects.toThrow(FOR_NOW);
    expect(Array.isArray(await host.withPlatformProof(marks).migrationBookmarksLocal(s))).toBe(true);
    const ev = ulid();
    const tree = await signed(t, s, at('/internal/effects', `&eventId=${ev}&maxNodes=10`));
    await expect(host.withPlatformProof(tree).eventEffectsLocal(s, { eventId: ulid() as never, maxNodes: 10 })).rejects.toThrow(FINALLY);
    await expect(host.withPlatformProof(null).eventEffectsLocal(s, { eventId: ev as never, maxNodes: 10 })).rejects.toThrow(FOR_NOW);
    await expect(host.withPlatformProof(tree).eventEffectsLocal(s, { eventId: ev as never, maxNodes: 10 })).resolves.toBeDefined();
    const dead = await signed(t, s, at('/internal/dead-letters', '&limit=7'));
    await expect(host.withPlatformProof(dead).deadLettersLocal(s, { limit: 8 })).rejects.toThrow(FINALLY);
    await expect(host.withPlatformProof(dead).deadLettersLocal(s, { limit: 7 })).resolves.toBeDefined();
    const pending = await signed(t, s, at('/internal/undrained-events', '&limit=50&offset=0'));
    await expect(host.withPlatformProof(pending).undrainedEventsLocal(s, 51, 0)).rejects.toThrow(FINALLY);
    await expect(host.withPlatformProof(pending).undrainedEventsLocal(s, 50, 0)).resolves.toBeDefined();
    const inv = await signed(t, s, at('/internal/invocation', '&invocationId=call-1&limit=5'));
    await expect(host.withPlatformProof(inv).invocationEventsLocal(s, { invocationId: 'call-2', limit: 5 })).rejects.toThrow(FINALLY);
    await expect(host.withPlatformProof(null).invocationEventsLocal(s, { invocationId: 'call-1', limit: 5 })).rejects.toThrow(FOR_NOW);
    await expect(host.withPlatformProof(inv).invocationEventsLocal(s, { invocationId: 'call-1', limit: 5 })).resolves.toBeDefined();
    const why = await signed(t, s, at('/internal/cause', `&eventId=${ev}&maxDepth=3`));
    await expect(host.withPlatformProof(why).eventCauseLocal(s, { eventId: ev as never, maxDepth: 4 })).rejects.toThrow(FINALLY);
    await expect(host.withPlatformProof(why).eventCauseLocal(s, { eventId: ev as never, maxDepth: 3 })).resolves.toBeDefined();
    const group = await signed(t, s, at('/internal/facets', '&groupBy=type&limit=5'));
    await expect(host.withPlatformProof(group).facetEventsLocal(s, { groupBy: { kind: 'actor' }, limit: 5 } as never)).rejects.toThrow(FINALLY);
    await expect(host.withPlatformProof(group).facetEventsLocal(s, { groupBy: { kind: 'type' }, limit: 5 } as never)).resolves.toBeDefined();
    const series = { moves: [{ entityType: 'note', operation: 'facets/touch' }], since: '2026-01-01T00:00:00.000Z', until: '2026-01-02T00:00:00.000Z', bucketMinutes: 60 };
    const volume = await signed(t, s, post('/internal/operation-series', { scopeId: s, ...series }));
    await expect(host.withPlatformProof(volume).operationSeriesLocal(s, { ...series, bucketMinutes: 30 })).rejects.toThrow(FINALLY);
    await expect(host.withPlatformProof(volume).operationSeriesLocal(s, series)).resolves.toBeDefined();

    // A member's role move and the take-back of one seat: every argument is the signed one.
    const holder = ulid() as never;
    const caller = ulid() as never;
    const move = { tenantId: t, scopeId: s, caller, principal: holder, from: 'admin', to: 'member' };
    const moved = await signed(t, s, post('/internal/members/role', move));
    await expect(host.withPlatformProof(null).changeScopeRoleBoundedPlatform(t, s, caller, holder, 'admin', 'member')).rejects.toThrow(FOR_NOW);
    await expect(host.withPlatformProof(moved).changeScopeRoleBoundedPlatform(t, s, caller, holder, 'admin', 'other')).rejects.toThrow(FINALLY);
    await expect(host.withPlatformProof(moved).changeScopeRoleBoundedPlatform(t, s, ulid() as never, holder, 'admin', 'member')).rejects.toThrow(FINALLY);
    await expect(host.withPlatformProof(moved).changeScopeRoleBoundedPlatform(t, s, caller, ulid() as never, 'admin', 'member')).rejects.toThrow(FINALLY);
    await expect(host.withPlatformProof(moved).changeScopeRoleBoundedPlatform(t, s, caller, holder, 'admin', 'member')).rejects.toThrow(/does not hold|not hold/);
    const takeBack = { tenantId: t, scopeId: s, principal: holder, roleKey: 'admin' };
    const taken = await signed(t, s, post('/internal/role-seats/take-back', takeBack));
    await expect(host.withPlatformProof(null).revokeScopeRolePlatform(s, holder, 'admin')).rejects.toThrow(FOR_NOW);
    await expect(host.withPlatformProof(taken).revokeScopeRolePlatform(s, holder, 'member')).rejects.toThrow(FINALLY);
    await expect(host.withPlatformProof(taken).revokeScopeRolePlatform(s, ulid() as never, 'admin')).rejects.toThrow(FINALLY);
    expect(await host.withPlatformProof(taken).revokeScopeRolePlatform(s, holder, 'admin')).toBe(false);

    const removal = await signed(t, s, post('/internal/members/remove', { tenantId: t, scopeId: s, caller, principal: holder }));
    await expect(host.withPlatformProof(null).revokeScopeRolesBoundedPlatform(t, s, caller, holder)).rejects.toThrow(FOR_NOW);
    await expect(host.withPlatformProof(removal).revokeScopeRolesBoundedPlatform(t, s, caller, ulid() as never)).rejects.toThrow(FINALLY);
    await expect(host.withPlatformProof(removal).revokeScopeRolesBoundedPlatform(t, s, ulid() as never, holder)).rejects.toThrow(FINALLY);
    expect((await host.withPlatformProof(removal).revokeScopeRolesBoundedPlatform(t, s, caller, holder)).revoked).toEqual([]);

    // The schedule switch: module, direction, tenant-held flag and fence are the signed ones; its status reads are held too.
    const mod = MODULES[0]!.manifest.id as never;
    const fence = 'f-1';
    const flip = await signed(t, s, post('/internal/system-switch', { scopeId: s, moduleId: mod, to: 'off', tenantHeld: false, fence, tenantId: t }));
    await expect(host.withPlatformProof(null).systemSwitchLocal(s, mod, 'off', { tenantHeld: false, fence, tenantId: t })).rejects.toThrow(FOR_NOW);
    await expect(host.withPlatformProof(flip).systemSwitchLocal(s, mod, 'on', { tenantHeld: false, fence, tenantId: t })).rejects.toThrow(FINALLY);
    await expect(host.withPlatformProof(flip).systemSwitchLocal(s, mod, 'off', { tenantHeld: true, fence, tenantId: t })).rejects.toThrow(FINALLY);
    const ok = await signed(t, s, post('/internal/system-switch', { scopeId: s, moduleId: mod, to: 'off', tenantHeld: false, fence, tenantId: t }));
    expect((await host.withPlatformProof(ok).systemSwitchLocal(s, mod, 'off', { tenantHeld: false, fence, tenantId: t })).held).toBeDefined();
    const status = (path: string) => ({ method: 'GET' as const, target: `${path}?scopeId=${s}` });
    await expect(host.withPlatformProof(null).systemGrantsStatusLocal(s)).rejects.toThrow(FOR_NOW);
    const read = await signed(t, s, status('/internal/system-grants'));
    expect(Array.isArray(await host.withPlatformProof(read).systemGrantsStatusLocal(s))).toBe(true);
    await expect(host.withPlatformProof(read).peerGrantsStatusLocal(s)).rejects.toThrow(FINALLY);
    await expect(host.withPlatformProof(null).peerGrantsStatusLocal(s)).rejects.toThrow(FOR_NOW);
    const peers = await signed(t, s, status('/internal/peer-grants'));
    expect(Array.isArray(await host.withPlatformProof(peers).peerGrantsStatusLocal(s))).toBe(true);
  });

  it("holds a scope's bookkeeping writes, and a connection's key, to the control plane's signed call", async () => {
    const { t, s } = await freshScope();
    const copy = { kind: 'preview', forkedFrom: null } as never;
    const primary = { kind: 'primary', forkedFrom: null } as never;
    // The copy mark: unsigned refused, signed for another route refused, and the signed one runs.
    const mark = await signed(t, s, post('/internal/mark-copy', { scopeId: s, lineage: copy }));
    await expect(host.withPlatformProof(null).markCopyLocal(s, copy)).rejects.toThrow(FOR_NOW);
    await expect(host.withPlatformProof(await signed(t, s, post('/internal/clear-copy-mark', { scopeId: s, lineage: copy }))).markCopyLocal(s, copy)).rejects.toThrow(FINALLY);
    expect(await host.withPlatformProof(mark).markCopyLocal(s, copy)).toEqual({ marked: true });
    // The clear names the store it means only when the body does.
    const clear = await signed(t, s, post('/internal/clear-copy-mark', { scopeId: s, lineage: primary }));
    await expect(host.withPlatformProof(clear).clearCopyMarkLocal(s, primary, { loadStamp: 'l', revision: 'r' } as never)).rejects.toThrow(FINALLY);
    expect(await host.withPlatformProof(clear).clearCopyMarkLocal(s, primary)).toEqual({ cleared: true });

    // The drain's stamp and reopen: the rows and the instant are the signed ones.
    const stamped = '2026-01-01T00:00:00.000Z';
    const drained = await signed(t, s, post('/internal/mark-drained', { scopeId: s, eventIds: ['a'], drainedAt: stamped }));
    await expect(host.withPlatformProof(drained).markEventsDrainedLocal(s, ['b'], stamped)).rejects.toThrow(FINALLY);
    await expect(host.withPlatformProof(drained).markEventsDrainedLocal(s, ['a'], '2026-01-02T00:00:00.000Z')).rejects.toThrow(FINALLY);
    expect(await host.withPlatformProof(drained).markEventsDrainedLocal(s, ['a'], stamped)).toBe(0);
    const redrain = await signed(t, s, post('/internal/redrain-events', { scopeId: s, drainedBefore: stamped }));
    await expect(host.withPlatformProof(redrain).redrainEventsLocal(s, '2026-01-02T00:00:00.000Z')).rejects.toThrow(FINALLY);
    expect(await host.withPlatformProof(redrain).redrainEventsLocal(s, stamped)).toBe(0);

    // A re-drive names the intent, or the delivery, the signature does.
    const intent = ulid() as never;
    const retry = await signed(t, s, post('/internal/platform-requests/retry', { tenantId: t, scopeId: s, id: intent }));
    await expect(host.withPlatformProof(retry).retryPlatformRequestLocal(t, s, ulid() as never)).rejects.toThrow(FINALLY);
    expect(await host.withPlatformProof(retry).retryPlatformRequestLocal(t, s, intent)).toBe(false);
    const resend = await signed(t, s, post('/internal/executor-deliveries/retry', { tenantId: t, scopeId: s, eventId: 'e1', executorId: 'x1' }));
    await expect(host.withPlatformProof(resend).retryExecutorDeliveryLocal(t, s, 'e1', 'x2')).rejects.toThrow(FINALLY);
    expect(await host.withPlatformProof(resend).retryExecutorDeliveryLocal(t, s, 'e1', 'x1')).toBe(false);

    // A settle: the body decides which of its two verbs may run, and neither runs with the other's.
    const plain = { tenantId: t, scopeId: s, id: intent, status: 'done' };
    const settled = await signed(t, s, post('/internal/platform-requests/settle', plain));
    await expect(host.withPlatformProof(settled).settlePlatformRequest(t, s, intent, { status: 'failed' })).rejects.toThrow(FINALLY);
    await expect(host.withPlatformProof(settled).settlePlatformRequest(t, s, intent, { status: 'done', event: { type: 'x' } } as never)).rejects.toThrow(FINALLY);
    await expect(host.withPlatformProof(settled).settlePlatformRequest(t, s, intent, { status: 'done' })).resolves.toBeUndefined();
    const withEvent = await signed(t, s, post('/internal/platform-requests/settle', { ...plain, event: { type: 'x' } }));
    await expect(host.withPlatformProof(withEvent).settlePlatformRequest(t, s, intent, { status: 'done' })).rejects.toThrow(FINALLY);

    // A connection's key: the connection, the key, the expiry and the target are each the signed one.
    const connectionId = ulid() as never;
    const key = { connectionId, scopeId: s, permission: 'facets:read', tenantId: t };
    const grant = await signed(t, s, post('/internal/connector-grant', { ...key, expiresAt: '2099-01-01T00:00:00.000Z' }));
    const grantOn = (p: SignedPlatformProof | null) => host.withPlatformProof(p);
    await expect(grantOn(null).connectorGrantLocal(connectionId, s, 'facets:read' as never, '2099-01-01T00:00:00.000Z', t)).rejects.toThrow(FOR_NOW);
    await expect(grantOn(grant).connectorGrantLocal(ulid() as never, s, 'facets:read' as never, '2099-01-01T00:00:00.000Z', t)).rejects.toThrow(FINALLY);
    await expect(grantOn(grant).connectorGrantLocal(connectionId, s, 'facets:write' as never, '2099-01-01T00:00:00.000Z', t)).rejects.toThrow(FINALLY);
    await expect(grantOn(grant).connectorGrantLocal(connectionId, s, 'facets:read' as never, '2100-01-01T00:00:00.000Z', t)).rejects.toThrow(FINALLY);
    await expect(grantOn(grant).connectorGrantLocal(connectionId, s, 'facets:read' as never, '2099-01-01T00:00:00.000Z', t, { entityType: 'note', entityId: 'n1' })).rejects.toThrow(FINALLY);
    await expect(grantOn(grant).connectorGrantLocal(connectionId, s, 'facets:read' as never, '2099-01-01T00:00:00.000Z', t)).resolves.toBeUndefined();
    // The scope route's body that also names an entity is no scope grant at all, whatever the call asks for.
    const named = await signed(t, s, post('/internal/connector-grant', { ...key, expiresAt: '2099-01-01T00:00:00.000Z', entity: { entityType: 'note', entityId: 'n1' } }));
    await expect(grantOn(named).connectorGrantLocal(connectionId, s, 'facets:read' as never, '2099-01-01T00:00:00.000Z', t)).rejects.toThrow(FINALLY);
    await expect(grantOn(named).connectorGrantLocal(connectionId, s, 'facets:read' as never, '2099-01-01T00:00:00.000Z', t, { entityType: 'note', entityId: 'n1' })).rejects.toThrow(FINALLY);
    const ref = { entityType: 'note', entityId: 'n1' };
    const onEntity = await signed(t, s, post('/internal/connector-entity-grant', { ...key, expiresAt: '2099-01-01T00:00:00.000Z', entity: ref }));
    await expect(grantOn(onEntity).connectorGrantLocal(connectionId, s, 'facets:read' as never, '2099-01-01T00:00:00.000Z', t)).rejects.toThrow(FINALLY);
    await expect(grantOn(onEntity).connectorGrantLocal(connectionId, s, 'facets:read' as never, '2099-01-01T00:00:00.000Z', t, { ...ref, entityId: 'n2' })).rejects.toThrow(FINALLY);
    await expect(grantOn(onEntity).connectorGrantLocal(connectionId, s, 'facets:read' as never, '2099-01-01T00:00:00.000Z', t, ref)).resolves.toBeUndefined();
    const revoke = await signed(t, s, post('/internal/connector-revoke', key));
    await expect(grantOn(revoke).connectorRevokeLocal(connectionId, s, 'facets:write' as never, t)).rejects.toThrow(FINALLY);
    expect(await grantOn(revoke).connectorRevokeLocal(connectionId, s, 'facets:read' as never, t)).toBe(true);
  });

  it('refuses a time the host stamped that is far from the supervisor\'s clock, and holds a cursor move to its signed body', async () => {
    const { t, s } = await freshScope();
    const supervisor = e.SIGNED_RELAY_SCOPE.get(e.SIGNED_RELAY_SCOPE.idFromName(s)) as unknown as {
      serveSigned(method: string, args: unknown[], routedUnder: number | null, proof: unknown): Promise<unknown>;
    };
    const connectionId = ulid();
    const key = { connectionId, scopeId: s, permission: 'facets:read', tenantId: t };
    const subject = `connection:${connectionId}`;
    const hour = 3_600_000;
    // A refused stamp spends no nonce: the same proof then runs with a near one.
    const proof = await signed(t, s, post('/internal/connector-revoke', key));
    for (const at of [new Date(Date.now() + hour).toISOString(), new Date(Date.now() - hour).toISOString(), 'not a time']) {
      await expect(() => supervisor.serveSigned('revokeConnectionKeyPlatform', [subject, 'granted:facets:read', at], null, proof), at).rejects.toThrow(FINALLY);
    }
    expect(await supervisor.serveSigned('revokeConnectionKeyPlatform', [subject, 'granted:facets:read', new Date().toISOString()], null, proof)).toMatchObject({ served: false });

    const at = { move: { mode: 'skip', from: 'todo', through: 'now', acknowledge: 'skip-events', reason: 'test' }, source: { vertical: 'todo', scopeId: s }, replayId: ulid() };
    const cursor = await signed(t, s, post('/internal/import-cursor', { tenantId: t, scopeId: s, at }));
    for (const move of [{ ...at, now: Date.now() + hour }, { ...at, now: 'soon' }, { ...at, replayId: ulid(), now: Date.now() }, { ...at, move: { ...at.move, reason: 'other' }, now: Date.now() }]) {
      await expect(() => supervisor.serveSigned('importCursorMovePlatform', [move], null, cursor)).rejects.toThrow(FINALLY);
    }
  });

  it("refuses every held method with no proof, and the plain name of a held read from anyone", async () => {
    const { s } = await freshScope();
    const supervisor = e.SIGNED_RELAY_SCOPE.get(e.SIGNED_RELAY_SCOPE.idFromName(s)) as unknown as {
      serveSigned(method: string, args: unknown[], routedUnder: number | null, proof: unknown): Promise<unknown>;
      serveCall(method: string, args: unknown[], routedUnder: number): Promise<unknown>;
    };
    // The table decides what is sent: a held method added to it is sent here too, and one that answers is a hole.
    for (const method of PLATFORM_HELD_SCOPE_METHODS) {
      await expect(() => supervisor.serveSigned(method, [], null, null), method).rejects.toThrow(FOR_NOW);
    }
    // A name the lookup builds is no twin: only the fixed table's own keys are, whatever the caller names.
    for (const plain of Object.keys(PLATFORM_READ_TWINS)) {
      await expect(() => supervisor.serveCall(plain, [], 0), plain).rejects.toThrow(/answered only through the control plane's signed call/);
    }
    for (const odd of ['constructor', '__proto__', 'toString']) {
      expect(Object.hasOwn(PLATFORM_READ_TWINS, odd), odd).toBe(false);
    }
  });

  it("holds a staff read's statements to the control plane's call of that route, on a supervised scope with the switch on, and leaves them as they were with it off", async () => {
    const { t, s } = await freshScope();
    const statement = 'SELECT COUNT(*) AS n FROM fixture_notes';
    const route = `/internal/staff-read/probe?tenantId=${t}&scopeId=${s}`;
    // On: no proof, a proof for another route, or another scope is refused; the call of this route runs any number of statements.
    await expect(host.introspectScopeQuery(s, { sql: statement })).rejects.toThrow(/answered only through the control plane's signed call/);
    const other = await signed(t, s, { method: 'GET', target: `/internal/tables?scopeId=${s}` });
    await expect(host.withPlatformProof(other).introspectScopeQuery(s, { sql: statement })).rejects.toThrow(FINALLY);
    const elsewhere = await signed(t, s, { method: 'GET', target: route }, { scopeId: ulid() });
    await expect(host.withPlatformProof(elsewhere).introspectScopeQuery(s, { sql: statement })).rejects.toThrow(FINALLY);
    const proof = await signed(t, s, { method: 'GET', target: route });
    const run = host.withPlatformProof(proof);
    expect((await run.introspectScopeQuery(s, { sql: statement })).rows).toHaveLength(1);
    expect((await run.introspectScopeQuery(s, { sql: statement, params: [] })).rows).toHaveLength(1);
    // That proof opens no other twin and no write.
    await expect(run.introspectScopeTables(s)).rejects.toThrow(FINALLY);
    await expect(run.redactSubjectLocal(s, 'person-a')).rejects.toThrow(FINALLY);
    // Off: the same statement is answered with no proof, as before.
    const off = platformHost(e.PLATFORM_SCOPE);
    const t2 = tenantId.parse(ulid());
    const s2 = scopeId.parse(ulid());
    await off.provisionScopeLocal({ tenantId: t2, scopeId: s2, owner, roles: PLATFORM_ROLES, ownerRoleKey: OWNER_ROLE_KEY });
    await (await off.getScope(owner, t2, s2)).invoke('facets/touch', { noteId: 'first' });
    expect((await off.introspectScopeQuery(s2, { sql: statement })).rows).toHaveLength(1);
  });

  it("reads one person's data through the host's plain name, mapped to the twin where a proof is held, and refuses it with none", async () => {
    const { t, s } = await freshScope();
    const target = '/internal/read-subject';
    const proof = await signed(t, s, post(target, { scopeId: s, subjectId: 'sub-1' }));
    // With the proof the host names the twin; without one the plain name is refused, the switch being on.
    expect(await host.withPlatformProof(proof).readSubjectLocal(s, 'sub-1')).toBeDefined();
    await expect(host.readSubjectLocal(s, 'sub-1')).rejects.toThrow(/answered only through the control plane's signed call/);
    // Off: the same call needs no proof, as before.
    const off = platformHost(e.PLATFORM_SCOPE);
    const t2 = tenantId.parse(ulid());
    const s2 = scopeId.parse(ulid());
    await off.provisionScopeLocal({ tenantId: t2, scopeId: s2, owner, roles: PLATFORM_ROLES, ownerRoleKey: OWNER_ROLE_KEY });
    expect(await off.readSubjectLocal(s2, 'sub-1')).toBeDefined();
  });

  it("reads a held restore's dump back from the proof's body where nothing verifies it", async () => {
    // A supervisor with the switch off, and an app running both classes whose object form serves the
    // scope: the stub leaves the dump out whenever it carries a proof, so each reads it from the body.
    const switchedOff = platformHost(e.PLATFORM_SCOPE);
    const bothClasses = new CloudflareScopeHost({ scope: e.OBJECT_SCOPE, supervisedScope: e.SCOPE, permissions });
    for (const m of MODULES) bothClasses.registerModule(m);
    for (const [h, roles] of [[switchedOff, PLATFORM_ROLES], [bothClasses, ROLES]] as const) {
      const t = tenantId.parse(ulid());
      const s = scopeId.parse(ulid());
      await h.provisionScopeLocal({ tenantId: t, scopeId: s, owner, roles, ownerRoleKey: OWNER_ROLE_KEY });
      await (await h.getScope(owner, t, s)).invoke('facets/touch', { noteId: 'first' });
      const tables = [...(await h.exportScopeLocal(s)), CELLS];
      const restore = await signed(t, s, post('/internal/restore', { tenantId: t, scopeId: s, tables: jsonTables(tables) }));
      expect((await h.withPlatformProof(restore).restoreScopeLocal(s, tables, { tenantId: t })).tables).toBe(tables.length);
      expect(await (await h.getScope(owner, t, s)).invoke('facets/count', {})).toBe(1);
    }
  });

  it("wipes a declared store only once the supervisor admitted the delete, and holds a call with no envelope", async () => {
    const log: string[] = [];
    const stored = platformHost(e.SIGNED_RELAY_SCOPE, { vertical: PLATFORM_APP, runners: [{ binding: 'GRAPH', runner: recordingRunner(log) }] });
    const { t, s } = await freshScope();
    // The door's view of a call with no envelope, and of one signed for another tenant: refused, no store touched.
    await expect(stored.withPlatformProof(null).deleteScopeLocal(s, t)).rejects.toThrow(FOR_NOW);
    await expect(stored.withPlatformProof(await signed(t, s, deleteCall(t, s), { tenantId: ulid() })).deleteScopeLocal(s, t)).rejects.toThrow(FINALLY);
    expect(log).toEqual([]);
    await stored.withPlatformProof(await signed(t, s, deleteCall(t, s))).deleteScopeLocal(s, t);
    expect(log).toEqual([`substrat.wipe ${PLATFORM_APP}/${s}`]);
    // A retry, newly signed, after a wipe that failed: the destroyed scope is destroyed again, the store wiped again.
    await stored.withPlatformProof(await signed(t, s, deleteCall(t, s))).deleteScopeLocal(s, t);
    expect(log).toEqual([`substrat.wipe ${PLATFORM_APP}/${s}`, `substrat.wipe ${PLATFORM_APP}/${s}`]);
  });

  it('deletes again, signed, on a warm object form whose storage a first delete already wiped', async () => {
    // An app with the object form alone: a held call carries its proof through `serveSigned`, and a
    // retried delete finds no meta table, only the reaped marker and the nonce tables.
    const objectOnly = new CloudflareScopeHost({ scope: e.OBJECT_SCOPE, permissions });
    for (const m of MODULES) objectOnly.registerModule(m);
    const t = tenantId.parse(ulid());
    const s = scopeId.parse(ulid());
    await objectOnly.provisionScopeLocal({ tenantId: t, scopeId: s, owner, roles: ROLES, ownerRoleKey: OWNER_ROLE_KEY });
    await objectOnly.withPlatformProof(await signed(t, s, deleteCall(t, s))).deleteScopeLocal(s, t);
    await objectOnly.withPlatformProof(await signed(t, s, deleteCall(t, s))).deleteScopeLocal(s, t);
  });

  it('admits the signed tenant before any platform call has pinned one', async () => {
    const { t, s } = await freshScope(false);
    await expect(host.deleteScopeLocal(s, t)).rejects.toThrow(FOR_NOW);
    await host.withPlatformProof(await signed(t, s, deleteCall(t, s))).deleteScopeLocal(s, t);
  });
});
