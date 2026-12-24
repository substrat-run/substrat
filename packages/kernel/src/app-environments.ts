/**
 * An app's environments (D-83, #3530 step 3), written once so both adapters' directories cannot
 * disagree about any of it.
 *
 * **Production is never stored.** It is what runs: the tenant's installs of the app, the serving
 * script and the channel `prod`. `environmentsOf` answers it first, read off the scopes, so an app
 * that runs today reads as production with no row, no backfill and no step by anyone.
 *
 * **A named environment is a row over a tagged, pinned preview.** `app_environments` holds the name
 * per (tenant, app). Its scope is the preview whose slug is `<app>--<name>` (`previewScopeSlug`, the
 * rule the preview routes look a tag up by), resolved at read, not stored: a `--refresh` reaps the
 * old preview and mints a new scope id under the same tag, and the environment follows it. A row is
 * written only over a preview that exists, is active and is pinned (no expiry), so an environment is
 * never a pointer without scopes, which is what `dev` and `staging` were when #509 retired them.
 *
 * **A named environment may serve from a script of its own** (#3530 step 4). Its first serve uploads
 * a version onto a fresh script and moves the preview's data there once; every later serve replaces
 * that script in place and moves only the version pointer, as production's serve does (K-33). The
 * record is four columns on the row (`APP_ENVIRONMENT_SERVING_COLUMNS`), NULL until the first serve,
 * so a row from before reads as an environment with no script, which is what it is. The script is
 * fixed for the environment's life: a serve that names another one is refused.
 *
 * **A named environment causes no outside effects unless a person gives it connections of its own**
 * (#3530 step 6). The choice is one column on the row (`effects`, NULL read as `none`), and the one
 * rule every connection door asks is `connectionReachIn`: an install reaches the tenant's connections
 * and its own, the scope of an environment given connections of its own reaches its own alone, and
 * every other scope that is not an install reaches none. It never inherits production's.
 *
 * **A serve into a named environment is judged by the two checkpoints against what it serves**
 * (#3638, D-83's third position). The version it serves is its own script's, or before its first
 * serve its preview's bound version (`environmentServedVersionIn`). A serve whose permission or
 * migration digest differs from that version's is refused until it is acknowledged for this serve
 * (`environmentCheckpointRefusal`), and the acknowledgement lands in this environment's serve
 * record, so it never counts for another environment, and a promote's never counts here. Before its
 * first own-script serve, a push to it is its preview's carry, and the bind that ends the carry is
 * judged the same way in its own write (`environmentBindRefusalIn`), its acknowledgement recorded with
 * that bind alone.
 *
 * **A broker per environment** (#3639): the scope of an environment given connections of its own hands
 * its messages off to that environment's broker (`deliveryEnvironmentIn`), never production's, whose
 * name does not change. Every other scope that is not an install hands off nothing.
 *
 * **An edge between two apps is bound per environment** (D-83's second position, #3530 step 5). A
 * peer call made by a named environment's scope is answered by the scope of the SAME environment of
 * the target app (`environmentPeerResolutionIn`), never by production's install and never by a
 * preview no environment names. A target app with no environment of that name has no pair, and its
 * calls are answered from the recording a person gave the environment for that app
 * (`setEnvironmentPeerRecordingIn`, `environmentPeerRecordingIn`), or answer nothing. Production's
 * calls go on resolving to production by the kernel's one rule (`resolvePeerInstanceFrom`).
 *
 * The queued leg (`peer-invoke`) reaches the same pair by the same rule, placed through the router's
 * peer transport by the control plane while it is switched on (`ENVIRONMENT_QUEUED_PEER_CALLS`); off,
 * the drain settles it inert for every scope that is not an install, as before.
 *
 * What is deliberately not here: a pairing that names two different environments. A named
 * environment's scope is a preview, so everything but its own connections, its own broker and its
 * peer calls to its pair stays inert.
 */
import {
  CONNECTOR_RECORDINGS_PER_ENVIRONMENT_MAX,
  ENVIRONMENT_CHECKPOINT_REASON,
  ENVIRONMENT_SETTINGS_MAX,
  ENVIRONMENT_SETTING_VALUE_MAX,
  PEER_PAIRS_PER_ENVIRONMENT_MAX,
  PEER_RECORDINGS_PER_ENVIRONMENT_MAX,
  PRODUCTION_ENVIRONMENT,
  canonicalJson,
  connectorRecordingProvider,
  environmentConnectorRecording,
  environmentName,
  peerRecording,
  promotionNeeds,
  replayRecording,
  scrubPeerRecording,
  scrubRecording,
  verticalSlug,
  substratError,
  type AppEnvironment,
  type ConnectionReach,
  type ConnectorRecording,
  type EnvironmentEarlierMajor,
  type EnvironmentEffects,
  type EnvironmentServeAcknowledgement,
  type EnvironmentServeChange,
  type EnvironmentServing,
  type OpenConnection,
  type PeerInstanceResolution,
  type PeerRecording,
  type RecordedConnector,
  type Scope,
  type ScopeId,
  type TenantId,
} from '@substrat-run/contracts';
import { ConnectorRefusal } from './connection-context.js';
import type { ConnectorResponse, FetchLike } from './connector-transport.js';
import { isPrimaryScope, isPrimaryScopeRow } from './scope-identity.js';
import { contractBindingsToIn, peerVerticalSpellings, samePeerVertical, type ContractBindingTo, type PeerTenant } from './peer.js';
import type { SealedSecret, SecretBox } from './secret-box.js';
import type { SwitchSql } from './system-switch.js';

/** Directory-owned, on both adapters. One row per named environment; production has none. */
export const APP_ENVIRONMENTS_DDL = `
  CREATE TABLE IF NOT EXISTS app_environments (
    tenant_id TEXT NOT NULL,
    vertical TEXT NOT NULL,
    name TEXT NOT NULL,
    created_at TEXT NOT NULL,
    created_by TEXT NOT NULL,
    PRIMARY KEY (tenant_id, vertical, name)
  );
`;

/**
 * D-83 (#3530): the secret settings a person gave a named environment of its own, on both adapters. One
 * row per key, sealed by the host's `SecretBox` before it reaches the directory, as a connection's
 * credential is. A table rather than a column on `app_environments`: the canary proves the host's key on
 * sealed values it reads row by row (`OLDEST_WRAPPED_SECRET_SQL`). A key is here or in the row's
 * `settings`, never both. Gone with the environment and with the tenant.
 */
export const ENVIRONMENT_SECRETS_DDL = `
  CREATE TABLE IF NOT EXISTS environment_secrets (
    tenant_id TEXT NOT NULL,
    vertical TEXT NOT NULL,
    name TEXT NOT NULL,
    key TEXT NOT NULL,
    key_id TEXT NOT NULL,
    ciphertext TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (tenant_id, vertical, name, key)
  );
`;

/**
 * #3530 step 4: what an environment's own serving script runs, ALTERed onto `app_environments` by
 * both adapters (and copied into the K-68 objects' column list), all NULL until its first serve.
 * `serving_ref` is the script; `serving_version_id` the version last uploaded onto it;
 * `serving_do_classes` (JSON array) and `serving_migration_tag` what the next in-place upload diffs
 * its Durable Object migrations against, as `verticals.serving_*` are for production.
 */
export const APP_ENVIRONMENT_SERVING_COLUMNS = [
  'serving_ref TEXT',
  'serving_version_id TEXT',
  'serving_do_classes TEXT',
  'serving_migration_tag TEXT',
  // The serve in flight: its claim id and the instant its lease ends. A serve uploads onto the
  // script before it records, so two at once could leave the script running the one whose record
  // lost; the lease makes them one at a time (`claimEnvironmentServeIn`).
  'serve_claim TEXT',
  'serve_claimed_until TEXT',
] as const;

/**
 * #3530 step 6: a named environment's choice of outside effects, ALTERed onto `app_environments` by
 * both adapters (and copied into the K-68 objects' column list). NULL on every row from before it,
 * which reads as `none`: the inert default every preview has.
 */
export const APP_ENVIRONMENT_EFFECTS_COLUMNS = ['effects TEXT'] as const;

/**
 * D-83 with K-65 (owner decision 2026-12-06): the scripts a LISTED app's named environment left for a
 * newer major, a JSON array of `EnvironmentEarlierMajor`, ALTERed onto `app_environments` by both
 * adapters (and copied into the K-68 objects' column list). NULL on every row from before it, and on
 * every private app's, which reads as none.
 */
export const APP_ENVIRONMENT_EARLIER_MAJORS_COLUMNS = ['earlier_majors TEXT'] as const;

/**
 * D-83 (#3530): the recordings a named environment's calls to an app with no pair are answered from, a
 * JSON object from the target app's name to a scrubbed `PeerRecording`, ALTERed onto `app_environments`
 * by both adapters (and copied into the K-68 objects' column list). NULL on every row from before it,
 * which reads as none: the environment's unpaired calls answer nothing, as they did.
 */
export const APP_ENVIRONMENT_PEER_RECORDINGS_COLUMNS = ['peer_recordings TEXT'] as const;

const peerRecordingsOfColumn = (v: string | null | undefined): Record<string, PeerRecording> =>
  v ? (JSON.parse(v) as Record<string, PeerRecording>) : {};

/**
 * D-93 Q3: the connector recordings a named environment holds, a JSON object from the provider's slug to
 * a scrubbed `ConnectorRecording`, ALTERed onto `app_environments` by both adapters (and copied into the
 * K-68 objects' column list). NULL on every row from before it, which reads as none.
 */
export const APP_ENVIRONMENT_CONNECTOR_RECORDINGS_COLUMNS = ['connector_recordings TEXT'] as const;

/**
 * D-83 (#3530): the environment of each target app a named environment's calls reach in place of the
 * one of its own name, a JSON object from the target app's name to that environment's name, ALTERed onto
 * `app_environments` by both adapters (and copied into the K-68 objects' column list). NULL on every row
 * from before it, which reads as none: the environment is paired by name, as it was.
 */
export const APP_ENVIRONMENT_PEER_PAIRS_COLUMNS = ['peer_pairs TEXT'] as const;

const peerPairsOfColumn = (v: string | null | undefined): Record<string, string> =>
  v ? (JSON.parse(v) as Record<string, string>) : {};

/**
 * D-83 (#3530): the settings a person gave a named environment of its own, a JSON object from a declared
 * key to its value, ALTERed onto `app_environments` by both adapters (and copied into the K-68 objects'
 * column list). NULL on every row from before it, which reads as none: the environment's scope is given
 * only what the app carries from production (`previewCarry`), as it was.
 */
