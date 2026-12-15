/**
 * An app's named environments in a tenant (`app_environments`, `environment_secrets`, D-83, #3530), as the
 * units both stores run: the one directory (`ControlPlaneDO`) and, for a tenant whose directory reads are
 * cut over (K-68 step 3e, `directory-cutover.ts`), the tenant's own `TenantDirectoryDO`. The fifteenth
 * family. The rules are the kernel's (`app-environments.ts`), which read the tenant's scopes beside them.
 *
 * One fact is not the tenant's: a version's two digests, which a serve is judged on (#3638). The directory
 * reads those two versions from the registry's rows and hands them in (`digests`).
 *
 * Each unit answers what changed and its admin row, completed here from what only the write knows: the row
 * names the preview's scope, a setting's key, and never a value, a secret or a recording.
 */
import {
  claimEnvironmentServeIn,
  connectionReachIn,
  defineEnvironmentIn,
  environmentSecretsIn,
  environmentServeChangeAudit,
  environmentSettingAudit,
  environmentsOf,
  homeScopeIn,
  releaseEnvironmentServeIn,
  removeEnvironmentIn,
  setEnvironmentConnectorRecordingIn,
  setEnvironmentEffectsIn,
  setEnvironmentPeerPairIn,
  setEnvironmentPeerRecordingIn,
  setEnvironmentSecretIn,
  setEnvironmentServingIn,
  setEnvironmentSettingIn,
  environmentPreviewOfScopeIn,
  environmentRecordedConnectorIn,
  environmentServedVersionIn,
  type CheckpointSide,
  type DefineEnvironmentInput,
  type EnvironmentSecretRow,
  type EnvironmentSettingWrite,
  type SealedSecret,
  type SwitchSql,
} from '@substrat-run/kernel';
import {
  fromWireFailure,
  isSubstratError,
  toWireFailure,
  type AppEnvironment,
  type ConnectionReach,
  type ConnectorRecording,
  type EnvironmentEffects,
  type EnvironmentServeAcknowledgement,
  type EnvironmentServeChange,
  type EnvironmentServing,
  type PeerRecording,
  type RecordedConnector,
  type ScopeId,
  type TenantId,
  type WireFailure,
} from '@substrat-run/contracts';
import { touchedBy, type RowsOf, type TouchStore } from './directory-touched-rows.js';

export const APP_ENVIRONMENTS = 'app_environments';
export const ENVIRONMENT_SECRETS = 'environment_secrets';

/** An admin row as a unit hands it on: the directory's `recordAdmin` input, opaque here. */
export interface EnvironmentAdminEntry {
  id: string;
  [field: string]: unknown;
}

/** A store a unit writes: its SQL, its admin log, and the keys it wrote. */
export interface EnvironmentStore extends TouchStore {
  admin(entry: EnvironmentAdminEntry): void;
}

/** One app's environment in a tenant, as a call names it. */
export interface EnvironmentKey {
  tenantId: TenantId;
  vertical: string;
  name: string;
}

const switchSqlOf = (sql: SqlStorage): SwitchSql => ({
  all: (q, ...params) => sql.exec(q, ...params).toArray() as Record<string, unknown>[],
  run: (q, ...params) => {
    sql.exec(q, ...params);
  },
});

const rowsOf = (input: EnvironmentKey): RowsOf[] =>
  [APP_ENVIRONMENTS, ENVIRONMENT_SECRETS].map((table) => ({
    table, where: 'tenant_id = ? AND vertical = ? AND name = ?', params: [input.tenantId, input.vertical, input.name],
  }));

/** One unit of the fifteenth family. The directory runs the same op on its own rows for a tenant that is not cut over. */
export type EnvironmentOp =
  | { kind: 'define'; input: EnvironmentKey; at: string; by: string; audit: EnvironmentAdminEntry }
  | { kind: 'remove'; input: EnvironmentKey; audit: EnvironmentAdminEntry }
  | {
      kind: 'serving'; input: EnvironmentKey; next: EnvironmentServing; expected: EnvironmentServing | null; claim: string | null;
      acknowledge: EnvironmentServeAcknowledgement | null; change: EnvironmentServeChange | null;
      /** The digests of the versions the serve is judged between, by the registry's rows. */
      digests: CheckpointSide[];
      audit: EnvironmentAdminEntry;
    }
  | { kind: 'claimServe'; input: EnvironmentKey; claim: string; now: string; until: string }
  | { kind: 'releaseServe'; input: EnvironmentKey; claim: string }
  | { kind: 'effects'; input: EnvironmentKey; effects: EnvironmentEffects; audit: EnvironmentAdminEntry }
  | { kind: 'peerRecording'; input: EnvironmentKey; target: string; recording: PeerRecording | null; audit: EnvironmentAdminEntry }
  | { kind: 'connectorRecording'; input: EnvironmentKey; provider: string; recording: ConnectorRecording | null; audit: EnvironmentAdminEntry }
  | { kind: 'peerPair'; input: EnvironmentKey; target: string; pair: string | null; audit: EnvironmentAdminEntry }
  | { kind: 'setting'; input: EnvironmentKey; key: string; value: string | null; audit: EnvironmentAdminEntry }
  | { kind: 'secret'; input: EnvironmentKey; key: string; sealed: SealedSecret; at: string; audit: EnvironmentAdminEntry };

