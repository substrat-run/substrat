/**
 * Emit the issuer's SQLite schema FROM Better Auth's own table declarations.
 *
 *   src/auth-schema.generated.ts   the Drizzle tables the adapter reads
 *   db/ddl.generated.ts            the raw CREATE TABLE statements both stores init from
 *
 * Both were hand-maintained until the 1.7 migration, and hand-maintaining them was a
 * standing drift trap: the DDL, the Drizzle schema and what the library actually expects
 * are three copies of one fact, and a plugin that adds a column breaks the third copy at
 * RUNTIME, in a Durable Object, on a query nobody ran in CI. `oauthProvider` replaced three
 * tables with six and forty-odd columns — hand-writing that once would have been merely
 * error-prone; hand-writing it every time the plugin evolves is a defect waiting for a
 * deploy. So the source of truth is `getAuthTables(auth.options)` — read off the REAL
 * `buildAuth` config, not a parallel one — and `pnpm lint:auth-schema --check` in CI
 * re-emits and refuses on drift, which is what makes "do not edit by hand" true rather
 * than merely requested. `test/schema-generated.test.ts` answers the other half a diff
 * cannot: whether the emitted DDL, run against a real database, satisfies the library.
 *
 * Columns stay snake_case (what live databases already have) and the Drizzle schema is what
 * maps them, so the adapter and the DDL cannot disagree about a name.
 *
 *   pnpm --filter @substrat-run/demo-auth-server gen:schema [--check]
 */
import { writeFileSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { getAuthTables } from 'better-auth/db';
import { MockEmailTransport } from '@substrat-run/adapter-email';
import { buildAuth } from '../src/auth.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

/** The real config's plugin list is what decides the schema, so read the real config. */
const auth = buildAuth({
  // `getAuthTables` never touches the database; only `plugins` shape the answer.
  database: undefined as never,
  secret: 'schema-generation-only',
  baseURL: 'http://localhost',
  trustedOrigins: ['http://localhost'],
  transport: new MockEmailTransport(),
  sender: { email: 'no-reply@example.test', name: 'Schema' },
});

const tables = getAuthTables(auth.options as never) as Record<
  string,
  {
    modelName?: string;
    fields: Record<
      string,
      {
        type: string;
        fieldName?: string;
        required?: boolean;
        unique?: boolean;
        defaultValue?: unknown;
        references?: { model: string; field: string; onDelete?: string };
        index?: boolean;
      }
    >;
    indexes?: { fields: string[]; unique?: boolean }[];
  }
>;

const snake = (s: string): string => s.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

/**
 * Better Auth type → storage. SQLite is not a `supportsJSON`/`supportsArrays` provider for
 * the drizzle adapter, so `string[]` and `json` arrive already serialized: the column is
 * plain TEXT and Drizzle must NOT also declare `mode: 'json'`, or every value round-trips
 * through JSON twice.
 */
const SQL_TYPE: Record<string, string> = {
  string: 'TEXT',
  'string[]': 'TEXT',
  json: 'TEXT',
  number: 'INTEGER',
  boolean: 'INTEGER',
  date: 'INTEGER',
};

const DRIZZLE_COLUMN: Record<string, (col: string) => string> = {
  string: (c) => `text('${c}')`,
  'string[]': (c) => `text('${c}')`,
  json: (c) => `text('${c}')`,
  number: (c) => `integer('${c}')`,
  boolean: (c) => `integer('${c}', { mode: 'boolean' })`,
  date: (c) => `integer('${c}', { mode: 'timestamp_ms' })`,
};

/** SQLite's own clock, in the epoch-ms Better Auth stores dates as. */
const NOW_MS = "(cast(unixepoch('subsecond') * 1000 as integer))";

interface Column {
  field: string;
  column: string;
  type: string;
  required: boolean;
  unique: boolean;
  hasDefault: boolean;
  defaultLiteral?: string;
  references?: { table: string; column: string; onDelete?: string };
}

interface Table {
  model: string;
  table: string;
  columns: Column[];
  indexes: { name: string; columns: string[]; unique: boolean }[];
}

function tableOf(model: string, def: (typeof tables)[string]): Table {
  const table = snake(def.modelName ?? model);
  const columns: Column[] = [
    { field: 'id', column: 'id', type: 'string', required: true, unique: false, hasDefault: false },
  ];
  const indexes: { name: string; columns: string[]; unique: boolean }[] = [];
  for (const [field, f] of Object.entries(def.fields)) {
    const column = snake(f.fieldName ?? field);
    const isDate = f.type === 'date';
    const literal =
      f.defaultValue === undefined
        ? undefined
        : typeof f.defaultValue === 'function'
          ? isDate
            ? NOW_MS
            : undefined
          : typeof f.defaultValue === 'boolean'
            ? f.defaultValue
              ? '1'
              : '0'
            : Array.isArray(f.defaultValue)
              ? `'${JSON.stringify(f.defaultValue)}'`
              : typeof f.defaultValue === 'number'
                ? String(f.defaultValue)
                : `'${String(f.defaultValue)}'`;
    columns.push({
      field,
      column,
      type: f.type,
      required: f.required !== false,
      unique: Boolean(f.unique),
      hasDefault: literal !== undefined,
      ...(literal !== undefined ? { defaultLiteral: literal } : {}),
      ...(f.references
        ? {
            references: {
              table: snake(tables[f.references.model]?.modelName ?? f.references.model),
              column: snake(f.references.field),
              ...(f.references.onDelete ? { onDelete: f.references.onDelete } : {}),
            },
          }
        : {}),
    });
    if (f.index) indexes.push({ name: `${table}_${column}_idx`, columns: [column], unique: false });
  }
  for (const idx of def.indexes ?? []) {
    const cols = idx.fields.map((f) => snake(def.fields[f]?.fieldName ?? f));
    indexes.push({ name: `${table}_${cols.join('_')}_idx`, columns: cols, unique: Boolean(idx.unique) });
  }
  return { model, table, columns, indexes };
}

const models = Object.entries(tables).map(([model, def]) => tableOf(model, def));
// Provider identities belong to one account, even when simultaneous BankID orders
// both pass the application-level ownership check. Better Auth does not declare this.
models.find((t) => t.table === 'account')!.indexes.push({
  name: 'account_provider_id_account_id_unique', columns: ['provider_id', 'account_id'], unique: true,
});

/* ---- db/ddl.generated.ts ---- */

function ddlOf(t: Table): string {
  const cols = t.columns.map((c) => {
    const parts = [`${c.column} ${SQL_TYPE[c.type] ?? 'TEXT'}`];
    if (c.column === 'id') parts.push('PRIMARY KEY');
    if (c.required || c.column === 'id') parts.push('NOT NULL');
    if (c.unique) parts.push('UNIQUE');
    if (c.hasDefault) parts.push(`DEFAULT ${c.defaultLiteral}`);
    if (c.references) {
      parts.push(`REFERENCES ${c.references.table}(${c.references.column})`);
      if (c.references.onDelete) parts.push(`ON DELETE ${c.references.onDelete.toUpperCase()}`);
    }
    return `    ${parts.join(' ')}`;
  });
  return `  \`CREATE TABLE IF NOT EXISTS ${t.table} (\n${cols.join(',\n')})\`,`;
}

const ddl = `/**
 * GENERATED by scripts/gen-schema.mts from Better Auth's own table declarations
 * (\`getAuthTables\` over the real \`buildAuth\` config) — do not edit by hand.
 * Re-emit with \`pnpm --filter @substrat-run/demo-auth-server gen:schema\`;
 * \`test/schema-generated.test.ts\` fails if this file and the config disagree.
 *
 * The raw \`CREATE TABLE\` DDL for the issuer's SQLite store — the drizzle-over-SQLite drivers
 * (Durable Object and better-sqlite3) do not run migrations, so both stores are created from
 * these on init.
 *
 * This lives OUTSIDE \`src/\` on purpose. \`tools/boundary-lint.mjs\` builds its table-ownership
 * map by scanning every \`CREATE TABLE <name>\` under a package's \`src/\`, and these are the
 * GENERIC Better Auth table names (\`user\`, \`session\`, \`account\`, \`verification\`) that other
 * packages (e.g. apps/dashboard) also create. Declaring them under \`src/\` would make this demo
 * the global "owner" of those names and flag every other package's own auth tables as R5
 * violations. Raw infra DDL is not module code, so — like Callout's \`migrations/*.sql\` — it
 * belongs out of the linted module tree.
 */
export const SCHEMA_STATEMENTS: string[] = [
${models.map(ddlOf).join('\n')}
${models
  .flatMap((t) => t.indexes)
  .map((i) => `  \`CREATE${i.unique ? ' UNIQUE' : ''} INDEX IF NOT EXISTS ${i.name} ON ${i.columns[0] && models.find((m) => m.indexes.includes(i))?.table} (${i.columns.join(', ')})\`,`)
  .join('\n')}
  // This issuer's own config — notably its generated, persisted signing secret, and the
  // per-instance \`cfg:\` rows the platform and the dashboard deliver. Not a Better Auth
  // table, so it is declared here rather than derived.
  \`CREATE TABLE IF NOT EXISTS config (key TEXT PRIMARY KEY, value TEXT NOT NULL)\`,
  // The UPSTREAM identity providers an operator has enabled (\`src/providers.ts\`). Also not a
  // Better Auth table: the library takes its social providers as CONFIG, and this is where an
  // issuer that is configured at runtime keeps them instead. \`issuer\` set marks a GENERIC
  // OIDC row with \`label\` as its display name and \`endpoints\` as its discovery document,
  // resolved at save time (\`src/providers.ts\`); all three are NULL on a catalogue row. An
  // existing store gains the columns in \`db/upgrade.ts\` — IF NOT EXISTS cannot add a column.
  \`CREATE TABLE IF NOT EXISTS identity_provider (
    provider_id TEXT PRIMARY KEY NOT NULL,
    client_id TEXT NOT NULL,
    client_secret TEXT NOT NULL,
    tenant_id TEXT,
    issuer TEXT,
    label TEXT,
    endpoints TEXT,
    allow_signup INTEGER NOT NULL DEFAULT 0,
    trust_email INTEGER NOT NULL DEFAULT 0,
    disabled INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)))\`,
  // WHAT HAPPENED when someone tried to sign in (\`src/sign-in-log.ts\`). Not a Better Auth
  // table and deliberately not one: the library keeps no record of a refused sign-in — a
  // federated one's reason goes onto a redirect and is gone, a direct one's to the browser — so
  // an operator debugging "it does not work" had only the person's memory to go on. Pruned on
  // write to \`SIGN_IN_LOG_RETENTION\` (an age, and a row cap so it cannot grow without bound).
  // \`id\` is the rowid, which is what makes the cap trim by identity rather than by clock.
  \`CREATE TABLE IF NOT EXISTS sign_in_attempt (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at INTEGER NOT NULL DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)),
    method TEXT NOT NULL,
    outcome TEXT NOT NULL,
    phase TEXT NOT NULL,
    authority TEXT,
    error TEXT,
    error_description TEXT,
    client_id TEXT,
    user_id TEXT,
    correlation TEXT)\`,
  // The two reads the console makes: the newest page, and the newest page for one method.
  \`CREATE INDEX IF NOT EXISTS sign_in_attempt_method_idx ON sign_in_attempt (method, id)\`,
  // Finding the OTHER hop of one attempt. Without this join two people signing in at once
  // produce two \`started\` rows and one answer, and nothing says which of them is still
  // missing — which is the single inference the table exists to support.
  \`CREATE INDEX IF NOT EXISTS sign_in_attempt_correlation_idx ON sign_in_attempt (correlation)\`,
  // Counting a window of days (the Overview's chart, \`countSignInsByWindow\`) without reading
  // every row the issuer keeps.
  \`CREATE INDEX IF NOT EXISTS sign_in_attempt_at_idx ON sign_in_attempt (at)\`,
  // A login's PLACES (#1670, \`src/places.ts\`): which apps signing in here are places, and
  // which \`sub\` is bound in which. Not Better Auth tables — the pool's own index. \`place_app\`
  // is written ONLY by the platform's delivery (\`substrat:places:<tenant>\`), one row per app
  // with the client the platform registered for it; \`place_member\` only by that client's
  // authenticated reports. An entry is their join, so neither writer supplies the other's half.
  \`CREATE TABLE IF NOT EXISTS place_app (
    app_scope_id TEXT PRIMARY KEY NOT NULL,
    tenant_id TEXT NOT NULL,
    client_id TEXT NOT NULL UNIQUE,
    hostname TEXT NOT NULL,
    name TEXT NOT NULL,
    updated_at INTEGER NOT NULL DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)))\`,
  // A team's delivery replaces that team's rows and nobody else's.
  \`CREATE INDEX IF NOT EXISTS place_app_tenant_idx ON place_app (tenant_id)\`,
  \`CREATE TABLE IF NOT EXISTS place_member (
    sub TEXT NOT NULL,
    app_scope_id TEXT NOT NULL,
    PRIMARY KEY (sub, app_scope_id))\`,
  // The primary key serves the login's own read (\`WHERE sub = ?\`); this serves an app's
  // whole-set repair and the drop of an app's entries.
  \`CREATE INDEX IF NOT EXISTS place_member_app_idx ON place_member (app_scope_id)\`,
  // A partitioned issuer's drop of an app's entries (K-71): its people's \`place_member\` rows are
  // in every partition, so the write removing or re-registering the app cannot drop them in its
  // own transaction. It queues the app here instead, in that transaction, and the row is deleted
  // only once every partition has dropped them: a drop that fails after the commit is finished by
  // the next write or the alarm. \`token\` is the queuing's own, so a drop queued again while one
  // is under way is not deleted with it. Always empty on an issuer that is one object.
  \`CREATE TABLE IF NOT EXISTS place_member_drop (
    app_scope_id TEXT PRIMARY KEY NOT NULL,
    queued_at INTEGER NOT NULL,
    token TEXT NOT NULL) WITHOUT ROWID\`,
  // DELEGATION (#1824, \`src/delegations.ts\`): which host app lets which actor app act for its
  // users, and with which of the host's permissions (a JSON array of permission keys). Token
  // exchange (\`src/token-exchange.ts\`) re-reads it on every exchange, which is what makes a
  // revocation take effect. Written ONLY by the platform's delivery
  // (\`substrat:delegations:<host scope>\`); the primary key serves both that host's whole-set
  // replace and the exchange's single-row read. \`channels\` (#3161) is the JSON array of
  // exchanges the grant admits; NULL is a row delivered before the column existed, and reads
  // as \`mcp\` alone, which is all such a row ever meant (\`channelsOf\` in contracts). Last, so
  // a fresh store and one \`db/upgrade.ts\` added it to have the same column order.
  \`CREATE TABLE IF NOT EXISTS delegation_grant (
    host_app_scope_id TEXT NOT NULL,
    actor_app_scope_id TEXT NOT NULL,
    permissions TEXT NOT NULL,
    updated_at INTEGER NOT NULL DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)),
    channels TEXT,
    PRIMARY KEY (host_app_scope_id, actor_app_scope_id))\`,
  // A PREVIEW's own clients (#1704, \`src/preview-clients.ts\`): every client the platform
  // minted for a preview scope. A delete selects from here and nothing else, so no client the
  // platform did not mint for that preview — prod's included — can be reached by one. The
  // generation is the row's AUTOINCREMENT key: this issuer's own order of mints, never
  // reused after a delete, which is what "older than the kept one" is judged by. Cascades
  // with the client, so an operator removing one in the console leaves no row behind.
  \`CREATE TABLE IF NOT EXISTS preview_client (
    generation INTEGER PRIMARY KEY AUTOINCREMENT,
    client_id TEXT NOT NULL UNIQUE REFERENCES oauth_client(client_id) ON DELETE CASCADE,
    preview_scope_id TEXT NOT NULL,
    created_at INTEGER NOT NULL DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)))\`,
  // A preview's own clients, oldest first — what every delete walks.
  \`CREATE INDEX IF NOT EXISTS preview_client_scope_idx ON preview_client (preview_scope_id, generation)\`,
  // An app's client and the hostnames the platform last registered on it (#2904,
  // \`src/client-redirects.ts\`). Written ONLY by the platform's delivery
  // (\`substrat:redirects:<app scope>\`). The hostnames say which of the client's URIs the
  // platform added, so the next delivery removes exactly those and never an operator's own.
  // No foreign key: a client an operator deleted is found missing by the next delivery.
  \`CREATE TABLE IF NOT EXISTS platform_client_redirects (
    app_scope_id TEXT PRIMARY KEY NOT NULL,
    client_id TEXT NOT NULL,
    hostnames TEXT NOT NULL,
    updated_at INTEGER NOT NULL DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)))\`,
  // WHEN a person last signed in, and how often (#3107, \`src/user-activity.ts\`) — the
  // Management API's \`last_login\` and \`logins_count\`. Kept for as long as the person is, which
  // is the point: the sign-in log above forgets after thirty days. Times and a count only.
  \`CREATE TABLE IF NOT EXISTS user_activity (
    user_id TEXT PRIMARY KEY NOT NULL REFERENCES user(id) ON DELETE CASCADE,
    last_login_at INTEGER,
    logins_count INTEGER NOT NULL DEFAULT 0)\`,
  // When each application last got a token for a person (#3107). Auth0 keeps no such record,
  // so this is served by an extension endpoint, never as a field of the Auth0 user object.
  \`CREATE TABLE IF NOT EXISTS user_client_activity (
    user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
    client_id TEXT NOT NULL REFERENCES oauth_client(client_id) ON DELETE CASCADE,
    last_token_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, client_id))\`,
  // A client's rows, for the cascade when the client is deleted.
  \`CREATE INDEX IF NOT EXISTS user_client_activity_client_idx ON user_client_activity (client_id)\`,
  // A person a SCIM client provisioned (#2941, \`src/scim.ts\`): what SCIM names them by and which
  // client may write to them. An account with no row here was not provisioned, and SCIM can read
  // it but never change it. \`user_name\` is stored lowercased (RFC 7643 \`caseExact: false\`).
  // No personal number: that is the \`bankid\` account row's, as it is for a BankID sign-in.
  \`CREATE TABLE IF NOT EXISTS scim_user (
    user_id TEXT PRIMARY KEY NOT NULL REFERENCES user(id) ON DELETE CASCADE,
    user_name TEXT NOT NULL UNIQUE,
    external_id TEXT,
    given_name TEXT,
    family_name TEXT,
    client_id TEXT NOT NULL)\`,
  // \`filter=externalId eq "…"\`, the lookup a provisioning client makes before it creates.
  \`CREATE INDEX IF NOT EXISTS scim_user_external_id_idx ON scim_user (external_id)\`,
  // An APP's machine client (#3134, \`src/app-machine-clients.ts\`): the one client the platform
  // registered here for an app that declares issuer scopes, keyed by the app's scope. Every
  // platform verb finds its client in this table and nowhere else, so none can reach a client
  // an operator registered in the console or one somebody registered dynamically. Cascades
  // with the client, so an operator removing it in the console leaves no row behind and the
  // next ensure registers a new one. \`paused_disabled_before\` is set while the platform has the
  // client PAUSED because its app is suspended, and holds what \`disabled\` was before, so a resume
  // gives back exactly that and never enables a client an operator had disabled; NULL is not
  // paused. Added to stores that predate it by \`db/upgrade.ts\`.
  \`CREATE TABLE IF NOT EXISTS app_machine_client (
    app_scope_id TEXT PRIMARY KEY NOT NULL,
    client_id TEXT NOT NULL UNIQUE REFERENCES oauth_client(client_id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)),
    paused_disabled_before INTEGER)\`,
  // A MANAGED tenant's sign-in client (#3202, D-72, #3261, \`src/managed-clients.ts\`): the
  // client the platform registered here for a tenant a manager provisioned, keyed by that
  // tenant's scope, so a retried provision finds the client its first pass registered and the
  // tenant's end removes it. Every platform verb finds its client in this table and nowhere
  // else. Cascades with the client, as \`app_machine_client\` does. \`paused_disabled_before\` is
  // set while the platform has the client PAUSED because its app is archived (D-94), and holds what
  // \`disabled\` was before, so a resume gives back exactly that and never enables a client an
  // operator had disabled; NULL is not paused. Added to stores that predate it by \`db/upgrade.ts\`.
  \`CREATE TABLE IF NOT EXISTS managed_client (
    app_scope_id TEXT PRIMARY KEY NOT NULL,
    app_tenant_id TEXT NOT NULL,
    client_id TEXT NOT NULL UNIQUE REFERENCES oauth_client(client_id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)),
    paused_disabled_before INTEGER)\`,
  // THE STUDIO'S sign-in client for one tenant (D-94, \`src/managed-clients.ts\`): the client the
  // platform registered here so that tenant's people build in the studio with the sign-in they
  // have here, keyed by that tenant, so a repeated ensure finds it and the tenant's end removes
  // it. Its own table, so no verb on it can reach a managed app's client or any other. Cascades
  // with the client, as \`managed_client\` does.
  \`CREATE TABLE IF NOT EXISTS studio_client (
    app_tenant_id TEXT PRIMARY KEY NOT NULL,
    client_id TEXT NOT NULL UNIQUE REFERENCES oauth_client(client_id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)))\`,
  // What this issuer asks of the platform, by writing (#3374 decision (e), \`src/platform-requests.ts\`):
  // the issuer's own intent journal, which the platform's drain reads over \`/internal/platform-requests\`
  // and settles, as it does a kernel scope's \`_substrat_platform_requests\`. Same columns and
  // the same ISO 8601 times, because the wire is that table's. Written only by the issuer's
  // own code; settled only by the drain.
  \`CREATE TABLE IF NOT EXISTS platform_request (
    id TEXT PRIMARY KEY NOT NULL,
    kind TEXT NOT NULL,
    payload TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    attempts INTEGER NOT NULL DEFAULT 0,
    last_error TEXT,
    last_failure TEXT,
    result TEXT,
    requested_at TEXT NOT NULL,
    settled_at TEXT)\`,
  // The drain's read (pending, oldest first) and the settled-row prune (oldest settled first).
  \`CREATE INDEX IF NOT EXISTS platform_request_status_idx ON platform_request (status, requested_at)\`,
  // Who the platform's apps still have to be told about (\`src/app-logouts.ts\`), until there is room in
  // the journal above: one row for a person who was shut out (\`session_id\` empty) or for one session
  // that ended, with the clients not told yet as a JSON array. No token: that is signed when a row is
  // handed over. No foreign key, because it has to outlive an erased person until their apps know.
  // Deleted with its last client, or once every app session from before \`ended_at\` has run out.
  \`CREATE TABLE IF NOT EXISTS waiting_logout (
    user_id TEXT NOT NULL,
    session_id TEXT NOT NULL,
    ended_at INTEGER NOT NULL,
    others_stay INTEGER NOT NULL DEFAULT 0,
    origin TEXT NOT NULL,
    clients TEXT NOT NULL,
    PRIMARY KEY (user_id, session_id)) WITHOUT ROWID\`,
  // Oldest first, and the sweep of what has run out.
  \`CREATE INDEX IF NOT EXISTS waiting_logout_ended_at_idx ON waiting_logout (ended_at)\`,
  // What has expired, found by its expiry (K-71, \`src/expiry-prune.ts\`): the prune walks
  // each of these in bounded batches oldest first, and reads one \`min\` from each to arm its
  // alarm. The verification one also turns Better Auth's own delete-every-expired-row, which
  // it runs on every \`findVerificationValue\`, from a table scan into an index range.
  \`CREATE INDEX IF NOT EXISTS session_expires_at_idx ON session (expires_at)\`,
  \`CREATE INDEX IF NOT EXISTS verification_expires_at_idx ON verification (expires_at)\`,
  \`CREATE INDEX IF NOT EXISTS oauth_access_token_expires_at_idx ON oauth_access_token (expires_at)\`,
  \`CREATE INDEX IF NOT EXISTS oauth_refresh_token_expires_at_idx ON oauth_refresh_token (expires_at)\`,
  \`CREATE INDEX IF NOT EXISTS oauth_refresh_token_rotation_replay_idx ON oauth_refresh_token (rotation_replay_expires_at)\`,
  \`CREATE INDEX IF NOT EXISTS oauth_client_assertion_expires_at_idx ON oauth_client_assertion (expires_at)\`,
];

/**
 * K-71's claims (\`src/partition-claims.ts\`), created in each partition of an issuer that keeps
 * its people in partitions (\`src/partition-schema.ts\`), and in no object of one that does not.
 * A claim is the row a lookup by a value nothing can carry a bucket in goes through: kept in the
 * partition the value hashes to, naming the bucket of the partition the row is in, or NULL for
 * the configuration object (a machine client's token). \`owner\` is the id of the person whose row
 * holds the value, or NULL when nobody's does (a reservation, a machine client's token): a claim
 * is kept, and given back, only by its owner. \`expires_at\` (epoch ms) is a token's own expiry;
 * NULL holds until released (an email, a provider account).
 */
export const PARTITION_CLAIM_STATEMENTS: string[] = [
  \`CREATE TABLE IF NOT EXISTS partition_claim (
    kind TEXT NOT NULL,
    key TEXT NOT NULL,
    bucket INTEGER,
    owner TEXT,
    expires_at INTEGER,
    PRIMARY KEY (kind, key)
  ) WITHOUT ROWID\`,
  \`CREATE INDEX IF NOT EXISTS partition_claim_expires_at_idx ON partition_claim (expires_at) WHERE expires_at IS NOT NULL\`,
];
`;

