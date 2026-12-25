import {
  SOURCE_READ_REASON,
  isVerticalConnectorProvider,
  permissionKey,
  sourceBindingModeKey,
  sourceBindingModeView,
  storedSourceBindingMode,
  type Connection,
  type PlatformActorId,
  type ScopeId,
  type SourceBindingMode,
  type SourceBindingModeView,
  type StoredSourceBindingMode,
  type TenantId,
} from '@substrat-run/contracts';
import { ulid, type ScopeHost } from '@substrat-run/kernel';
import { auditedChange } from './audited-change.js';
import { sourceUploadRefusal } from './source-upload-relay.js';
import type { SourceUploadPrepared } from './vertical-connectors.js';

/**
 * #4315 (source-item-presign.md §5.3, §11 Q3 and Q4): the tenant's door to choose, per bound folder,
 * whether an app may only read it or may also upload to it. `read` is the default, and what every
 * binding made before this door means.
 *
 * - **The choice is the one the contracts already store**, `vc:mode:<scopeId>` on the connection,
 *   keyed to the binding's `boundAt` (`storedSourceBindingMode`), so a folder bound again starts at
 *   `read`. Nothing else is written.
 * - **Refused for a provider that cannot upload**: a connection whose connector declares no `upload`,
 *   or has no typed host to send one to, answers `source_presign_unsupported`, as an upload would.
 *   The read answers the same, so a page offers no choice that the write would refuse.
 * - **Audited** as a binding change (`recordConnectionBindingChange` with `mode`), intent and outcome,
 *   naming the person whose check passed. A change to the mode the folder already has writes nothing.
 * - **A switch to `read` ends the folder's open uploads first** (§5.8), through
 *   {@link SourceBindingModeOptions.abortOpenUploads}, and only then writes `read`.
 *
 * Reached only where `SOURCE_ITEM_UPLOAD=on`; elsewhere the route is not served, and the door answers
 * as it did before it existed.
 */
export interface SourceBindingModeOptions {
  /** The binding, its mode and the provider's `upload` declaration (`verticalConnectorUploader`), as the relay reads them. */
  uploader(connection: Connection, scopeId: ScopeId): Promise<SourceUploadPrepared>;
  /** The platform's clock, in milliseconds. */
  now(): number;
  /**
   * The seam §12 step 13 fills: abort every open upload the platform recorded for this binding, and
   * settle each session `aborted`, before the folder reads `read` (§5.8). Best effort; it must not
   * throw for an abort the provider refused. Until it is passed, a folder switched to `read` keeps its
   * open uploads until their expiry, when the connection's alarm aborts them (§17): no later step but
   * an abort is served meanwhile, since every other step checks the mode first.
   */
  abortOpenUploads?(connection: Connection, scopeId: ScopeId): Promise<void>;
}

export interface SourceBindingModeTarget {
  tenantId: TenantId;
  scopeId: ScopeId;
  connectionId: string;
}

type Bound = { connection: Connection; prepared: Extract<SourceUploadPrepared, { ok: true }> };

async function boundForUploads(host: ScopeHost, actor: PlatformActorId, target: SourceBindingModeTarget, options: SourceBindingModeOptions): Promise<Bound> {
  const connection = (await host.admin.listConnections(actor, { tenantId: target.tenantId })).find((c) => c.id === target.connectionId);
  if (!connection || connection.status !== 'active') throw sourceUploadRefusal(SOURCE_READ_REASON.disconnected);
  if (!isVerticalConnectorProvider(connection.provider)) throw sourceUploadRefusal(SOURCE_READ_REASON.presignUnsupported);
  const prepared = await options.uploader(connection, target.scopeId);
  if (!prepared.ok) throw sourceUploadRefusal(prepared.why === 'disconnected' ? SOURCE_READ_REASON.disconnected : SOURCE_READ_REASON.presignUnsupported);
  return { connection, prepared };
}

async function storedChoice(host: ScopeHost, connection: Connection, scopeId: ScopeId): Promise<StoredSourceBindingMode | null> {
  const parsed = storedSourceBindingMode.safeParse(await host.admin.getConnectorState(connection.id, sourceBindingModeKey(scopeId), { tenantId: connection.tenantId }));
  return parsed.success ? parsed.data : null;
}

function viewOf(bound: Bound, scopeId: ScopeId, mode: SourceBindingMode, stored: StoredSourceBindingMode | null): SourceBindingModeView {
  const current = stored && stored.boundAt === bound.prepared.binding.boundAt ? stored : null;
  return sourceBindingModeView.parse({
    connectionId: bound.connection.id,
    scopeId,
    mode,
    conditionalCreate: bound.prepared.upload.conditionalCreate,
    setAt: current?.setAt ?? null,
  });
}

/** One bound folder's mode, for the connection's page. */
export async function readSourceBindingMode(
  host: ScopeHost,
  actor: PlatformActorId,
  target: SourceBindingModeTarget,
  options: SourceBindingModeOptions,
): Promise<SourceBindingModeView> {
  const bound = await boundForUploads(host, actor, target, options);
  return viewOf(bound, target.scopeId, bound.prepared.mode, await storedChoice(host, bound.connection, target.scopeId));
}

/** Set one bound folder's mode. See the module header for the order and what is refused. */
export async function setSourceBindingMode(
  host: ScopeHost,
  actor: PlatformActorId,
  input: SourceBindingModeTarget & { mode: SourceBindingMode; changedBy?: string },
  options: SourceBindingModeOptions,
): Promise<SourceBindingModeView & { changed: boolean; auditWarning?: string }> {
  const bound = await boundForUploads(host, actor, input, options);
  const { connection, prepared } = bound;
  if (prepared.mode === input.mode) {
    return { ...viewOf(bound, input.scopeId, prepared.mode, await storedChoice(host, connection, input.scopeId)), changed: false };
  }
  const value = storedSourceBindingMode.parse({ mode: input.mode, boundAt: prepared.binding.boundAt, setAt: new Date(options.now()).toISOString() });
  const operationId = ulid();
  const done = await auditedChange({
    flow: 'source-binding-mode',
    operationId,
    run: async () => {
      // §5.8: the open uploads first, while the folder still admits them, then the mode.
      if (input.mode === 'read') await options.abortOpenUploads?.(connection, input.scopeId);
      await host.admin.putConnectorState(connection.id, sourceBindingModeKey(input.scopeId), value, { tenantId: connection.tenantId });
    },
    refused: () => false,
    record: (phase) =>
      host.admin.recordConnectionBindingChange(actor, {
        tenantId: connection.tenantId,
        scopeId: input.scopeId,
        operationId,
        connectionId: connection.id,
        provider: connection.provider,
        operation: prepared.binding.operation,
        permission: permissionKey.parse(prepared.binding.permission),
        mode: input.mode,
        ...(input.changedBy ? { requestedBy: input.changedBy } : {}),
        ...(phase.phase === 'applied' ? { phase: 'applied' } : phase),
      }),
  });
  if ('error' in done) throw done.error;
  return {
    ...viewOf(bound, input.scopeId, input.mode, value),
    changed: true,
    ...('unrecorded' in done ? { auditWarning: done.unrecorded } : {}),
  };
}