export const APP_ENVIRONMENT_SETTINGS_COLUMNS = ['settings TEXT'] as const;

const settingsOfColumn = (v: string | null | undefined): Record<string, string> =>
  v ? (JSON.parse(v) as Record<string, string>) : {};

/** A setting's key as an app declares it (`envVarSpec.key`): upper snake case. */
const SETTING_KEY = /^[A-Z][A-Z0-9_]*$/;

/** The entry of `all` for the target app `vertical`: the exact name first, then a spelling of it (#2252). */
function byPeerName<T>(all: Record<string, T>, vertical: string, tenantSlug: string | null): T | null {
  if (Object.hasOwn(all, vertical)) return all[vertical]!;
  const spelled = Object.keys(all).sort().find((k) => samePeerVertical(k, vertical, tenantSlug) || samePeerVertical(vertical, k, tenantSlug));
  return spelled === undefined ? null : all[spelled]!;
}

const earlierMajorsOfColumn = (v: string | null | undefined): EnvironmentEarlierMajor[] =>
  v ? (JSON.parse(v) as EnvironmentEarlierMajor[]) : [];

/** A value this build does not know reads `none`, so a choice a later one added is inert here. */
const effectsOfColumn = (v: string | null | undefined): EnvironmentEffects => (v === 'own-connections' || v === 'recorded-connections' ? v : 'none');

/**
 * SQL: joins `ae`, the environment whose own script the scope `s` is served from, to a read over
 * `scopes s`. Null for every scope that is not on one: production's installs, a preview on its
 * version's script, a fork on its copy's. Keyed by the table's primary key prefix, so it is a range
 * read of one tenant's environments of one app, empty for an app that has none.
 */
export const ENVIRONMENT_SCRIPT_JOIN_SQL =
  'LEFT JOIN app_environments ae ON ae.tenant_id = s.tenant_id AND ae.vertical = s.vertical AND ae.serving_ref = s.serving_ref';

interface ServingRow {
  serving_ref: string | null;
  serving_version_id: string | null;
  serving_do_classes: string | null;
  serving_migration_tag: string | null;
}

const servingOfRow = (r: ServingRow): EnvironmentServing | null =>
  r.serving_ref && r.serving_version_id
    ? {
        ref: r.serving_ref,
        versionId: r.serving_version_id,
        doClasses: r.serving_do_classes ? (JSON.parse(r.serving_do_classes) as string[]) : [],
        migrationTag: r.serving_migration_tag ?? 'v1',
      }
    : null;

const sameServing = (a: EnvironmentServing | null, b: EnvironmentServing | null): boolean =>
  a === null || b === null
    ? a === b
    : a.ref === b.ref && a.versionId === b.versionId && a.migrationTag === b.migrationTag &&
      JSON.stringify([...a.doClasses].sort()) === JSON.stringify([...b.doClasses].sort());

/**
 * A preview's scope slug: `<app>--<tag>`, the app's last path segment (`t-acme/crm` → `crm`). The
 * preview routes find a tag by it, and an environment finds its preview by it.
 */
export const previewScopeSlug = (vertical: string, tag: string): string => `${vertical.split('/').at(-1)}--${tag}`;

interface ScopeRow {
  scope_id: string;
  kind: string | null;
  slug: string | null;
  forked_from: string | null;
  status: string;
  expires_at: string | null;
}

/** Every scope of the app in the tenant that is not archived or reaped, oldest first. */
function liveScopesOf(sql: SwitchSql, tenantId: string, vertical: string): ScopeRow[] {
  return sql.all(
    `SELECT scope_id, kind, slug, forked_from, status, expires_at FROM scopes
      WHERE tenant_id = ? AND vertical = ? AND status NOT IN ('archived', 'reaped')
      ORDER BY scope_id`,
    tenantId, vertical,
  ) as unknown as ScopeRow[];
}

const previewOf = (scopes: readonly ScopeRow[], vertical: string, name: string): ScopeRow | undefined =>
  scopes.find((s) => s.kind === 'preview' && s.slug === previewScopeSlug(vertical, name));

/**
 * The app's environments in the tenant: production first, always, then each named one by name.
 * A tenant with no install of the app still has production, with no scopes.
 */
export function environmentsOf(sql: SwitchSql, tenantId: TenantId, vertical: string): AppEnvironment[] {
  const scopes = liveScopesOf(sql, tenantId, vertical);
  const production: AppEnvironment = {
    tenantId, vertical, name: PRODUCTION_ENVIRONMENT, production: true,
    scopeIds: scopes.filter((s) => isPrimaryScopeRow(s)).map((s) => s.scope_id as ScopeId),
    createdAt: null, createdBy: null,
  };
  const rows = sql.all(
    `SELECT name, created_at, created_by, serving_ref, serving_version_id, serving_do_classes, serving_migration_tag, effects, earlier_majors,
            peer_recordings, peer_pairs, settings,
            (SELECT json_group_array(key) FROM json_each(connector_recordings)) AS connector_providers
       FROM app_environments WHERE tenant_id = ? AND vertical = ? ORDER BY name`,
    tenantId, vertical,
  ) as unknown as ({
    name: string; created_at: string; created_by: string; effects: string | null; earlier_majors: string | null; peer_recordings: string | null;
    peer_pairs: string | null; settings: string | null; connector_providers: string | null;
  } & ServingRow)[];
  const secretKeys = new Map<string, string[]>();
  for (const { name, key } of sql.all(
    'SELECT name, key FROM environment_secrets WHERE tenant_id = ? AND vertical = ? ORDER BY name, key', tenantId, vertical,
  ) as unknown as { name: string; key: string }[]) {
    secretKeys.set(name, [...(secretKeys.get(name) ?? []), key]);
  }
  return [
    production,
    ...rows.map((r): AppEnvironment => {
      const preview = previewOf(scopes, vertical, r.name);
      // Only when there is one, so an environment given none reads as it did before.
      const recorded = Object.keys(peerRecordingsOfColumn(r.peer_recordings)).sort();
      // Named in SQL: a recording may be 128 KiB, and listing an environment needs none of it.
      const connectors = (r.connector_providers ? (JSON.parse(r.connector_providers) as string[]) : []).sort();
      const pairs = peerPairsOfColumn(r.peer_pairs);
      const paired = Object.keys(pairs).sort();
      const settings = settingsOfColumn(r.settings);
      const set = Object.keys(settings).sort();
      const secrets = secretKeys.get(r.name);
      return {
        tenantId, vertical, name: r.name, production: false,
        scopeIds: preview ? [preview.scope_id as ScopeId] : [],
        createdAt: r.created_at, createdBy: r.created_by,
        serving: servingOfRow(r),
        effects: effectsOfColumn(r.effects),
        earlierMajors: earlierMajorsOfColumn(r.earlier_majors),
        ...(recorded.length > 0 ? { peerRecordings: recorded } : {}),
        ...(connectors.length > 0 ? { connectorRecordings: connectors } : {}),
        ...(paired.length > 0 ? { peerPairs: Object.fromEntries(paired.map((k) => [k, pairs[k]!])) } : {}),
        ...(set.length > 0 ? { settings: Object.fromEntries(set.map((k) => [k, settings[k]!])) } : {}),
        ...(secrets ? { secrets } : {}),
      };
    }),
  ];
}

/** Whether `tag` names one of the app's environments in the tenant: the preview routes keep it pinned. */
export function isEnvironmentTag(sql: SwitchSql, tenantId: string, vertical: string, tag: string): boolean {
  return sql.all('SELECT 1 FROM app_environments WHERE tenant_id = ? AND vertical = ? AND name = ?', tenantId, vertical, tag).length > 0;
}

export interface DefineEnvironmentInput {
  tenantId: TenantId;
  vertical: string;
  name: string;
}

/**
 * Name the app's preview tagged `name` an environment. Read, decided and written in the caller's
 * one directory transaction. Refuses a name that is not a label or is `prod`, a preview that does
 * not exist, is not active, or expires. Defining a name that is already an environment changes
 * nothing (`created: false`).
 */
export function defineEnvironmentIn(
  sql: SwitchSql,
  input: DefineEnvironmentInput,
  stamp: { at: string; by: string },
): { environment: AppEnvironment; created: boolean; scopeId: ScopeId } {
  const parsed = environmentName.safeParse(input.name);
  if (!parsed.success) throw substratError('validation_failed', parsed.error.issues[0]?.message ?? 'invalid environment name');
  const { tenantId, vertical, name } = input;
  const preview = previewOf(liveScopesOf(sql, tenantId, vertical), vertical, name);
  const create = `substrat preview create --tag ${name} --ttl none`;
  if (!preview) {
    throw substratError('not_found', `no preview tagged '${name}' for '${vertical}': an environment is built on one, so create it first (${create})`);
  }
  if (preview.status !== 'active') {
    throw substratError('conflict', `the preview tagged '${name}' is ${preview.status}, not active: wait for its create to finish, then try again`);
  }
  if (preview.expires_at !== null) {
    throw substratError('conflict', `the preview tagged '${name}' expires at ${preview.expires_at}: an environment is pinned, so pin it first (${create})`);
  }
  // A push reaping it claimed it first (`environmentReapRefusalIn`): naming it now would name what is being
  // removed. Judged in this write, as the claim judges the name in its own, so the two never interleave.
  const claim = sql.all('SELECT reap_claimed_at FROM scopes WHERE scope_id = ?', preview.scope_id)[0]?.['reap_claimed_at'];
  if (claim) {
    throw substratError('conflict', `the preview tagged '${name}' is being replaced by a push: name it once that push has finished`);
  }
  const created = !isEnvironmentTag(sql, tenantId, vertical, name);
  if (created) {
    sql.run(
      'INSERT INTO app_environments (tenant_id, vertical, name, created_at, created_by) VALUES (?, ?, ?, ?, ?)',
      tenantId, vertical, name, stamp.at, stamp.by,
    );
  }
  const environment = environmentsOf(sql, tenantId, vertical).find((e) => !e.production && e.name === name)!;
  return { environment, created, scopeId: preview.scope_id as ScopeId };
}

/**
 * Take the name off: the row goes, and the preview stays, an ordinary pinned preview again. Removing
 * production is refused; a name that is no environment is `removed: false`.
 */
