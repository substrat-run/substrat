/**
 * Documents in one Teams channel's folder (#2101) — event-dispatched writes, delta-synced reads.
 *
 * Every standard channel's Files tab is a folder in its team site's default document library. The
 * tenant grants this app the site (`Sites.Selected`); a **binding** narrows that to one folder for
 * one scope, and everything here stays inside it (`fence.ts`).
 *
 * - **The binding** (`bindMicrosoft365Scope`) names the folder by its drive path, resolves it to
 *   the folder's item id once, and keeps the id. From then on the folder is the id: renaming or
 *   moving the folder inside the library keeps the binding; deleting it, or moving it out of the
 *   library, makes the binding refuse ("folder missing") rather than fall back to the library root.
 * - **Writes** are the Scrive pattern: a vertical emits `MICROSOFT365_FILES_EVENT` naming
 *   attachments and a target, the dispatch streams them with `conn.openAttachmentStream` and uploads them,
 *   and a ledger row keyed on the event id makes a redelivery skip what landed.
 * - **Reads** are a sync, the Planima pattern: module code cannot fetch, so the sweep follows the
 *   drive's `/delta` feed, keeps only what is in the folder, and lands each change through the
 *   vertical's own operation as the connection. Bytes land as attachments on the entity that
 *   operation names.
 *
 * **What is outside the folder is never kept.** Delta runs on the library root, so a pass sees
 * metadata of items the binding does not cover. Those are held in memory for the length of one
 * pass, to decide what is inside, and never written to connector state, a payload, a log line or
 * an error.
 */
import {
  CONNECTOR_ATTACHMENT_BUFFERED_MAX_BYTES,
  FILE_SOURCE_MAX_FILES_PER_WRITE,
  FILE_SOURCE_MAX_FILE_BYTES,
  FILE_SOURCE_MAX_WRITE_BYTES,
  fileSourceChange,
  fileSourceUpsertAnswer,
  fileSourceWriteRequest,
  scopeId as scopeIdSchema,
  substratError,
  tenantId as tenantIdSchema,
  type DomainEvent,
  type FileSourceChange,
  type FileSourceWriteRequest,
} from '@substrat-run/contracts';
import {
  connectorUploadBody,
  type ConnectionContext,
  type ConnectorOptions,
  type OpenedAttachmentStream,
  type SizedByteStream,
} from '@substrat-run/kernel';
import {
  MICROSOFT365_PROVIDER,
  nowOf,
  recordedMicrosoft365,
  signedInGraph,
  type OpenedMicrosoft365,
  signedInGraphWith,
  type Microsoft365BindDoor,
  type Microsoft365ConnectionDoor,
  type Microsoft365Delivery,
  type Microsoft365Options,
} from './connection.js';
import { microsoft365Secret } from './credential.js';
import { fencedPath, fencedSegment } from './fence.js';
import { QuickXorHash } from './quickxor.js';
import {
  GraphError,
  childrenPage,
  contentOf,
  deltaPage,
  folderAtPath,
  itemById,
  itemUnder,
  writeUnder,
  type DriveItem,
  type GraphClient,
} from './graph.js';
import { normalizeSiteUrl } from './site.js';

// ── the public contract ──────────────────────────────────────────────────────

/** The event a vertical emits to put files in its bound channel folder. */
export const MICROSOFT365_FILES_EVENT = 'microsoft365.channel-files-requested';

/** The most files one event may carry. */
export const MAX_FILES_PER_EVENT = FILE_SOURCE_MAX_FILES_PER_WRITE;
/** The largest file either direction moves. A bigger one is refused on write, and lands without bytes on read. */
export const MAX_FILE_BYTES = FILE_SOURCE_MAX_FILE_BYTES;
/** The most bytes one write event may move, all its files together. */
export const MAX_EVENT_BYTES = FILE_SOURCE_MAX_WRITE_BYTES;

/**
 * The payload of {@link MICROSOFT365_FILES_EVENT}: the provider-neutral {@link fileSourceWriteRequest},
 * under this connector's name. It is the same schema object, not a copy, so a vertical that built
 * its event against either name is read by the dispatch as written.
 */
export const microsoft365FilesRequested = fileSourceWriteRequest;
export type Microsoft365FilesRequested = FileSourceWriteRequest;

/**
 * What the sync lands through the binding's operation: the provider-neutral {@link fileSourceChange},
 * under this connector's name. `path` is relative to the channel folder; `deleted` is a deletion in
 * Teams. See the neutral schema for the change kinds and what each promises.
 */
export const microsoft365ChannelChange = fileSourceChange;
export type Microsoft365ChannelChange = FileSourceChange;

// ── the binding ──────────────────────────────────────────────────────────────

const KEY = 'microsoft365:';
const BINDING_PREFIX = `${KEY}binding:`;
const bindingKey = (scope: string) => `${BINDING_PREFIX}${scope}`;
/** Per in-folder item. Keyed by the folder's id too, so re-binding to another folder starts clean. */
const itemPrefix = (b: Pick<Microsoft365Binding, 'scopeId' | 'folderItemId'>) => `${KEY}item:${b.scopeId}:${b.folderItemId}:`;
const writeKey = (eventId: string) => `${KEY}write:${eventId}`;

export interface Microsoft365Binding {
  scopeId: string;
  tenantId: string;
  vertical: string;
  /** The vertical's operation each change lands through, e.g. `'documents/land-channel-change'`. */
  operation: string;
  /** The permission that operation checks, held by the connection on the scope. */
  permission: string;
  /** The folder's drive path as it was bound, relative to the library root. */
  folder: string;
  driveId: string;
  /** The folder's item id — what the fence is anchored to from bind on. */
  folderItemId: string;
  boundAt: string;
  /** Where the next pass reads the change feed from; absent until the first full pass landed. */
  deltaLink?: string;
  /**
   * A pass in progress: the page to read next (`null` = the start of a full enumeration), saved
   * after every landed page, so a pass longer than one call — or one cut off by a crash — resumes
   * there instead of starting over.
   */
  pass?: SyncPass;
  /**
   * `unplaced` counts held items the last pass could not look up for a reason that will not pass
   * by itself (the drive refuses the item, or a folder above it): they are kept, never deleted, and
   * looked up again on later passes up to {@link MAX_UNPLACED_ATTEMPTS} times. A count only.
   */
  lastSync?: { syncedAt: string; changes: number; unplaced?: number };
  /** Set when the folder is gone; the binding refuses until it is bound again. */
  folderMissing?: { since: string };
}

