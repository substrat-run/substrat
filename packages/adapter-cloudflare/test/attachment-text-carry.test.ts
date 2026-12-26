import { env, runInDurableObject } from 'cloudflare:test';
import { beforeAll, describe, expect, it } from 'vitest';
import { scopeId, type ScopeDumpTable, type ScopeId } from '@substrat-run/contracts';
import { ATTACHMENT_TEXT_JOB, ATTACHMENT_TEXT_TAKE_MAX_ROWS, ATTACHMENT_TEXT_MODULE, ulid, webCryptoSecretBox } from '@substrat-run/kernel';
import { CloudflareScopeHost } from './test-host.js';
import { warmControlPlane, warmSwitchHolds } from './do-warmup.js';

/**
 * #5260 on workerd: a scope carried onto another script keeps its attachment text. The text tables
 * are in no dump, so the destination's load queued one extraction run per attachment and every text
 * read `pending` until a job driver had re-read the bytes. The carry now reads the source's text
 * pages after the dump and takes them on the destination, which trusts a row only for an attachment
 * of the same digest and queues extraction for every other one. Two namespaces stand for the two
 * scripts, and the scope keeps its id between them, as a real carry's does: a load under another id is
 * a copy, which fails the source's running extraction runs (`settleCopiedWork`) and so is not the case.
 */
const secretBox = webCryptoSecretBox('test-key', new Uint8Array(32).fill(7));
beforeAll(async () => {
  await warmControlPlane(env.CONTROL_PLANE);
  await warmControlPlane(env.SCHED_CONTROL_PLANE);
  await warmSwitchHolds(env.SCHED_SCOPE);
});

const sha = (c: string) => c.repeat(64);
const note: ScopeDumpTable = { name: 'tc_notes', ddl: 'CREATE TABLE tc_notes (id TEXT PRIMARY KEY)', columns: ['id'], rows: [['a']], objects: [] };

type TextRow = { attachment_id: string; status: string; body: string | null };
type Held = { text: TextRow[]; runs: number; running: number; indexed: string[] };

