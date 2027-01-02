import type { DirectoryCopyReferenceSummary, DrainedEvent } from '@substrat-run/contracts';
/**
 * The Cloudflare R2 implementation of the `ScopeBackupStore` seam (#493) — the platform's
 * own backup bucket, bound on the control-plane worker.
 *
 * Structurally typed against the binding (`R2BucketLike`) rather than importing a
 * Cloudflare SDK, the same way `adapter-cloudflare/src/r2.ts` wraps a tenant blob store:
 * this package stays SDK-free and the fake in tests is an object literal.
 *
 * One bucket, held by the PLATFORM, not by the tenant. A tenant-held bucket would be
 * deleted by the very teardown these copies exist to survive.
 */

import {
  directoryCopyReferenceSummary,
  directoryCopyReferenceTable,
  directoryCopyTableSize,
  directoryDump,
  jsonTables,
  mergeDumpPages,
  scopeBackup,
  scopeDump,
  scopeDumpChange,
  scopeDumpPageTable,
  scopeDumpTable,
  strayCell,
  z,
  type DirectoryBackup,
  type DirectoryCopyTableSize,
  type DirectoryDump,
  type ScopeBackup,
  type ScopeDumpTable,
} from '@substrat-run/contracts';
import type { EventSink, AccessLogSink } from '@substrat-run/kernel';
import type {
  DirectoryBackupStore,
  DirectoryCopyAttempt,
  ScopeBackupEntry,
  ScopeBackupScopeEntry,
  ScopeBackupStore,
} from './backups.js';
import { CopyReadBackOverBudget, CopyUnverified } from './backups.js';

/** The sha256 of a body as hex: written beside each entry when it is stored, and read against when the copy is read back. */
async function digestOf(body: string): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(body)));
  return Array.from(hash, (b) => b.toString(16).padStart(2, '0')).join('');
}

/** How many entries a read-back fetches at once: one page each, so this is the most it holds in memory. */
const READ_BACK_PARALLEL = 4;
/**
 * The most entries one request's commit reads back (a step of a copy job reads `READ_BACK_STEP_ENTRIES` at a time); a copy
 * of more is refused as unchecked (#4698). Derived, not guessed: Cloudflare allows 10,000 subrequests per invocation on the
 * paid plan, R2 calls counted (developers.cloudflare.com/workers/platform/limits, read 2026-12-27). An entry costs 3 in
 * one request, whatever its kind: the read of its page, its put, and its read-back. 1,000 are kept for everything else the
 * request does (the mark and header reads, the manifest, the end marker, the store moves' own calls).
 * 10,000 is the plan's default (`limits.subrequests` is not pinned in a wrangler config), so a plan change moves it here.
 */
export const WORKER_SUBREQUESTS = 10_000;
export const READ_BACK_MAX_ENTRIES = Math.floor((WORKER_SUBREQUESTS - 1_000) / 3);

/** The minimal slice of a worker `R2Bucket` binding this store relies on. */
interface R2BucketLike {
  put(
    key: string,
    value: string | Uint8Array | ArrayBuffer,
    options?: {
      httpMetadata?: { contentType?: string };
      customMetadata?: Record<string, string>;
    },
  ): Promise<unknown>;
  get(key: string): Promise<{ text(): Promise<string>; customMetadata?: Record<string, string> } | null>;
  /** R2 takes up to 1000 keys in one call. */
  delete(key: string | string[]): Promise<void>;
  list(options?: {
    prefix?: string;
    cursor?: string;
    include?: ('customMetadata' | 'httpMetadata')[];
    delimiter?: string;
  }): Promise<{
    objects: { key: string; size: number; customMetadata?: Record<string, string> }[];
    truncated: boolean;
    cursor?: string;
  }>;
}

/**
 * A backup is `scopes/<tenantId>/<scopeId>/<capturedAt>.json`, so a scope's copies are one
 * prefix list and a tenant's are one level up. The scheme is private to this module —
 * callers address a backup by (tenant, scope, capturedAt) and never build a path.
 *
 * That object is the backup's MANIFEST (#2839): the dump's header and how many entries hold its
 * tables, each entry its own object at `scopes/<tenantId>/<scopeId>/<capturedAt>/<stageId>/<seq>.json`.
 * One object per page rather than one multipart object, because a restore reads it back a page at
 * a time: a single JSON document cannot be read in parts. The manifest is written last, so a
 * backup that did not finish has none and is never listed or read.
 *
 * A backup written before #2839 is one whole dump at the manifest's key. It is read as a backup
 * of one entry, which is its tables.
 */
function backupKey(tenantId: string, scopeId: string, capturedAt: string): string {
  return `scopes/${tenantId}/${scopeId}/${capturedAt}.json`;
}

function entryKey(tenantId: string, scopeId: string, capturedAt: string, stageId: string, seq: number): string {
  return `scopes/${tenantId}/${scopeId}/${capturedAt}/${stageId}/${seq}.json`;
}

/**
 * Where a plugin's copies are filed (D-84): `scopes/<tenantId>/<home>/inside/<plugin>/<capturedAt>…`, so one level under the
 * copies of the scope it is inside. Passed where the keys take a scope: a listing of the home's copies does not see
 * it, and what ends, counts or ages everything under the home does.
 */
const INSIDE = 'inside';
const filedUnder = (scopeId: string, plugin: string | undefined): string => (plugin === undefined ? scopeId : `${scopeId}/${INSIDE}/${encodeURIComponent(plugin)}`);

function scopePrefix(tenantId: string, scopeId: string): string {
  return `scopes/${tenantId}/${scopeId}/`;
}

/**
 * Where a copy born with an end is filed by that end (K-79): an empty object whose key says which copy
 * ends when. Outside `scopes/`, so it is never listed as a copy, and sorted by its date, so the pass
 * that deletes them reads the ended ones first and stops at the first that has not. A copy with no
 * marker (one a person took of an app that lives) is never reached by that pass. Deleting the scope
 * files one for each copy it has (K-84, `endAll`).
 */
const EXPIRY_PREFIX = 'scope-backup-expiry/';

function expiryKey(expiresAt: string, tenantId: string, scopeId: string, capturedAt: string): string {
  return `${EXPIRY_PREFIX}${expiresAt}/${tenantId}/${scopeId}/${capturedAt}`;
}

/**
 * A backup's manifest: the dump without its tables, where its entries are, and where each store's
 * pages are (D-69). `storeEntries` defaults to none, so a manifest written before it (#2839) reads as
 * before, its stores inline in `stores`.
 */
