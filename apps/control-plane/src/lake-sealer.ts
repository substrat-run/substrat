/**
 * K-74 (owner decision 2026-12-09): the sealer behind a script-side lake writer. The app's own script
 * reads its scope's undrained events and writes them to the outbox stream; the per-subject keys stay
 * in the directory, so it asks this entrypoint to seal a batch's personal-data payloads first.
 *
 * Who may ask: the calling app is named by the service binding's props, which only the uploader sets,
 * and it must be on `DELIVERY_BROKER_LAKE_WRITER_APPS`, a list of exact registry app IDs. Never `all`:
 * code an app wrote shares its script's isolate, and a script that writes the shared stream can write
 * a row under any tenant's id, which the control plane's own writer never let it. Until RFC §6.4 gives
 * that code an isolate of its own, only the platform's first-party apps are listed (the same interim
 * the owner chose for the relay on 2026-12-09). The scope must be that tenant's, of that app, and its
 * lake its broker's (`DELIVERY_BROKER_LAKE`), the rule the drain route applies to the broker's ask.
 *
 * Unset or `off` (the default): every ask is refused, and no uploader binds it.
 */
import {
  LAKE_SEALER_MAX_ITEMS,
  scopeId as scopeIdSchema,
  tenantId as tenantIdSchema,
  verticalSlug,
  type LakeMarkAnswer,
  type LakeSealAnswer,
  type LakeSealedCell,
  type LakeSealItem,
  type Scope,
} from '@substrat-run/contracts';

/** The most plaintext one seal call takes, in UTF-16 code units: a batch's payloads, bounded. */
export const LAKE_SEALER_MAX_CHARS = 4 * 1024 * 1024;

/**
 * `DELIVERY_BROKER_LAKE_WRITER_APPS` → the listed app IDs. `off` or unset is none; anything that is
 * not a list of exact app IDs (`all` included) is logged and read as none.
 */
export function lakeWriterAppsOf(raw: string | undefined, warn: (message: string) => void = console.error): ReadonlySet<string> {
  const text = raw?.trim() ?? '';
  if (text === '' || text === 'off') return new Set();
  const apps = text.split(',').map((app) => app.trim()).filter((app) => app !== '');
  if (apps.some((app) => app === 'all' || app === 'on' || !verticalSlug.safeParse(app).success)) {
    warn('DELIVERY_BROKER_LAKE_WRITER_APPS is not a list of exact app IDs, so no script writes its own lake');
    return new Set();
  }
  return new Set(apps);
}

export interface LakeSealerDeps {
  /** The listed apps (`lakeWriterAppsOf`). */
  apps: ReadonlySet<string>;
  /** The binding's props, as the uploader set them. */
  props: unknown;
  /** The directory's record of the scope, or undefined. */
  record(tenantId: string, scopeId: string): Promise<Pick<Scope, 'tenantId' | 'id' | 'vertical'> | undefined>;
  /** Whether the scope's lake is its broker's (`brokerOwnsLakeOf`). */
  ownsLake(rec: Pick<Scope, 'tenantId' | 'id' | 'vertical'>): Promise<boolean>;
  /** `LAKE_PAYLOAD_SEAL`, read by `lakePayloadSealOf`. */
  sealing: boolean;
  /** The directory's `sealSubjectPayloads`, positional. */
  seal(tenantId: string, scopeId: string, items: readonly LakeSealItem[]): Promise<(LakeSealedCell | null)[]>;
}

const refused = (reason: string): LakeSealAnswer => ({ ok: false, reason });

/** Answers one seal ask; never throws for a refusal, only for a failed directory call. */
export async function sealForLakeWriter(deps: LakeSealerDeps, rawTenant: unknown, rawScope: unknown, rawItems: unknown): Promise<LakeSealAnswer> {
  const app = (deps.props as { app?: unknown } | undefined)?.app;
  if (typeof app !== 'string' || !deps.apps.has(app)) return refused('this app does not write its own lake here');
  const t = tenantIdSchema.safeParse(rawTenant);
  const s = scopeIdSchema.safeParse(rawScope);
  if (!t.success || !s.success) return refused('not a tenant and scope id');
  const items = itemsOf(rawItems);
  if (typeof items === 'string') return refused(items);
  const rec = await deps.record(t.data, s.data);
  if (!rec || rec.tenantId !== t.data || rec.id !== s.data || rec.vertical !== app) return refused("not a scope of this app's");
  if (!(await deps.ownsLake(rec))) return refused("this scope's lake is not its broker's");
  if (!deps.sealing) return { ok: true, seal: 'off' };
  if (items.length === 0) return { ok: true, seal: 'on', cells: [] };
  const cells = await deps.seal(t.data, s.data, items);
  if (cells.length !== items.length) throw new Error(`the sealer answered ${cells.length} of ${items.length} payloads`);
  return { ok: true, seal: 'on', cells: cells.map((c) => (c ? { keyId: c.keyId, ciphertext: c.ciphertext } : null)) };
}

