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
});

/** The scope's doors that write attachment text and remove an attachment, on either side. */
type TextDoors = {
  attachmentTextRecord(id: string, outcome: unknown): Promise<boolean>;
  attachmentRemoveReply(id: string, p: PrincipalId, t: TenantId, s: ScopeId): Promise<unknown>;
};
const doors = (ns: DurableObjectNamespace, s: ScopeId) => ns.get(ns.idFromName(s)) as unknown as TextDoors;
const indexed = (text: string) => ({ status: 'indexed', extractor: 'text', text, truncated: false });

/**
 * The move's calls in order, as the source and the target see them: every page of text, the hold, the text a
 * load takes and the text the window takes. `between`: run once, at the first round asked after the last page of
 * text, so it lands between the pages and the hold.
 */
function watched(from: FacetMoveSide, to: FacetMoveSide, between?: () => Promise<void>) {
  const calls: string[] = [];
  let paged = false;
  let ran = false;
  const page = from.exportAttachmentTextPage.bind(from);
  from.exportAttachmentTextPage = async (...args) => {
    calls.push('text page');
    const reply = await page(...args);
    if (unwrapReply(reply).next === null) paged = true;
    return reply;
  };
  const changes = from.exportDumpChanges.bind(from);
  from.exportDumpChanges = async (...args) => {
    if (between && paged && !ran) {
      ran = true;
      await between();
    }
    return changes(...args);
  };
  const hold = from.holdCalls!.bind(from);
  from.holdCalls = async (...args) => {
    calls.push('hold');
    return hold(...args);
  };
  const release = from.releaseCalls!.bind(from);
  from.releaseCalls = async (...args) => {
    calls.push('release');
    return release(...args);
  };
  const loadTake = to.takeLoadedAttachmentText!.bind(to);
  to.takeLoadedAttachmentText = async (...args) => {
    calls.push('load takes');
    return loadTake(...args);
  };
  for (const [name, sideOf] of [['source', from], ['target', to]] as const) {
    const check = sideOf.moveCheck.bind(sideOf);
    sideOf.moveCheck = async (...args) => {
      const reply = await check(...args);
      calls.push(`${name} check ${unwrapReply(reply).attachmentText ? 'reads the text' : 'reads no text'}`);
      return reply;
    };
  }
  const windowTake = to.takeAttachmentTextPage.bind(to);
  to.takeAttachmentTextPage = async (...args) => {
    calls.push('window takes');
    return windowTake(...args);
  };
  return { calls, ran: () => ran };
}

/** The attachments whose text the scope's search index finds for `term` where `ns` holds it, read off the index itself. */
const indexFinds = (ns: DurableObjectNamespace, s: ScopeId, term: string) =>
  runInDurableObject(ns.get(ns.idFromName(s)), async (_i, state) =>
    state.storage.sql
      .exec(
        `SELECT t.attachment_id AS id FROM _substrat_search__attachments f JOIN _substrat_search__attachment_text t ON t.rid = f.rowid
          WHERE _substrat_search__attachments MATCH ? ORDER BY t.attachment_id`,
        term,
      )
      .toArray()
      .map((r) => String(r.id)),
  );

/** A fourth attachment with no text yet, as an upload leaves it before its extraction. */
async function untextedAttachment(s: ScopeId) {
  const id = ulid();
  await runInDurableObject(objectStub(s), async (_i, state) => {
    state.storage.sql.exec(
      `INSERT INTO _substrat_attachments (id, entity_type, entity_id, filename, content_type, size, sha256, visibility, created_by, created_at)
       VALUES (?, 'note', 'a', 'f3.txt', 'text/plain', 10, ?, 'internal', ?, ?)`,
      id, '0'.repeat(64), owner, new Date().toISOString(),
    );
  });
  return id;
}

