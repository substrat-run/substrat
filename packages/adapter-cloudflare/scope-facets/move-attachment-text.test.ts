/**
 * Attachment text across a scope class move (`src/scope-facet-move.ts`). The text extracted from an
 * attachment's bytes lives in `_substrat_search__attachment_text`, which no dump carries, so an ordinary
 * load queues extraction again for every attachment it brings back. A move is the same scope changing
 * where it lives, beside the same bytes: its text goes with it, as the move's own state, so nothing is
 * queued again, the copy's job runs match the source's, and the move is not refused for them.
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { principalId, scopeId, tenantId, type PrincipalId, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { ATTACHMENT_TEXT_JOB, ATTACHMENT_TEXT_MODULE, ulid } from '@substrat-run/kernel';
import { CloudflareScopeHost } from '../src/host.js';
import { unwrapReply } from '../src/do-reply.js';
import { copyAndSeal, FacetMovePaused, type AttachmentTextPage, type FacetMoveCopyProgress, type FacetMoveSide } from '../src/scope-facet-move.js';
import { bound } from './move-sides.js';
import { MODULES, OWNER_ROLE_KEY, ROLES, permissions } from './fixture/module.js';
import type { FixtureEnv } from './fixture/worker.js';

const e = env as unknown as FixtureEnv;
const owner = principalId.parse(ulid());
const routed = (() => {
  const h = new CloudflareScopeHost({ scope: e.OBJECT_SCOPE, permissions, supervisedScope: e.SCOPE });
  for (const m of MODULES) h.registerModule(m);
  return h;
})();
const side = (ns: DurableObjectNamespace, s: ScopeId) => ns.get(ns.idFromName(s)) as unknown as FacetMoveSide;
const objectStub = (s: ScopeId) => e.OBJECT_SCOPE.get(e.OBJECT_SCOPE.idFromName(s));

type TextRow = { attachment_id: string; status: string; extractor: string | null; body: string | null };
type RunRow = { id: string; instance: string; status: string };

/** What the object form holds of the scope's attachment text and the kernel's runs for it. */
async function objectFormText(s: ScopeId): Promise<{ text: TextRow[]; runs: RunRow[]; jobRuns: number }> {
  return runInDurableObject(objectStub(s), async (_i, state) => {
    const sql = state.storage.sql;
    const text = sql
      .exec(`SELECT attachment_id, status, extractor, body FROM _substrat_search__attachment_text ORDER BY attachment_id`)
      .toArray() as unknown as TextRow[];
    const runs = sql
      .exec(`SELECT id, instance, status FROM _substrat_job_runs WHERE module_id = ? AND job = ? ORDER BY id`, ATTACHMENT_TEXT_MODULE, ATTACHMENT_TEXT_JOB)
      .toArray() as unknown as RunRow[];
    const jobRuns = Number((sql.exec(`SELECT COUNT(*) AS n FROM _substrat_job_runs`).one() as { n: number }).n);
    return { text, runs, jobRuns };
  });
}

const jobRunsIn = async (ns: DurableObjectNamespace, s: ScopeId) =>
  unwrapReply(await side(ns, s).moveCheck()).tables.find((t) => t.name === '_substrat_job_runs')?.rows ?? 0;

/** Search the scope's attachment text where `ns` holds it, as the owner. */
async function search(ns: DurableObjectNamespace, t: TenantId, s: ScopeId, term: string, who: PrincipalId = owner) {
  const stub = ns.get(ns.idFromName(s)) as unknown as {
    attachmentSearch(term: string, limit: number, p: PrincipalId, t: TenantId, s: ScopeId): Promise<{ ok: true; value: { id: string }[] } | { ok: false }>;
  };
  const out = await stub.attachmentSearch(term, 10, who, t, s);
  if (!('value' in out)) throw new Error(`search refused: ${JSON.stringify(out)}`);
  return out.value.map((a) => a.id).sort();
}

/**
 * A provisioned object-form scope holding three attachments uploaded and extracted before the move:
 * each its record, its `indexed` text and its finished extraction run, as an upload and the job
 * driver leave them. `queued`: the second and third have not finished (text `pending`, run
 * `running`), the third a run in flight (a pass failed once, its retry due). `bodyPad`: spaces after
 * each body, to make it larger.
 */