export interface LakeMarkDeps {
  apps: ReadonlySet<string>;
  props: unknown;
  record: LakeSealerDeps['record'];
  /** The directory's `markEventsDrained`: delegated to the scope's deployment, and admin-logged. */
  markDrained(tenantId: string, scopeId: string, eventIds: readonly string[]): Promise<number>;
}

/**
 * Stamps a batch the writer shipped. Admitted for the listed app's own scope, whether or not its lake
 * is still its broker's: the bytes are already in the stream, and a refused stamp would only ship them
 * again.
 */
export async function markShippedForLakeWriter(deps: LakeMarkDeps, rawTenant: unknown, rawScope: unknown, rawIds: unknown): Promise<LakeMarkAnswer> {
  const app = (deps.props as { app?: unknown } | undefined)?.app;
  if (typeof app !== 'string' || !deps.apps.has(app)) return { ok: false, reason: 'this app does not write its own lake here' };
  const t = tenantIdSchema.safeParse(rawTenant);
  const s = scopeIdSchema.safeParse(rawScope);
  if (!t.success || !s.success) return { ok: false, reason: 'not a tenant and scope id' };
  if (!Array.isArray(rawIds) || rawIds.length > LAKE_SEALER_MAX_ITEMS || rawIds.some((id) => typeof id !== 'string' || id === '' || id.length > 64)) {
    return { ok: false, reason: `event ids, at most ${LAKE_SEALER_MAX_ITEMS} per call` };
  }
  const rec = await deps.record(t.data, s.data);
  if (!rec || rec.tenantId !== t.data || rec.id !== s.data || rec.vertical !== app) return { ok: false, reason: "not a scope of this app's" };
  if (rawIds.length === 0) return { ok: true, drained: 0 };
  return { ok: true, drained: await deps.markDrained(t.data, s.data, rawIds as string[]) };
}

function itemsOf(raw: unknown): LakeSealItem[] | string {
  if (!Array.isArray(raw)) return 'items must be a list';
  if (raw.length > LAKE_SEALER_MAX_ITEMS) return `at most ${LAKE_SEALER_MAX_ITEMS} payloads per call`;
  let chars = 0;
  const items: LakeSealItem[] = [];
  for (const item of raw) {
    const { subjectId, plaintext } = (item ?? {}) as { subjectId?: unknown; plaintext?: unknown };
    if (typeof subjectId !== 'string' || subjectId === '' || typeof plaintext !== 'string') return 'each item is a subject id and a payload';
    chars += plaintext.length;
    if (chars > LAKE_SEALER_MAX_CHARS) return 'the payloads are too large for one call';
    items.push({ subjectId, plaintext });
  }
  return items;
}

/** The settings the uploader's lake writer reads. */
export interface LakeWriterSettings {
  DELIVERY_BROKER_LAKE_WRITER_APPS?: string;
  /** The outbox stream's id: the same stream the control plane's own `SUBSTRAT_OUTBOX_STREAM` binds. */
  OUTBOX_LAKE_STREAM?: string;
  /** This environment's control-plane Worker service name, which serves `LakeSealerCalls`. */
  LAKE_SEALER_SERVICE?: string;
  /** Whether the outbox stream carries `trace_id` (the control plane's own row shape). */
  LAKE_EVENTS_TRACE_ID?: string;
}

/** The writer's three bindings' values when they are all valid: unset with no app listed, else refused with why. */
export function lakeWriterOf(
  env: LakeWriterSettings,
): { state: 'unset' } | { state: 'refused'; reason: string } | { state: 'ready'; writer: { stream: string; service: string; apps: ReadonlySet<string>; traceId: boolean } } {
  const apps = lakeWriterAppsOf(env.DELIVERY_BROKER_LAKE_WRITER_APPS, () => undefined);
  if (apps.size === 0) {
    return namesSomething(env.DELIVERY_BROKER_LAKE_WRITER_APPS)
      ? { state: 'refused', reason: 'DELIVERY_BROKER_LAKE_WRITER_APPS is not a list of exact app IDs' }
      : { state: 'unset' };
  }
  const stream = env.OUTBOX_LAKE_STREAM?.trim() ?? '';
  if (!/^[0-9a-f]{32}$/.test(stream) || /^0+$/.test(stream)) {
    return { state: 'refused', reason: 'OUTBOX_LAKE_STREAM is not a Pipelines stream id (32 lowercase hex, not the placeholder)' };
  }
  const service = env.LAKE_SEALER_SERVICE?.trim() ?? '';
  if (!/^[a-z0-9][a-z0-9-]*$/.test(service)) return { state: 'refused', reason: 'LAKE_SEALER_SERVICE is not a Worker service name' };
  return { state: 'ready', writer: { stream, service, apps, traceId: env.LAKE_EVENTS_TRACE_ID === 'on' } };
}

/** A value that names something, so its being read as none is a refusal rather than unset. */
function namesSomething(raw: string | undefined): boolean {
  const text = raw?.trim() ?? '';
  return text !== '' && text !== 'off';
}
