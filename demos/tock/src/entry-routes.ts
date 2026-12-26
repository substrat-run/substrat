/**
 * Tock's HTTP routes of its own (#3523, #3378): the module `substrat.entry.routes` names, which the
 * generated entry mounts behind the door and ahead of the declared operations.
 *
 * ## The routes that are not operations
 *
 * `GET /openapi.json` is the API document, which the entry renders at `/api/docs` and serves
 * nowhere else. The node server served it at the root, so it stays there, as ticket0's does.
 *
 * Upload and profile are routes because they touch bytes, which module code cannot. They are the
 * whole reason `tock/profile-run` declares no `http`: the parsing happens here, over bytes the
 * scope stored, never over records a client supplied. The third, count-all, is here for a
 * different reason — invocation size, not bytes: it loops the mounted `tock/count-run` operation,
 * one chunk per scope invocation, until the run reports complete.
 *
 * ## Where the bytes live
 *
 * In the scope's attachment store, on the source the file was delivered to, the one place a
 * deployed vertical keeps files. The run's `storageKey` is `attachments/<id>`. Reading them back
 * is gated by the target's `row:read`, as `tock/read-source-file` is, because the bytes ARE raw
 * rows; storing them needs `run:manage`, as opening the run does.
 *
 * The file is stored as `application/octet-stream` under a name with no extension, so no text
 * extractor accepts it and its rows never reach the attachment search index: that would be a
 * second copy of the personal data `row:read` guards, outside `tock_rows`, which is why this
 * vertical declares nothing searchable. The run keeps the name the file was delivered under.
 *
 * Written against the `RoutesEnv` and `EntryRoutes` the generated entry exports, so this file is
 * compiled with the entry (`tsconfig.worker.json`) and left out of the node program. Tock's routes run in
 * their facet (`substrat.entry.routesFacet`, scope-facets.md §9): `RoutesEnv` holds the two handles alone,
 * so a route reaching one of the script's bindings does not compile, and goes through the door instead.
 */
import type { Hono } from 'hono';
import { substratError } from '@substrat-run/contracts';
import { problemResponse, refuse, refuseStatus } from '@substrat-run/vertical-host';
import { tockOperations } from '../spec/model.js';
import { API_DOCUMENT } from './api.js';
import { contentHashOf, PROFILE_BATCH, parseDeliveredFile, sniffDelimiter, sniffFormat, type ReadPlan } from './ingest.js';
import type { EntryRoutes, RoutesEnv } from './worker.generated.js';

interface Run {
  id: string;
  status: string;
  row_count: number | null;
  complete?: boolean;
}

/** The prefix of a storage key this entry wrote: the rest is the attachment's id. */
const ATTACHMENT_KEY = 'attachments/';

/** The name the bytes are stored under: no extension, so no extractor reads them (above). */
const STORED_NAME = 'delivered-file';

/**
 * The plan the old code hardcoded, for a run recorded before the mapping was stored.
 *
 * A null `format` on a run is not missing data: it says this run predates the mapping being
 * recorded, and every such run was read exactly this way. Reading it back through this
 * constant is how an old run stays profilable without any row being rewritten to claim a
 * choice nobody made.
 */
const LEGACY_PLAN: ReadPlan = { format: 'csv', delimiter: ',', timeField: 'occurred_at', subjectField: 'subject' };

/**
 * `count-run`'s own input minus the id the path carries — so the caller's rules (bot list,
 * threshold, de-duplication) ride count-all exactly as they ride a single pass, parsed by the
 * same schema.
 */
const countAllBody = tockOperations['tock/count-run'].input.omit({ runId: true });