interface SyncPass {
  id: string;
  /** A full enumeration: what it never presents may be gone, which is checked when it ends. */
  full: boolean;
  next: string | null;
  startedAt: string;
  changes: number;
  /**
   * The feed has been read to its end: held items it did not account for are being checked against
   * the drive, one by one, before anything about them lands. `deltaLink` is saved only once the
   * queue is empty. In-folder item ids only.
   */
  verify?: { deltaLink: string; queue: string[]; collectUnseen?: boolean; unplaced?: string[] };
  /**
   * Held items a page showed outside the folder without showing why: their new parent is in
   * neither the page nor the held state. It may be a folder a later page presents, so nothing lands
   * for them until the end of the pass checks them (`verify`). In-folder item ids only.
   */
  pending?: string[];
  /**
   * Folders newly inside whose children still have to be read — moved in from outside (the feed
   * presents a moved folder alone), or met before their children on a full pass. Read a page at a
   * time under the same budget as the feed; `next` is the head folder's next page. In-folder ids.
   */
  walk?: { queue: string[]; next: string | null };
}

interface ItemEntry {
  parentId: string;
  name: string;
  kind: 'file' | 'folder';
  path: string;
  cTag: string | null;
  eTag: string | null;
  attachmentId: string | null;
  /** The last pass that presented this item — how a full pass finds what it never saw. */
  seenIn?: string;
  /** How many lookups of this item were refused in a way that does not pass by itself. */
  unplaced?: number;
  /**
   * Set when this file's bytes could not be landed because the serving deployment cannot take a file
   * this large yet (#2538). The item is held and reported, and its bytes are tried again the next time
   * the drive presents it.
   */
  skipped?: string;
  /** The pass that last tried and failed to land this file's bytes, so one pass tries once. */
  skippedIn?: string;
}

/** Why a file's bytes were not landed when the deployment predates the streamed upload route. */
export const SKIPPED_NEEDS_REDEPLOY = 'the deployment serving this scope must be re-pushed to take a file this large';

/** The streamed route's own "this deployment does not have me" answer: the platform client's 501. */
const needsRedeploy = (e: unknown): boolean => typeof e === 'object' && e !== null && (e as { status?: unknown }).status === 501;

/** A channel folder as Graph resolved it: its drive path, the drive, and the folder's item id. */
export interface Microsoft365Folder {
  folder: string;
  driveId: string;
  folderItemId: string;
}

/**
 * The provider half of a bind, which the `bind` role of the call contract serves (#3377): sign in as
 * the connection and resolve the folder's drive path to its drive and item id in the connection's
 * SharePoint site. Refuses a connection that names no site, a folder that does not resolve, an item
 * that is not a folder, and the library root. Writes nothing.
 */
export async function resolveMicrosoft365Folder(conn: OpenedMicrosoft365, folder: string, options: Microsoft365Options): Promise<Microsoft365Folder> {
  const segments = folderSegments(folder);
  const siteUrl = conn.secret.siteUrl;
  if (!siteUrl) {
    throw substratError('conflict', 'this Microsoft 365 connection names no SharePoint site — add the site to the connection, then bind');
  }
  const site = normalizeSiteUrl(siteUrl);
  if (!site.ok) throw substratError('conflict', site.error);
  const client = await signedInGraph(conn, options);
  let item: DriveItem;
  try {
    item = await folderAtPath(client, site.siteUrl, segments);
  } catch (e) {
    if (e instanceof GraphError && e.status === 404) {
      throw substratError('conflict', `no folder at '${segments.join('/')}' in the site's document library`);
    }
    throw e;
  }
  if (!item.folder || item.root) {
    throw substratError('conflict', `'${segments.join('/')}' is not a folder in the document library`);
  }
  const driveId = item.parentReference?.driveId;
  if (!driveId) throw new Error('Graph did not say which drive the folder is in');
  return { folder: segments.join('/'), driveId, folderItemId: item.id };
}

/**
 * Declare that a connection syncs one scope with one channel folder.
 *
 * Refuses a folder that does not resolve, an item that is not a folder, the library root, and a
 * connection that does not hold the operation's permission on the scope — so a sweep can never be
 * configured to read the folder and then fail to land it. The folder is resolved by the door
 * (`Microsoft365BindDoor.folder`): the platform's `bind` call, served by {@link resolveMicrosoft365Folder}.
 */
export async function bindMicrosoft365Scope(
  door: Microsoft365BindDoor,
  input: {
    connectionId: string;
    tenantId: string;
    scopeId: string;
    vertical: string;
    operation: string;
    permission: string;
    folder: string;
  },
  options: Microsoft365Options,
): Promise<Microsoft365Binding> {
  const tenantId = tenantIdSchema.parse(input.tenantId);
  const scopeId = scopeIdSchema.parse(input.scopeId);
  const segments = folderSegments(input.folder);
  if (!(await door.holds({ tenantId, scopeId, permission: input.permission }))) {
    throw new Error(
      `connection ${input.connectionId} does not hold '${input.permission}' on scope ${input.scopeId} — ` +
        `a sweep would read the folder and then fail to land it. Grant it first, then bind.`,
    );
  }
  const { driveId, folderItemId } = await door.folder(segments.join('/'));

  const binding: Microsoft365Binding = {
    scopeId: input.scopeId,
    tenantId: input.tenantId,
    vertical: input.vertical,
    operation: input.operation,
    permission: input.permission,
    folder: segments.join('/'),
    driveId,
    folderItemId,
    boundAt: nowOf(options).toISOString(),
  };
  // The same folder bound again keeps its cursor, so a re-bind does not re-land the folder —
  // unless the drive refused lookups of items it holds. Then a re-bind is the operator's "try those
  // again": their refusal counts are cleared and the next pass re-reads the library in full, which
  // looks each of them up afresh. Unchanged items still land nothing.
  const prior = await readBinding(door.state, input.scopeId);
  if (prior && prior.folderItemId === binding.folderItemId && prior.driveId === binding.driveId) {
    const prefix = itemPrefix(binding);
    const refused = (await door.state.list(prefix)).filter(
      (r) => r.value && typeof r.value === 'object' && ((r.value as ItemEntry).unplaced ?? 0) > 0,
    );
    for (const r of refused) await door.state.put(r.key, { ...(r.value as ItemEntry), unplaced: 0 });
    if (!refused.length) {
      if (prior.deltaLink) binding.deltaLink = prior.deltaLink;
      if (prior.pass) binding.pass = prior.pass;
    }
    if (prior.lastSync) binding.lastSync = prior.lastSync;
  }
  await door.state.put(bindingKey(input.scopeId), binding);
  return binding;
}