/* ---- src/auth-schema.generated.ts ---- */

function drizzleOf(t: Table): string {
  const cols = t.columns.map((c) => {
    let expr = (DRIZZLE_COLUMN[c.type] ?? DRIZZLE_COLUMN.string!)(c.column);
    if (c.column === 'id') expr += '.primaryKey()';
    if (c.references) {
      const onDelete = c.references.onDelete ? `, { onDelete: '${c.references.onDelete}' }` : '';
      expr += `.references(() => ${camel(c.references.table)}.${camel(c.references.column)}${onDelete})`;
    }
    if (c.unique) expr += '.unique()';
    if (c.hasDefault && c.defaultLiteral === NOW_MS) expr += '.default(nowMs)';
    else if (c.hasDefault && c.type === 'boolean') expr += `.default(${c.defaultLiteral === '1'})`;
    else if (c.hasDefault && c.type === 'number') expr += `.default(${c.defaultLiteral})`;
    else if (c.hasDefault && c.defaultLiteral) expr += `.default(${c.defaultLiteral.replace(/^'|'$/g, "'")})`;
    if (c.required || c.column === 'id') expr += '.notNull()';
    return `  ${c.field}: ${expr},`;
  });
  const indexes = t.indexes.length
    ? `,\n  (table) => [${t.indexes
        .map(
          (i) =>
            `${i.unique ? 'uniqueIndex' : 'index'}('${i.name}').on(${i.columns
              .map((c) => `table.${t.columns.find((col) => col.column === c)?.field ?? camel(c)}`)
              .join(', ')})`,
        )
        .join(', ')}]`
    : '';
  return `export const ${camel(t.table)} = sqliteTable(\n  '${t.table}',\n  {\n${cols.join('\n')}\n  }${indexes},\n);`;
}