export function removeEnvironmentIn(
  sql: SwitchSql,
  input: DefineEnvironmentInput,
): { removed: boolean; scopeId: ScopeId | null } {
  if (input.name === PRODUCTION_ENVIRONMENT) {
    throw substratError('conflict', `'${PRODUCTION_ENVIRONMENT}' is the production environment, which every app has: it cannot be removed`);
  }
  const { tenantId, vertical, name } = input;
  if (!isEnvironmentTag(sql, tenantId, vertical, name)) return { removed: false, scopeId: null };
  const preview = previewOf(liveScopesOf(sql, tenantId, vertical), vertical, name);
  // #3530 step 4: an environment served from its own script keeps its data there. Taking the name
  // off would leave a preview on a script nothing names, whose route then runs another version's
  // policy, so the name goes only with the data (the preview reaped first) or before any serve. An
  // archived preview counts: it keeps its data, and an unarchive would bring it back.
  const serving = rowServing(sql, input);
  if (serving && unreapedPreviewOf(sql, input)) {
    throw substratError('conflict',
      `the environment '${name}' serves from a script of its own, where its data lives: delete the environment with ` +
      `its data (substrat environment rm ${name} --delete-data), which reaps its preview first`);
  }
  sql.run('DELETE FROM app_environments WHERE tenant_id = ? AND vertical = ? AND name = ?', tenantId, vertical, name);
  sql.run('DELETE FROM environment_secrets WHERE tenant_id = ? AND vertical = ? AND name = ?', tenantId, vertical, name);
  return { removed: true, scopeId: (preview?.scope_id as ScopeId | undefined) ?? null };
}

/** The environment's preview while its row is kept, archived included: only a reap ends its data. */
const unreapedPreviewOf = (sql: SwitchSql, input: DefineEnvironmentInput): string | undefined =>
  (sql.all(
    `SELECT scope_id FROM scopes WHERE tenant_id = ? AND vertical = ? AND kind = 'preview' AND slug = ? AND status != 'reaped'`,
    input.tenantId, input.vertical, previewScopeSlug(input.vertical, input.name),
  )[0] as { scope_id: string } | undefined)?.scope_id;

const rowServing = (sql: SwitchSql, input: DefineEnvironmentInput): EnvironmentServing | null => {
  const row = sql.all(
    `SELECT serving_ref, serving_version_id, serving_do_classes, serving_migration_tag
       FROM app_environments WHERE tenant_id = ? AND vertical = ? AND name = ?`,
    input.tenantId, input.vertical, input.name,
  )[0] as unknown as ServingRow | undefined;
  return row ? servingOfRow(row) : null;
};

/** One side of an environment's checkpoints (#3638): a version and its two pushed digests. */
export interface CheckpointSide {
  id: string;
  permissionDigest: string;
  migrationDigest: string;
}

/**
 * The refusal of a serve into the named environment `name` that changes the permission surface or the
 * migrations against `base`, the version the environment serves, and does not acknowledge it (#3638,
 * D-83). Null when it may go on: nothing served yet (a first serve has nothing to diff, as a first
 * promote has not), the same version again, the same digests, or each change acknowledged. Both
 * checkpoints are named in one refusal, so one review answers them. `conflict`, as the promote's are;
 * the problem document carries the environment and the base, which is what the review is read against.
 */
export function environmentCheckpointRefusal(
  name: string,
  base: CheckpointSide | null,
  incoming: CheckpointSide,
  acknowledge: EnvironmentServeAcknowledgement | undefined,
): Error | null {
  if (base === null) return null;
  const needs = promotionNeeds(base, incoming);
  const unacknowledged: ('permissions' | 'migrations')[] = [];
  if (needs.permissionChange && !acknowledge?.permissionChange) unacknowledged.push('permissions');
  if (needs.migrationChange && !acknowledge?.migrationChange) unacknowledged.push('migrations');
  if (unacknowledged.length === 0) return null;
  const what = unacknowledged.map((c) =>
    c === 'permissions'
      ? `changes the permission surface (${base.permissionDigest} → ${incoming.permissionDigest})`
      : `changes migrations (${base.migrationDigest} → ${incoming.migrationDigest})`,
  );
  return substratError(
    'conflict',
    `serving ${incoming.id} in the environment '${name}' ${what.join(' and ')} against the version it serves (${base.id}): ` +
      'acknowledge it in this environment to serve. An acknowledgement given in another environment or on a promote to ' +
      'production does not count here',
    { reason: ENVIRONMENT_CHECKPOINT_REASON, environment: name, base: base.id, checkpoints: unacknowledged },
  );
}

/** A version's two pushed digests from the directory, or null for a version it does not hold. */
export function checkpointSideIn(sql: SwitchSql, versionId: string): CheckpointSide | null {
  const row = sql.all('SELECT id, permission_digest, migration_digest FROM vertical_versions WHERE id = ?', versionId)[0] as
    | { id: string; permission_digest: string; migration_digest: string }
    | undefined;
  return row ? { id: row.id, permissionDigest: row.permission_digest, migrationDigest: row.migration_digest } : null;
}

/**
 * The version a named environment serves (#3638): what its own script runs, or before its first serve
 * the version its preview is bound to. Null when it serves nothing: no such environment, or a preview
 * that is gone or bound to no version.
 */
export function environmentServedVersionIn(sql: SwitchSql, input: DefineEnvironmentInput): string | null {
  if (input.name === PRODUCTION_ENVIRONMENT || !isEnvironmentTag(sql, input.tenantId, input.vertical, input.name)) return null;
  const serving = rowServing(sql, input);
  if (serving) return serving.versionId;
  const preview = previewOf(liveScopesOf(sql, input.tenantId, input.vertical), input.vertical, input.name);
  if (!preview) return null;
  const row = sql.all('SELECT vertical_version_id FROM scopes WHERE scope_id = ?', preview.scope_id)[0] as
    | { vertical_version_id: string | null }
    | undefined;
  return row?.vertical_version_id ?? null;
}

/**
 * The named environment whose preview `scopeId` is (#3638), or null for any other scope: an install,
 * a preview no environment is named over, an archived or older copy under the same slug.
 */
export function environmentPreviewOfScopeIn(
  sql: SwitchSql,
  tenantId: TenantId | string,
  scopeId: ScopeId | string,
): DefineEnvironmentInput | null {
  const row = sql.all('SELECT tenant_id, vertical, kind, slug FROM scopes WHERE scope_id = ?', scopeId)[0] as unknown as
    | { tenant_id: string; vertical: string | null; kind: string | null; slug: string | null }
    | undefined;
  if (!row || row.tenant_id !== tenantId || row.kind !== 'preview' || !row.vertical) return null;
  const name = environmentOfPreviewSlug(row.vertical, row.slug);
  if (name === null || !isEnvironmentTag(sql, tenantId, row.vertical, name)) return null;
  if (previewOf(liveScopesOf(sql, tenantId, row.vertical), row.vertical, name)?.scope_id !== scopeId) return null;
  return { tenantId: tenantId as TenantId, vertical: row.vertical, name };
}

/**
 * A push never reaps a named environment's preview (D-83): its data goes only with a person naming it
 * (`environment rm <name> --delete-data`). Judged in the reap claim's own write (`beginScopeScriptReap`
 * with `unlessEnvironment`), so a tag named an environment while a push runs is never reaped by it:
 * `defineEnvironmentIn` refuses a claimed preview in its own write in turn. Null when `scopeId` is no
 * environment's preview.
 */
export function environmentReapRefusalIn(sql: SwitchSql, tenantId: TenantId | string, scopeId: ScopeId | string): Error | null {
  const env = environmentPreviewOfScopeIn(sql, tenantId, scopeId);
  return env === null ? null : environmentReapRefusal(env.name);
}

/** The refusal `environmentReapRefusalIn` answers, for a store that read the environment itself. */
export const environmentReapRefusal = (name: string): Error =>
  substratError('conflict', `'${name}' was named an environment, so a push does not replace it or its data: push again without ` +
    `refresh to serve it as it is, or delete it with its data (substrat environment rm ${name} --delete-data)`);

/**
 * An environment is pinned (D-83): `defineEnvironmentIn` names only a pinned preview, and nothing may set
 * an expiry on it after, which the GC sweep would reap it by. Judged in the expiry's own write, so a push
 * that read the tag as no environment cannot unpin one named since. A `provisioning` row is a create that
 * never served anyone, so its expiry is its own. Null when the expiry may be written.
 */
export function environmentPinRefusalIn(
  sql: SwitchSql, tenantId: TenantId | string, scopeId: ScopeId | string, expiresAt: string | null,
): Error | null {
  const name = environmentPinnedNameIn(sql, tenantId, scopeId, expiresAt);
  return name === null ? null : environmentPinRefusal(name);
}

/** `environmentPinRefusalIn`'s judgement as the environment's name, for a store that answers across a hop. */
export function environmentPinnedNameIn(
  sql: SwitchSql, tenantId: TenantId | string, scopeId: ScopeId | string, expiresAt: string | null,
): string | null {
  if (expiresAt === null) return null;
  const env = environmentPreviewOfScopeIn(sql, tenantId, scopeId);
  if (env === null) return null;
  const status = (sql.all('SELECT status FROM scopes WHERE scope_id = ?', scopeId)[0] as { status?: string } | undefined)?.status;
  return status === 'provisioning' ? null : env.name;
}

/** The refusal `environmentPinRefusalIn` answers, for a store that read the environment itself. */
export const environmentPinRefusal = (name: string): Error =>
  substratError('conflict', `'${name}' was named an environment, which stays pinned: its preview takes no expiry (push with --ttl none)`);

/**
 * The checkpoints of a bind that moves a named environment's preview onto `versionId` (#3638, D-83),
 * judged in the bind's own directory write. Before an environment's first serve onto a script of its
 * own, a push to it (`preview create --tag <name>`) is its preview's carry, and the bind is the write
 * that moves what it serves: so the bind is judged against the version the environment serves
 * (`environmentServedVersionIn`: its preview's bound version, or its own script's once it has one),
 * and refused while it changes the permission surface or the migrations unacknowledged. Null for a
 * scope that is no environment's preview, a first bind, the version it already serves, or a change
 * `acknowledge` answers. The acknowledgement is this bind's alone, so another environment's, or a
 * promote to production's, never counts here.
 */