describe('attachment text follows the rounds, out of the window', () => {
  it('takes a row written, changed and removed between the pages of text and the hold through the rounds, and reads no text in the window', async () => {
    const { t, s, ids } = await scopeWithAttachments();
    const fourth = await untextedAttachment(s);
    const from = bound(side(e.OBJECT_SCOPE, s));
    const to = bound(side(e.SCOPE, s));
    const { calls, ran } = watched(from, to, async () => {
      const source = doors(e.OBJECT_SCOPE, s);
      expect(await source.attachmentTextRecord(fourth, indexed('walrus written late'))).toBe(true);
      expect(await source.attachmentTextRecord(ids[0]!, indexed('walrus changed late'))).toBe(true);
      await runInDurableObject(objectStub(s), async (_i, state) => {
        state.storage.sql.exec('DELETE FROM _substrat_search__attachment_text WHERE attachment_id = ?', ids[1]);
      });
      // The attachment itself removed: its trigger drops its text with it.
      expect(await source.attachmentRemoveReply(ids[2]!, owner, t, s)).toMatchObject({ value: { entity: { entityId: 'a' } } });
    });
    const sealed = await copyAndSeal({ scopeId: s, tenantId: t, from, to, toClass: 'supervised', holdCallsMs: 5_000 });
    expect([ran(), sealed.attempt]).toEqual([true, 1]);
    // Under the hold, the window's check alone, and neither side reads the text for it.
    expect(calls.slice(calls.indexOf('hold'), calls.indexOf('release') + 1)).toEqual(['hold', 'source check reads no text', 'target check reads no text', 'release']);
    expect(calls).not.toContain('window takes');
    await setClass(s, 'supervised');
    expect(await sideText(e.SCOPE, s)).toEqual([
      { attachment_id: ids[0], status: 'indexed', body: 'walrus changed late' },
      { attachment_id: fourth, status: 'indexed', body: 'walrus written late' },
    ]);
    expect(await search(e.SCOPE, t, s, 'walrus')).toEqual([ids[0], fourth].sort());
    expect(await search(e.SCOPE, t, s, 'zebrafish')).toEqual([]);
  });

  it('takes the text again into the next attempt, from its first page, when an erasure owed under the hold ends the capture', async () => {
    const { t, s, ids } = await scopeWithAttachments();
    const before = await objectFormText(s);
    const from = bound(side(e.OBJECT_SCOPE, s));
    const to = bound(side(e.SCOPE, s));
    const { calls } = watched(from, to);
    const hold = from.holdCalls!.bind(from);
    let holds = 0;
    from.holdCalls = async (...args) => {
      const out = await hold(...args);
      // What a load landing mid-move leaves, run by the source's alarm with the calls held: it ends every capture.
      if (holds++ === 0) {
        await runInDurableObject(objectStub(s), async (instance) => {
          (instance as unknown as { oweErasures(subjects: string[], stage: undefined): void }).oweErasures(['person-x'], undefined);
          await (instance as unknown as { alarm(): Promise<void> }).alarm();
        });
        // And one text row gone at the source: the first attempt's stage held it, so only a load that starts the
        // target's text afresh (its first page) serves the source's text.
        await runInDurableObject(objectStub(s), async (_i, state) => {
          state.storage.sql.exec('DELETE FROM _substrat_search__attachment_text WHERE attachment_id = ?', ids[0]);
        });
      }
      return out;
    };
    const sealed = await copyAndSeal({ scopeId: s, tenantId: t, from, to, toClass: 'supervised', holdCallsMs: 5_000 });
    expect(sealed.attempt).toBe(2);
    // The first attempt's load took the text before its hold; the next one, into a new stage, takes it again.
    const firstRelease = calls.indexOf('release');
    expect(calls.slice(0, calls.indexOf('hold'))).toContain('load takes');
    expect(calls.slice(firstRelease + 1)).toContain('load takes');
    expect(calls).not.toContain('window takes');
    await setClass(s, 'supervised');
    expect(await sideText(e.SCOPE, s)).toEqual(textOf(before.text.filter((r) => r.attachment_id !== ids[0])));
    expect(await search(e.SCOPE, t, s, 'zebrafish')).toEqual(ids.slice(1));
  });

  it('takes the text the same way on a rollback, into the object form, its index finding the new text and not the old', async () => {
    const { t, s, ids } = await scopeWithAttachments();
    const fourth = await untextedAttachment(s);
    await routed.moveScopeIntoFacetLocal(s);
    const claimed = await (objectStub(s) as unknown as {
      claimScopeTransition(id: string, to: 'object', ttlMs?: number): Promise<{ claimed: true; fence: number } | { refused: string }>;
    }).claimScopeTransition(ulid(), 'object');
    if (!('claimed' in claimed)) throw new Error(`the rollback was not claimed (${claimed.refused})`);
    const from = bound(side(e.SCOPE, s));
    const to = bound(side(e.OBJECT_SCOPE, s));
    const { calls, ran } = watched(from, to, async () => {
      const facet = doors(e.SCOPE, s);
      expect(await facet.attachmentTextRecord(fourth, indexed('walrus written late'))).toBe(true);
      expect(await facet.attachmentTextRecord(ids[0]!, indexed('walrus changed late'))).toBe(true);
      expect(await facet.attachmentRemoveReply(ids[1]!, owner, t, s)).toMatchObject({ value: { entity: { entityId: 'a' } } });
    });
    const sealed = await copyAndSeal({ scopeId: s, tenantId: t, from, to, toClass: 'object', fence: claimed.fence, holdCallsMs: 5_000 });
    expect([ran(), sealed.attempt]).toEqual([true, 1]);
    expect(calls.slice(calls.indexOf('hold'), calls.indexOf('release') + 1)).toEqual(['hold', 'source check reads no text', 'target check reads no text', 'release']);
    expect(calls).not.toContain('window takes');
    expect(textOf((await objectFormText(s)).text)).toEqual([
      { attachment_id: ids[0], status: 'indexed', body: 'walrus changed late' },
      { attachment_id: ids[2], status: 'indexed', body: 'zebrafish report number 2' },
      { attachment_id: fourth, status: 'indexed', body: 'walrus written late' },
    ]);
    expect(await indexFinds(e.OBJECT_SCOPE, s, 'walrus')).toEqual([ids[0], fourth].sort());
    expect(await indexFinds(e.OBJECT_SCOPE, s, 'zebrafish')).toEqual([ids[2]]);
  });

  it('refuses a load whose text differs from its source at the drained round, before the hold, the source whole', async () => {
    const { t, s, ids } = await scopeWithAttachments();
    const from = bound(side(e.OBJECT_SCOPE, s));
    const to = bound(side(e.SCOPE, s));
    const { calls } = watched(from, to, async () => {
      await doors(e.OBJECT_SCOPE, s).attachmentTextRecord(ids[0]!, indexed('walrus changed late'));
    });
    // A target that applies the rounds' rows and drops their text.
    const apply = to.applyLoadedChanges.bind(to);
    to.applyLoadedChanges = (stageId, round, tables, { attachmentText: _dropped, ...opts } = {}) => apply(stageId, round, tables, opts);
    await expect(copyAndSeal({ scopeId: s, tenantId: t, from, to, toClass: 'supervised', holdCallsMs: 5_000 }))
      .rejects.toThrow(/the load's attachment text does not match its source at revision \d+ \(indexed 3, \d+ bytes→indexed 3, \d+ bytes\)/);
    expect(calls).not.toContain('hold');
    expect((await sideText(e.OBJECT_SCOPE, s))[0]).toEqual({ attachment_id: ids[0], status: 'indexed', body: 'walrus changed late' });
  });

  it('copies again when the text is written under the hold, after the last round, so the seal never takes text older than the source', async () => {
    const { t, s, ids } = await scopeWithAttachments();
    const to = bound(side(e.SCOPE, s));
    const take = to.takeScopeWorkState.bind(to);
    let written = false;
    to.takeScopeWorkState = async (...args) => {
      if (!written) {
        written = true;
        await runInDurableObject(objectStub(s), (instance) => {
          (instance as unknown as { sql: { exec(q: string, ...a: unknown[]): unknown } }).sql.exec(
            "UPDATE _substrat_search__attachment_text SET body = 'walrus under the hold' WHERE attachment_id = ?", ids[0],
          );
        });
      }
      return take(...args);
    };
    const sealed = await copyAndSeal({ scopeId: s, tenantId: t, from: side(e.OBJECT_SCOPE, s), to, toClass: 'supervised', holdCallsMs: 5_000 });
    expect([written, sealed.attempt]).toEqual([true, 2]);
    await setClass(s, 'supervised');
    expect((await sideText(e.SCOPE, s))[0]).toEqual({ attachment_id: ids[0], status: 'indexed', body: 'walrus under the hold' });
    expect(await search(e.SCOPE, t, s, 'walrus')).toEqual([ids[0]]);
  });

  it('pauses between the pages of text before the hold, goes on from the last one the target took, and a text written in the pause arrives by the rounds', async () => {
    // Each body is over the page bound, so each text row is a page of its own, and every boundary is spent.
    const { t, s, ids } = await scopeWithAttachments({ bodyPad: 2_100 });
    const before = await objectFormText(s);
    let progress: FacetMoveCopyProgress | undefined;
    const carried: string[] = [];
    const seen: string[] = [];
    for (let run = 0; ; run++) {
      expect(run).toBeLessThan(100);
      const from = bound(side(e.OBJECT_SCOPE, s));
      const to = bound(side(e.SCOPE, s));
      const { calls } = watched(from, to);
      try {
        await copyAndSeal({
          scopeId: s, tenantId: t, from, to, toClass: 'supervised',
          maxBytes: 2_048, keepCopying: () => false, holdCallsMs: 5_000, ...(progress ? { resume: progress } : {}),
        });
        seen.push(...calls);
        break;
      } catch (err) {
        seen.push(...calls);
        if (!(err instanceof FacetMovePaused)) throw err;
        progress = err.progress;
        if (progress.text) carried.push('after' in progress.text ? progress.text.after : 'done');
        // In the pause after the first page, the row that page carried is written again on the source.
        if (carried.length === 1 && progress.text && 'after' in progress.text) {
          expect(progress.loaded).toBeUndefined();
          await doors(e.OBJECT_SCOPE, s).attachmentTextRecord(ids[0]!, indexed('walrus in the pause'));
        }
      }
    }
    expect(carried.slice(0, 3)).toEqual([ids[0], ids[1], 'done']);
    expect(new Set(carried.slice(2))).toEqual(new Set(['done']));
    expect(seen.filter((c) => c === 'load takes')).toHaveLength(3);
    expect(seen).not.toContain('window takes');
    expect(seen.slice(seen.indexOf('hold'), seen.indexOf('release') + 1)).toEqual(['hold', 'source check reads no text', 'target check reads no text', 'release']);
    await setClass(s, 'supervised');
    expect((await sideText(e.SCOPE, s)).map((r) => r.body?.trimEnd())).toEqual(['walrus in the pause', 'zebrafish report number 1', 'zebrafish report number 2']);
    expect(await search(e.SCOPE, t, s, 'walrus')).toEqual([ids[0]]);
    expect(await jobRunsIn(e.SCOPE, s)).toBe(before.jobRuns);
  });

  it('refuses a round that carries a text row the load cannot take, and the move copies again', async () => {
    const { t, s, ids } = await scopeWithAttachments();
    const to = bound(side(e.SCOPE, s));
    const apply = to.applyLoadedChanges.bind(to);
    let lost = 0;
    // The first round carries one text row whose attachment the load does not hold, as a copy that lost it would.
    to.applyLoadedChanges = (stageId, round, tables, opts = {}) => {
      if (lost++ > 0) return apply(stageId, round, tables, opts);
      const row = {
        rid: 1_000_000, attachmentId: ulid(), status: 'indexed' as const, extractor: 'text', body: 'walrus lost',
        bodyBytes: 11, truncated: false, detail: null, updatedAt: new Date().toISOString(),
      };
      return apply(stageId, round, tables, { ...opts, attachmentText: { rows: [row], deleted: [] } });
    };
    const sealed = await copyAndSeal({ scopeId: s, tenantId: t, from: side(e.OBJECT_SCOPE, s), to, toClass: 'supervised' });
    expect(sealed.attempt).toBe(2);
    await setClass(s, 'supervised');
    expect((await sideText(e.SCOPE, s)).map((r) => r.attachment_id)).toEqual(ids);
  });

  it('cuts a frozen load\'s capture without the attachment text, which nothing would read there, settles it, and carries the text after the load', async () => {
    const { t, s, ids } = await scopeWithAttachments();
    await runInDurableObject(objectStub(s), (_i, state) => {
      state.storage.sql.exec('CREATE TABLE fx_gen (id TEXT PRIMARY KEY, n INTEGER NOT NULL, g INTEGER GENERATED ALWAYS AS (n * 2) STORED)');
      state.storage.sql.exec('CREATE UNIQUE INDEX fx_gen_g ON fx_gen (g)');
    });
    const from = bound(side(e.OBJECT_SCOPE, s));
    const changes = from.exportDumpChanges.bind(from);
    let wrote = false;
    const cuts: { tables: number; bodies: unknown[] }[] = [];
    let final = false;
    from.exportDumpChanges = async (copyId, seq, opts) => {
      if (!wrote) {
        // Before the first batch: a text write and enough rows that the batches, one row each, reach the cut.
        wrote = true;
        await doors(e.OBJECT_SCOPE, s).attachmentTextRecord(ids[0]!, indexed('walrus while frozen'));
        for (let i = 0; i < 14; i++) await (await routed.getScope(owner, t, s)).invoke('facets/touch', { noteId: `n${i}` });
      }
      const reply = await changes(copyId, seq, { ...opts, maxBytes: 1 });
      if (unwrapReply(reply).final) final = true;
      else if (seq >= 10) {
        cuts.push(
          await runInDurableObject(objectStub(s), (_i, state) => {
            const sql = state.storage.sql;
            const tables = (sql.exec(`SELECT name FROM sqlite_master WHERE type = 'table' AND name GLOB '_substrat_capture_cut_*'`).toArray() as { name: string }[]).map((r) => r.name);
            return { tables: tables.length, bodies: tables.flatMap((name) => sql.exec(`SELECT * FROM "${name}"`).toArray().filter((r) => JSON.stringify(r).includes('walrus'))) };
          }),
        );
      }
      return reply;
    };
    const sealed = await copyAndSeal({ scopeId: s, tenantId: t, from, to: side(e.SCOPE, s), toClass: 'supervised' });
    expect([wrote, final, sealed.attempt, typeof sealed.frozen]).toEqual([true, true, 1, 'string']);
    // Cut, and no cut table holds a text body.
    expect(cuts.length).toBeGreaterThan(0);
    expect(cuts.every((c) => c.tables > 0 && c.bodies.length === 0)).toBe(true);
    await setClass(s, 'supervised');
    expect((await sideText(e.SCOPE, s))[0]).toEqual({ attachment_id: ids[0], status: 'indexed', body: 'walrus while frozen' });
    expect(await search(e.SCOPE, t, s, 'walrus')).toEqual([ids[0]]);
  });

  it('counts the text\'s changes against the bound a followed capture holds, and moves by the frozen load past it', async () => {
    const { t, s, ids } = await scopeWithAttachments();
    const from = bound(side(e.OBJECT_SCOPE, s));
    const to = bound(side(e.SCOPE, s));
    const { ran } = watched(from, to, async () => {
      for (const [i, id] of ids.entries()) await doors(e.OBJECT_SCOPE, s).attachmentTextRecord(id, indexed(`walrus ${i}`));
    });
    const sealed = await copyAndSeal({ scopeId: s, tenantId: t, from, to, toClass: 'supervised', followMaxRows: 2 });
    expect(ran()).toBe(true);
    expect(sealed).toMatchObject({ attempt: 2, frozen: "the source's capture logged more rows than a move follows" });
    await setClass(s, 'supervised');
    expect((await sideText(e.SCOPE, s)).map((r) => r.body)).toEqual(['walrus 0', 'walrus 1', 'walrus 2']);
  });
});