const backupManifest = scopeDump.omit({ tables: true }).extend({
  format: z.literal('paged'),
  erasureEpoch: z.number().int().nonnegative().optional(),
  inside: scopeBackup.shape.inside,
  stageId: z.string().min(1),
  entries: z.number().int().positive(),
  tables: z.number().int().nonnegative(),
  storeEntries: z
    .array(
      z.object({
        binding: z.string().min(1),
        driver: z.string().min(1),
        stageId: z.string().min(1),
        entries: z.number().int().positive(),
        revision: z.string().min(1),
      }),
    )
    .default([]),
});

const backupEntry = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('page'), tables: z.array(scopeDumpPageTable) }),
  z.object({ kind: z.literal('changes'), tables: z.array(scopeDumpChange) }),
  z.object({ kind: z.literal('store-page'), tables: z.array(scopeDumpPageTable) }),
]);

/** Byte length, not string length: a size is the stored object's, and non-ASCII would under-report. */
const byteLength = (body: string): number => new TextEncoder().encode(body).length;

/** The names a listing's metadata carries, when it carries any and they parse. */
function unreadableOf(raw: string | undefined): { unreadableIndexes?: string[] } {
  if (!raw) return {};
  try {
    const names: unknown = JSON.parse(raw);
    return Array.isArray(names) && names.every((n) => typeof n === 'string' && n.length > 0) && names.length > 0 ? { unreadableIndexes: names.slice(0, 10) } : {};
  } catch {
    return {};
  }
}