export function environmentBindRefusalIn(
  sql: SwitchSql,
  tenantId: TenantId | string,
  scopeId: ScopeId | string,
  versionId: string,
  acknowledge: EnvironmentServeAcknowledgement | undefined,
): Error | null {
  const env = environmentPreviewOfScopeIn(sql, tenantId, scopeId);
  if (!env) return null;
  const served = environmentServedVersionIn(sql, env);
  const incoming = checkpointSideIn(sql, versionId);
  if (served === null || incoming === null) return null;
  return environmentCheckpointRefusal(env.name, checkpointSideIn(sql, served), incoming, acknowledge);
}

/**
 * Record what an environment's own script now runs (#3530 step 4), written only after the upload
 * landed, in the caller's one directory transaction with its admin row. A compare-and-set on
 * `expected`, the record the caller's upload diffed its migrations from (null: the first serve), as
 * `setVerticalServing` is for production: `moved: false`, with nothing written, when the row holds
 * another record now. Refused: a name that is no environment (`not_found`); another script than the
 * one the environment already serves from (`conflict`, since the data lives there); a class set
 * that drops a class the script already has (`validation_failed`: a class's storage cannot go).
 *
 * #3638: refused too (`conflict`, `environmentCheckpointRefusal`) when `next` changes the permission
 * surface or the migrations against the version the environment serves (`environmentServedVersionIn`)
 * and `acknowledge` does not acknowledge it. The caller judges the same before it uploads anything;
 * this is the record's own judgement, in the transaction that moves what the environment serves.
 *
 * D-83 with K-65 (owner decision 2026-12-06), `change`:
 * - `supersede` is the one way the script changes: a listed app's environment serving a newer major
 *   from a fresh script. The script it leaves joins `earlier_majors` under `earlierMajor`, with the
 *   version it last ran. Refused (`validation_failed`) with no record to supersede, onto the same
 *   script, or onto one the environment already left; the class set is not compared, since a fresh
 *   script starts with its own.
 * - `forget` drops earlier majors by script, once the caller has deleted those scripts.
 */
export function setEnvironmentServingIn(
  sql: SwitchSql,
  input: DefineEnvironmentInput,
  next: EnvironmentServing,
  expected: EnvironmentServing | null,
  /** The serve's claim (`claimEnvironmentServeIn`): the record lands only while it is still the one held. */
  claim?: string,
  /** #3638: what this serve acknowledges, in this environment. */
  acknowledge?: EnvironmentServeAcknowledgement,
  /** D-83 with K-65: a newer major's fresh script, and earlier majors whose scripts are gone. */
  change: EnvironmentServeChange = {},
  /** A version's digests, for a store that does not hold the registry's versions (a tenant's directory object, K-68). */
  sideOf: (versionId: string) => CheckpointSide | null = (id) => checkpointSideIn(sql, id),
): {
  moved: boolean;
  before: EnvironmentServing | null;
  scopeId: ScopeId | null;
  earlierMajors: EnvironmentEarlierMajor[];
} {
  const { tenantId, vertical, name } = input;
  assertEnvironment(sql, input);
  const before = rowServing(sql, input);
  const earlier = rowEarlierMajors(sql, input);
  const preview = previewOf(liveScopesOf(sql, tenantId, vertical), vertical, name);
  const scopeId = (preview?.scope_id as ScopeId | undefined) ?? null;
  if (!sameServing(before, expected)) return { moved: false, before, scopeId, earlierMajors: earlier };
  if (claim !== undefined && claimOf(sql, input)?.claim !== claim) return { moved: false, before, scopeId, earlierMajors: earlier };
  const served = environmentServedVersionIn(sql, input);
  const incoming = sideOf(next.versionId);
  if (served !== null && incoming !== null) {
    const refusal = environmentCheckpointRefusal(name, sideOf(served), incoming, acknowledge);
    if (refusal) throw refusal;
  }
  const { supersede, forget = [] } = change;
  if (supersede) {
    if (!before || before.ref === next.ref || earlier.some((e) => e.ref === next.ref)) {
      throw substratError('validation_failed',
        `a newer major of the environment '${name}' is served from a fresh script: '${next.ref}' is ` +
          `${!before ? 'its first script, which supersedes nothing' : 'a script it has already served from'}`);
    }
  } else {
    if (before && before.ref !== next.ref) {
      throw substratError('conflict',
        `the environment '${name}' serves from the script '${before.ref}', where its data lives: it cannot move to '${next.ref}'`);
    }
    const dropped = before?.doClasses.filter((c) => !next.doClasses.includes(c)) ?? [];
    if (dropped.length) {
      throw substratError('validation_failed', `a serving script's Durable Object classes only grow: ${dropped.join(', ')} would be dropped`);
    }
  }
  const earlierMajors = [
    ...earlier.filter((e) => !forget.includes(e.ref)),
    ...(supersede && before
      ? [{ major: supersede.earlierMajor, ref: before.ref, versionId: before.versionId, supersededAt: supersede.at }]
      : []),
  ];
  sql.run(
    `UPDATE app_environments SET serving_ref = ?, serving_version_id = ?, serving_do_classes = ?, serving_migration_tag = ?,
            earlier_majors = ?
      WHERE tenant_id = ? AND vertical = ? AND name = ?`,
    next.ref, next.versionId, JSON.stringify(next.doClasses), next.migrationTag,
    earlierMajors.length ? JSON.stringify(earlierMajors) : null, tenantId, vertical, name,
  );
  return { moved: true, before, scopeId, earlierMajors };
}

/**
 * What an admin row records of a serve's `change` (D-83 with K-65): the earlier major a newer one
 * superseded, and the scripts forgotten once deleted. Nothing when it changed nothing beside the record.
 */
export const environmentServeChangeAudit = (change: EnvironmentServeChange | undefined): Record<string, unknown> => ({
  ...(change?.supersede ? { supersededMajor: change.supersede.earlierMajor } : {}),
  ...(change?.forget?.length ? { forgotten: [...change.forget] } : {}),
});

const rowEarlierMajors = (sql: SwitchSql, input: DefineEnvironmentInput): EnvironmentEarlierMajor[] =>
  earlierMajorsOfColumn(
    (sql.all('SELECT earlier_majors FROM app_environments WHERE tenant_id = ? AND vertical = ? AND name = ?',
      input.tenantId, input.vertical, input.name)[0] as { earlier_majors: string | null } | undefined)?.earlier_majors,
  );

const assertEnvironment = (sql: SwitchSql, input: DefineEnvironmentInput): void => {
  if (input.name === PRODUCTION_ENVIRONMENT || !isEnvironmentTag(sql, input.tenantId, input.vertical, input.name)) {
    throw substratError('not_found', `'${input.vertical}' has no environment '${input.name}' in tenant ${input.tenantId}`);
  }
};

const claimOf = (sql: SwitchSql, input: DefineEnvironmentInput): { claim: string; until: string } | null => {
  const row = sql.all(
    'SELECT serve_claim, serve_claimed_until FROM app_environments WHERE tenant_id = ? AND vertical = ? AND name = ?',
    input.tenantId, input.vertical, input.name,
  )[0] as { serve_claim: string | null; serve_claimed_until: string | null } | undefined;
  return row?.serve_claim && row.serve_claimed_until ? { claim: row.serve_claim, until: row.serve_claimed_until } : null;
};

/**
 * Take the environment's serve lease (#3530 step 4), so its serves run one at a time: a serve uploads
 * onto the script before it records what it uploaded, and two at once could leave the script running
 * the one whose record lost. True when `claim` now holds it: none was held, the one held has lapsed
 * (`until` before `now`), or it is `claim`'s own (renewed). False while another live claim holds it.
 * `not_found` for a name that is no environment.
 */
export function claimEnvironmentServeIn(
  sql: SwitchSql,
  input: DefineEnvironmentInput,
  claim: string,
  at: { now: string; until: string },
): boolean {
  assertEnvironment(sql, input);
  const held = claimOf(sql, input);
  if (held && held.claim !== claim && held.until > at.now) return false;
  sql.run(
    'UPDATE app_environments SET serve_claim = ?, serve_claimed_until = ? WHERE tenant_id = ? AND vertical = ? AND name = ?',
    claim, at.until, input.tenantId, input.vertical, input.name,
  );
  return true;
}

/** Give the serve lease back. Only `claim`'s own: a lapsed claim taken over since is left to its holder. */
export function releaseEnvironmentServeIn(sql: SwitchSql, input: DefineEnvironmentInput, claim: string): void {
  sql.run(
    `UPDATE app_environments SET serve_claim = NULL, serve_claimed_until = NULL
      WHERE tenant_id = ? AND vertical = ? AND name = ? AND serve_claim = ?`,
    input.tenantId, input.vertical, input.name, claim,
  );
}

/**
 * Give a named environment connections of its own, or take that back (#3530 step 6), in the caller's
 * one directory transaction with its admin row. Production's effects are not a choice, so naming it
 * is `not_found` as every other door's is. `changed: false`, with nothing written, when the row
 * already holds `effects`. Taking it back moves no connection: the environment's own stay where they
 * are, and no door lets it use them until it is given them again.
 */
export function setEnvironmentEffectsIn(
  sql: SwitchSql,
  input: DefineEnvironmentInput,
  effects: EnvironmentEffects,
): { changed: boolean; before: EnvironmentEffects; scopeId: ScopeId | null } {
  assertEnvironment(sql, input);
  const { tenantId, vertical, name } = input;
  const row = sql.all('SELECT effects FROM app_environments WHERE tenant_id = ? AND vertical = ? AND name = ?', tenantId, vertical, name)[0] as
    | { effects: string | null }
    | undefined;
  const before = effectsOfColumn(row?.effects);
  const scopeId = (previewOf(liveScopesOf(sql, tenantId, vertical), vertical, name)?.scope_id as ScopeId | undefined) ?? null;
  if (before === effects) return { changed: false, before, scopeId };
  sql.run(
    'UPDATE app_environments SET effects = ? WHERE tenant_id = ? AND vertical = ? AND name = ?',
    effects === 'none' ? null : effects, tenantId, vertical, name,
  );
  return { changed: true, before, scopeId };
}

/**
 * Which connections the scope's outside effects may go through (#3530 step 6): the one rule every
 * connection door asks, decided here from the directory so a door cannot restate it wrongly.
 *
 * - `all`: an install (`isPrimaryScopeRow`), as today: the tenant's connections and its own.
 * - `own`: the active, pinned preview that IS a named environment of its app (the scope that name
 *   resolves to, never another preview under the same slug), whose environment was given connections
 *   of its own. It reaches connections its own scope owns, and nothing else.
 * - `none`: everything else, a scope that is not on record or is another tenant's included. A fork, a
 *   snapshot of an environment, an environment's preview while it is archived or expiring, and an
 *   environment nobody gave connections all read `none`, which is what they read before this rule.
 */