/** A bound folder's drive path, held to the fence's grammar; never the library root. */
function folderSegments(folder: string): string[] {
  const trimmed = folder.replace(/^\/+|\/+$/g, '');
  if (!trimmed) throw substratError('validation_failed', 'a binding names a folder; the library root is not one');
  try {
    return fencedPath(trimmed);
  } catch (e) {
    throw substratError('validation_failed', e instanceof Error ? e.message : String(e));
  }
}

export async function listMicrosoft365Bindings(state: ConnectionContext['state']): Promise<Microsoft365Binding[]> {
  const rows = await state.list(BINDING_PREFIX);
  return rows.filter((r) => r.value !== null && typeof r.value === 'object').map((r) => r.value as Microsoft365Binding);
}

/** Stop syncing a scope (a tombstone: connector state has no delete). */
export async function unbindMicrosoft365Scope(state: ConnectionContext['state'], scopeId: string): Promise<void> {
  await state.put(bindingKey(scopeId), null);
}

async function readBinding(state: Pick<ConnectionContext['state'], 'get'>, scopeId: string) {
  const value = await state.get(bindingKey(scopeId));
  return value && typeof value === 'object' ? (value as Microsoft365Binding) : undefined;
}

// ── writes ───────────────────────────────────────────────────────────────────

/** The write ledger row for one event. `pending` is written before the first upload. */
interface WriteLedger {
  status: 'pending' | 'done';
  startedAt: string;
  files: { attachmentId: string; itemId: string; name: string }[];
}

/**
 * The dispatch: put each named attachment in the bound folder.
 *
 * **Idempotency.** A ledger row keyed on the event id is written `pending` before the first upload
 * and updated after each file, so a redelivery skips every file that landed. What remains is the
 * window between a successful upload and the ledger write after it:
 *
 * - `replace` re-uploads the same bytes over the same name — the same file either way.
 * - `fail` and `rename` upload with Graph's `fail`, so a retry meets the file its earlier attempt
 *   wrote as a conflict. On a redelivery (the row was already `pending`) a conflicting item is
 *   adopted as that attempt's only when it IS these bytes: THIS app created it, and its size and
 *   QuickXorHash are the attachment's. Anything else is a conflict — `fail` reports it, and
 *   `rename` moves on to its own name.
 * - `rename` never asks Graph to pick a name. On a conflict it writes `name (xxxxxxxx).ext`, the
 *   suffix derived from the event and the attachment, so a retry aims at the same second name and
 *   the adoption above applies to it too. Only if that name is also taken by something else does
 *   the write fail.
 *
 * The residual is the other direction: SharePoint rewrites some files as it stores them (Office
 * documents get their properties updated), so the item a lost answer left may no longer hash to
 * the bytes sent. Then `fail` reports a conflict and `rename` writes a second copy under its own
 * name. Adopting on anything weaker than the content would take another event's file instead.
 */
/**
 * A files request, judged: the caps (in the parse, on the declared sizes) and the fence, before
 * anything else, so a refused event costs no read, no Graph call and no ledger row. The platform asks
 * it before it opens the delivery's connection, for the same reason. Throws on a refused one.
 */
export function microsoft365FilesRequestOf(event: Pick<DomainEvent, 'payload'>): { payload: Microsoft365FilesRequested; directory: string[] } {
  const payload = microsoft365FilesRequested.parse(event.payload);
  const directory = fencedPath(payload.directory, { allowEmpty: true });
  for (const f of payload.files) if (f.name !== undefined) fencedSegment(f.name);
  return { payload, directory };
}

export function microsoft365FilesConnector(options: Microsoft365Options): (ctx: Microsoft365Delivery, event: DomainEvent) => Promise<void> {
  return async (ctx, event: DomainEvent) => {
    const { payload, directory } = microsoft365FilesRequestOf(event);

    const conn = ctx;
    const binding = await readBinding(ctx.state, ctx.scopeId);
    if (!binding) throw new Error(`no channel folder is bound for scope ${ctx.scopeId} on this connection`);
    if (binding.folderMissing) throw folderMissingError();

    const key = writeKey(event.id);
    const prior = (await ctx.state.get(key)) as WriteLedger | undefined;
    if (prior?.status === 'done') return;
    const ledger: WriteLedger = prior ?? { status: 'pending', startedAt: nowOf(options).toISOString(), files: [] };
    if (!prior) await ctx.state.put(key, ledger);
    const redelivery = prior !== undefined;

    const secret = microsoft365Secret.parse(conn.secret);
    const client = await signedInGraphWith(conn.fetch, secret, options);
    // One file at a time: opened, uploaded, recorded, and let go before the next is read, so a
    // delivery holds at most one file's bytes, and of a file over the simple-upload size only one
    // session chunk (#2514). The caps were checked on the declared sizes above; a file refused here
    // leaves the ones before it written, and the ledger says which.
    for (const f of payload.files) {
      if (ledger.files.some((done) => done.attachmentId === f.attachmentId)) continue;
      // Each read is a fresh stream, held to the record (its size here, its sha256 as it flows). A
      // stream error means the bytes so far are unverified: `writeUnder` never commits them, and
      // cancels a session they went into. The first read is the one the upload uses; a conflict that
      // needs the bytes again (the adopt check, rename's second name) opens another.
      const read = async (): Promise<OpenedAttachmentStream> => {
        const opened = await conn.openAttachmentStream(f.attachmentId);
        if (!opened) throw new Error(`attachment ${f.attachmentId} is not one this event's entity holds`);
        if (opened.record.size !== f.size || opened.body.length !== f.size) {
          await opened.body.stream.getReader().cancel().catch(() => {});
          throw new Error(`attachment ${f.attachmentId} is not the ${f.size} bytes the event declared`);
        }
        return opened;
      };
      let first: OpenedAttachmentStream | undefined = await read();
      const take = async () => {
        const opened = first ?? (await read());
        first = undefined;
        return opened.body;
      };
      try {
        const name = f.name ?? first.record.filename;
        fencedSegment(name);
        const written = await writeOne(client, binding, {
          directory,
          file: { name, body: take, contentType: first.contentType },
          conflict: payload.conflict,
          adopt: redelivery ? { clientId: secret.clientId, size: f.size, quickXorHash: async () => quickXorOf(await take()) } : null,
          suffix: await suffixOf(event.id, f.attachmentId),
        });
        ledger.files.push({ attachmentId: f.attachmentId, itemId: written.id, name: written.name ?? name });
      } finally {
        // A first read nothing took (a refusal before any upload) is let go, not left holding the object.
        if (first) await first.body.stream.getReader().cancel().catch(() => {});
      }
      await ctx.state.put(key, ledger);
    }
    await ctx.state.put(key, { ...ledger, status: 'done' });
  };
}