async function scopeWithAttachments(opts: { pending?: 'none' | 'queued'; bodyPad?: number } = {}) {
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  await routed.provisionScopeLocal({ tenantId: t, scopeId: s, owner, roles: ROLES, ownerRoleKey: OWNER_ROLE_KEY });
  await (await routed.getScope(owner, t, s)).invoke('facets/touch', { noteId: 'a' });
  const ids = [ulid(), ulid(), ulid()].sort();
  const now = new Date().toISOString();
  await runInDurableObject(objectStub(s), async (_i, state) => {
    const sql = state.storage.sql;
    ids.forEach((id, i) => {
      sql.exec(
        `INSERT INTO _substrat_attachments (id, entity_type, entity_id, filename, content_type, size, sha256, visibility, created_by, created_at)
         VALUES (?, 'note', 'a', ?, 'text/plain', 10, ?, 'internal', ?, ?)`,
        id, `f${i}.txt`, '0'.repeat(64), owner, now,
      );
      const queued = opts.pending === 'queued' && i > 0;
      sql.exec(
        `INSERT INTO _substrat_search__attachment_text (attachment_id, status, extractor, body, body_bytes, truncated, detail, updated_at)
         VALUES (?, ?, ?, ?, ?, 0, NULL, ?)`,
        id,
        queued ? 'pending' : 'indexed',
        queued ? null : 'text',
        queued ? null : `zebrafish report number ${i}${' '.repeat(opts.bodyPad ?? 0)}`,
        queued ? null : 24 + (opts.bodyPad ?? 0),
        now,
      );
      sql.exec(
        `INSERT INTO _substrat_job_runs (id, module_id, job, instance, payload, subject_id, status, cursor, counters, attempts, last_error, started_at, updated_at, next_attempt_at, ended_at)
         VALUES (?, ?, ?, ?, ?, NULL, ?, NULL, '{}', ?, ?, ?, ?, ?, ?)`,
        ulid(), ATTACHMENT_TEXT_MODULE, ATTACHMENT_TEXT_JOB, id, JSON.stringify({ attachmentId: id }),
        queued ? 'running' : 'done',
        queued && i === 2 ? 1 : 0,
        queued && i === 2 ? 'transient' : null,
        now, now,
        queued && i === 2 ? now : null,
        queued ? null : now,
      );
    });
  });
  return { t, s, ids };
}

/** The attachment text a side holds, as a move reads it (`exportAttachmentTextPage`), all pages. */
async function sideText(ns: DurableObjectNamespace, s: ScopeId): Promise<Pick<TextRow, 'attachment_id' | 'status' | 'body'>[]> {
  const rows: Pick<TextRow, 'attachment_id' | 'status' | 'body'>[] = [];
  let after: string | null = null;
  do {
    const page: AttachmentTextPage = unwrapReply(await side(ns, s).exportAttachmentTextPage(after, { maxBytes: 16 }));
    for (const r of page.rows) rows.push({ attachment_id: r.attachmentId, status: r.status, body: r.body });
    after = page.next;
  } while (after !== null);
  return rows;
}
const textOf = (rows: TextRow[]) => rows.map(({ attachment_id, status, body }) => ({ attachment_id, status, body }));
const setClass = (s: ScopeId, to: 'supervised') =>
  (objectStub(s) as unknown as { setScopeClassHere(to: 'supervised'): Promise<unknown> }).setScopeClassHere(to);