export function connectionReachIn(sql: SwitchSql, tenantId: TenantId | string, scopeId: ScopeId | string): ConnectionReach {
  return environmentReachIn(sql, tenantId, scopeId).reach;
}

/**
 * The environment whose broker the scope hands its messages to (D-83, #3639), or null when it hands
 * off nothing. Decided by `connectionReachIn`'s one rule, so a scope sends through a broker exactly
 * when it may cause outside effects at all:
 *
 * - an install (`all`) hands off to production's broker, `PRODUCTION_ENVIRONMENT`, as before;
 * - the scope of a named environment given connections of its own (`own`) hands off to that
 *   environment's broker, never production's;
 * - every other scope (a preview, a fork, a snapshot, an environment nobody gave connections, a scope
 *   not on record) hands off nothing, which is what it did before.
 */
export function deliveryEnvironmentIn(sql: SwitchSql, tenantId: TenantId | string, scopeId: ScopeId | string): string | null {
  const { reach, environment } = environmentReachIn(sql, tenantId, scopeId);
  return reach === 'all' ? PRODUCTION_ENVIRONMENT : reach === 'own' ? environment : null;
}

/**
 * The environment a scope belongs to, whatever it may do now (#3639): production for an install, a
 * named environment's name for a preview whose slug names one of the app's environments (archived,
 * expiring or given no effects alike), null for any other scope. It is what a scope's broker is found
 * by after the fact, by subject erasure for one: unlike `deliveryEnvironmentIn` it does not follow the
 * environment's effects, so a broker that took messages stays reachable once its environment is taken
 * back to none, and the answer is read from the directory, never from what a process remembers.
 */
export function environmentOfScopeIn(sql: SwitchSql, tenantId: TenantId | string, scopeId: ScopeId | string): string | null {
  const row = sql.all('SELECT tenant_id, vertical, kind, slug, forked_from FROM scopes WHERE scope_id = ?', scopeId)[0] as unknown as
    | { tenant_id: string; vertical: string | null; kind: string | null; slug: string | null; forked_from: string | null }
    | undefined;
  if (!row || row.tenant_id !== tenantId) return null;
  if (isPrimaryScopeRow(row)) return PRODUCTION_ENVIRONMENT;
  if (row.kind !== 'preview' || !row.vertical) return null;
  const name = environmentOfPreviewSlug(row.vertical, row.slug);
  return name !== null && isEnvironmentTag(sql, tenantId, row.vertical, name) ? name : null;
}

/**
 * `deliveryEnvironmentIn`'s rule over a scope record and the directory's `connectionReach` for it, for
 * a caller that holds those rather than the directory (the control plane's wake answer, #3639): an
 * active install is production's, an active scope whose reach is `own` its environment's, every other
 * scope none. `reach` is not read for an install, and a scope whose reach was not asked is none.
 */
export function deliveryEnvironmentOf(
  scope: Pick<Scope, 'vertical' | 'status' | 'kind' | 'forkedFrom' | 'slug'> | null | undefined,
  reach?: ConnectionReach,
): string | null {
  if (!scope?.vertical || scope.status !== 'active') return null;
  if (isPrimaryScope(scope)) return PRODUCTION_ENVIRONMENT;
  return reach === 'own' ? environmentOfPreviewSlug(scope.vertical, scope.slug) : null;
}

/**
 * The environment a preview's scope slug names, `previewScopeSlug`'s inverse: `staging` for
 * `crm--staging` of `t-acme/crm`, or null for a slug that is not one of the app's previews.
 */
export function environmentOfPreviewSlug(vertical: string, slug: string | null | undefined): string | null {
  const prefix = previewScopeSlug(vertical, '');
  return slug && slug.startsWith(prefix) && slug.length > prefix.length ? slug.slice(prefix.length) : null;
}

/** `connectionReachIn`'s rule, with the environment an `own` scope is the scope of. */
function environmentReachIn(
  sql: SwitchSql,
  tenantId: TenantId | string,
  scopeId: ScopeId | string,
): { reach: ConnectionReach; environment: string | null } {
  const none = { reach: 'none' as const, environment: null };
  const row = sql.all('SELECT tenant_id, kind, forked_from FROM scopes WHERE scope_id = ?', scopeId)[0] as unknown as
    | { tenant_id: string; kind: string | null; forked_from: string | null }
    | undefined;
  if (!row || row.tenant_id !== tenantId) return none;
  if (isPrimaryScopeRow(row)) return { reach: 'all', environment: PRODUCTION_ENVIRONMENT };
  const named = namedEnvironmentScopeIn(sql, tenantId, scopeId);
  if (named === null) return none;
  const env = sql.all('SELECT effects FROM app_environments WHERE tenant_id = ? AND vertical = ? AND name = ?', tenantId, named.vertical, named.name)[0] as
    | { effects: string | null }
    | undefined;
  return env && effectsOfColumn(env.effects) !== 'none' ? { reach: 'own', environment: named.name } : none;
}

/**
 * What answers calls to `provider` made through `ownerScopeId`'s own connections, when that scope is a
 * named environment's whose calls are answered from its recordings (`recorded-connections`, D-93 Q4), or
 * null when they go to the provider. Asked as the connection is opened. Unlike `connectionReachIn` it
 * does not ask whether the environment may act now: an archived one's connection must not go live.
 */
export function environmentRecordedConnectorIn(
  sql: SwitchSql,
  tenantId: TenantId | string,
  ownerScopeId: ScopeId | string,
  provider: string,
): RecordedConnector | null {
  const scope = sql.all('SELECT tenant_id, vertical, kind, slug FROM scopes WHERE scope_id = ?', ownerScopeId)[0] as unknown as
    | { tenant_id: string; vertical: string | null; kind: string | null; slug: string | null }
    | undefined;
  if (!scope || scope.tenant_id !== tenantId || scope.kind !== 'preview' || !scope.vertical) return null;
  const name = environmentOfPreviewSlug(scope.vertical, scope.slug);
  if (name === null) return null;
  const row = sql.all('SELECT effects, connector_recordings FROM app_environments WHERE tenant_id = ? AND vertical = ? AND name = ?', tenantId, scope.vertical, name)[0] as
    | { effects: string | null; connector_recordings: string | null }
    | undefined;
  if (effectsOfColumn(row?.effects) !== 'recorded-connections') return null;
  const all = row?.connector_recordings ? (JSON.parse(row.connector_recordings) as Record<string, ConnectorRecording>) : {};
  return { environment: name, recording: Object.hasOwn(all, provider) ? all[provider]! : null };
}

/**
 * `open` as a host hands it on (D-93 Q4). A connection whose calls are answered from a recording is
 * refused unless the caller said it answers from one (`options.recorded`): a path that would send the
 * credential to the provider fails here rather than reach it.
 */
export function openedRecorded(open: OpenConnection, recorded: RecordedConnector | null, options?: { recorded?: true }): OpenConnection {
  if (recorded === null) return open;
  if (options?.recorded !== true) {
    throw new ConnectorRefusal(
      `connection ${open.id} is the environment '${recorded.environment}'s, whose connector calls are answered from its recordings, ` +
        'and what asked for it cannot answer from one: nothing was opened',
    );
  }
  return { ...open, recorded };
}

/**
 * The network of a connection whose calls are answered from a recording (D-93 Q4): the recording's
 * answers, each call's run from the start, and a refusal for a request it has none for. Nothing is sent.
 * The refusal names the method and the host alone: it is kept as the connection's health, and a path or
 * a query may be the credential itself (a calendar's private address).
 */
export function recordedConnectorFetch(recorded: RecordedConnector, provider: string): FetchLike {
  const { environment, recording } = recorded;
  const advice = `Give it a recording that has one (\`substrat environment connector-recording ${environment} ${provider} <file>\`).`;
  const named = (method: string, url: string) => `a ${method.toUpperCase()} to ${/^https?:\/\/([^/?#]+)/i.exec(url)?.[1]?.split('@').pop() ?? 'an address that is no URL'}`;
  const answer = recording && replayRecording(recording, `the environment '${environment}'s recording for ${provider}`, advice, named);
  return async (input, init) => {
    const method = init?.method ?? 'GET';
    if (!answer) {
      throw new ConnectorRefusal(`the environment '${environment}' holds no recording for ${provider}, so ${named(method, input)} is not sent anywhere. ${advice}`);
    }
    try {
      return answer(method, input) as unknown as ConnectorResponse;
    } catch (e) {
      throw new ConnectorRefusal(e instanceof Error ? e.message : String(e));
    }
  };
}

/**
 * The named environment a scope IS, and may act as now (D-83): its app and the environment's name when
 * the scope is the active, pinned preview that environment's name resolves to today (`previewOf`, so a
 * second preview under the same slug is not it). Null for every other scope: an install (production), a
 * preview no environment names, an environment's preview while it is suspended, archived or expiring, a
 * fork or snapshot of one, and a scope that is not on record or is another tenant's.
 *
 * Unlike `environmentOfScopeIn` it answers only for a scope that may act as its environment now, and
 * unlike `connectionReachIn` it does not follow the environment's effects: an edge between two apps is
 * inside the platform, and needs no connection.
 */
export function namedEnvironmentScopeIn(
  sql: SwitchSql,
  tenantId: TenantId | string,
  scopeId: ScopeId | string,
): { vertical: string; name: string } | null {
  const environment = environmentPreviewOfScopeIn(sql, tenantId, scopeId);
  if (environment === null) return null;
  const row = sql.all('SELECT status, expires_at FROM scopes WHERE scope_id = ?', scopeId)[0] as
    | { status: string; expires_at: string | null }
    | undefined;
  return row?.status === 'active' && row.expires_at === null ? { vertical: environment.vertical, name: environment.name } : null;
}