/** A stream's QuickXorHash, folded as it passes; only the 160-byte state is held. */
async function quickXorOf(body: SizedByteStream): Promise<string> {
  const hash = new QuickXorHash();
  const reader = body.stream.getReader();
  for (;;) {
    const next = await reader.read();
    if (next.done) return hash.digest();
    if (next.value) hash.update(next.value);
  }
}

async function writeOne(
  client: GraphClient,
  binding: Microsoft365Binding,
  w: {
    directory: string[];
    /** `body` opens the file's bytes afresh: every upload attempt reads them once. */
    file: { name: string; body: () => Promise<SizedByteStream>; contentType: string };
    conflict: 'replace' | 'rename' | 'fail';
    /** `quickXorHash` reads the bytes again, so it is asked only once the cheap checks have passed. */
    adopt: { clientId: string; size: number; quickXorHash: () => Promise<string> } | null;
    suffix: string;
  },
): Promise<DriveItem> {
  const attempt = async (name: string, conflict: 'replace' | 'fail') => {
    const segments = [...w.directory, name];
    try {
      return await writeUnder(client, {
        driveId: binding.driveId,
        parentId: binding.folderItemId,
        segments,
        body: await w.file.body(),
        contentType: w.file.contentType,
        conflict,
      });
    } catch (e) {
      if (e instanceof GraphError && e.status === 404) {
        throw new Error('Graph found no folder to write into — the channel folder, or a directory under it, does not exist');
      }
      if (!(e instanceof GraphError && e.status === 409) || !w.adopt) throw e;
      // A redelivery meeting a conflict: adopt the file only if it is these bytes, written by this app.
      // The app and the size first: only a file that passes both is worth reading the bytes again for.
      // A refusal while they are read (#2514) is thrown as it came, and nothing is adopted.
      const existing = await itemUnder(client, binding.driveId, binding.folderItemId, segments);
      const stated = existing.file?.hashes?.quickXorHash;
      const candidate = existing.createdBy?.application?.id === w.adopt.clientId && existing.size === w.adopt.size && stated !== undefined;
      if (candidate && stated === (await w.adopt.quickXorHash())) return existing;
      throw e;
    }
  };
  if (w.conflict === 'replace') return attempt(w.file.name, 'replace');
  if (w.conflict === 'fail') return attempt(w.file.name, 'fail');
  try {
    return await attempt(w.file.name, 'fail');
  } catch (e) {
    if (!(e instanceof GraphError && e.status === 409)) throw e;
    return attempt(withSuffix(w.file.name, w.suffix), 'fail');
  }
}

/** `report.pdf` + `1a2b3c4d` → `report (1a2b3c4d).pdf`. */
export function withSuffix(name: string, suffix: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? `${name.slice(0, dot)} (${suffix})${name.slice(dot)}` : `${name} (${suffix})`;
}

