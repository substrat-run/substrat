import {
  SOURCE_BINDING_FOLDERS_MAX,
  SOURCE_BINDING_MODE_PREFIX,
  SOURCE_CREDENTIAL_GENERATION_KEY,
  SOURCE_READ_REASON,
  sourceBindingFolders,
  sourceBindingModeOf,
  fileSourceRoot,
  storedCredentialGeneration,
  isVerticalConnectorProvider,
  permissionKey,
  sourceBindingModeKey,
  sourceBindingModeView,
  storedSourceBindingMode,
  type Connection,
  type FileSourceRoot,
  type PlatformActorId,
  type ScopeId,
  type SourceBindingFolders,
  type SourceBindingMode,
  type ConnectionId,
  type SourceBindingModeView,
  type StoredCredentialGeneration,
  type StoredSourceBindingMode,
  type TenantId,
  substratError,
} from '@substrat-run/contracts';
import { ulid, type ScopeHost } from '@substrat-run/kernel';
import { auditedChange } from './audited-change.js';
import { isConnectionHolder } from './connection-shares.js';
import { sourceConnectionLive } from './source-connection-live.js';
import { sourceUploadRefusal } from './source-upload-relay.js';
import { resolveVerticalConnectorTarget, storedBindings, type SourceUploadPrepared, type VerticalConnectorReads } from './vertical-connectors.js';

/**
 * #4315 (source-item-presign.md §5.3, §11 Q3 and Q4): the tenant's door to choose, per bound folder,
 * whether an app may only read it or may also upload to it. `read` is the default, and what every
 * binding made before this door means.
 *
 * - **The choice is the one the contracts already store**, `vc:mode:<scopeId>` on the connection,
 *   keyed to the binding's `boundAt` (`storedSourceBindingMode`), so a folder bound again starts at
 *   `read`. Nothing else is written.
 * - **Refused for a provider that cannot upload**: a connection whose connector declares no `upload`,
 *   no key fields for the platform to sign it with (`presign.signing`), or no typed host to send it to, answers `source_presign_unsupported`, as an upload would.
 *   The read answers the same, so a page offers no choice that the write would refuse.
 * - **Audited** as a binding change (`recordConnectionBindingChange` with `mode`), intent and outcome,
 *   naming the person whose check passed, whom every call must name. A change to the mode the folder
 *   already has writes nothing.
 * - **A switch to `read` writes `read` first, then ends the folder's open uploads** (§5.8), through
 *   {@link SourceBindingModeOptions.abortOpenUploads}. In that order no start can slip in between: once
 *   `read` is written every step but an abort is refused, and an abort skips the mode (§17), so the
 *   abort after it still reaches every upload recorded before. (A revoke aborts first, because its
 *   credential is about to go; a switch to `read` keeps the credential.)
 * - **A connection that is not the scope's own is widened by its holder alone.** A tenant connection
 *   reaches an install through its share list (D-99) or through an `every-install` landing; for either,
 *   only the person who connected it may set `read-write`, as only they may share it
 *   (`isConnectionHolder`, the check `connection-shares.ts` makes): the scope's integrations key is not
 *   enough to make a colleague's account a writer to their storage (§20). A scope's own connection keeps
 *   the scope's key as the rule. Anyone permitted may set `read`,
 *   since that only narrows. The answer says which applies, for the person asking.
 * - **The folder is named** in the answer (`bucket/prefix` of the binding's root), so the page says
 *   which folder an app may upload into.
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
   * The seam §12 step 13 fills (§20): abort every open upload the platform recorded for this binding,
   * and settle each the provider aborted `aborted`; one it refused keeps its record, made due, for the
   * connection's alarm to retry. Called once `read` is written and its change recorded (§5.8). It does
   * not throw; should it, the throw is logged and the switch still answers, since the alarm ends what is
   * left (§17). Until it is passed, that alarm is all there is; no step but an abort
   * is served for those uploads meanwhile, since every other step checks the mode first.
   */
  abortOpenUploads?(connection: Connection, scopeId: ScopeId): Promise<void>;
  /**
   * #4315 (rfc §25): whether the connection's connector takes platform-signed uploads, as the app's serving version
   * declares it (`upload` with `presign.signing`), read once for the connection, not per scope. The folder list shows
   * no folder without it, and none where it answers false.
   */
  takesUploads?(connection: Connection): Promise<boolean>;
}

