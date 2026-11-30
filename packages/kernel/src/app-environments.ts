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
 * What is deliberately not here: edges, connections and a broker per environment (D-83 steps 5 and
 * 6). A named environment's scope is a preview, so it is inert wherever it is served from.
 */
import { PRODUCTION_ENVIRONMENT, environmentName, substratError, type AppEnvironment, type EnvironmentServing, type ScopeId, type TenantId } from '@substrat-run/contracts';
import { isPrimaryScopeRow } from './scope-identity.js';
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
    `SELECT name, created_at, created_by, serving_ref, serving_version_id, serving_do_classes, serving_migration_tag
       FROM app_environments WHERE tenant_id = ? AND vertical = ? ORDER BY name`,
    tenantId, vertical,
  ) as unknown as ({ name: string; created_at: string; created_by: string } & ServingRow)[];
  return [
    production,
    ...rows.map((r): AppEnvironment => {
      const preview = previewOf(scopes, vertical, r.name);
      return {
        tenantId, vertical, name: r.name, production: false,
        scopeIds: preview ? [preview.scope_id as ScopeId] : [],
        createdAt: r.created_at, createdBy: r.created_by,
        serving: servingOfRow(r),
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

/**
 * Record what an environment's own script now runs (#3530 step 4), written only after the upload
 * landed, in the caller's one directory transaction with its admin row. A compare-and-set on
 * `expected`, the record the caller's upload diffed its migrations from (null: the first serve), as
 * `setVerticalServing` is for production: `moved: false`, with nothing written, when the row holds
 * another record now. Refused: a name that is no environment (`not_found`); another script than the
 * one the environment already serves from (`conflict`, since the data lives there); a class set
 * that drops a class the script already has (`validation_failed`: a class's storage cannot go).
 */
export function setEnvironmentServingIn(
  sql: SwitchSql,
  input: DefineEnvironmentInput,
  next: EnvironmentServing,
  expected: EnvironmentServing | null,
  /** The serve's claim (`claimEnvironmentServeIn`): the record lands only while it is still the one held. */
  claim?: string,
): { moved: boolean; before: EnvironmentServing | null; scopeId: ScopeId | null } {
  const { tenantId, vertical, name } = input;
  assertEnvironment(sql, input);
  const before = rowServing(sql, input);
  const preview = previewOf(liveScopesOf(sql, tenantId, vertical), vertical, name);
  const scopeId = (preview?.scope_id as ScopeId | undefined) ?? null;
  if (!sameServing(before, expected)) return { moved: false, before, scopeId };
  if (claim !== undefined && claimOf(sql, input)?.claim !== claim) return { moved: false, before, scopeId };
  if (before && before.ref !== next.ref) {
    throw substratError('conflict',
      `the environment '${name}' serves from the script '${before.ref}', where its data lives: it cannot move to '${next.ref}'`);
  }
  const dropped = before?.doClasses.filter((c) => !next.doClasses.includes(c)) ?? [];
  if (dropped.length) {
    throw substratError('validation_failed', `a serving script's Durable Object classes only grow: ${dropped.join(', ')} would be dropped`);
  }
  sql.run(
    `UPDATE app_environments SET serving_ref = ?, serving_version_id = ?, serving_do_classes = ?, serving_migration_tag = ?
      WHERE tenant_id = ? AND vertical = ? AND name = ?`,
    next.ref, next.versionId, JSON.stringify(next.doClasses), next.migrationTag, tenantId, vertical, name,
  );
  return { moved: true, before, scopeId };
}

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