describe('attachment text moves with the scope (Track B)', () => {
  it('moves a scope whose attachment text is indexed on the first try, and back, with the text and the runs as they were', async () => {
    const { t, s, ids } = await scopeWithAttachments();
    const before = await objectFormText(s);
    expect(before.text.map((r) => r.status)).toEqual(['indexed', 'indexed', 'indexed']);

    const forward = await routed.moveScopeIntoFacetLocal(s);
    expect(forward).toMatchObject({ class: 'supervised', attempt: 1 });
    // Nothing queued again: the facet holds the source's runs, and the source's text, indexed.
    expect(await jobRunsIn(e.SCOPE, s)).toBe(before.jobRuns);
    expect(await sideText(e.SCOPE, s)).toEqual(textOf(before.text));
    expect(await search(e.SCOPE, t, s, 'zebrafish')).toEqual(ids);
    // The sealed object form holds no text and no run that could execute there.
    const sealed = await objectFormText(s);
    expect(sealed).toEqual({ text: [], runs: [], jobRuns: 0 });

    const back = await routed.rollbackScopeFromFacetLocal(s);
    expect(back).toMatchObject({ class: 'object', attempt: 1 });
    expect(await objectFormText(s)).toEqual(before);
    expect(await search(e.OBJECT_SCOPE, t, s, 'zebrafish')).toEqual(ids);
  });

  it('moves a run still pending and one in flight as they are, so each runs once, on the side that serves', async () => {
    const { t, s, ids } = await scopeWithAttachments({ pending: 'queued' });
    const before = await objectFormText(s);
    expect(before.runs.map((r) => r.status)).toEqual(['done', 'running', 'running']);

    await routed.moveScopeIntoFacetLocal(s);
    expect(await jobRunsIn(e.SCOPE, s)).toBe(before.jobRuns);
    expect(await sideText(e.SCOPE, s)).toEqual(textOf(before.text));
    expect(await search(e.SCOPE, t, s, 'zebrafish')).toEqual([ids[0]]);
    // The run in flight on the sealed side cannot land its outcome there: the tombstone takes no write.
    const object = objectStub(s) as unknown as { attachmentTextRecord(id: string, outcome: unknown): Promise<boolean> };
    await expect(() => object.attachmentTextRecord(ids[2]!, { status: 'indexed', extractor: 'text', text: 'zebrafish late', truncated: false }))
      .rejects.toThrow('carried to another script');
    expect(await objectFormText(s)).toEqual({ text: [], runs: [], jobRuns: 0 });

    // Back again, the runs are the ones the scope started with, each once, still owed.
    await routed.rollbackScopeFromFacetLocal(s);
    expect(await objectFormText(s)).toEqual(before);
  });

  it('carries the text again when a try copies again, so no row is left pending with no run behind it', async () => {
    const { t, s, ids } = await scopeWithAttachments();
    const before = await objectFormText(s);
    const from = side(e.OBJECT_SCOPE, s);
    const to = bound(side(e.SCOPE, s));
    // A write lands on the source right after the first load committed: the check copies again.
    let wrote = false;
    const real = to.loadStagedStep;
    to.loadStagedStep = async (...args) => {
      const out = await real(...args);
      if (out.refused === false && out.done && !wrote) {
        wrote = true;
        await (await routed.getScope(owner, t, s)).invoke('facets/touch', { noteId: 'b' });
      }
      return out;
    };
    const sealed = await copyAndSeal({ scopeId: s, tenantId: t, from, to, toClass: 'supervised' });
    expect(wrote).toBe(true);
    expect(sealed.attempt).toBe(2);
    await setClass(s, 'supervised');
    expect(await sideText(e.SCOPE, s)).toEqual(textOf(before.text));
    expect(await jobRunsIn(e.SCOPE, s)).toBe(before.jobRuns);
    expect(await search(e.SCOPE, t, s, 'zebrafish')).toEqual(ids);
  });

  it('pauses between the pages of text it carries, and a later wake goes on from the last one the target took', async () => {
    // Each body is over the page bound, so each text row is a page of its own, and every boundary is spent.
    const { t, s, ids } = await scopeWithAttachments({ bodyPad: 2_100 });
    const before = await objectFormText(s);
    let progress: FacetMoveCopyProgress | undefined;
    const carried: string[] = [];
    for (let run = 0; ; run++) {
      expect(run).toBeLessThan(100);
      try {
        await copyAndSeal({
          scopeId: s, tenantId: t, from: side(e.OBJECT_SCOPE, s), to: side(e.SCOPE, s), toClass: 'supervised',
          maxBytes: 2_048, keepCopying: () => false, ...(progress ? { resume: progress } : {}),
        });
        break;
      } catch (err) {
        if (!(err instanceof FacetMovePaused)) throw err;
        progress = err.progress;
        if (progress.text) carried.push('after' in progress.text ? progress.text.after : 'done');
      }
    }
    expect(carried).toEqual([ids[0], ids[1], 'done']);
    await setClass(s, 'supervised');
    expect(await sideText(e.SCOPE, s)).toEqual(textOf(before.text));
    expect(await jobRunsIn(e.SCOPE, s)).toBe(before.jobRuns);
    expect(await search(e.SCOPE, t, s, 'zebrafish')).toEqual(ids);
  });
});