/** What each op answers. */
export interface EnvironmentAnswers {
  define: { environment: AppEnvironment; created: boolean };
  remove: { removed: boolean };
  serving: boolean;
  claimServe: boolean;
  releaseServe: null;
  effects: { changed: boolean; before: EnvironmentEffects };
  peerRecording: { changed: boolean; had: boolean };
  connectorRecording: { changed: boolean; had: boolean };
  peerPair: { changed: boolean; before: string | null };
  setting: EnvironmentSettingWrite;
  secret: EnvironmentSettingWrite;
}
export type EnvironmentAnswer = EnvironmentAnswers[keyof EnvironmentAnswers];

/** Run one op in the caller's transaction. A refusal is thrown, and the caller's transaction rolls back. */
export function runEnvironmentOp(store: EnvironmentStore, op: EnvironmentOp): EnvironmentAnswer {
  return touchedBy(store, rowsOf(op.input), () => environmentUnit(store, switchSqlOf(store.sql), op));
}

function environmentUnit(store: EnvironmentStore, sql: SwitchSql, op: EnvironmentOp): EnvironmentAnswer {
  const { input } = op;
  const { vertical } = input;
  switch (op.kind) {
    case 'define': {
      const out = defineEnvironmentIn(sql, input, { at: op.at, by: op.by });
      if (out.created) store.admin({ ...op.audit, scopeId: out.scopeId, after: { vertical, scopeId: out.scopeId } });
      return { environment: out.environment, created: out.created };
    }
    case 'remove': {
      const out = removeEnvironmentIn(sql, input);
      if (out.removed) store.admin({ ...op.audit, scopeId: out.scopeId, before: { vertical, scopeId: out.scopeId } });
      return { removed: out.removed };
    }
    case 'serving': {
      const { next, acknowledge, change } = op;
      const out = setEnvironmentServingIn(
        sql, input, next, op.expected, op.claim ?? undefined, acknowledge ?? undefined, change ?? undefined,
        (versionId) => op.digests.find((d) => d.id === versionId) ?? null,
      );
      if (out.moved) {
        store.admin({
          ...op.audit,
          scopeId: out.scopeId,
          before: out.before ? { ref: out.before.ref, versionId: out.before.versionId } : null,
          after: {
            vertical, scopeId: out.scopeId, ref: next.ref, versionId: next.versionId,
            ...(acknowledge ? { acknowledged: acknowledge } : {}), ...environmentServeChangeAudit(change ?? undefined),
          },
        });
      }
      return out.moved;
    }
    case 'claimServe':
      return claimEnvironmentServeIn(sql, input, op.claim, { now: op.now, until: op.until });
    case 'releaseServe':
      releaseEnvironmentServeIn(sql, input, op.claim);
      return null;
    case 'effects': {
      const out = setEnvironmentEffectsIn(sql, input, op.effects);
      if (out.changed) store.admin({ ...op.audit, scopeId: out.scopeId, before: { effects: out.before }, after: { vertical, scopeId: out.scopeId, effects: op.effects } });
      return { changed: out.changed, before: out.before };
    }
    case 'peerRecording': {
      const out = setEnvironmentPeerRecordingIn(sql, input, op.target, op.recording);
      if (out.changed) {
        store.admin({
          ...op.audit, scopeId: out.scopeId, before: { recorded: out.had },
          after: { vertical, scopeId: out.scopeId, target: op.target, recorded: op.recording !== null },
        });
      }
      return { changed: out.changed, had: out.had };
    }
    case 'connectorRecording': {
      // D-93 Q3: the row names the provider, never the recording.
      const out = setEnvironmentConnectorRecordingIn(sql, input, op.provider, op.recording);
      if (out.changed) {
        store.admin({
          ...op.audit, scopeId: out.scopeId, before: { recorded: out.had },
          after: { vertical, scopeId: out.scopeId, provider: op.provider, recorded: op.recording !== null },
        });
      }
      return { changed: out.changed, had: out.had };
    }
    case 'peerPair': {
      const out = setEnvironmentPeerPairIn(sql, input, op.target, op.pair);
      if (out.changed) {
        store.admin({
          ...op.audit, scopeId: out.scopeId, before: { paired: out.before !== null, pair: out.before },
          after: { vertical, scopeId: out.scopeId, target: op.target, paired: op.pair !== null, pair: op.pair },
        });
      }
      return { changed: out.changed, before: out.before };
    }
    case 'setting': {
      const out = setEnvironmentSettingIn(sql, input, op.key, op.value);
      if (out.changed) {
        store.admin({ ...op.audit, scopeId: out.scopeId, ...environmentSettingAudit(vertical, op.key, out, { set: op.value !== null, secret: false }) });
      }
      return out;
    }
    case 'secret': {
      const out = setEnvironmentSecretIn(sql, input, op.key, op.sealed, op.at);
      if (out.changed) store.admin({ ...op.audit, scopeId: out.scopeId, ...environmentSettingAudit(vertical, op.key, out, { set: true, secret: true }) });
      return out;
    }
    default:
      throw new Error(`unknown environment op ${(op as { kind: string }).kind}`);
  }
}