export interface SourceBindingModeTarget {
  tenantId: TenantId;
  scopeId: ScopeId;
  connectionId: string;
}

/** Said when someone other than the holder of a connection that is not the scope's own asks for `read-write`. */
export const SHARED_WRITE_HOLDER_ONLY =
  "this account is the team's, connected by one person, so only they can let the app upload to it";

type Bound = { connection: Connection; prepared: Extract<SourceUploadPrepared, { ok: true }>; root: FileSourceRoot; holderOnly: boolean };

async function boundForUploads(host: ScopeHost, actor: PlatformActorId, target: SourceBindingModeTarget, options: SourceBindingModeOptions): Promise<Bound> {
  const connection = (await host.admin.listConnections(actor, { tenantId: target.tenantId })).find((c) => c.id === target.connectionId);
  if (!connection || !sourceConnectionLive(connection)) throw sourceUploadRefusal(SOURCE_READ_REASON.disconnected);
  if (!isVerticalConnectorProvider(connection.provider)) throw sourceUploadRefusal(SOURCE_READ_REASON.presignUnsupported);
  const prepared = await options.uploader(connection, target.scopeId);
  if (!prepared.ok) throw sourceUploadRefusal(prepared.why === 'disconnected' ? SOURCE_READ_REASON.disconnected : SOURCE_READ_REASON.presignUnsupported);
  // The relay refuses a binding with no root it can build a key under; so does the door.
  const root = fileSourceRoot.safeParse(prepared.binding.options.fileSourceRoot);
  if (!root.success) throw sourceUploadRefusal(SOURCE_READ_REASON.presignUnsupported);
  // §20: shared with the scope or landed in it, a team connection is its holder's to widen; only the scope's own is the scope's.
  return { connection, prepared, root: root.data, holderOnly: connection.ownerScopeId !== target.scopeId };
}

async function storedChoice(host: ScopeHost, connection: Connection, scopeId: ScopeId): Promise<StoredSourceBindingMode | null> {
  const parsed = storedSourceBindingMode.safeParse(await host.admin.getConnectorState(connection.id, sourceBindingModeKey(scopeId), { tenantId: connection.tenantId }));
  return parsed.success ? parsed.data : null;
}

function viewOf(bound: Bound, scopeId: ScopeId, mode: SourceBindingMode, stored: StoredSourceBindingMode | null, askedBy: string | undefined): SourceBindingModeView {
  // A choice made for an earlier binding or an earlier key (#4315) is not the folder's: no time is shown for it.
  const current = stored && stored.boundAt === bound.prepared.binding.boundAt && stored.mode === mode ? stored : null;
  return sourceBindingModeView.parse({
    connectionId: bound.connection.id,
    scopeId,
    mode,
    conditionalCreate: bound.prepared.upload.conditionalCreate,
    folder: bound.root.prefix === '' ? bound.root.bucket : `${bound.root.bucket}/${bound.root.prefix}`,
    holderOnly: bound.holderOnly,
    mayAllowUploads: !bound.holderOnly || (askedBy !== undefined && isConnectionHolder(bound.connection, askedBy)),
    setAt: current?.setAt ?? null,
  });
}

/** One bound folder's mode, for the connection's page; `askedBy` is the person it is shown to. */
export async function readSourceBindingMode(
  host: ScopeHost,
  actor: PlatformActorId,
  target: SourceBindingModeTarget & { askedBy?: string },
  options: SourceBindingModeOptions,
): Promise<SourceBindingModeView> {
  const bound = await boundForUploads(host, actor, target, options);
  return viewOf(bound, target.scopeId, bound.prepared.mode, await storedChoice(host, bound.connection, target.scopeId), target.askedBy);
}