/**
 * Which instance of `vertical` answers a peer call from `callerScopeId` when the caller is not an
 * install (D-83's second position, #3530 step 5): an edge between two apps is bound per environment,
 * and nothing but production calls production.
 *
 * - `null` when the caller is an install, or is not a scope of the tenant on record: production's
 *   rule (`resolvePeerInstanceFrom`) answers, unchanged.
 * - `resolved` to the environment of the target app the caller is paired with when the caller is a
 *   named environment's scope (`namedEnvironmentScopeIn`) and the target app has that environment in
 *   the tenant whose scope may act as it. The pair is the environment of the SAME name, unless a person
 *   paired the caller's environment with another of the target app (`setEnvironmentPeerPairIn`): then
 *   that one, and never the same-named one in its place. Registered under a spelling of the peer name
 *   (`peerVerticalSpellings`, #2252), the exact spelling first, as production's rule picks.
 * - `not-installed` for every other caller that is not an install: a named environment whose pair the
 *   target app does not have (never production's install in its place: such a call is answered from
 *   the environment's recording, `environmentPeerRecordingIn`, or refused), a preview no environment
 *   names, a fork, a snapshot, and an environment's
 *   preview that is not active or not pinned. A peer binding is never read for these: a binding names
 *   an install, and only an install may hold one.
 */
export function environmentPeerResolutionIn(
  sql: SwitchSql,
  tenant: PeerTenant,
  callerScopeId: ScopeId | string,
  vertical: string,
): PeerInstanceResolution | null {
  const caller = sql.all('SELECT tenant_id, kind, forked_from FROM scopes WHERE scope_id = ?', callerScopeId)[0] as unknown as
    | { tenant_id: string; kind: string | null; forked_from: string | null }
    | undefined;
  if (!caller || caller.tenant_id !== tenant.id || isPrimaryScopeRow(caller)) return null;
  const notInstalled: PeerInstanceResolution = { outcome: 'not-installed', tenantId: tenant.id, vertical };
  const environment = namedEnvironmentScopeIn(sql, tenant.id, callerScopeId);
  if (environment === null) return notInstalled;
  // The environment of the target app it reaches: the one a person paired it with, else its own name.
  const pairName = environmentPeerPairIn(sql, tenant, environment, vertical) ?? environment.name;
  for (const spelling of peerVerticalSpellings(vertical, tenant.slug)) {
    if (!isEnvironmentTag(sql, tenant.id, spelling, pairName)) continue;
    const pair = previewOf(liveScopesOf(sql, tenant.id, spelling), spelling, pairName);
    if (pair && pair.scope_id !== callerScopeId && namedEnvironmentScopeIn(sql, tenant.id, pair.scope_id)?.name === pairName) {
      return { outcome: 'resolved', instance: { tenantId: tenant.id, scopeId: pair.scope_id as ScopeId, vertical } };
    }
  }
  return notInstalled;
}

/**
 * D-83 with D-89: what a hosted answer says when it gives a named environment no contract binding
 * because the tenant's reconciles do not run from its alarm (K-69, `RECONCILE_OWNER` off). Only that
 * alarm takes a binding production let go back from an environment at once, so without it an
 * environment is bound for nothing, rather than for what production held when it was last set up.
 */
export const ENVIRONMENT_CONTRACT_BINDINGS_WAIT =
  'Contract bindings in environments wait for the platform to run reconciles from each team\'s alarm ' +
  '(RECONCILE_OWNER): until it does, an environment takes no contract call, queued write or event, ' +
  'and production\'s bindings are unchanged.';

/**
 * D-83 with D-89: the named environments' scopes of the apps `scopeIds` run in the tenant, which
 * `scopeContractBindingsIn` binds from those installs' contract bindings. A change to what an install
 * of app T is bound for, or by, moves what every environment of T is seated with, so whoever re-seats
 * the install re-seats these too, the same moment: an environment then never holds a binding, a
 * contract or personal data its app's install no longer does, as it would until its next own seat.
 *
 * Every scope of the app that is an environment's preview and not archived or reaped, whatever its
 * pair: a seat converges on what the rule derives, so a scope seated again with nothing new changes
 * nothing. Cost: one read of each app's scopes in one tenant.
 */
export function environmentScopesOfAppsIn(sql: SwitchSql, tenantId: TenantId | string, scopeIds: readonly (string | null)[]): string[] {
  const apps = new Set<string>();
  for (const id of new Set(scopeIds)) {
    if (id === null) continue;
    const row = sql.all('SELECT vertical FROM scopes WHERE scope_id = ? AND tenant_id = ?', id, tenantId)[0] as { vertical: string | null } | undefined;
    if (row?.vertical) apps.add(row.vertical);
  }
  const out: string[] = [];
  for (const app of apps) {
    for (const s of liveScopesOf(sql, String(tenantId), app)) {
      if (!isPrimaryScopeRow(s) && environmentPreviewOfScopeIn(sql, tenantId, s.scope_id) !== null) out.push(s.scope_id);
    }
  }
  return out;
}

/**
 * The same for a change on the caller's side: the environments' scopes of every app an install of the
 * caller's app (`callerScopeIds`' apps) holds a contract binding to in the tenant. Moving a caller's
 * running version (a promote, a bind, an environment's own serve) changes the personal data and the
 * person its bindings take (`withPersonalUses`), and retiring or returning it whether it is bound at
 * all, for its own environments' pairs as for its install's targets. Rows a change already took off are
 * not read, so a caller whose bindings an unbind is removing is asked before it.
 */
export function environmentScopesBoundFromIn(sql: SwitchSql, tenantId: TenantId | string, callerScopeIds: readonly string[]): string[] {
  const apps = new Set<string>();
  for (const id of new Set(callerScopeIds)) {
    const row = sql.all('SELECT vertical FROM scopes WHERE scope_id = ? AND tenant_id = ?', id, tenantId)[0] as { vertical: string | null } | undefined;
    if (row?.vertical) apps.add(row.vertical);
  }
  const targets: string[] = [];
  for (const app of apps) {
    for (const r of sql.all(
      `SELECT DISTINCT b.target_scope_id FROM peer_bindings b JOIN scopes c ON c.scope_id = b.caller_scope_id
        WHERE b.tenant_id = ? AND c.vertical = ? AND b.contracts IS NOT NULL`,
      tenantId, app,
    ) as unknown as { target_scope_id: string }[]) targets.push(r.target_scope_id);
  }
  return environmentScopesOfAppsIn(sql, tenantId, targets);
}

/**
 * The contract bindings pointing at a scope (D-89), as every directory read of them asks: an install's
 * are the tenant's own rows (`contractBindingsToIn`), and a named environment's scope is bound as its
 * app's installs are, from its pair (D-83's edge rule). A binding is a row between two installs, made
 * by the tenant at install; an environment has none of its own, so this derives it and stores nothing.
 *
 * For a named environment's scope of app T: each production binding of an install of A to an install of
 * T, for contracts C, binds every named environment's scope of A whose pair of T is this scope
 * (`environmentPeerResolutionIn`, the rule its calls are resolved by: the environment of the same name,
 * or the one a person paired it with) for C. So an environment binds a contract only where its app's
 * install is bound for it, never wider, and only ever to its pair: the rule never answers production's
 * install for an environment's caller, and production's install is never listed as bound from an
 * environment's scope, since its rows are the tenant's alone. A use production has not bound yet cannot
 * be tried in an environment until it is, as a peer production has not declared cannot (the peer cap).
 *
 * Any other scope that is no install (a preview no environment names, a fork, a snapshot) has none.
 * It is seated where its install is: at its own seat (a define, a serve, a `scope provision`), and whenever
 * production's bindings or its caller's version move (`environmentScopesOfAppsIn`, `environmentScopesBoundFromIn`).
 */
export function scopeContractBindingsIn(sql: SwitchSql, tenantId: TenantId | string, targetScopeId: ScopeId | string): ContractBindingTo[] {
  const target = namedEnvironmentScopeIn(sql, tenantId, targetScopeId);
  if (target === null) return contractBindingsToIn(sql, tenantId, targetScopeId);
  const slug = sql.all('SELECT slug FROM tenants WHERE tenant_id = ?', tenantId)[0]?.slug;
  const tenant: PeerTenant = { id: tenantId as TenantId, slug: typeof slug === 'string' ? slug : null };
  // Cost: one read of each app's active scopes, and the edge rule (a handful of keyed reads) for each of
  // a bound app's scopes that is no install. Bounded by one tenant's scopes of the apps bound to this
  // one, and asked at a seat and at a relay's subscriber read, never per call.
  const seen = new Map<string, { scope_id: string; kind: string | null; forked_from: string | null }[]>();
  const scopesOf = (vertical: string) => {
    let rows = seen.get(vertical);
    if (!rows) {
      rows = sql.all(
        "SELECT scope_id, kind, forked_from FROM scopes WHERE tenant_id = ? AND vertical = ? AND status = 'active' ORDER BY scope_id",
        tenantId, vertical,
      ) as unknown as { scope_id: string; kind: string | null; forked_from: string | null }[];
      seen.set(vertical, rows);
    }
    return rows;
  };
  const byCaller = new Map<string, { vertical: string; tenantSlug?: string; contracts: Set<string> }>();
  for (const install of scopesOf(target.vertical).filter(isPrimaryScopeRow)) {
    for (const b of contractBindingsToIn(sql, tenantId, install.scope_id)) {
      for (const s of scopesOf(b.vertical)) {
        if (isPrimaryScopeRow(s)) continue;
        const pair = environmentPeerResolutionIn(sql, tenant, s.scope_id, target.vertical);
        if (pair?.outcome !== 'resolved' || pair.instance.scopeId !== targetScopeId) continue;
        const entry = byCaller.get(s.scope_id) ?? { vertical: b.vertical, ...(b.tenantSlug ? { tenantSlug: b.tenantSlug } : {}), contracts: new Set<string>() };
        for (const c of b.contracts) entry.contracts.add(c);
        byCaller.set(s.scope_id, entry);
      }
    }
  }
  return [...byCaller].map(([callerScopeId, e]) => ({
    callerScopeId, vertical: e.vertical, ...(e.tenantSlug ? { tenantSlug: e.tenantSlug } : {}), contracts: [...e.contracts].sort(),
  }));
}

/**
 * The recording a host stores for an environment (D-83, #3530): `recording` parsed, refused
 * (`validation_failed`) unless it is a peer recording marked `scrubbed`, and then scrubbed here
 * whatever its mark says. The mark is the caller's word and the directory does not take it: a client
 * other than `substrat environment record` can send raw data marked scrubbed. The scrub changes
 * nothing it already scrubbed, so a recording the CLI scrubbed is stored as given. Async because a
 * recorded input's redacted values are kept as digests (`digestScrubJsonValue`), so a host awaits it
 * before the directory transaction it hands {@link setEnvironmentPeerRecordingIn} the result in.
 */
export async function scrubbedPeerRecordingOf(recording: PeerRecording | null): Promise<PeerRecording | null> {
  if (recording === null) return null;
  return scrubPeerRecording(acceptedPeerRecording(recording));
}