function camel(s: string): string {
  return s.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
}

const schemaFile = `/**
 * GENERATED by scripts/gen-schema.mts from Better Auth's own table declarations
 * (\`getAuthTables\` over the real \`buildAuth\` config) — do not edit by hand.
 * Re-emit with \`pnpm --filter @substrat-run/demo-auth-server gen:schema\`;
 * \`test/schema-generated.test.ts\` fails if this file and the config disagree.
 *
 * The Drizzle schema the Better Auth adapter reads. Column names are snake_case — this file
 * is what maps Better Auth's camelCase fields onto them, so the adapter and \`db/ddl.generated.ts\`
 * cannot disagree about a name.
 *
 * SQLite is not a \`supportsJSON\`/\`supportsArrays\` provider for the drizzle adapter, so
 * \`string[]\` and \`json\` fields arrive already serialized and their columns are plain \`text\` —
 * declaring \`mode: 'json'\` here would round-trip every value through JSON twice.
 */
import { sql } from 'drizzle-orm';
import { index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

/** SQLite's own clock, in the epoch-ms Better Auth stores dates as. */
const nowMs = sql\`(cast(unixepoch('subsecond') * 1000 as integer))\`;

${models.map(drizzleOf).join('\n\n')}

export const schema = {
${models.map((t) => `  ${camel(t.table)},`).join('\n')}
};
`;

const targets: [string, string][] = [
  [join(root, 'db', 'ddl.generated.ts'), ddl],
  [join(root, 'src', 'auth-schema.generated.ts'), schemaFile],
];

const check = process.argv.includes('--check');
let drifted = false;
for (const [path, content] of targets) {
  const current = (() => {
    try {
      return readFileSync(path, 'utf8');
    } catch {
      return null;
    }
  })();
  if (current === content) continue;
  if (check) {
    drifted = true;
    console.error(`gen-schema: ${path.replace(`${root}/`, '')} is out of date`);
  } else {
    writeFileSync(path, content);
    console.log(`gen-schema: wrote ${path.replace(`${root}/`, '')}`);
  }
}
if (check && drifted) process.exit(1);
if (check && !drifted) console.log(`gen-schema: ${targets.length} file(s) up to date`);