/**
 * #4315 (rfc §25): whether a connection's connector takes uploads at all, read once for the connection (no scope
 * named) off the declaration its app's serving version carries: an upload and a presign that names its signing key,
 * as the uploader asks (`prepareSourceUpload`). A sync or webhook connector binds folders too, and a choice stored for
 * one of them would read `read-write` where the uploader refuses every upload. `SourceBindingModeOptions.takesUploads`.
 * The uploader resolves per scope (the scope's running version), this per connection (the app's serving version), so
 * a folder in a scope pinned to another version of the app may take uploads where the list says none, or the reverse.
 */
export async function connectionTakesUploads(reads: VerticalConnectorReads, connection: Connection): Promise<boolean> {
  const found = await resolveVerticalConnectorTarget(reads, {
    tenantId: connection.tenantId,
    vertical: connection.vertical,
    scopeId: null,
    provider: connection.provider,
  });
  return !('refused' in found) && found.declaration.upload !== undefined && found.declaration.presign?.signing !== undefined;
}

/**
 * #4315 (rfc §25): every bound folder of one of the tenant's connections, for the team's list: each scope, when its
 * folder was bound, its mode as it applies now and when that mode was chosen, at most
 * {@link SOURCE_BINDING_FOLDERS_MAX} (or `max`, when lower), sorted by scope, with how many there are in all. Read from the connection's own
 * stored state alone (its bindings, its folders' choices and its credential generation): no scope is read, no
 * connector is called, nothing is written. A choice made for an earlier binding or an earlier key reads `read`, as
 * the relay reads it. No folder name and no binding option is answered: they come from what the app supplied.
 * A connection that is not live, whose provider keeps no bindings, or whose connector takes no uploads
 * ({@link SourceBindingModeOptions.takesUploads}, read once for the connection) lists none.
 */
export async function listSourceBindingFolders(
  host: ScopeHost,
  actor: PlatformActorId,
  target: { tenantId: TenantId; connectionId: string },
  options: Pick<SourceBindingModeOptions, 'takesUploads'> & { max?: number },
): Promise<SourceBindingFolders> {
  const max = Math.min(options.max ?? SOURCE_BINDING_FOLDERS_MAX, SOURCE_BINDING_FOLDERS_MAX);
  const connection = (await host.admin.listConnections(actor, { tenantId: target.tenantId })).find((c) => c.id === target.connectionId);
  if (!connection) throw substratError('not_found', 'unknown connection');
  // A connector that takes no uploads has folders with no mode: none is listed, rather than a choice the relay refuses.
  const takesUploads =
    isVerticalConnectorProvider(connection.provider) && sourceConnectionLive(connection) && options.takesUploads !== undefined && (await options.takesUploads(connection));
  if (!takesUploads) return sourceBindingFolders.parse({ connectionId: connection.id, takesUploads: false, folders: [], total: 0 });
  const of = { tenantId: connection.tenantId };
  const [bindings, choices, generation] = await Promise.all([
    storedBindings(host, connection),
    host.admin.listConnectorState(connection.id, SOURCE_BINDING_MODE_PREFIX, of),
    host.admin.getConnectorState(connection.id, SOURCE_CREDENTIAL_GENERATION_KEY, of),
  ]);
  const chosen = new Map(choices.map((r) => [r.key.slice(SOURCE_BINDING_MODE_PREFIX.length), r.value]));
  const folders = [...bindings]
    .sort((a, b) => (a.scopeId < b.scopeId ? -1 : a.scopeId > b.scopeId ? 1 : 0))
    .slice(0, max)
    .map((binding) => {
      const mode = sourceBindingModeOf(binding, chosen.get(binding.scopeId), generation);
      // As on one folder's page: a time is shown only for the choice the folder has now.
      const choice = storedSourceBindingMode.safeParse(chosen.get(binding.scopeId));
      const setAt = choice.success && choice.data.boundAt === binding.boundAt && choice.data.mode === mode ? choice.data.setAt : null;
      return { scopeId: binding.scopeId, boundAt: binding.boundAt, mode, setAt };
    });
  return sourceBindingFolders.parse({ connectionId: connection.id, takesUploads: true, folders, total: bindings.length });
}