export function createR2BackupStore(bucket: unknown, opts: { readBackMaxEntries?: number; now?: () => Date } = {}): ScopeBackupStore {
  const r2 = bucket as R2BucketLike;

  /** A copy whose end has passed is gone to every reader, from that moment: the pass deletes its bytes later. */
  const hasEnded = (meta: Record<string, string> | undefined): boolean =>
    meta?.expiresAt !== undefined && Date.parse(meta.expiresAt) <= (opts.now?.() ?? new Date()).getTime();

  /** Every entry of the parts, read from the bucket and compared with the digest stored when it was put (#4698). */
  const readBackEntries = async (
    tenantId: string,
    scopeId: string,
    capturedAt: string,
    parts: readonly { stageId: string; entries: number }[],
    /** A step reads `limit` entries from `from` and answers where it got to; without, one call reads them all, within `readBackMaxEntries`. */
    window?: { from: number; limit: number },
  ): Promise<{ next: number; total: number }> => {
    const every = parts.flatMap((part) => Array.from({ length: part.entries }, (_, seq) => ({ at: part.stageId, seq })));
    const max = opts.readBackMaxEntries ?? READ_BACK_MAX_ENTRIES;
    if (!window && every.length > max) throw new CopyReadBackOverBudget(every.length, max);
    const all = window ? every.slice(window.from, window.from + window.limit) : every;
    for (let from = 0; from < all.length; from += READ_BACK_PARALLEL) {
      await Promise.all(all.slice(from, from + READ_BACK_PARALLEL).map(async ({ at, seq }) => {
        const part = await r2.get(entryKey(tenantId, scopeId, capturedAt, at, seq));
        if (!part) throw new CopyUnverified(`entry ${seq} of ${at} is not in the store`);
        const text = await part.text();
        const stored = part.customMetadata?.sha256;
        // No digest means it was written before digests were: never accepted on its parse alone.
        if (stored === undefined) throw new CopyUnverified(`entry ${seq} of ${at} has no digest to be read back against`);
        if (stored !== (await digestOf(text))) throw new CopyUnverified(`entry ${seq} of ${at} differs from what was written`);
      }));
    }
    return { next: (window?.from ?? 0) + all.length, total: every.length };
  };
  return {
    async verify({ tenantId, scopeId, capturedAt }) {
      const obj = await r2.get(backupKey(tenantId, scopeId, capturedAt));
      if (!obj) throw new CopyUnverified('it has no manifest');
      if (hasEnded(obj.customMetadata)) throw new CopyUnverified('it has ended');
      let m: z.infer<typeof backupManifest>;
      try {
        const raw: unknown = JSON.parse(await obj.text());
        if ((raw as { format?: unknown } | null)?.format !== 'paged') throw new CopyUnverified('it was stored whole, before entries had digests');
        m = backupManifest.parse(raw);
      } catch (e) {
        throw e instanceof CopyUnverified ? e : new CopyUnverified('its manifest cannot be read');
      }
      await readBackEntries(tenantId, scopeId, capturedAt, [{ stageId: m.stageId, entries: m.entries }, ...m.storeEntries]);
    },

    begin({ vertical, header, written: before = {}, expiresAt, erasureEpoch, readBack: checked = false, inside }) {
      const { tenantId, capturedAt } = header;
      const scopeId = inside ? filedUnder(inside.home, inside.plugin) : header.scopeId;
      // K-79: the end is filed before the first entry, so no part of a copy that has one can outlive
      // it, a copy cut off half-way included. A marker that cannot be written fails the entry.
      let filed: Promise<unknown> | undefined;
      const fileEnd = async (): Promise<void> => {
        if (!expiresAt) return;
        await (filed ??= r2.put(expiryKey(expiresAt, tenantId, scopeId, capturedAt), '').catch((e: unknown) => {
          filed = undefined;
          throw e;
        }));
      };
      /**
       * Per stage: what an earlier writer of this backup wrote (`held` entries, `heldBytes`), taken as
       * written, and each entry from there on as this writer puts it.
       */
      const written = new Map<string, { held: number; heldBytes: number; sizes: number[] }>(
        Object.entries(before).map(([stageId, { entries, bytes }]) => [stageId, { held: entries, heldBytes: bytes, sizes: [] }]),
      );
      const stageOf = (stageId: string) => {
        let stage = written.get(stageId);
        if (!stage) written.set(stageId, (stage = { held: 0, heldBytes: 0, sizes: [] }));
        return stage;
      };
      /** The entries written in order from 0, and their bytes. */
      const contiguous = (stageId: string): { entries: number; bytes: number } => {
        const stage = written.get(stageId);
        if (!stage) return { entries: 0, bytes: 0 };
        let entries = stage.held;
        let bytes = stage.heldBytes;
        while (stage.sizes[entries] !== undefined) bytes += stage.sizes[entries++]!;
        return { entries, bytes };
      };
      return {
        async put(stageId, seq, entry) {
          // The last place to see it: a copy is written with every value it read, or not at all.
          const lost = strayCell(entry.tables);
          if (lost) throw new Error(`table "${lost.table}", column "${lost.column}" was read as a value no database column can hold, so the copy is not written`);
          await fileEnd();
          const body = JSON.stringify({ ...entry, tables: jsonTables<ScopeDumpTable>(entry.tables) });
          await r2.put(entryKey(tenantId, scopeId, capturedAt, stageId, seq), body, {
            httpMetadata: { contentType: 'application/json' },
            // Retention dates every object of a backup by this, entries included. `sha256` is what the
            // commit reads each entry back against, in this invocation or a later one of the copy job.
            customMetadata: { capturedAt, sha256: await digestOf(body) },
          });
          const stage = stageOf(stageId);
          // An entry an earlier writer wrote is replaced in place; its size is taken as it was.
          if (seq >= stage.held) stage.sizes[seq] = byteLength(body);
        },

        async discard(stageId) {
          const { entries } = contiguous(stageId);
          const stage = written.get(stageId);
          const last = Math.max(entries, stage?.sizes.length ?? 0);
          written.delete(stageId);
          await Promise.all(
            Array.from({ length: last }, (_, seq) => r2.delete(entryKey(tenantId, scopeId, capturedAt, stageId, seq)).catch(() => undefined)),
          );
        },

        written() {
          return Object.fromEntries([...written.keys()].map((stageId) => [stageId, contiguous(stageId)]));
        },

        async readBack({ stageId, entries, storeEntries }, window) {
          return readBackEntries(tenantId, scopeId, capturedAt, [{ stageId, entries }, ...storeEntries], window);
        },

        async commit({ stageId, entries, tables, storeEntries, verified }) {
          let size = 0;
          for (const part of [{ stageId, entries }, ...storeEntries]) {
            const stage = written.get(part.stageId) ?? { held: 0, heldBytes: 0, sizes: [] };
            if (part.entries < stage.held) {
              throw new Error(`backup stage ${part.stageId} holds ${stage.held} entries, more than the ${part.entries} committed`);
            }
            size += stage.heldBytes;
            for (let seq = stage.held; seq < part.entries; seq++) {
              if (stage.sizes[seq] === undefined) throw new Error(`backup entry ${seq} of ${part.entries} under ${part.stageId} was never written`);
              size += stage.sizes[seq]!;
            }
          }
          // Before the manifest, so a copy that does not read back is never listed.
          if (checked && !verified) await readBackEntries(tenantId, scopeId, capturedAt, [{ stageId, entries }, ...storeEntries]);
          const body = JSON.stringify({ ...header, format: 'paged', stageId, entries, tables, storeEntries, ...(erasureEpoch !== undefined ? { erasureEpoch } : {}), ...(inside ? { inside } : {}) });
          size += byteLength(body);
          const leftOut = (header.unreadableIndexes ?? []).map((u) => u.name).slice(0, 10);
          const backup: ScopeBackup = { tenantId, scopeId: header.scopeId, ...(inside ? { inside } : {}), vertical, capturedAt, size, tables, ...(expiresAt ? { expiresAt } : {}), ...(leftOut.length ? { unreadableIndexes: leftOut } : {}), ...(erasureEpoch !== undefined ? { erasureEpoch } : {}) };
          await fileEnd();
          await r2.put(backupKey(tenantId, scopeId, capturedAt), body, {
            httpMetadata: { contentType: 'application/json' },
            // Mirrored into custom metadata so `list` can answer without fetching every
            // manifest. `size` too: the manifest is the smallest part of the copy.
            customMetadata: {
              tenantId,
              scopeId: header.scopeId,
              ...(inside ? { inside: JSON.stringify(inside) } : {}),
              capturedAt,
              tables: String(tables),
              size: String(size),
              ...(vertical ? { vertical } : {}),
              ...(expiresAt ? { expiresAt } : {}),
              ...(leftOut.length ? { unreadable: JSON.stringify(leftOut) } : {}),
              ...(erasureEpoch !== undefined ? { erasureEpoch: String(erasureEpoch) } : {}),
            },
          });
          // The manifest too, since a copy is only a copy once it is listed. One that does not read back is
          // taken out again (it is the object this call just wrote), so no later call counts it as one.
          const stored = !checked ? body : await r2.get(backupKey(tenantId, scopeId, capturedAt)).then((m) => m?.text(), () => undefined);
          if (stored !== body) {
            await r2.delete(backupKey(tenantId, scopeId, capturedAt)).catch(() => undefined);
            throw new CopyUnverified('its manifest differs from what was written');
          }
          return backup;
        },
      };
    },

    async list({ tenantId, scopeId, inside }) {
      const prefix = scopePrefix(tenantId, filedUnder(scopeId, inside));
      const out: ScopeBackup[] = [];
      let cursor: string | undefined;
      do {
        // One level: a backup's entries sit under a directory of their own, and are not backups.
        const page = await r2.list({
          prefix,
          delimiter: '/',
          include: ['customMetadata'],
          ...(cursor ? { cursor } : {}),
        });
        for (const o of page.objects) {
          const meta = o.customMetadata ?? {};
          if (hasEnded(meta)) continue;
          // The key is the fallback address: an object written before the metadata
          // existed (or by a manual upload) still lists rather than vanishing.
          const capturedAt = meta.capturedAt ?? o.key.slice(prefix.length).replace(/\.json$/, '');
          const of = inside === undefined ? undefined : scopeBackup.shape.inside.parse(JSON.parse(meta.inside ?? 'null') ?? undefined);
          out.push({
            tenantId,
            scopeId: of ? meta.scopeId! : scopeId,
            ...(of ? { inside: of } : {}),
            vertical: meta.vertical ?? null,
            capturedAt,
            size: meta.size ? Number(meta.size) : o.size,
            tables: meta.tables ? Number(meta.tables) : 0,
            ...(meta.expiresAt ? { expiresAt: meta.expiresAt } : {}),
            ...unreadableOf(meta.unreadable),
            ...(meta.erasureEpoch !== undefined && /^\d+$/.test(meta.erasureEpoch) ? { erasureEpoch: Number(meta.erasureEpoch) } : {}),
          });
        }
        cursor = page.truncated ? page.cursor : undefined;
      } while (cursor);
      // Newest first. ISO 8601 sorts lexicographically, which is why `capturedAt` is
      // the key's last segment.
      return out.sort((a, b) => (a.capturedAt < b.capturedAt ? 1 : -1));
    },

    async holds({ tenantId, scopeId }) {
      // Every object under the prefix is part of a copy, so the first page answers.
      return (await r2.list({ prefix: scopePrefix(tenantId, scopeId) })).objects.length > 0;
    },

    async get({ tenantId, scopeId: home, capturedAt, inside }) {
      const scopeId = filedUnder(home, inside);
      const obj = await r2.get(backupKey(tenantId, scopeId, capturedAt));
      if (!obj || hasEnded(obj.customMetadata)) return null;
      // Parsed through the contract on the way out: a corrupted or hand-edited object
      // fails HERE, loudly, rather than at the restore that trusted it. A manifest says so,
      // so a damaged one is refused as a manifest rather than as a whole dump.
      const raw: unknown = JSON.parse(await obj.text());
      if ((raw as { format?: unknown } | null)?.format !== 'paged') {
        if (inside !== undefined) throw new Error(`backup ${capturedAt} of scope ${scopeId} does not say which plugin it is of`);
        const { tables, ...header } = scopeDump.parse(raw);
        return {
          header,
          entries: 1,
          entry: async (index) => {
            if (index !== 0) throw new Error(`backup ${capturedAt} of scope ${scopeId} has one entry`);
            return { kind: 'page', tables };
          },
          storeEntries: [],
          storePage: async () => {
            throw new Error(`backup ${capturedAt} of scope ${scopeId} holds its stores inline`);
          },
        };
      }
      const { format: _, stageId, entries, tables: __, storeEntries, erasureEpoch: ___, inside: of, ...header } = backupManifest.parse(raw);
      // Where it is filed and what it says it is are one fact, or it is not loaded: a plugin's copy is never an app's, nor another plugin's.
      if (of?.plugin !== inside || (of && of.home !== home)) throw new Error(`backup ${capturedAt} of scope ${scopeId} says it is ${of ? `of '${of.plugin}' inside ${of.home}` : 'of no plugin'}`);
      const read = async (at: string, index: number): Promise<ScopeBackupEntry> => {
        const part = await r2.get(entryKey(tenantId, scopeId, capturedAt, at, index));
        if (!part) throw new Error(`backup ${capturedAt} of scope ${scopeId} is missing entry ${index} of ${at}`);
        return backupEntry.parse(JSON.parse(await part.text()));
      };
      return {
        header,
        entries,
        ...(of ? { inside: of } : {}),
        // A store's page and a scope's share a shape, so the kind is what says which this is.
        entry: async (index): Promise<ScopeBackupScopeEntry> => {
          const entry = await read(stageId, index);
          if (entry.kind === 'store-page') throw new Error(`backup ${capturedAt} of scope ${scopeId} holds a store page where its entry ${index} belongs`);
          return entry;
        },
        storeEntries,
        storePage: async (store, seq) => {
          const entry = await read(store.stageId, seq);
          if (entry.kind !== 'store-page') throw new Error(`backup ${capturedAt} of scope ${scopeId} holds a '${entry.kind}' entry where a store page belongs`);
          return entry.tables;
        },
      };
    },

    async endAll({ tenantId, scopeId, expiresAt }) {
      const prefix = scopePrefix(tenantId, scopeId);
      // By the name each copy is filed under, which is what the deleting pass addresses. A copy with
      // entries and no manifest did not finish, or is still being written: it ends like the others.
      const copies = new Map<string, Record<string, string> | undefined>();
      for (const { key, customMetadata } of await listAll(r2, prefix)) {
        const parts = key.slice(prefix.length).split('/');
        // A plugin's copy is addressed under the plugin (`filedUnder`), each by its own name.
        const name = parts.splice(0, parts[0] === INSIDE ? 3 : 1).join('/');
        if (parts.length > 0) copies.set(name, copies.get(name));
        else if (name.endsWith('.json')) copies.set(name.slice(0, -'.json'.length), customMetadata ?? {});
      }
      for (const [capturedAt, meta] of copies) {
        const own = meta?.expiresAt && Date.parse(meta.expiresAt) <= Date.parse(expiresAt) ? meta.expiresAt : undefined;
        // The manifest first, so a listing says when the copy goes, and then the marker for the end the
        // manifest names, always: a retry after a marker that failed files that end, not a later one.
        const manifest = meta && !own ? await r2.get(backupKey(tenantId, scopeId, capturedAt)) : null;
        if (manifest) {
          await r2.put(backupKey(tenantId, scopeId, capturedAt), await manifest.text(), {
            httpMetadata: { contentType: 'application/json' },
            customMetadata: { ...meta, expiresAt },
          });
        }
        await r2.put(expiryKey(own ?? expiresAt, tenantId, scopeId, capturedAt), '');
      }
    },
  };
}