async function suffixOf(eventId: string, attachmentId: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${eventId}\n${attachmentId}`));
  return [...new Uint8Array(digest).slice(0, 4)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const folderMissingError = () =>
  new Error('the bound channel folder no longer exists in the document library — bind the scope again');

/** The retry policy the write dispatch is registered with. */
export const MICROSOFT365_FILES_RETRY: ConnectorOptions = { maxAttempts: 8, baseDelayMs: 5_000, maxDelayMs: 900_000, timeoutMs: 120_000 };

/**
 * The one verb of a host the routing declaration uses. Structural, so the connector names no host
 * type: a scope host's `registerConnector` is one.
 */
export interface Microsoft365RoutingHost {
  registerConnector(id: string, eventType: string, handler: () => Promise<never>, options?: ConnectorOptions): void;
}

/**
 * Register for ROUTING ONLY, on a CP-less host: the delivery becomes a `connector:microsoft365`
 * intent and the control plane, which holds the credential, runs the dispatch.
 */
export function declareMicrosoft365FilesConnector(
  host: Microsoft365RoutingHost,
  options: { id?: string; retry?: ConnectorOptions } = {},
): void {
  host.registerConnector(
    options.id ?? MICROSOFT365_PROVIDER,
    MICROSOFT365_FILES_EVENT,
    async () => {
      throw new Error('microsoft365: this host registered the connector for routing only — the dispatching host runs it');
    },
    { ...MICROSOFT365_FILES_RETRY, ...options.retry, provider: MICROSOFT365_PROVIDER },
  );
}


// ── reads: the sync ──────────────────────────────────────────────────────────

export interface Microsoft365SyncResult {
  scopeId: string;
  /** Changes landed by this call. */
  changes: number;
  /** True when the pass is a full enumeration (no cursor yet, or Graph expired it). */
  full: boolean;
  /** Pages of the change feed this call read and landed. */
  pages: number;
  /** False when the pass stopped at its page budget; the next call resumes where it stopped. */
  complete: boolean;
  /** Files held without their bytes by this call, and why (#2538). Retried when the drive next presents them. */
  skipped?: { itemId: string; reason: string }[];
  /**
   * Set when the binding was unbound or bound again while this call ran: the call stopped without
   * writing the binding back, so the operator's change stands.
   */
  superseded?: true;
}

/** How many pages of the change feed one call reads before it stops and leaves the rest to the next. */
export const SYNC_PAGES_PER_CALL = 20;
/** How many items one call reads back from the drive to check an unaccounted-for held item. */
export const SYNC_VERIFY_PER_CALL = 50;
/**
 * How many passes look up a held item the drive keeps refusing (403, a folder above it that cannot
 * be read, a chain too deep) before they stop asking. The item stays held either way: a refusal is
 * not an answer about whether it exists.
 */
export const MAX_UNPLACED_ATTEMPTS = 3;
/**
 * A sync's per-request timeout: long enough for a file at {@link MAX_FILE_BYTES} to download. The
 * connection's 15-second default would time out on the same large file every pass, and the pass
 * would never get past it.
 */
export const SYNC_TIMEOUT_MS = 120_000;

/**
 * Sync ONE bound scope: read the change feed a page at a time, keep what is in the folder, land
 * it, and save where the next page starts — so memory is one page (plus what the binding holds
 * about the folder), and a pass that is cut off resumes from the last landed page.
 *
 * Landing is **at least once**, keyed by `itemId`: a change is landed, then its bytes, then the
 * item state that says so, and a failure between those steps lands the change again on the next
 * call. A vertical's operation upserts by `itemId`, and may see an upsert, or a `content`, twice.
 */
export async function syncMicrosoft365Scope(
  door: Microsoft365ConnectionDoor,
  binding: Microsoft365Binding,
  options: Microsoft365Options & { maxPages?: number; maxVerify?: number },
): Promise<Microsoft365SyncResult> {
  if (binding.folderMissing) throw folderMissingError();
  // Opened where the binding says, and only if it is this connection. The platform bounds each of its
  // requests by SYNC_TIMEOUT_MS, which a file at MAX_FILE_BYTES needs to download.
  const opened = await door.open({ tenantId: binding.tenantId, vertical: binding.vertical, scopeId: binding.scopeId });
  const conn = recordedMicrosoft365(opened);
  const connectionId = conn.id;
  const client = await signedInGraph(conn, options);
  /**
   * Write the binding back — onto what is stored NOW, and only while it is still the binding this
   * call started from. An unbind or a re-bind that happened meanwhile wins: the call stops rather
   * than resurrect the folder the operator moved away from. `false` means it stopped.
   */
  const save = async (patch: Partial<Microsoft365Binding>, opts: { endPass?: boolean } = {}) => {
    const stored = await readBinding(door.state, binding.scopeId);
    if (!stored || stored.boundAt !== binding.boundAt || stored.folderItemId !== binding.folderItemId) return false;
    const next: Microsoft365Binding = { ...stored, ...patch };
    if (opts.endPass) delete next.pass;
    await door.state.put(bindingKey(binding.scopeId), next);
    return true;
  };
  const superseded = (pages: number, changes: number, full: boolean): Microsoft365SyncResult => ({
    scopeId: binding.scopeId,
    changes,
    full,
    pages,
    complete: false,
    superseded: true,
  });

  // The folder first: gone (or no longer a folder in this drive) marks the binding and stops,
  // before the feed is read. Never a fall back to the library root.
  const markMissing = async (): Promise<never> => {
    await save({ folderMissing: { since: nowOf(options).toISOString() } });
    throw folderMissingError();
  };
  try {
    const folder = await itemById(client, binding.driveId, binding.folderItemId);
    if (!folder.folder || folder.deleted || folder.parentReference?.driveId !== binding.driveId) await markMissing();
  } catch (e) {
    if (e instanceof GraphError && e.status === 404) await markMissing();
    throw e;
  }

  const prefix = itemPrefix(binding);
  const index = new Map<string, ItemEntry>();
  for (const row of await door.state.list(prefix)) {
    if (row.value && typeof row.value === 'object') index.set(row.key.slice(prefix.length), row.value as ItemEntry);
  }
  const freshPass = (full: boolean, next: string | null): SyncPass => ({
    id: crypto.randomUUID(),
    full,
    next,
    startedAt: nowOf(options).toISOString(),
    changes: 0,
  });
  let pass = binding.pass ?? freshPass(!binding.deltaLink, binding.deltaLink ?? null);

  const scope = await opened.scope(binding.scopeId);
  let attachments: Awaited<ReturnType<typeof opened.attachments>> | undefined;
  const base = { connectionId };
  const skipped: { itemId: string; reason: string }[] = [];
  const put = async (id: string, entry: ItemEntry | null) => {
    await door.state.put(`${prefix}${id}`, entry);
    if (entry) index.set(id, entry);
    else index.delete(id);
  };
  const land = async (p: Planned) => {
    if (p.change === 'delete') {
      await scope.invoke(
        binding.operation,
        microsoft365ChannelChange.parse({ change: 'delete', ...base, itemId: p.id, kind: p.prior.kind, path: p.prior.path, name: p.prior.name, reason: p.reason }),
      );
      await put(p.id, null);
      return;
    }
    const item = p.item;
    const answer = await scope.invoke(
      binding.operation,
      microsoft365ChannelChange.parse({
        change: 'upsert',
        ...base,
        itemId: item.id,
        kind: p.entry.kind,
        path: p.entry.path,
        name: p.entry.name,
        previousPath: p.prior && p.prior.path !== p.entry.path ? p.prior.path : null,
        size: item.size ?? null,
        contentType: item.file?.mimeType ?? null,
        lastModifiedAt: item.lastModifiedDateTime ?? null,
        webUrl: item.webUrl ?? null,
        content: p.content,
      }),
    );
    const entry: ItemEntry = { ...p.entry, attachmentId: p.prior?.attachmentId ?? null, seenIn: pass.id };
    // A held file stays held through a move or a rename of it or of a folder above it: the marker
    // lives with the item, and only a new attempt (below) or a changed file clears it.
    if (p.content === 'unchanged' && p.prior?.skipped) {
      entry.skipped = p.prior.skipped;
      entry.skippedIn = p.prior.skippedIn;
    }
    if (p.content === 'follows') {
      const target = fileSourceUpsertAnswer.safeParse(answer);
      if (target.success && target.data.entity) {
        const body = await contentOf(client, binding.driveId, item.id, MAX_FILE_BYTES);
        attachments ??= await opened.attachments(binding.scopeId);
        let record: Awaited<ReturnType<NonNullable<typeof attachments>['upload']>> | undefined;
        try {
          record = await attachments.upload({
            entity: target.data.entity,
            filename: p.entry.name,
            contentType: item.file?.mimeType ?? 'application/octet-stream',
            visibility: 'internal',
            // A file over the buffered bound goes by the streamed route (#2538).
            body: connectorUploadBody(body),
          });
        } catch (e) {
          // A deployment without the streamed route cannot take this file until it is re-pushed, and
          // every later pass would meet the same file: hold it without its bytes, say so, and go on.
          // Any other failure is what it was before, a reason to stop the pass and retry the page.
          // Only a file that went by the streamed route can mean that: a 501 on a buffer is something else.
          if (!needsRedeploy(e) || body.byteLength <= CONNECTOR_ATTACHMENT_BUFFERED_MAX_BYTES) throw e;
          entry.skipped = SKIPPED_NEEDS_REDEPLOY;
          entry.skippedIn = pass.id;
          skipped.push({ itemId: item.id, reason: SKIPPED_NEEDS_REDEPLOY });
        }
        if (record) {
          await scope.invoke(
            binding.operation,
            microsoft365ChannelChange.parse({
              change: 'content',
              ...base,
              itemId: item.id,
              kind: 'file',
              path: p.entry.path,
              name: p.entry.name,
              attachment: record,
              replaces: entry.attachmentId,
            }),
          );
          entry.attachmentId = record.id;
        }
      }
    }
    await put(item.id, entry);
  };

  /** Held items under `id`, by the held state, deepest first. */
  const heldUnder = (id: string): string[] => {
    const out: string[] = [];
    const walk = (parent: string) => {
      for (const [child, e] of index) {
        if (e.parentId !== parent) continue;
        walk(child);
        out.push(child);
      }
    };
    walk(id);
    return out;
  };

  /**
   * Where a held item the feed did not account for really is — asked of the drive, item by item,
   * up its parent chain until the chain reaches the folder, a held folder, or the library root.
   * Items read on the way that turn out to be outside are dropped with the answer; nothing about
   * them is kept. Only the item's OWN answer is a deletion — its 404/410, or its own deleted facet.
   * A folder above it that cannot be read says nothing about the item, and neither does any other
   * error: both are thrown, so the pass stops and deletes nothing it could not confirm.
   */
  let gets = 0;
  const locate = async (
    id: string,
    pending: ReadonlySet<string>,
  ): Promise<{ at: 'gone' } | { at: 'outside' } | { at: 'unplaced' } | { at: 'inside'; chain: DriveItem[] }> => {
    const chain: DriveItem[] = [];
    let at = id;
    for (let depth = 0; depth < 64; depth += 1) {
      let item: DriveItem;
      try {
        gets += 1;
        item = await itemById(client, binding.driveId, at);
      } catch (e) {
        if (!(e instanceof GraphError)) throw e;
        if (e.status === 404 || e.status === 410) return depth === 0 ? { at: 'gone' } : { at: 'unplaced' };
        // A refusal that will be the same next time: kept, set aside, and asked again later.
        if (e.status === 400 || e.status === 403) return { at: 'unplaced' };
        throw e; // 401, 429, 5xx: transient or the connection's — stop, delete nothing
      }
      if (item.deleted) return depth === 0 ? { at: 'gone' } : { at: 'unplaced' };
      if (item.parentReference?.driveId && item.parentReference.driveId !== binding.driveId) return { at: 'outside' };
      chain.push(item);
      const parent = item.parentReference?.id;
      if (!parent || item.root) return { at: 'outside' };
      if (parent === binding.folderItemId || (index.has(parent) && !pending.has(parent))) return { at: 'inside', chain };
      at = parent;
    }
    return { at: 'unplaced' }; // deeper than 64 folders
  };

  /**
   * Land what `changed` says, judged against the held state. A held item it shows outside without
   * showing why (its new parent is unknown here) is not landed as moved-out: it is returned to be
   * checked at the end of the pass, since a later page may present it inside. Folders it newly
   * brings inside are returned too, to have their children read.
   */
  const landChanges = async (changed: Map<string, DriveItem>) => {
    const deferred: string[] = [];
    const placed: string[] = [];
    const folders: string[] = [];
    const plan = planChanges(binding.folderItemId, pass.id, changed, index, fenceOf(binding.folderItemId, changed, index)).filter((p) => {
      if (p.change === 'delete' && p.reason === 'moved-out') {
        deferred.push(p.id);
        return false;
      }
      return true;
    });
    for (const p of plan) {
      await land(p);
      if (p.change !== 'upsert') continue;
      placed.push(p.item.id);
      if (p.entry.kind === 'folder' && !p.prior) folders.push(p.item.id);
    }
    changes += plan.length;
    pass = { ...pass, changes: pass.changes + plan.length };
    return { deferred, placed, folders };
  };
  /** Fold one landing's leftovers into the pass: what to check later, and which folders to read. */
  const carry = (r: Awaited<ReturnType<typeof landChanges>>) => {
    const pending = new Set(pass.pending ?? []);
    for (const id of r.deferred) pending.add(id);
    for (const id of r.placed) pending.delete(id);
    const walk = pass.walk ?? { queue: [], next: null };
    pass = {
      ...pass,
      pending: [...pending],
      ...(r.folders.length || pass.walk ? { walk: { ...walk, queue: [...walk.queue, ...r.folders] } } : {}),
    };
    if (pass.verify) {
      const queue = pass.verify.queue.filter((id) => !r.placed.includes(id));
      for (const id of r.deferred) if (!queue.includes(id)) queue.push(id);
      pass = { ...pass, verify: { ...pass.verify, queue } };
    }
  };

  /** On a full pass, mark every held item `changed` presents as seen by it, changed or not. */
  const stamp = async (changed: Map<string, DriveItem>) => {
    if (!pass.full) return;
    for (const id of changed.keys()) {
      const entry = index.get(id);
      if (entry && entry.seenIn !== pass.id) await put(id, { ...entry, seenIn: pass.id });
    }
  };

  const maxPages = options.maxPages ?? SYNC_PAGES_PER_CALL;
  const maxVerify = options.maxVerify ?? SYNC_VERIFY_PER_CALL;
  let pages = 0;
  let changes = 0;
  const incomplete = (): Microsoft365SyncResult => ({ scopeId: binding.scopeId, changes, full: pass.full, pages, complete: false, ...(skipped.length ? { skipped } : {}) });
  // One bounded unit per turn — a page of a folder's children, one item checked, or a page of the
  // feed — each landed and saved before the next, so a call stops anywhere and the next resumes.
  for (;;) {
    if (pass.walk?.queue.length) {
      if (pages >= maxPages) return incomplete();
      const [folder, ...rest] = pass.walk.queue;
      let children: Awaited<ReturnType<typeof childrenPage>>;
      try {
        children = await childrenPage(client, binding.driveId, folder!, pass.walk.next);
      } catch (e) {
        // Gone since it was queued: the feed reports that on its own.
        if (!(e instanceof GraphError && e.status === 404)) throw e;
        children = { items: [], next: null };
      }
      pages += 1;
      const listed = new Map(children.items.map((i) => [i.id, i]));
      const r = await landChanges(listed);
      await stamp(listed);
      pass = { ...pass, walk: children.next ? { queue: [folder!, ...rest], next: children.next } : { queue: rest, next: null } };
      carry(r);
      if (!(await save({ pass }))) return superseded(pages, changes, pass.full);
      continue;
    }

    if (pass.verify?.collectUnseen) {
      // The feed and every walk it caused are done: what a full pass still has not presented is
      // checked with the rest. An enumeration spanning minutes can miss a live item.
      const unseen = [...index.entries()].filter(([, e]) => e.seenIn !== pass.id).map(([id]) => id);
      pass = { ...pass, verify: { deltaLink: pass.verify.deltaLink, queue: [...new Set([...pass.verify.queue, ...unseen])] } };
      if (!(await save({ pass }))) return superseded(pages, changes, pass.full);
    }
    if (pass.verify) {
      const { deltaLink } = pass.verify;
      // Deepest first: an item is answered before the folder that held it, and a folder's answer is
      // never taken for what it held (below).
      const depth = (id: string) => index.get(id)?.path.split('/').length ?? 0;
      const unplaced = new Set(pass.verify.unplaced ?? []);
      const askable = (id: string) => {
        const e = index.get(id);
        return e !== undefined && !unplaced.has(id) && (e.unplaced ?? 0) < MAX_UNPLACED_ATTEMPTS;
      };
      const queue = pass.verify.queue.filter(askable).sort((x, y) => depth(y) - depth(x));
      const next = (q: string[]) => ({ deltaLink, queue: q, ...(unplaced.size ? { unplaced: [...unplaced] } : {}) });
      if (!queue.length) {
        const stillUnplaced = [...index.values()].filter((e) => (e.unplaced ?? 0) > 0).length;
        const saved = await save(
          {
            deltaLink,
            lastSync: { syncedAt: nowOf(options).toISOString(), changes: pass.changes, ...(stillUnplaced ? { unplaced: stillUnplaced } : {}) },
          },
          { endPass: true },
        );
        if (!saved) return superseded(pages, changes, pass.full);
        return { scopeId: binding.scopeId, changes, full: pass.full, pages, complete: true, ...(skipped.length ? { skipped } : {}) };
      }
      if (gets >= maxVerify) {
        pass = { ...pass, verify: next(queue) };
        if (!(await save({ pass }))) return superseded(pages, changes, pass.full);
        return incomplete();
      }
      const id = queue[0]!;
      const found = await locate(id, new Set(queue));
      pass = { ...pass, verify: next(queue.slice(1)) };
      const held = index.get(id)!;
      if (found.at === 'unplaced') {
        // Not an answer about the item: kept, out of this pass so the pass can finish, and counted.
        unplaced.add(id);
        await put(id, { ...held, unplaced: (held.unplaced ?? 0) + 1 });
        pass = { ...pass, verify: next(queue.slice(1)) };
      } else if (found.at === 'inside') {
        // Still in the folder: the feed only failed to say so. Land it where it is, if that moved.
        if (held.unplaced) await put(id, { ...held, unplaced: 0 });
        carry(await landChanges(new Map(found.chain.map((i) => [i.id, i]))));
      } else {
        // A folder that is gone, or moved out, still held items: each is looked up on its own
        // first, and the folder is answered again after them. What it held is never deleted on its
        // word — the held tree is exactly what a missed enumeration leaves stale.
        // Only what can still be asked: an item set aside this pass, or refused too often, is never
        // asked again here, so waiting on it would ask the folder for ever.
        const under = heldUnder(id).filter(askable);
        if (under.length) {
          pass = { ...pass, verify: next([...new Set([...under, ...queue])]) };
        } else {
          // The folder lands on its own answer. Anything it still holds that no lookup could place
          // stays held — never deleted with it — and is asked again on a later pass, if any are left.
          const reason = found.at === 'gone' ? 'deleted' : 'moved-out';
          await land({ change: 'delete', id, prior: index.get(id)!, reason });
          changes += 1;
          pass = { ...pass, changes: pass.changes + 1 };
        }
      }
      if (!(await save({ pass }))) return superseded(pages, changes, pass.full);
      continue;
    }

    if (pages >= maxPages) return incomplete();
    let page: Awaited<ReturnType<typeof deltaPage>>;
    try {
      page = await deltaPage(client, binding.driveId, pass.next);
    } catch (e) {
      // 410: Graph expired the cursor and asks for a resync — a full enumeration, compared against
      // what is held, so unchanged items land nothing and what it never presents is checked.
      if (!(e instanceof GraphError && e.status === 410) || (pass.full && pass.next === null)) throw e;
      pass = freshPass(true, null);
      if (!(await save({ pass }))) return superseded(pages, changes, true);
      continue;
    }
    pages += 1;

    // This page, and nothing past it. Items outside the folder live in this map for one page.
    const changed = new Map(page.items.map((i) => [i.id, i]));
    if (changed.get(binding.folderItemId)?.deleted) await markMissing();
    carry(await landChanges(changed));
    await stamp(changed);

    if (page.delta) {
      // The end of the feed: what pages could not place is checked before anything lands for it,
      // and on a full pass so is whatever it never presented (collected once the walks are done).
      pass = { ...pass, pending: [], verify: { deltaLink: page.delta, queue: pass.pending ?? [], ...(pass.full ? { collectUnseen: true } : {}) } };
      if (!(await save({ pass }))) return superseded(pages, changes, pass.full);
      continue;
    }
    if (!page.next) throw new GraphError(502, undefined, 'the change feed ended without a delta link');
    pass = { ...pass, next: page.next };
    if (!(await save({ pass }))) return superseded(pages, changes, pass.full);
  }
}

/**
 * Whether an item is inside the folder, by id: its parent chain — this page's items first, the
 * held state for items the page does not mention — reaches the folder's id. An item whose parent
 * is in neither is outside: if it is really inside, its parent is newly inside too, and reading
 * that parent's children (above) brings it in.
 */
function fenceOf(folderId: string, changed: Map<string, DriveItem>, index: Map<string, ItemEntry>) {
  const memo = new Map<string, boolean>();
  const parentOf = (id: string): string | null => {
    const c = changed.get(id);
    if (c) return c.deleted ? null : (c.parentReference?.id ?? null);
    return index.get(id)?.parentId ?? null;
  };
  const nameOf = (id: string): string | null => {
    const c = changed.get(id);
    return c ? (c.name ?? null) : (index.get(id)?.name ?? null);
  };
  const inside = (id: string): boolean => {
    const known = memo.get(id);
    if (known !== undefined) return known;
    const seen = new Set<string>();
    let at: string | null = id;
    let result = false;
    while (at && !seen.has(at)) {
      seen.add(at);
      const parent = parentOf(at);
      if (parent === folderId) {
        result = true;
        break;
      }
      at = parent;
    }
    memo.set(id, result);
    return result;
  };
  /**
   * The path under the folder, or `null` when a name on the way is missing or could not be a child
   * segment at all. Names SharePoint accepted are carried as they are: the write grammar is
   * stricter than SharePoint, and a tenant's file is not refused for a name it was allowed.
   */
  const pathOf = (id: string): string | null => {
    const names: string[] = [];
    let at: string | null = id;
    while (at && at !== folderId) {
      const name = nameOf(at);
      if (!name || name === '.' || name === '..' || name.includes('/')) return null;
      names.unshift(name);
      at = parentOf(at);
    }
    return names.join('/');
  };
  return { inside, pathOf };
}

type Planned =
  | { change: 'delete'; id: string; prior: ItemEntry; reason: 'deleted' | 'moved-out'; content?: undefined }
  | { change: 'upsert'; item: DriveItem; entry: Omit<ItemEntry, 'attachmentId'>; prior: ItemEntry | undefined; content: 'follows' | 'unchanged' | 'too-large' | null };

function planChanges(
  folderId: string,
  passId: string,
  changed: Map<string, DriveItem>,
  index: Map<string, ItemEntry>,
  fence: ReturnType<typeof fenceOf>,
): Planned[] {
  const deletes: (Planned & { change: 'delete' })[] = [];
  const upserts: (Planned & { change: 'upsert' })[] = [];
  const candidates = new Set<string>([...changed.keys(), ...index.keys()]);
  candidates.delete(folderId);
  for (const id of candidates) {
    const prior = index.get(id);
    const item = changed.get(id);
    const path = fence.inside(id) ? fence.pathOf(id) : null;
    if (path === null) {
      if (!prior) continue; // outside the folder, and never inside: not ours to see
      // Deleted only on the item's OWN deleted facet. Anything else — moved somewhere this page
      // cannot place, or under a folder the page shows deleted — is 'moved-out' here, which the
      // caller never lands on a page's word: a later page may place it, and otherwise it is looked
      // up on its own at the end of the pass.
      deletes.push({ change: 'delete', id, prior, reason: item?.deleted ? 'deleted' : 'moved-out' });
      continue;
    }
    // Inside, but the pass did not mention it: an ancestor moved or was renamed.
    const source: DriveItem | undefined =
      item ?? (prior ? { id, name: prior.name, ...(prior.kind === 'folder' ? { folder: {} } : { file: {} }), cTag: prior.cTag ?? undefined, eTag: prior.eTag ?? undefined } : undefined);
    if (!source) continue;
    const kind: 'file' | 'folder' = source.folder ? 'folder' : 'file';
    const entry = {
      parentId: (item?.parentReference?.id ?? prior?.parentId)!,
      name: source.name ?? prior?.name ?? '',
      kind,
      path,
      cTag: source.cTag ?? null,
      eTag: source.eTag ?? null,
    };
    // A file held without its bytes is tried again when the drive presents it, not on every page that
    // merely walks past it (an unpresented item carries no size to judge).
    const contentChanged =
      kind === 'file' && (!prior || prior.cTag !== entry.cTag || (prior.skipped !== undefined && item !== undefined && prior.skippedIn !== passId));
    if (prior && prior.path === entry.path && prior.eTag === entry.eTag && !contentChanged) continue;
    // A size Graph does not state is not taken as small: those bytes are not brought in either.
    const content =
      kind === 'folder'
        ? null
        : !contentChanged
          ? 'unchanged'
          : source.size === undefined || source.size > MAX_FILE_BYTES
            ? 'too-large'
            : 'follows';
    upserts.push({ change: 'upsert', item: source, entry, prior, content });
  }
  const depth = (p: string) => p.split('/').length;
  deletes.sort((a, b) => depth(b.prior.path) - depth(a.prior.path));
  upserts.sort((a, b) => depth(a.entry.path) - depth(b.entry.path) || a.entry.path.localeCompare(b.entry.path));
  return [...deletes, ...upserts];
}

export interface Microsoft365SweepResult {
  found: number;
  synced: Microsoft365SyncResult[];
  failed: { scopeId: string; error: string }[];
}

/**
 * The scopes a connection binds, as a sweep reads them (#3377): the platform sweeps each with one call
 * of the contract's `sweep` role, opened where {@link microsoft365ScopeBinding} says, and answered by
 * `runMicrosoft365Call` syncing that one scope. One scope failing never stops another.
 */
export async function microsoft365BoundScopes(state: ConnectionContext['state']): Promise<string[]> {
  return (await listMicrosoft365Bindings(state)).map((b) => b.scopeId);
}

/**
 * One scope's binding, read for its sweep: what the call carries of it and where the connection lives
 * (the tenant's, or the scope's own when the platform lets a named environment's scope own one). A
 * folder found missing is refused here, before anything is opened, as the sync always refused it.
 */
export async function microsoft365ScopeBinding(
  state: Pick<ConnectionContext['state'], 'get'>,
  scopeId: string,
): Promise<{ binding: { operation: string; permission: string; boundAt: string }; at: { tenantId: string; vertical: string } } | null> {
  const binding = await readBinding(state, scopeId);
  if (!binding) return null;
  if (binding.folderMissing) throw folderMissingError();
  return {
    binding: { operation: binding.operation, permission: binding.permission, boundAt: binding.boundAt },
    at: { tenantId: binding.tenantId, vertical: binding.vertical },
  };
}

/** A sweep's binding as the call body syncs it: read live, and only while it is still the one the call was opened for. */
export async function microsoft365SweptBinding(state: Pick<ConnectionContext['state'], 'get'>, scopeId: string, boundAt: string): Promise<Microsoft365Binding> {
  const binding = await readBinding(state, scopeId);
  if (!binding || binding.boundAt !== boundAt) {
    throw new Error(`the binding of scope ${scopeId} changed after this sweep was opened; the next sweep reads it again`);
  }
  return binding;
}