describe('attachment text is carried with a scope onto another script (#5260)', () => {
  /** The script the scope leaves, and the one it is carried onto. */
  let host: CloudflareScopeHost;
  let onto: CloudflareScopeHost;
  beforeAll(() => {
    host = new CloudflareScopeHost({ scope: env.SCOPE, controlPlane: env.CONTROL_PLANE, secretBox });
    onto = new CloudflareScopeHost({ scope: env.SCHED_SCOPE, controlPlane: env.SCHED_CONTROL_PLANE, secretBox });
  });
  const stub = (ns: DurableObjectNamespace, s: ScopeId) => ns.get(ns.idFromName(s));

  /** A scope holding three attachments: two extracted, one still pending with its run in flight. */
  async function source(): Promise<{ s: ScopeId; ids: string[] }> {
    const s = scopeId.parse(ulid());
    await host.restoreScopeLocal(s, [note], { sourceScopeId: s });
    const ids = [ulid(), ulid(), ulid()].sort();
    const now = new Date().toISOString();
    await runInDurableObject(stub(env.SCOPE, s), async (_i, state) => {
      const sql = state.storage.sql;
      ids.forEach((id, i) => {
        sql.exec(
          `INSERT INTO _substrat_attachments (id, entity_type, entity_id, filename, content_type, size, sha256, visibility, created_by, created_at)
           VALUES (?, 'note', 'a', ?, 'text/plain', 10, ?, 'internal', ?, ?)`,
          id, `f${i}.txt`, sha(String(i)), ulid(), now,
        );
        const pending = i === 2;
        sql.exec(
          `INSERT INTO _substrat_search__attachment_text (attachment_id, status, extractor, body, body_bytes, truncated, detail, updated_at)
           VALUES (?, ?, ?, ?, ?, 0, NULL, ?)`,
          id, pending ? 'pending' : 'indexed', pending ? null : 'text', pending ? null : `zebrafish ${i}`, pending ? null : 11, now,
        );
        sql.exec(
          `INSERT INTO _substrat_job_runs (id, module_id, job, instance, payload, subject_id, status, cursor, counters, attempts, last_error, started_at, updated_at, next_attempt_at, ended_at)
           VALUES (?, ?, ?, ?, ?, NULL, ?, NULL, '{}', 0, NULL, ?, ?, NULL, ?)`,
          ulid(), ATTACHMENT_TEXT_MODULE, ATTACHMENT_TEXT_JOB, id, JSON.stringify({ attachmentId: id }),
          pending ? 'running' : 'done', now, now, pending ? null : now,
        );
      });
    });
    return { s, ids };
  }

  /** What the store holds: its text rows, the extraction runs, and the ids its search index finds. */
  const held = (ns: DurableObjectNamespace, s: ScopeId): Promise<Held> =>
    runInDurableObject(stub(ns, s), async (_i, state) => {
      const sql = state.storage.sql;
      const text = sql.exec(`SELECT attachment_id, status, body FROM _substrat_search__attachment_text ORDER BY attachment_id`).toArray() as unknown as TextRow[];
      const runs = Number((sql.exec(`SELECT COUNT(*) AS n FROM _substrat_job_runs WHERE job = ?`, ATTACHMENT_TEXT_JOB).one() as { n: number }).n);
      const running = Number((sql.exec(`SELECT COUNT(*) AS n FROM _substrat_job_runs WHERE job = ? AND status = 'running'`, ATTACHMENT_TEXT_JOB).one() as { n: number }).n);
      const indexed = sql
        .exec(
          `SELECT t.attachment_id FROM _substrat_search__attachments f JOIN _substrat_search__attachment_text t ON t.rid = f.rowid
            WHERE _substrat_search__attachments MATCH 'zebrafish' ORDER BY t.attachment_id`,
        )
        .toArray()
        .map((r) => (r as { attachment_id: string }).attachment_id);
      return { text, runs, running, indexed };
    });

  /** The dump onto `dest`, as the platform's restore sends it; `carries` says the text follows. */
  async function load(from: ScopeId, carries: boolean): Promise<ScopeId> {
    const dest = from;
    await onto.restoreScopeLocal(dest, await host.exportScopeLocal(from), {
      sourceScopeId: from,
      exact: true,
      ...(carries ? { carriesAttachmentText: true } : {}),
    });
    return dest;
  }
  /** Every text page of `from`, taken on `dest` as `finishTextCarry` takes them (`maxBytes` 1: one row a page). */
  async function carry(from: ScopeId, dest: ScopeId) {
    let after: string | null = null;
    let first = true;
    for (;;) {
      const page = await host.exportAttachmentTextPageLocal(from, after, { maxBytes: 1 });
      const out = await onto.takeAttachmentTextLocal(dest, page.rows, { first, last: page.next === null });
      expect(out).toMatchObject({ taken: expect.any(Number) });
      if (page.next === null) return out;
      after = page.next;
      first = false;
    }
  }

  it('without the carry the load leaves every attachment pending, a run each, out of the index (the bug)', async () => {
    const { s } = await source();
    const dest = await load(s, false);
    const after = await held(env.SCHED_SCOPE, dest);
    expect(after.text.map((r) => r.status)).toEqual(['pending', 'pending', 'pending']);
    expect(after.indexed).toEqual([]);
  });

  it('carries the text: searchable at once, and no extraction is queued again', async () => {
    const { s, ids } = await source();
    const before = await held(env.SCOPE, s);
    const dest = await load(s, true);
    // The load itself queued nothing, and dropped no text it could keep: it holds none until the carry.
    expect((await held(env.SCHED_SCOPE, dest)).text).toEqual([]);
    await carry(s, dest);
    const after = await held(env.SCHED_SCOPE, dest);
    expect(after.text).toEqual(before.text);
    // Nothing was queued on top of the source's three runs: the pending one keeps the run the dump brought.
    expect(after.runs).toBe(before.runs);
    // …and it is still the live run: a carry keeps the scope's id, so nothing failed it.
    expect(after.running).toBe(1);
    expect(after.indexed).toEqual(ids.slice(0, 2));
  });

  it('extracts again an attachment whose dumped run finished on the destination before the carry', async () => {
    const { s, ids } = await source();
    const before = await held(env.SCOPE, s);
    const dest = await load(s, true);
    // The destination's own job pass completed the run the dump brought as `running`, before the carry's marker read.
    await runInDurableObject(stub(env.SCHED_SCOPE, dest), async (_i, state) => {
      state.storage.sql.exec(`UPDATE _substrat_job_runs SET status = 'done', ended_at = updated_at WHERE job = ? AND instance = ?`, ATTACHMENT_TEXT_JOB, ids[2]);
    });
    await carry(s, dest);
    const after = await held(env.SCHED_SCOPE, dest);
    // The row the source's page put back is pending with nothing coming, so one run is queued for it.
    expect(after.text.map((r) => r.status)).toEqual(before.text.map((r) => r.status));
    expect(after.running).toBe(1);
    expect(after.runs).toBe(before.runs + 1);
  });

  it('re-reads an attachment whose bytes are not the ones the text came from', async () => {
    const { s, ids } = await source();
    const dest = await load(s, true);
    // The destination's attachment holds other bytes than the source's: its digest differs.
    await runInDurableObject(stub(env.SCHED_SCOPE, dest), async (_i, state) => {
      state.storage.sql.exec(`UPDATE _substrat_attachments SET sha256 = ? WHERE id = ?`, sha('e'), ids[0]);
    });
    await carry(s, dest);
    const after = await held(env.SCHED_SCOPE, dest);
    expect(after.text.find((r) => r.attachment_id === ids[0])).toMatchObject({ status: 'pending', body: null });
    expect(after.text.find((r) => r.attachment_id === ids[1])).toMatchObject({ status: 'indexed' });
    // Not in the index until its run has read the bytes; the one that matched is.
    expect(after.indexed).toEqual([ids[1]]);
  });

  it('an interrupted carry leaves no attachment without text or a run once it is ended', async () => {
    const { s, ids } = await source();
    const dest = await load(s, true);
    // One page taken, the rest never read: ended with an empty last take, as a source that stopped does.
    const page = await host.exportAttachmentTextPageLocal(s, null, { maxBytes: 1 });
    expect(page.next).not.toBeNull();
    await onto.takeAttachmentTextLocal(dest, page.rows, { first: true, last: false });
    const ended = await onto.takeAttachmentTextLocal(dest, [], { first: false, last: true });
    expect(ended).toMatchObject({ queued: 2 });
    const after = await held(env.SCHED_SCOPE, dest);
    // Every attachment has a row; the two the carry never reached are queued, a run each on top of the dump's.
    expect(after.text.map((r) => r.attachment_id)).toEqual(ids);
    expect(after.text.map((r) => r.status)).toEqual(['indexed', 'pending', 'pending']);
    // The pending one's run is live, so queueing it coalesces with that run; the other is a new one.
    expect(after.runs).toBe(3 + 1);
  });

  it('a source that served no rows with a digest is extracted again, not trusted', async () => {
    const { s, ids } = await source();
    const dest = await load(s, true);
    const page = await host.exportAttachmentTextPageLocal(s, null);
    const bare = page.rows.map(({ sha256: _, ...row }) => row);
    await onto.takeAttachmentTextLocal(dest, bare, { first: true, last: true });
    const after = await held(env.SCHED_SCOPE, dest);
    expect(after.text.map((r) => r.status)).toEqual(['pending', 'pending', 'pending']);
    expect(after.indexed).toEqual([]);
    expect(after.text.map((r) => r.attachment_id)).toEqual(ids);
  });

  it('refuses a take when the store moved since the marker it was fenced on', async () => {
    const { s } = await source();
    const dest = await load(s, true);
    const marker = { loadStamp: ulid(), revision: '0' };
    expect(await onto.takeAttachmentTextLocal(dest, [], { first: true, last: true, expect: marker })).toEqual({ refused: 'changed' });
  });

  it('takes no more rows in a page than a page can hold', async () => {
    const { s } = await source();
    const dest = await load(s, true);
    const row = (await host.exportAttachmentTextPageLocal(s, null)).rows[0]!;
    await expect(onto.takeAttachmentTextLocal(dest, Array.from({ length: ATTACHMENT_TEXT_TAKE_MAX_ROWS + 1 }, () => row), { first: true, last: true })).rejects.toThrow(/at most/);
    // Nothing was taken or replaced by the refusal.
    expect((await held(env.SCHED_SCOPE, dest)).text).toEqual([]);
  });
});