/**
 * Keys are `directory/<capturedAt>.json` — one flat prefix, because there is exactly one
 * directory per deployment and `capturedAt` is a copy's whole address. Sharing a bucket
 * with the scope backups above is safe by construction: `scopes/` and `directory/` cannot
 * collide, and neither prefix is ever built by a caller.
 *
 * That object is the copy's MANIFEST (#2868), as a scope backup's is (#2839): its capture time
 * and how many pages hold its tables, each page its own object at
 * `directory/<capturedAt>/<stageId>/<seq>.json`. The manifest is written last, so a copy that did
 * not finish has none and is never listed or read. A copy written before #2868 is one whole dump
 * at the manifest's key, and still reads.
 */
function directoryKey(capturedAt: string): string {
  return `directory/${capturedAt}.json`;
}

function directoryPageKey(capturedAt: string, stageId: string, seq: number): string {
  return `directory/${capturedAt}/${stageId}/${seq}.json`;
}

const DIRECTORY_PREFIX = 'directory/';

/** The bytes of a directory page's frame around its tables: `{"tables":[` and `]}`. */
const PAGE_FRAME_BYTES = 13;

/**
 * How old a copy's pages must be, with no manifest, before a commit sweeps them (#2868). A copy cut
 * off mid-write (its invocation's limits, an eviction) never reaches `discard`, and a pageful
 * of the directory each time would otherwise stay forever. A day, so a copy still being written
 * beside this one, the manual "back up now" racing the cron, is never one of them.
 */
const ABANDONED_PAGES_MS = 24 * 3_600_000;

/** Outside `directory/`, so it is never listed as a copy: the newest started copy (#2868). */
const DIRECTORY_ATTEMPT_KEY = 'directory-attempt.json';

const directoryManifest = z.object({
  capturedAt: z.string().min(1),
  format: z.literal('paged'),
  stageId: z.string().min(1),
  entries: z.number().int().positive(),
  tables: z.number().int().nonnegative(),
  bookmark: z.string().min(1).optional(),
  reference: directoryCopyReferenceSummary.optional(),
  tableSizes: z.array(directoryCopyTableSize).optional(),
});

const directoryPage = z.object({ tables: z.array(scopeDumpTable) });

/** `directory-attempt.json` (#2868), with the pause a budgeted copy leaves (#3422). */
const directoryAttempt = z.object({
  attemptedAt: z.string().min(1),
  failed: z.boolean().optional(),
  paused: z
    .object({
      capturedAt: z.string().min(1),
      bookmark: z.string().min(1).optional(),
      byReference: z.enum(['off', 'verify', 'on']),
      stageId: z.string().min(1),
      sizes: z.array(z.number().int().nonnegative()).min(1),
      tableSizes: z.array(directoryCopyTableSize).optional(),
      next: z.string().min(1),
      tables: z.array(z.string()),
      reference: z.array(directoryCopyReferenceTable).optional(),
    })
    .optional(),
});

