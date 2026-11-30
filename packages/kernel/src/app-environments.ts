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
 * What is deliberately not here: a serving script of the environment's own, edges, connections and
 * a broker per environment (D-83 steps 4 to 6). A named environment is a preview, so it is inert.
 */
import { PRODUCTION_ENVIRONMENT, environmentName, substratError, type AppEnvironment, type ScopeId, type TenantId } from '@substrat-run/contracts';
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
    'SELECT name, created_at, created_by FROM app_environments WHERE tenant_id = ? AND vertical = ? ORDER BY name',
    tenantId, vertical,
  ) as { name: string; created_at: string; created_by: string }[];
  return [
    production,
    ...rows.map((r): AppEnvironment => {
      const preview = previewOf(scopes, vertical, r.name);
      return {
        tenantId, vertical, name: r.name, production: false,
        scopeIds: preview ? [preview.scope_id as ScopeId] : [],
        createdAt: r.created_at, createdBy: r.created_by,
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
  sql.run('DELETE FROM app_environments WHERE tenant_id = ? AND vertical = ? AND name = ?', tenantId, vertical, name);
  return { removed: true, scopeId: (preview?.scope_id as ScopeId | undefined) ?? null };
}