function acceptedPeerRecording(recording: unknown): PeerRecording {
  const parsed = peerRecording.safeParse(recording);
  if (!parsed.success) {
    throw substratError('validation_failed', `not a peer recording: ${parsed.error.issues[0]?.message ?? 'invalid'}`);
  }
  if (!parsed.data.scrubbed) {
    throw substratError('validation_failed',
      'the recording was not scrubbed: a recorded result is the other app\'s data, so an environment takes only a scrubbed ' +
      'recording (scrubPeerRecording, which `substrat environment record` applies). Read it before giving it.');
  }
  return parsed.data;
}

/**
 * Give a named environment a recording to answer its calls to `target` from while `target` has no
 * environment of its name (D-83, #3530), or take it away (`recording: null`), in the caller's one
 * directory transaction with its admin row. A choice a person makes per environment, as connections of
 * its own are: production is never answered from a recording, so naming it is `not_found`, as is a name
 * that is no environment. `recording` is what {@link scrubbedPeerRecordingOf} returned, which a host
 * awaits before its transaction; one not marked scrubbed is refused (`validation_failed`), and so is a
 * sixteenth-plus target (`conflict`). `changed: false`, with nothing written, when the row already holds
 * the same recording for `target`, or none is there to take away.
 */
export function setEnvironmentPeerRecordingIn(
  sql: SwitchSql,
  input: DefineEnvironmentInput,
  target: string,
  recording: PeerRecording | null,
): { changed: boolean; had: boolean; scopeId: ScopeId | null } {
  assertEnvironment(sql, input);
  const parsedTarget = verticalSlug.safeParse(target);
  if (!parsedTarget.success) {
    throw substratError('validation_failed', `'${target}' is not an app name: ${parsedTarget.error.issues[0]?.message ?? 'invalid'}`);
  }
  const next = recording === null ? null : acceptedPeerRecording(recording);
  const { tenantId, vertical, name } = input;
  const row = sql.all('SELECT peer_recordings FROM app_environments WHERE tenant_id = ? AND vertical = ? AND name = ?', tenantId, vertical, name)[0] as
    | { peer_recordings: string | null }
    | undefined;
  const all = peerRecordingsOfColumn(row?.peer_recordings);
  const before = all[parsedTarget.data] ?? null;
  const scopeId = (previewOf(liveScopesOf(sql, tenantId, vertical), vertical, name)?.scope_id as ScopeId | undefined) ?? null;
  const had = before !== null;
  if ((before === null && next === null) || (before !== null && next !== null && canonicalJson(before) === canonicalJson(next))) {
    return { changed: false, had, scopeId };
  }
  if (next === null) delete all[parsedTarget.data];
  else {
    if (!had && Object.keys(all).length >= PEER_RECORDINGS_PER_ENVIRONMENT_MAX) {
      throw substratError('conflict',
        `the environment '${name}' already holds recordings for ${PEER_RECORDINGS_PER_ENVIRONMENT_MAX} apps, the most it may: take one away first`);
    }
    all[parsedTarget.data] = next;
  }
  sql.run(
    'UPDATE app_environments SET peer_recordings = ? WHERE tenant_id = ? AND vertical = ? AND name = ?',
    Object.keys(all).length === 0 ? null : JSON.stringify(all), tenantId, vertical, name,
  );
  return { changed: true, had, scopeId };
}

/**
 * The connector recording a host stores for an environment (D-93 Q3): `recording` parsed, refused
 * (`validation_failed`) unless it is a connector recording marked `scrubbed` and no larger than
 * `CONNECTOR_RECORDING_BYTES_MAX`, and then scrubbed here whatever its mark says, as
 * {@link scrubbedPeerRecordingOf} does. The scrub changes nothing it already scrubbed. What the connector
 * SENT besides its method and URL is not kept: a replay matches on those two alone, and a request's
 * headers and body are where a credential travels. The scrub is told no secret, so one in a URL or an
 * answer under a name that does not say so is the uploader's to have removed (`substrat recording scrub
 * --secret-env`).
 */
export function scrubbedConnectorRecordingOf(recording: ConnectorRecording | null): ConnectorRecording | null {
  if (recording === null) return null;
  // Read again once scrubbed: what stands in for a removed value may be longer than the value was.
  const accept = (value: unknown): ConnectorRecording => {
    const parsed = environmentConnectorRecording.safeParse(value);
    if (parsed.success) return parsed.data;
    throw substratError('validation_failed', `not a connector recording: ${parsed.error.issues[0]?.message ?? 'invalid'}`);
  };
  const given = accept(recording);
  if (!given.scrubbed) {
    throw substratError('validation_failed',
      'the recording was not scrubbed: it holds the credential and what the provider answered, so an environment takes only a ' +
      'scrubbed one (`substrat recording scrub`). Read it before giving it.');
  }
  const scrubbed = scrubRecording(given);
  return accept({ ...scrubbed, calls: scrubbed.calls.map((c) => ({ ...c, request: { method: c.request.method, url: c.request.url, headers: {}, body: null } })) });
}

/**
 * Give a named environment a recording for the connector `provider`, or take it away (`recording: null`),
 * in the caller's one directory transaction with its admin row (D-93 Q3). A choice a person makes per
 * environment. Production holds none, ever: naming it is `not_found`, as is a name that is no
 * environment. `recording` is what {@link scrubbedConnectorRecordingOf} returned. A provider past
 * `CONNECTOR_RECORDINGS_PER_ENVIRONMENT_MAX` is `conflict`. `changed: false`, with nothing written, when
 * the row already holds the same recording for `provider`, or none is there to take away.
 */
export function setEnvironmentConnectorRecordingIn(
  sql: SwitchSql,
  input: DefineEnvironmentInput,
  provider: string,
  recording: ConnectorRecording | null,
): { changed: boolean; had: boolean; scopeId: ScopeId | null } {
  assertEnvironment(sql, input);
  const parsed = connectorRecordingProvider.safeParse(provider);
  if (!parsed.success) {
    throw substratError('validation_failed', `'${provider}' is not a connector's provider: ${parsed.error.issues[0]?.message ?? 'invalid'}`);
  }
  const next = scrubbedConnectorRecordingOf(recording);
  const { tenantId, vertical, name } = input;
  const row = sql.all('SELECT connector_recordings FROM app_environments WHERE tenant_id = ? AND vertical = ? AND name = ?', tenantId, vertical, name)[0] as
    | { connector_recordings: string | null }
    | undefined;
  const all = row?.connector_recordings ? (JSON.parse(row.connector_recordings) as Record<string, ConnectorRecording>) : {};
  const before = Object.hasOwn(all, provider) ? all[provider]! : null;
  const scopeId = (previewOf(liveScopesOf(sql, tenantId, vertical), vertical, name)?.scope_id as ScopeId | undefined) ?? null;
  const had = before !== null;
  if ((before === null && next === null) || (before !== null && next !== null && canonicalJson(before) === canonicalJson(next))) {
    return { changed: false, had, scopeId };
  }
  if (next === null) delete all[provider];
  else {
    if (!had && Object.keys(all).length >= CONNECTOR_RECORDINGS_PER_ENVIRONMENT_MAX) {
      throw substratError('conflict',
        `the environment '${name}' already holds recordings for ${CONNECTOR_RECORDINGS_PER_ENVIRONMENT_MAX} connectors, the most it may: take one away first`);
    }
    all[provider] = next;
  }
  sql.run(
    'UPDATE app_environments SET connector_recordings = ? WHERE tenant_id = ? AND vertical = ? AND name = ?',
    Object.keys(all).length === 0 ? null : JSON.stringify(all), tenantId, vertical, name,
  );
  return { changed: true, had, scopeId };
}

/**
 * The recording a peer call from `callerScopeId` to `vertical` is answered from (D-83, #3530), or null
 * when it is not answered from one. Non-null only when all of these hold:
 *
 * - the caller is a named environment's scope that may act as it now (`namedEnvironmentScopeIn`);
 * - the target app has no pair for it (`environmentPeerResolutionIn` answers `not-installed`), so a
 *   paired environment is always answered by its pair, never by a recording;
 * - the environment was given a recording for that app, under the name the call uses or a spelling of
 *   it (`samePeerVertical`, #2252), the exact name first.
 *
 * An install, a preview no environment names, a fork and a snapshot are never answered from one, and
 * nothing here ever reaches production's install: a call the recording does not hold is refused by the
 * one that answers it (`answerFromPeerRecording`).
 */
export function environmentPeerRecordingIn(
  sql: SwitchSql,
  tenant: PeerTenant,
  callerScopeId: ScopeId | string,
  vertical: string,
): PeerRecording | null {
  const environment = namedEnvironmentScopeIn(sql, tenant.id, callerScopeId);
  if (environment === null) return null;
  if (environmentPeerResolutionIn(sql, tenant, callerScopeId, vertical)?.outcome !== 'not-installed') return null;
  const row = sql.all(
    'SELECT peer_recordings FROM app_environments WHERE tenant_id = ? AND vertical = ? AND name = ?',
    tenant.id, environment.vertical, environment.name,
  )[0] as { peer_recordings: string | null } | undefined;
  return byPeerName(peerRecordingsOfColumn(row?.peer_recordings), vertical, tenant.slug);
}

/**
 * The name of the environment of `vertical` that the named environment `environment` was paired with
 * (D-83, #3530), or null when it is paired by name: under the name the call uses or a spelling of it
 * (`samePeerVertical`, #2252), the exact name first.
 */
export function environmentPeerPairIn(
  sql: SwitchSql,
  tenant: PeerTenant,
  environment: { vertical: string; name: string },
  vertical: string,
): string | null {
  const row = sql.all(
    'SELECT peer_pairs FROM app_environments WHERE tenant_id = ? AND vertical = ? AND name = ?',
    tenant.id, environment.vertical, environment.name,
  )[0] as { peer_pairs: string | null } | undefined;
  return byPeerName(peerPairsOfColumn(row?.peer_pairs), vertical, tenant.slug);
}

/**
 * Pair a named environment with `target`'s environment `pair`, whatever its name, or pair it by name
 * again (`pair: null`), in the caller's one directory transaction with its admin row (D-83, #3530). A
 * choice a person makes per environment. Never production at either end: naming production as the
 * environment is `not_found`, as is a name that is no environment, and `prod` as the pair is
 * `validation_failed`, since nothing but production calls production. The pair need not exist yet: until
 * `target` has an environment of that name the environment's calls to it have no pair, and are answered
 * as such. A seventeenth-plus target is refused (`conflict`). `changed: false`, with nothing written, when
 * the row already pairs `target` with `pair`, or there is no pairing to take away.
 */