/**
 * Delete the pages of every copy captured before `before` that has no manifest: copies cut off
 * before their commit (#2868). Read with no delimiter, so every key under `directory/` is seen:
 * thirty copies of a few dozen pages each is a list call or two, once a day.
 */
async function sweepAbandonedPages(r2: R2BucketLike, before: string): Promise<void> {
  const manifests = new Set<string>();
  const pages: { key: string; capturedAt: string }[] = [];
  let cursor: string | undefined;
  do {
    const page = await r2.list({ prefix: DIRECTORY_PREFIX, ...(cursor ? { cursor } : {}) });
    for (const { key } of page.objects) {
      const rest = key.slice(DIRECTORY_PREFIX.length);
      const slash = rest.indexOf('/');
      if (slash < 0) manifests.add(rest.replace(/\.json$/, ''));
      else pages.push({ key, capturedAt: rest.slice(0, slash) });
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  const abandoned = pages.filter((p) => p.capturedAt < before && !manifests.has(p.capturedAt));
  await Promise.all(abandoned.map((p) => r2.delete(p.key).catch(() => undefined)));
}

/** The verdict a copy's metadata carries, or nothing when it carries none or an unreadable one. */
function referenceOf(raw: string | undefined): { reference?: DirectoryCopyReferenceSummary } {
  if (!raw) return {};
  try {
    const parsed = directoryCopyReferenceSummary.safeParse(JSON.parse(raw));
    return parsed.success ? { reference: parsed.data } : {};
  } catch {
    return {};
  }
}

/**
 * The Cloudflare R2 implementation of `DirectoryBackupStore` (#40).
 *
 * Deliberately a separate factory over the SAME binding shape rather than a mode flag on
 * `createR2BackupStore`: the two stores answer different questions and only this one can
 * delete. A deployment may point them at one bucket or two — the prefixes keep them apart
 * either way, and pointing THIS one at a bucket in another account is the upgrade path
 * from "survives losing the directory" to "survives losing the account".
 */
export function createR2DirectoryBackupStore(bucket: unknown): DirectoryBackupStore {
  const r2 = bucket as R2BucketLike;
  return {
    begin({ capturedAt, bookmark, resume }) {
      // #3422: a copy resumed in a later pass keeps writing under its own stage, after its pages.
      const stageId = resume?.stageId ?? crypto.randomUUID();
      const sizes: number[] = [...(resume?.sizes ?? [])];
      // Each table's rows and stored bytes, summed over the pages: one entry a table, however many pages. A copy
      // resumed from a pause that carried none is not measured at all, rather than measured in part.
      const measured: Map<string, { rows: number; bytes: number }> | null =
        resume && !resume.tableSizes ? null : new Map((resume?.tableSizes ?? []).map((t) => [t.table, { rows: t.rows, bytes: t.bytes }]));
      const tableSizes = (): DirectoryCopyTableSize[] | undefined =>
        measured ? [...measured].map(([table, m]) => ({ table, rows: m.rows, bytes: m.bytes })) : undefined;
      return {
        stage: () => ({ stageId, sizes: [...sizes], ...(measured ? { tableSizes: tableSizes()! } : {}) }),

        async put(seq, tables) {
          // The page is serialized once, a table at a time, so each table's bytes come with it. The body is the
          // same text `JSON.stringify({ tables })` writes. The parts and the joined body are held together until the
          // put, about twice one page's text at the peak: bounded by the host's page size, never by the copy's.
          const parts = tables.map((t) => JSON.stringify(t));
          const body = `{"tables":[${parts.join(',')}]}`;
          await r2.put(directoryPageKey(capturedAt, stageId, seq), body, {
            httpMetadata: { contentType: 'application/json' },
          });
          const partBytes = parts.map(byteLength);
          sizes[seq] = PAGE_FRAME_BYTES + partBytes.reduce((a, b) => a + b, 0) + Math.max(0, parts.length - 1);
          if (measured) {
            tables.forEach((t, i) => {
              const m = measured.get(t.name) ?? { rows: 0, bytes: 0 };
              m.rows += t.rows.length;
              m.bytes += partBytes[i]!;
              measured.set(t.name, m);
            });
          }
        },

        async discard() {
          await Promise.all(
            sizes.map((_, seq) => r2.delete(directoryPageKey(capturedAt, stageId, seq)).catch(() => undefined)),
          );
        },

        async commit({ entries, tables, reference }) {
          for (let seq = 0; seq < entries; seq++) {
            if (sizes[seq] === undefined) throw new Error(`directory backup page ${seq} of ${entries} was never written`);
          }
          const sized = tableSizes();
          const body = JSON.stringify({ capturedAt, format: 'paged', stageId, entries, tables, ...(bookmark ? { bookmark } : {}), ...(reference ? { reference } : {}), ...(sized ? { tableSizes: sized } : {}) });
          const size = byteLength(body) + sizes.slice(0, entries).reduce((a, b) => a + b, 0);
          await r2.put(directoryKey(capturedAt), body, {
            httpMetadata: { contentType: 'application/json' },
            // Mirrored into custom metadata so `list` answers without fetching every manifest.
            // `size` too: the manifest is the smallest part of the copy.
            customMetadata: {
              capturedAt, tables: String(tables), size: String(size), ...(bookmark ? { bookmark } : {}),
              ...(reference ? { reference: JSON.stringify(reference) } : {}),
            },
          });
          // Best-effort, and after the manifest: the copy is committed now, and a failed sweep
          // must not reject the commit, or the caller's `discard` would delete a listed copy's pages.
          try {
            await sweepAbandonedPages(r2, new Date(Date.parse(capturedAt) - ABANDONED_PAGES_MS).toISOString());
          } catch (err) {
            console.error('directory-backup: sweeping abandoned pages failed; the next commit tries again', err instanceof Error ? err.message : String(err));
          }
          return { capturedAt, size, tables, ...(bookmark ? { bookmark } : {}), ...(reference ? { reference } : {}) };
        },
      };
    },

    async list() {
      const out: DirectoryBackup[] = [];
      let cursor: string | undefined;
      do {
        // One level: a copy's pages sit under a directory of their own, and are not copies.
        const page = await r2.list({
          prefix: DIRECTORY_PREFIX,
          delimiter: '/',
          include: ['customMetadata'],
          ...(cursor ? { cursor } : {}),
        });
        for (const o of page.objects) {
          const meta = o.customMetadata ?? {};
          // The key is the fallback address, as in the scope store: an object written
          // before the metadata existed still lists rather than vanishing.
          const capturedAt =
            meta.capturedAt ?? o.key.slice(DIRECTORY_PREFIX.length).replace(/\.json$/, '');
          out.push({
            capturedAt,
            size: meta.size ? Number(meta.size) : o.size,
            tables: meta.tables ? Number(meta.tables) : 0,
            ...(meta.bookmark ? { bookmark: meta.bookmark } : {}),
            ...referenceOf(meta.reference),
          });
        }
        cursor = page.truncated ? page.cursor : undefined;
      } while (cursor);
      // Newest first — ISO 8601 sorts lexicographically, which is why `capturedAt` is
      // the key's last segment. The daily-cadence guard reads element 0.
      return out.sort((a, b) => (a.capturedAt < b.capturedAt ? 1 : -1));
    },

    async get({ capturedAt }) {
      const obj = await r2.get(directoryKey(capturedAt));
      if (!obj) return null;
      // Parsed through the contract on the way out, so a corrupted object fails HERE
      // rather than half-way through the restore that trusted it.
      const raw: unknown = JSON.parse(await obj.text());
      if ((raw as { format?: unknown } | null)?.format !== 'paged') return directoryDump.parse(raw) as DirectoryDump;
      const manifest = directoryManifest.parse(raw);
      const pages: ScopeDumpTable[][] = [];
      for (let seq = 0; seq < manifest.entries; seq++) {
        const part = await r2.get(directoryPageKey(capturedAt, manifest.stageId, seq));
        if (!part) throw new Error(`directory backup ${capturedAt} is missing page ${seq}`);
        pages.push(directoryPage.parse(JSON.parse(await part.text())).tables);
      }
      // The pages joined into one dump: for a reader that wants the whole copy. A restore reads `pages` instead (#3494).
      return { capturedAt, tables: mergeDumpPages(pages) };
    },

    async tableSizes({ capturedAt }) {
      const obj = await r2.get(directoryKey(capturedAt));
      if (!obj) return null;
      const raw: unknown = JSON.parse(await obj.text());
      if ((raw as { format?: unknown } | null)?.format !== 'paged') return null;
      return directoryManifest.parse(raw).tableSizes ?? null;
    },

    async pages({ capturedAt }) {
      const obj = await r2.get(directoryKey(capturedAt));
      if (!obj) return null;
      const raw: unknown = JSON.parse(await obj.text());
      // A copy from before pages (#2868) is one value, and so one page.
      if ((raw as { format?: unknown } | null)?.format !== 'paged') {
        const whole = directoryDump.parse(raw) as DirectoryDump;
        return (async function* () {
          yield whole.tables;
        })();
      }
      const manifest = directoryManifest.parse(raw);
      // #3494: a page is fetched and parsed when the restore reaches it, so only one is ever held.
      return (async function* () {
        for (let seq = 0; seq < manifest.entries; seq++) {
          const part = await r2.get(directoryPageKey(capturedAt, manifest.stageId, seq));
          if (!part) throw new Error(`directory backup ${capturedAt} is missing page ${seq}`);
          yield directoryPage.parse(JSON.parse(await part.text())).tables as ScopeDumpTable[];
        }
      })();
    },

    async delete({ capturedAt }) {
      // The manifest first: once it is gone the copy is no longer listed, whatever of its pages remain.
      await r2.delete(directoryKey(capturedAt));
      const prefix = `${DIRECTORY_PREFIX}${capturedAt}/`;
      let cursor: string | undefined;
      do {
        const page = await r2.list({ prefix, ...(cursor ? { cursor } : {}) });
        await Promise.all(page.objects.map((o) => r2.delete(o.key)));
        cursor = page.truncated ? page.cursor : undefined;
      } while (cursor);
    },

    async markAttempt(attempt) {
      await r2.put(DIRECTORY_ATTEMPT_KEY, JSON.stringify(attempt), {
        httpMetadata: { contentType: 'application/json' },
      });
    },

    async lastAttempt() {
      const obj = await r2.get(DIRECTORY_ATTEMPT_KEY);
      if (!obj) return null;
      const raw: unknown = JSON.parse(await obj.text());
      const parsed = directoryAttempt.safeParse(raw);
      if (parsed.success) return parsed.data as DirectoryCopyAttempt;
      // A pause this code cannot read is dropped, never guessed at: the copy then starts again.
      const bare = z.object({ attemptedAt: z.string().min(1) }).safeParse(raw);
      return bare.success ? { attemptedAt: bare.data.attemptedAt } : null;
    },
  };
}

/**
 * Keys are `access-log/<firstId>-<lastId>-<digest>.ndjson`: the batch's own id range, which is
 * also its time range (a ULID sorts chronologically), and 16 hex characters of the SHA-256 of
 * the batch's ids in order. The range makes the object self-describing: "which file holds the
 * row I am looking for" is answered by the key alone, without a manifest. The digest makes the
 * name the batch's own: two shipments with the same first and last id but other rows between
 * them are two objects, so neither is written over by the other, while re-shipping an identical
 * batch overwrites in place rather than accumulating duplicates. Objects written before the
 * digest (`access-log/<firstId>-<lastId>.ndjson`) are still read by the retention below. Shares
 * the bucket with `scopes/` and `directory/`: three prefixes that cannot collide, none of them
 * built by a caller.
 */
async function accessLogKey(entries: readonly { id: string }[]): Promise<string> {
  const ids = new TextEncoder().encode(entries.map((e) => e.id).join('\n'));
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', ids));
  const digest = [...hash.slice(0, ACCESS_LOG_KEY_DIGEST_BYTES)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `access-log/${entries[0]!.id}-${entries[entries.length - 1]!.id}-${digest}.ndjson`;
}

/** How much of the batch's digest its key carries: 8 bytes, 16 hex characters. */
const ACCESS_LOG_KEY_DIGEST_BYTES = 8;

/**
 * The newest row's id an access-log key names, in either form (`<firstId>-<lastId>` or
 * `<firstId>-<lastId>-<digest>`), or null for a name of neither form.
 */
function accessLogKeyLastId(key: string): string | null {
  const name = key.slice('access-log/'.length).replace(/\.ndjson$/, '');
  if (name[26] !== '-') return null;
  const digested = name.length === 54 + ACCESS_LOG_KEY_DIGEST_BYTES * 2 && name[53] === '-' && /^[0-9a-f]+$/.test(name.slice(54));
  return name.length === 53 || digested ? name.slice(27, 53) : null;
}

/**
 * Where one scope's drained events land. Partitioned by **tenant, scope and day**,
 * because those are the three narrowings every Tier 2 query starts from —
 * reporting is per tenant, isolation is per scope, and reconciliation is per
 * period. A query engine that understands Hive-style paths prunes on all three
 * without reading a byte of the objects it skips.
 *
 * Keyed by the group's FIRST event id, not its id range. A range key looked
 * idempotent and is not: the drain ships before it stamps, so a failed mark
 * resends from the same first event — but with a different last one, once new
 * events have landed or the batch budget moved. Two range-keyed objects would
 * then both exist, overlapping, and a prefix scan would count the shared events
 * twice. Keyed by the start alone, the resend overwrites what it supersedes.
 *
 * That narrows duplication; it does not abolish it, and the contract does not
 * pretend otherwise. The drain is at-least-once by construction, so a reader
 * deduplicates on event id — which a lake keyed by event id does anyway.
 */
function eventLogKey(tenantId: string, scopeId: string, day: string, firstId: string): string {
  return `events/tenant=${tenantId}/scope=${scopeId}/day=${day}/${firstId}.ndjson`;
}

/** The UTC day an event occurred — the partition it belongs in, whatever day it shipped. */
function occurrenceDay(occurredAt: string): string {
  return occurredAt.slice(0, 10);
}

/**
 * The R2 implementation of the `EventSink` seam (#1334) — Tier 2 ingest, master-plan
 * §5.3's "exact history", landing as objects an engine can read.
 *
 * **NDJSON to R2, not Pipelines-to-Iceberg, for v1 — and that is a deliberate
 * staging choice rather than a shortcut.** §5.3 settles the architecture as
 * *"Iceberg is the contract, the query engine is replaceable"*, and the same
 * paragraph leaves R2 SQL's fitness explicitly open pending a benchmark. Writing
 * partitioned NDJSON to a bucket the platform already operates gets the events out
 * of the scope — which is what licenses the retention prune that bounds the outbox — without
 * committing the ingest path to a product decision nobody has made yet. A
 * compaction step turns these objects into Iceberg later, and the seam means the
 * drain never learns which happened.
 *
 * The same line-format reasoning as the access-log sink applies: one event per
 * line, so a truncated object still parses up to its last newline, and `jq`,
 * DuckDB and any lake loader all read it unaided.
 */
export function createR2EventSink(bucket: unknown): EventSink {
  const r2 = bucket as R2BucketLike;
  return {
    async ship(scope, events) {
      const first = events[0];
      if (!first) {
        // The sweep never ships an empty batch; returning a ref to an object that
        // was never written would be a lie, and the stamp it licenses would be one.
        throw new Error('event sink: refusing to ship an empty batch');
      }
      // Split by the day each event OCCURRED, not the batch's first — a drain that
      // crosses midnight otherwise files the later day's events under the earlier
      // partition, and `day=` stops meaning what a period query reads it to mean.
      // A late-draining scope still files by occurrence, never by ship time.
      const byDay = new Map<string, DrainedEvent[]>();
      for (const e of events) {
        const day = occurrenceDay(e.occurredAt);
        const group = byDay.get(day);
        if (group) group.push(e);
        else byDay.set(day, [e]);
      }

      const refs: string[] = [];
      for (const [day, group] of byDay) {
        const head = group[0]!;
        const tail = group[group.length - 1]!;
        const key = eventLogKey(scope.tenantId, scope.scopeId, day, head.id);
        const body = `${group.map((e) => JSON.stringify(e)).join('\n')}\n`;
        await r2.put(key, body, {
          httpMetadata: { contentType: 'application/x-ndjson' },
          customMetadata: {
            tenantId: scope.tenantId,
            scopeId: scope.scopeId,
            firstId: head.id,
            lastId: tail.id,
            rows: String(group.length),
          },
        });
        refs.push(key);
      }
      // One ref for the caller's report; a midnight-crossing batch wrote several,
      // and the metadata on each says what it holds.
      return { ref: refs[0]! };
    },
  };
}

/**
 * The R2 implementation of the `AccessLogSink` seam (K-24, control-plane.md §4.4) — the
 * Tier 2 that makes the access log's retention window closable.
 *
 * **NDJSON, not JSON.** One row per line, appended-shaped: an operator greps it, a SIEM
 * ingests it line-by-line, and a truncated object still parses up to its last newline.
 * A single JSON array would have to be whole to be readable at all, which is the wrong
 * failure mode for evidence.
 *
 * **Vendor-neutral by construction**, which was the point (#36): this writes a documented
 * line format to an object store, so Splunk, Datadog, Drata and a human with `jq` all
 * consume the same file. A vendor-specific push connector would have coupled the platform's
 * retention policy to one company's roadmap.
 */
export function createR2AccessLogSink(bucket: unknown): AccessLogSink {
  const r2 = bucket as R2BucketLike;
  return {
    async ship(entries) {
      const first = entries[0];
      const last = entries[entries.length - 1];
      if (!first || !last) {
        // The sweep does not call `ship` with an empty batch; if some other caller does,
        // returning a ref to an object that was never written would be a lie.
        throw new Error('access-log sink: refusing to ship an empty batch');
      }
      const key = await accessLogKey(entries);
      const body = `${entries.map((e) => JSON.stringify(e)).join('\n')}\n`;
      await r2.put(key, body, {
        // `application/x-ndjson` so a browser or a fetch-based consumer streams it as
        // lines rather than trying to parse the whole object as one document.
        httpMetadata: { contentType: 'application/x-ndjson' },
        customMetadata: {
          firstId: first.id,
          lastId: last.id,
          rows: String(entries.length),
          // The wall-clock span, mirrored so a listing can answer "what covers March"
          // without fetching a single object.
          from: first.at,
          to: last.at,
        },
      });
      // Resolving here IS the durability claim the sweep relies on before it stamps
      // `drainedAt`: R2's `put` resolves after the write is committed.
      return { ref: key };
    },
  };
}

/**
 * The stored-copy lifecycle rule (#557) — the retention leg #36 left unmade.
 *
 * Every prune here is **operator-chosen**: these functions run only when a deployment
 * has named a window (the CP worker's `SCOPE_BACKUP_RETENTION_DAYS` /
 * `ACCESS_LOG_RETENTION_DAYS`), never on a default. That is the #553 posture — the
 * platform never deletes evidence on a schedule a human did not choose — applied to the
 * copies themselves. Enforced in code rather than by an R2 bucket lifecycle rule so the
 * policy is visible in the repo, testable against the fake bucket, and identical on any
 * future non-R2 store.
 *
 * Both prunes are age-based and **conservative by construction**: an object whose age
 * cannot be determined is kept, and a batch is deleted only when its NEWEST row is out
 * of the window — never one that still holds in-window rows. The walk collects stale
 * keys first and deletes after, so deletion never races the pagination cursor.
 */
interface PruneOptions {
  /**
   * Copies strictly older than this many days are dropped. `0` is honored (drop
   * everything on the next pass) — an operator can ask for it, as with the reap windows.
   */
  olderThanDays: number;
  /** Injected clock, for tests. */
  now?: () => Date;
}

/** Walk one prefix completely, returning every object's key + custom metadata. */
async function listAll(
  r2: R2BucketLike,
  prefix: string,
): Promise<{ key: string; customMetadata?: Record<string, string> }[]> {
  const out: { key: string; customMetadata?: Record<string, string> }[] = [];
  let cursor: string | undefined;
  do {
    const page = await r2.list({
      prefix,
      include: ['customMetadata'],
      ...(cursor ? { cursor } : {}),
    });
    out.push(...page.objects);
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return out;
}

const DAY_MS = 86_400_000;

/**
 * Drop `scopes/…` reap copies (#493) older than the window. A copy's age is its
 * `capturedAt`: the object's metadata, else the key's segment after the scope, which is the
 * manifest's name and the directory a paged copy's entries sit in (#2839). So a hand-uploaded
 * object without metadata still ages out rather than living forever by omission. An
 * unparsable timestamp keeps the copy: deleting what cannot be dated is not retention.
 *
 * A copy's manifest sorts before its entries (`.` before `/`), so it goes first: a pass cut
 * short leaves entries no backup names, for the next pass, never a backup missing its entries.
 *
 * Note the interaction with #37 (erasure): per-subject payloads inside these dumps are
 * sealed under per-subject DEKs, so an old copy's PII exposure is bounded by key
 * destruction already — this rule is the cost/hygiene bound, not the privacy one.
 */
export async function pruneScopeBackups(bucket: unknown, options: PruneOptions): Promise<number> {
  const r2 = bucket as R2BucketLike;
  const cutoff = (options.now?.() ?? new Date()).getTime() - options.olderThanDays * DAY_MS;
  let pruned = 0;
  for (const o of await listAll(r2, 'scopes/')) {
    const capturedAt =
      o.customMetadata?.capturedAt ?? (o.key.split('/')[3] ?? '').replace(/\.json$/, '');
    const at = new Date(capturedAt).getTime();
    if (Number.isNaN(at) || at >= cutoff) continue;
    await r2.delete(o.key);
    pruned += 1;
  }
  return pruned;
}

/** How many ended copies one pass deletes (K-79). What is left is the next pass's, oldest end first. */
const EXPIRED_COPIES_PER_PASS = 20;

/**
 * Delete the copies whose own end has passed: the safety copies a promote took (K-79) and the copies
 * of a deleted scope (K-84), and nothing else. It reads only the ends filed under
 * `scope-backup-expiry/`, so it runs on every pass at the cost of one list, and needs no window. A
 * backup a person took of an app that lives has none, and stays (`pruneScopeBackups` is its rule).
 *
 * The manifest goes first, so a pass cut short leaves entries no backup names, never a backup missing
 * its entries; the marker goes last, so the next pass finishes what this one left. A marker that
 * cannot be read as one is kept, and named in the log.
 */
export async function pruneEndedScopeBackups(bucket: unknown, options: { now?: () => Date; limit?: number } = {}): Promise<number> {
  const r2 = bucket as R2BucketLike;
  const now = (options.now?.() ?? new Date()).getTime();
  const limit = options.limit ?? EXPIRED_COPIES_PER_PASS;
  const ended: { marker: string; manifest: string }[] = [];
  let cursor: string | undefined;
  walk: do {
    const page = await r2.list({ prefix: EXPIRY_PREFIX, ...(cursor ? { cursor } : {}) });
    for (const { key } of page.objects) {
      const [expiresAt, tenantId, scopeId, ...of] = key.slice(EXPIRY_PREFIX.length).split('/');
      const at = Date.parse(expiresAt ?? '');
      const capturedAt = of.at(-1);
      // A plugin's copy is two levels further down (`filedUnder`).
      const known = of.length === 1 || (of.length === 3 && of[0] === INSIDE && of[1]);
      if (Number.isNaN(at) || !tenantId || !scopeId || !capturedAt || !known) {
        console.error('scope-backup-expiry: not a marker, kept', key);
        continue;
      }
      if (at > now || ended.length >= limit) break walk;
      ended.push({ marker: key, manifest: backupKey(tenantId, [scopeId, ...of.slice(0, -1)].join('/'), capturedAt) });
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  for (const { marker, manifest } of ended) {
    await r2.delete(manifest);
    const entries = manifest.replace(/\.json$/, '/');
    // Listed from the start each time: what was listed is gone before the next read.
    for (;;) {
      const page = await r2.list({ prefix: entries });
      if (page.objects.length === 0) break;
      await r2.delete(page.objects.map((o) => o.key));
      if (!page.truncated) break;
    }
    await r2.delete(marker);
  }
  return ended.length;
}

/** Crockford base32, the ULID alphabet — no I, L, O, U. */
const ULID_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** A ULID's timestamp: its first 10 chars, base32-decoded to epoch ms. Null when malformed. */
function ulidTimeMs(id: string): number | null {
  if (id.length !== 26) return null;
  let ms = 0;
  for (const ch of id.slice(0, 10)) {
    const v = ULID_ALPHABET.indexOf(ch.toUpperCase());
    if (v < 0) return null;
    ms = ms * 32 + v;
  }
  return ms;
}

/**
 * Drop `access-log/…` NDJSON batches (#553) whose NEWEST row is older than the window.
 * Age comes from the mirrored `to` metadata, falling back to the key's own `lastId` (a
 * ULID carries its timestamp), so a batch is datable from either half of what `ship`
 * wrote. Undatable ⇒ kept, as above.
 *
 * The rows themselves already left the directory DO — `pruneAccessLog` deleted them only
 * after this object durably existed — so this window is where the record's Tier 2
 * lifetime finally ends, and choosing it is choosing how far back "which rows left, and
 * when" can be answered from the object store. The admin log's own `drainAccessLog` /
 * `pruneAccessLog` rows are never touched: the egress stays witnessed after its payload
 * expires.
 */
export async function pruneAccessLogBatches(
  bucket: unknown,
  options: PruneOptions,
): Promise<number> {
  const r2 = bucket as R2BucketLike;
  const cutoff = (options.now?.() ?? new Date()).getTime() - options.olderThanDays * DAY_MS;
  let pruned = 0;
  for (const o of await listAll(r2, 'access-log/')) {
    let newest: number | null = null;
    if (o.customMetadata?.to) {
      const at = new Date(o.customMetadata.to).getTime();
      newest = Number.isNaN(at) ? null : at;
    }
    if (newest === null) {
      // The lastId is chars 27…52 of the name, with or without the digest after it.
      const lastId = accessLogKeyLastId(o.key);
      newest = lastId ? ulidTimeMs(lastId) : null;
    }
    if (newest === null || newest >= cutoff) continue;
    await r2.delete(o.key);
    pruned += 1;
  }
  return pruned;
}