/** Set one bound folder's mode. See the module header for the order and what is refused. */
export async function setSourceBindingMode(
  host: ScopeHost,
  actor: PlatformActorId,
  input: SourceBindingModeTarget & {
    mode: SourceBindingMode;
    changedBy: string;
    /**
     * #4315 (B4, C1): the generation this very submit's rotation wrote (`raiseCredentialGeneration`), when the
     * person typed the connection's credential in it. It is the proof that lets them choose `read-write`
     * whoever connected the account first, and the write lands only while it is still the connection's
     * generation. Without it (the dashboard's door), the generation held now is the one the write is fenced on.
     */
    credential?: StoredCredentialGeneration;
    /**
     * #4315: the binding the person's answer was for (its `boundAt`), when a form showed one. The choice is recorded
     * for that binding and no other: refused when the folder is bound another way now, and stored with this
     * `boundAt`, so a binding made again at any later moment matches no choice and reads `read`.
     */
    boundAt?: string;
  },
  options: SourceBindingModeOptions,
): Promise<SourceBindingModeView & { changed: boolean; auditWarning?: string }> {
  const bound = await boundForUploads(host, actor, input, options);
  const { connection, prepared } = bound;
  // D-99, §20: widening a connection that is not the scope's own is its holder's alone; narrowing is anyone's the
  // caller permits. A person who typed the credential in this submit holds it, which is the proof (B4).
  if (input.mode === 'read-write' && bound.holderOnly && !input.credential && !isConnectionHolder(connection, input.changedBy)) {
    throw substratError('forbidden', SHARED_WRITE_HOLDER_ONLY);
  }
  const of = { tenantId: connection.tenantId };
  // C1: the generation the write is fenced on, and the one the choice is recorded for.
  if (input.boundAt !== undefined && input.boundAt !== prepared.binding.boundAt) {
    throw substratError('conflict', 'the folder was connected again after the question was shown; nothing was changed');
  }
  const fence = input.credential ?? (await host.admin.getConnectorState(connection.id, SOURCE_CREDENTIAL_GENERATION_KEY, of));
  const generation = storedCredentialGeneration.safeParse(fence);
  if (prepared.mode === input.mode) {
    return { ...viewOf(bound, input.scopeId, prepared.mode, await storedChoice(host, connection, input.scopeId), input.changedBy), changed: false };
  }
  const value = storedSourceBindingMode.parse({
    mode: input.mode,
    boundAt: input.boundAt ?? prepared.binding.boundAt,
    setAt: new Date(options.now()).toISOString(),
    ...(generation.success ? { generation: generation.data.generation } : {}),
  });
  const operationId = ulid();
  const done = await auditedChange({
    flow: 'source-binding-mode',
    operationId,
    // Written only while the connection's generation is still the fence: a rotation in between wins, and the
    // choice made for the credential it replaced is never recorded for the new one.
    run: async () => {
      const landed = await host.admin.putConnectorStateFenced(connection.id, { key: SOURCE_CREDENTIAL_GENERATION_KEY, expected: fence }, [{ key: sourceBindingModeKey(input.scopeId), value }], of);
      if (!landed) throw substratError('conflict', "the connection's key changed while its folder's mode was being set; nothing was changed");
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
        requestedBy: input.changedBy,
        ...(phase.phase === 'applied' ? { phase: 'applied' } : phase),
      }),
  });
  if ('error' in done) throw done.error;
  // §5.8: `read` is written, so no step but an abort is served from here; now end what is open.
  if (input.mode === 'read' && options.abortOpenUploads) {
    try {
      await options.abortOpenUploads(connection, input.scopeId);
    } catch (err) {
      // Best effort: the connection's alarm aborts what is left at its expiry (§17).
      console.error('source-binding-mode: the open uploads were not all aborted; the alarm ends them at expiry', {
        connectionId: connection.id,
        scopeId: input.scopeId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return {
    ...viewOf(bound, input.scopeId, input.mode, value, input.changedBy),
    changed: true,
    ...('unrecorded' in done ? { auditWarning: done.unrecorded } : {}),
  };
}