/** What an environment unit answers across the hop: its value, or the refusal it threw before writing (#113's wire form). */
export type EnvironmentOpResult = { environment: { answer: EnvironmentAnswer } | { refused: WireFailure } };

/** Rebuild a refusal the object answered, with its code. */
export const environmentRefusalError = (refused: WireFailure): Error => fromWireFailure(refused);

export function runEnvironmentOpFor(store: EnvironmentStore, tenantId: string, op: EnvironmentOp): EnvironmentOpResult {
  if (op.input.tenantId !== tenantId) throw new Error(`an environment of ${op.input.tenantId} is not ${tenantId}'s`);
  try {
    return { environment: { answer: runEnvironmentOp(store, op) } };
  } catch (err) {
    // The kernel's units refuse before they write, so a refusal commits nothing.
    if (isSubstratError(err)) return { environment: { refused: toWireFailure(err) } };
    throw err;
  }
}

/** The family's reads, as the directory asks a cut-over tenant's object. */
export type EnvironmentRead =
  | { kind: 'environments'; vertical: string }
  | { kind: 'secrets'; input: EnvironmentKey }
  | { kind: 'homeScope'; vertical: string; environment: string | null }
  | { kind: 'reach'; scopeId: string }
  /** K-68 step 3f: the version an environment serves, which a serve's checkpoints are judged against. */
  | { kind: 'servedVersion'; vertical: string; name: string }
  /** K-68 step 3f: the environment a scope is the preview of, with the version it serves; a bind is judged on it. */
  | { kind: 'previewServed'; scopeId: string }
  /** K-68 step 3f: what answers the scope's own connections' calls to `provider`. */
  | { kind: 'recorded'; scopeId: string; provider: string };

/** An environment a scope is the preview of, and the version it serves (null: none yet). */
export interface PreviewServed {
  env: DefineEnvironmentInput;
  served: string | null;
}

export type EnvironmentReadResult =
  | AppEnvironment[] | EnvironmentSecretRow[] | ScopeId | null | ConnectionReach | string | PreviewServed | RecordedConnector;

/** The environment `scopeId` is the preview of, with what it serves, on `sql` (`environmentBindRefusalIn`'s first half). */
export function previewServedIn(sql: SwitchSql, tenantId: string, scopeId: string): PreviewServed | null {
  const env = environmentPreviewOfScopeIn(sql, tenantId, scopeId);
  return env ? { env, served: environmentServedVersionIn(sql, env) } : null;
}

export function runEnvironmentRead(sql: SqlStorage, tenantId: string, q: EnvironmentRead): EnvironmentReadResult {
  const db = switchSqlOf(sql);
  const t = tenantId as TenantId;
  switch (q.kind) {
    case 'environments':
      return environmentsOf(db, t, q.vertical);
    case 'secrets':
      return environmentSecretsIn(db, { ...q.input, tenantId: t });
    case 'homeScope':
      return homeScopeIn(db, t, q.vertical, q.environment ?? undefined);
    case 'reach':
      return connectionReachIn(db, t, q.scopeId);
    case 'servedVersion':
      return environmentServedVersionIn(db, { tenantId: t, vertical: q.vertical, name: q.name });
    case 'previewServed':
      return previewServedIn(db, t, q.scopeId);
    case 'recorded':
      return environmentRecordedConnectorIn(db, t, q.scopeId, q.provider);
    default:
      throw new Error(`unknown environment read ${(q as { kind: string }).kind}`);
  }
}