export function setEnvironmentPeerPairIn(
  sql: SwitchSql,
  input: DefineEnvironmentInput,
  target: string,
  pair: string | null,
): { changed: boolean; before: string | null; scopeId: ScopeId | null } {
  assertEnvironment(sql, input);
  const parsedTarget = verticalSlug.safeParse(target);
  if (!parsedTarget.success) {
    throw substratError('validation_failed', `'${target}' is not an app name: ${parsedTarget.error.issues[0]?.message ?? 'invalid'}`);
  }
  let next: string | null = null;
  if (pair !== null) {
    const parsed = environmentName.safeParse(pair);
    if (!parsed.success) {
      throw substratError('validation_failed', `'${pair}' is not an environment to pair with: ${parsed.error.issues[0]?.message ?? 'invalid'}`);
    }
    next = parsed.data;
  }
  const { tenantId, vertical, name } = input;
  const row = sql.all('SELECT peer_pairs FROM app_environments WHERE tenant_id = ? AND vertical = ? AND name = ?', tenantId, vertical, name)[0] as
    | { peer_pairs: string | null }
    | undefined;
  const all = peerPairsOfColumn(row?.peer_pairs);
  const before = Object.hasOwn(all, parsedTarget.data) ? all[parsedTarget.data]! : null;
  const scopeId = (previewOf(liveScopesOf(sql, tenantId, vertical), vertical, name)?.scope_id as ScopeId | undefined) ?? null;
  if (before === next) return { changed: false, before, scopeId };
  if (next === null) delete all[parsedTarget.data];
  else {
    if (before === null && Object.keys(all).length >= PEER_PAIRS_PER_ENVIRONMENT_MAX) {
      throw substratError('conflict',
        `the environment '${name}' is already paired for ${PEER_PAIRS_PER_ENVIRONMENT_MAX} apps, the most it may: take one away first`);
    }
    all[parsedTarget.data] = next;
  }
  sql.run(
    'UPDATE app_environments SET peer_pairs = ? WHERE tenant_id = ? AND vertical = ? AND name = ?',
    Object.keys(all).length === 0 ? null : JSON.stringify(all), tenantId, vertical, name,
  );
  return { changed: true, before, scopeId };
}

/**
 * Refuse a key no app could declare, or a value past the cap: what every door judges before it stores
 * either kind, and a host before it seals, since a sealed value's length is no longer readable.
 */
export function assertEnvironmentSetting(key: string, value: string | null): void {
  if (!SETTING_KEY.test(key)) {
    throw substratError('validation_failed', `'${key}' is not a setting's key: a declared setting is named in upper snake case, e.g. SUPPORT_EMAIL`);
  }
  if (value !== null && value.length > ENVIRONMENT_SETTING_VALUE_MAX) {
    throw substratError('validation_failed', `the value for '${key}' is longer than ${ENVIRONMENT_SETTING_VALUE_MAX} characters, the most an environment's setting may hold`);
  }
}

/** What a write to a named environment's own setting did: whether the environment held the key, and as a secret. */
export interface EnvironmentSettingWrite {
  changed: boolean;
  had: boolean;
  hadSecret: boolean;
  scopeId: ScopeId | null;
}

/** One write of either kind, in the caller's one transaction: a key is held plain or sealed, never both. */
function writeEnvironmentSettingIn(
  sql: SwitchSql,
  input: DefineEnvironmentInput,
  key: string,
  next: { plain: string } | { sealed: SealedSecret; at: string } | null,
): EnvironmentSettingWrite {
  assertEnvironment(sql, input);
  assertEnvironmentSetting(key, next && 'plain' in next ? next.plain : null);
  const { tenantId, vertical, name } = input;
  const at = [tenantId, vertical, name] as const;
  const row = sql.all('SELECT settings FROM app_environments WHERE tenant_id = ? AND vertical = ? AND name = ?', ...at)[0] as
    | { settings: string | null }
    | undefined;
  const plain = settingsOfColumn(row?.settings);
  const secrets = (sql.all('SELECT key FROM environment_secrets WHERE tenant_id = ? AND vertical = ? AND name = ?', ...at) as { key: string }[])
    .map((r) => r.key);
  const hadPlain = Object.hasOwn(plain, key);
  const hadSecret = secrets.includes(key);
  const had = hadPlain || hadSecret;
  const scopeId = (previewOf(liveScopesOf(sql, tenantId, vertical), vertical, name)?.scope_id as ScopeId | undefined) ?? null;
  if (next === null ? !had : 'plain' in next && hadPlain && plain[key] === next.plain) return { changed: false, had, hadSecret, scopeId };
  if (next !== null && !had && Object.keys(plain).length + secrets.length >= ENVIRONMENT_SETTINGS_MAX) {
    throw substratError('conflict',
      `the environment '${name}' already holds ${ENVIRONMENT_SETTINGS_MAX} settings of its own, the most it may: take one away first`);
  }
  if (hadPlain || (next && 'plain' in next)) {
    if (next && 'plain' in next) plain[key] = next.plain;
    else delete plain[key];
    sql.run(
      'UPDATE app_environments SET settings = ? WHERE tenant_id = ? AND vertical = ? AND name = ?',
      Object.keys(plain).length === 0 ? null : JSON.stringify(plain), ...at,
    );
  }
  if (next && 'sealed' in next) {
    sql.run(
      `INSERT INTO environment_secrets (tenant_id, vertical, name, key, key_id, ciphertext, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (tenant_id, vertical, name, key) DO UPDATE SET key_id = excluded.key_id, ciphertext = excluded.ciphertext, updated_at = excluded.updated_at`,
      ...at, key, next.sealed.keyId, next.sealed.ciphertext, next.at,
    );
  } else if (hadSecret) {
    sql.run('DELETE FROM environment_secrets WHERE tenant_id = ? AND vertical = ? AND name = ? AND key = ?', ...at, key);
  }
  return { changed: true, had, hadSecret, scopeId };
}

/**
 * Give a named environment its own value for the setting `key`, or take it away (`value: null`), in the
 * caller's one directory transaction with its admin row (D-83, #3530). A choice a person makes per
 * environment, never production's: naming production is `not_found`, as is a name that is no
 * environment. The key is judged here by its shape alone (upper snake case, `validation_failed`
 * otherwise); whether the app declares it, and declares it neither secret nor a model choice, is the
 * caller's to judge against the version the environment serves, which the directory does not read. A
 * value over `ENVIRONMENT_SETTING_VALUE_MAX` is `validation_failed`, and a sixty-fifth-plus key, plain
 * and secret counted together, is `conflict`. A value set replaces a secret of the same key, and `null`
 * takes away either kind. `changed: false`, with nothing written, when the row already holds `value` for
 * `key`, or there is nothing to take away.
 */
export function setEnvironmentSettingIn(
  sql: SwitchSql,
  input: DefineEnvironmentInput,
  key: string,
  value: string | null,
): EnvironmentSettingWrite {
  return writeEnvironmentSettingIn(sql, input, key, value === null ? null : { plain: value });
}

/**
 * Give a named environment its own value for the SECRET setting `key`, already sealed (D-83, #3530), in
 * the caller's one directory transaction with its admin row. Judged as `setEnvironmentSettingIn`, but for
 * the value's length, which the host judges before it seals (`assertEnvironmentSetting`). Replaces a plain
 * value of the same key. Always a change: two seals of one value differ, so a repeat cannot be told.
 */
export function setEnvironmentSecretIn(
  sql: SwitchSql,
  input: DefineEnvironmentInput,
  key: string,
  sealed: SealedSecret,
  at: string,
): EnvironmentSettingWrite {
  return writeEnvironmentSettingIn(sql, input, key, { sealed, at });
}

/** The one `setEnvironmentSetting` admin row's two halves, on both adapters: the key and which kind is held, never a value. */
export function environmentSettingAudit(
  vertical: string,
  key: string,
  out: EnvironmentSettingWrite,
  now: { set: boolean; secret: boolean },
): { before: Record<string, unknown>; after: Record<string, unknown> } {
  return {
    before: { key, set: out.had, ...(out.hadSecret ? { secret: true } : {}) },
    after: { vertical, scopeId: out.scopeId, key, set: now.set, ...(now.secret ? { secret: true } : {}) },
  };
}

/** One of an environment's secrets as the directory holds it. */
export interface EnvironmentSecretRow extends SealedSecret {
  key: string;
}

/** A named environment's sealed secrets, by key. Ciphertext: only the host opens it, and only to deliver it. */
export function environmentSecretsIn(sql: SwitchSql, input: DefineEnvironmentInput): EnvironmentSecretRow[] {
  return (sql.all(
    'SELECT key, key_id, ciphertext FROM environment_secrets WHERE tenant_id = ? AND vertical = ? AND name = ? ORDER BY key',
    input.tenantId, input.vertical, input.name,
  ) as unknown as { key: string; key_id: string; ciphertext: string }[])
    .map((r) => ({ key: r.key, keyId: r.key_id, ciphertext: r.ciphertext }));
}

/**
 * Open the secrets `keys` names, for a delivery into the environment's own scope. One that does not open
 * under the host's key fails the whole read, naming its key: skipped in silence, the app would run
 * without it and nobody would know.
 */
export async function openEnvironmentSecretRows(
  box: SecretBox,
  name: string,
  rows: readonly EnvironmentSecretRow[],
  keys: readonly string[],
): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const row of rows) {
    if (!keys.includes(row.key)) continue;
    try {
      out[row.key] = await box.open(row);
    } catch {
      throw substratError('unavailable',
        `the secret '${row.key}' of the environment '${name}' does not open under the key this host holds, so nothing was delivered: set it again`);
    }
  }
  return out;
}

/**
 * Whether a scope whose reach is `reach` may make its effects through `connection` (#3530 step 6). An
 * install uses the tenant's connections and its own; an environment given connections of its own uses
 * its own alone; nothing else uses any. Another scope's own connection is never usable.
 */
export function connectionUsableBy(
  reach: ConnectionReach,
  scopeId: ScopeId | string,
  connection: { ownerScopeId: string | null },
): boolean {
  if (reach === 'none') return false;
  if (connection.ownerScopeId === scopeId) return true;
  return reach === 'all' && connection.ownerScopeId === null;
}