export function mountRoutes(app: Hono<{ Bindings: RoutesEnv }>, { door, stub }: EntryRoutes): void {
  app.get('/openapi.json', (c) => c.json(API_DOCUMENT));

  /**
   * The connections this workspace holds, for the person who may read its reports: the read a route
   * cannot make on its own, since a routes facet has no network. It asks the platform through the door
   * (`door.platform`, scope-facets.md §9), for the routed workspace and no other. The operation is the
   * authorizing act, as for every platform call: a person who may not read reports gets its refusal
   * before anything is asked.
   */
  app.get('/api/connections', async (c) => {
    await (await stub(c)).invoke('tock/list-sources', {});
    const { connections } = await door.platform.listOwnConnections(c);
    return c.json({ connections });
  });

  /**
   * Upload a delivered file and open a run over it.
   *
   * The body is the file. The route hashes it, stores it, reads the period out of it, and calls
   * `tock/receive-run` — so the content hash and the period a run claims are things this side
   * derived rather than things a caller asserted.
   *
   * The permission is still the operation's: this route mints no authority, it just carries bytes
   * to a place `receive-run` can name. An analyst may upload; a viewer gets a 403.
   */
  app.post('/api/sources/:key/upload', async (c) => {
    const scope = await stub(c);
    const bytes = new Uint8Array(await c.req.arrayBuffer());
    if (bytes.byteLength === 0) return problemResponse(c, substratError('validation_failed', 'the upload is empty'));

    const text = new TextDecoder().decode(bytes);

    /**
     * The caller says which columns are structural; the route still decides the FORMAT.
     *
     * Shape is a property of the bytes and is therefore this side's to read, while which column
     * means "when" is a judgement only a person looking at the file can make. Taking the format
     * on trust would let a caller claim `jsonl` for a semicolon CSV and get a file of unreadable
     * lines instead of an error naming the real problem.
     */
    const format = sniffFormat(text);
    const delimiter = format === 'csv' ? sniffDelimiter(text.split(/\r?\n/).find((l) => l.trim() !== '') ?? '') : null;
    const timeField = c.req.query('timeField');
    if (!timeField) return problemResponse(c, substratError('validation_failed', 'name the column carrying the instant (timeField)'));
    const subjectField = c.req.query('subjectField') || null;
    const plan: ReadPlan = { format, delimiter, timeField, subjectField };

    let parsed;
    try {
      parsed = parseDeliveredFile(text, plan);
    } catch (e) {
      // A file we cannot read is a 400 naming why, never a run left half-open.
      // `refuse`, not `problemResponse`: the message is the file's own wording, and the classifier
      // reads platform-fault phrases ("transient error") in a message before it reads the code.
      return refuse(c, 'validation_failed', (e as Error).message);
    }

    const sourceKey = c.req.param('key');
    const stored = await (await door.attachments(c)).upload({
      entity: { entityType: 'source', entityId: sourceKey },
      filename: STORED_NAME,
      contentType: 'application/octet-stream',
      visibility: 'internal',
      body: bytes,
    });

    const run = await scope.invoke<Run>('tock/receive-run', {
      sourceKey,
      filename: c.req.query('filename') ?? 'upload.csv',
      byteSize: bytes.byteLength,
      contentHash: await contentHashOf(bytes),
      storageKey: `${ATTACHMENT_KEY}${stored.id}`,
      format,
      delimiter,
      timeField,
      subjectField,
      periodFrom: parsed.periodFrom,
      periodTo: parsed.periodTo,
    });
    return c.json({ run, records: parsed.records.length, malformed: parsed.malformed }, 201);
  });

  /**
   * Read the stored bytes back and profile the run from them.
   *
   * Re-reads from the store rather than reusing anything from the upload request: the claim this
   * design makes is that the numbers come from the file the scope holds, and holding onto a parse
   * from an earlier request would quietly weaken it to "the numbers come from whatever arrived
   * that one time".
   *
   * Batched, and the last batch says so — that is what moves the run to `profiled`.
   */
  app.post('/api/runs/:runId/profile', async (c) => {
    const scope = await stub(c);
    const runId = c.req.param('runId');

    // `read-source-file` is `row:read`, and deliberately so: the bytes ARE raw rows. A caller who
    // may not read the rows may not drive this either.
    const stored = await scope.invoke<{ storage_key: string; content_hash: string }>('tock/read-source-file', { runId });
    const opened = await scope.invoke<{
      format: 'csv' | 'jsonl' | null;
      delimiter: string | null;
      time_field: string | null;
      subject_field: string | null;
    }>('tock/get-run', { runId });

    // `receive-run` takes `storageKey` from its caller, so the key is read as a name this entry
    // wrote, or refused: anything else names no file this scope holds.
    if (!stored.storage_key.startsWith(ATTACHMENT_KEY))
      return problemResponse(c, substratError('validation_failed', 'the run names a stored file this workspace does not hold'));
    const file = await (await door.attachments(c)).open(stored.storage_key.slice(ATTACHMENT_KEY.length));
    if (!file) return problemResponse(c, substratError('not_found', 'the file this run was opened over is no longer stored'));

    const seen = await contentHashOf(file.body);
    if (seen !== stored.content_hash)
      // The stored bytes are not the bytes the run was opened over. Counting them would put a
      // number under a provenance that does not describe it.
      //
      // Neither digest is echoed: this response is reachable by a caller who chose the key, so
      // printing what was found there would turn a mismatch into a way to fingerprint a file the
      // caller cannot otherwise read.
      return problemResponse(c, substratError('conflict', "the stored file does not match this run's content hash"));

    // The run's own plan, or the legacy one when it recorded none.
    const plan: ReadPlan =
      opened.format === null
        ? LEGACY_PLAN
        : {
            format: opened.format,
            delimiter: opened.delimiter,
            timeField: opened.time_field ?? '',
            subjectField: opened.subject_field,
          };
    const parsed = parseDeliveredFile(new TextDecoder().decode(file.body), plan);
    let run: Run | undefined;
    for (let i = 0; i < parsed.records.length; i += PROFILE_BATCH) {
      const batch = parsed.records.slice(i, i + PROFILE_BATCH);
      run = await scope.invoke<Run>('tock/profile-run', {
        runId,
        batch,
        final: i + PROFILE_BATCH >= parsed.records.length,
      });
    }
    return c.json({ run, records: parsed.records.length, malformed: parsed.malformed });
  });

  /**
   * Count a run to completion, one chunk per invocation.
   *
   * The operation folds in a bounded number of rows and says whether more remain; this is the
   * loop that keeps asking, for the same reason the profile loop exists — an operation runs inside
   * one scope invocation and a large run does not fit in one.
   *
   * The mounted `POST /runs/{runId}/count` still exists and still counts ONE chunk, which is the
   * honest surface: a caller that wants the whole run asks for it here. The rules are handed to
   * EVERY pass: the operation upserts them per run, so repeating them is idempotent, and a loop
   * that passed them once would leave a caller who drove the chunks by hand with a different
   * provenance from one who did not.
   */
  app.post('/api/runs/:runId/count-all', async (c) => {
    const scope = await stub(c);
    const runId = c.req.param('runId');
    const parsed = countAllBody.safeParse(await c.req.json().catch(() => ({})));
    if (!parsed.success) return problemResponse(c, parsed.error);
    let passes = 0;
    let run: { status: string; complete?: boolean } | undefined;
    do {
      run = await scope.invoke<{ status: string; complete?: boolean }>('tock/count-run', { runId, ...parsed.data });
      passes += 1;
      // A guard rather than a limit: a `complete` that never turns true would otherwise spin.
      if (passes > 10_000) return refuseStatus(c, 500, 'counting did not finish');
    } while (run.complete === false);
    return c.json({ run, passes });
  });
}
