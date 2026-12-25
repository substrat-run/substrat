import type { SqlExec } from '../src/introspect.js';

/**
 * The one-time, idempotent schema upgrade from the pre-1.7 issuer — run BEFORE
 * `SCHEMA_STATEMENTS`, on every boot, on every store.
 *
 * `CREATE TABLE IF NOT EXISTS` is the whole migration story for this vertical, and it is
 * exactly wrong three times across the `oidcProvider` → `oauthProvider` move and the Better
 * Auth 1.7.0–1.7.2 → 1.7.3 account revert:
 *
 *  1. **`account` carries an `issuer` column that Better Auth no longer writes.** 1.7.0–1.7.2
 *     made it required (`NOT NULL`, with a unique `(issuer, account_id)` index), and this
 *     upgrade used to ADD it; 1.7.3 went back to keying an account by `(provider_id,
 *     account_id)`, as 1.6 did, and stopped writing it. `IF NOT EXISTS` sees a table and
 *     leaves it alone, so an install that ran 1.7.0–1.7.2 keeps a `NOT NULL` column nothing
 *     fills — and every sign-up and every account link fails on it, including the password
 *     ones. So it is DROPPED, index first: SQLite refuses to drop an indexed column. That is
 *     the cleanup Better Auth's own upgrade guide prescribes for SQLite. It loses nothing that
 *     is not derivable — `local:<provider_id>` for a local method, the provider row's own
 *     `identity_provider.issuer` for a generic upstream — EXCEPT where two rows share
 *     `(provider_id, account_id)` and differ only by issuer; there it refuses to run and leaves
 *     the table untouched (`assertNoAccountKeyCollisions`). A store from 1.6 never had the
 *     column and is left alone; adding it back would be the bug. This is user credentials'
 *     table, not OAuth state, but it is a column being removed, not a table.
 *
 *  2. **`oauth_access_token` and `oauth_consent` are REUSED NAMES with new shapes.** This is
 *     the silent one: `IF NOT EXISTS` would keep the 1.6 tables, the plugin would query
 *     columns that are not there, and the failure would land at runtime in a Durable Object
 *     rather than in CI. They are renamed out of the way instead.
 *
 * Renamed, not dropped — the clean break is about not CARRYING the old registry forward, and
 * a rename delivers that without an irreversible DROP running unattended on a live issuer.
 * The rows stay readable in the Data tab under `legacy_*` until an operator removes them.
 * Relying parties must be re-registered after this upgrade; their old ids and secrets are in
 * `legacy_oauth_application` if anyone needs to reconcile what was there.
 */

/** Does `table` exist, and does it have `column`? Both answers come from PRAGMA, not guesses. */
function columnsOf(sql: SqlExec, table: string): string[] {
  const rows = sql.exec(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?`, table).toArray();
  if (rows.length === 0) return [];
  return (sql.exec(`PRAGMA table_info("${table}")`).toArray() as { name: string }[]).map((r) => r.name);
}

/**
 * Refuse to enforce identity uniqueness or drop `account.issuer` while account keys collide.
 * The message names providers and counts, never an `account_id`: for BankID it is a personal
 * number, and this lands in a log.
 */
function assertNoAccountKeyCollisions(sql: SqlExec, droppingIssuer = false): void {
  const collisions = sql
    .exec(
      `SELECT provider_id, count(*) AS pairs FROM (
         SELECT provider_id, account_id FROM account GROUP BY provider_id, account_id HAVING count(*) > 1
       ) GROUP BY provider_id ORDER BY provider_id`,
    )
    .toArray() as { provider_id: string; pairs: number }[];
  if (collisions.length === 0) return;
  const summary = collisions.map((c) => `${c.provider_id} × ${c.pairs}`).join(', ');
  if (!droppingIssuer) throw new Error(
    `auth-server: cannot enforce unique account identities — duplicate (provider_id, account_id) pairs: ${summary}. ` +
    'No account rows were deleted. Resolve duplicate owners before booting again.',
  );
  throw new Error(
    `auth-server: cannot drop account.issuer — (provider_id, account_id) pairs that differ only by issuer: ${summary}. ` +
      'Better Auth 1.7.3+ keys an account on that pair and refuses to look up one that matches two rows, and issuer is the only ' +
      'column that tells them apart. `account` is untouched. Give each issuer its own provider id or remove the stale row, ' +
      'then boot again. Find them with: SELECT provider_id, account_id, issuer FROM account WHERE (provider_id, account_id) IN ' +
      '(SELECT provider_id, account_id FROM account GROUP BY 1, 2 HAVING count(*) > 1);',
  );
}

export interface SchemaUpgrade {
  /** Legacy tables moved aside, by their new name. */
  renamed: string[];
  /** Columns added to a surviving table. */
  added: string[];
  /** Columns removed from a surviving table, by `table.column`. */
  dropped: string[];
}

/**
 * Legacy tables whose NAME the new schema reuses, identified by a column only the old shape
 * has. Checking a column rather than mere existence is what makes this idempotent: after the
 * rename the new table appears under the same name, and it must not be renamed again.
 */
const LEGACY_TABLES: { table: string; legacyOnlyColumn: string }[] = [
  // The 1.6 client registry. Its name is not reused, but it is moved aside with the rest so
  // "everything from the old plugin" reads as one group in the Data tab.
  { table: 'oauth_application', legacyOnlyColumn: 'redirect_urls' },
  { table: 'oauth_access_token', legacyOnlyColumn: 'access_token' },
  { table: 'oauth_consent', legacyOnlyColumn: 'consent_given' },
];

export function upgradeLegacySchema(sql: SqlExec): SchemaUpgrade {
  const upgrade: SchemaUpgrade = { renamed: [], added: [], dropped: [] };

  for (const { table, legacyOnlyColumn } of LEGACY_TABLES) {
    const columns = columnsOf(sql, table);
    if (!columns.includes(legacyOnlyColumn)) continue;
    const legacy = `legacy_${table}`;
    // A second upgrade attempt after a crash would find the target occupied; the older
    // rename wins and this one is dropped on the floor rather than failing the boot.
    if (columnsOf(sql, legacy).length > 0) {
      sql.exec(`DROP TABLE "${table}"`);
    } else {
      sql.exec(`ALTER TABLE "${table}" RENAME TO "${legacy}"`);
      upgrade.renamed.push(legacy);
    }
  }

  // The index goes first, and on its own guard: a boot that stopped between the two statements
  // finds the column still there and the index already gone, and must still drop the column.
  // Nothing wraps these in a transaction on the Node runtime.
  const account = columnsOf(sql, 'account');
  if (account.includes('issuer')) {
    // The one case where the drop is NOT lossless. The old unique key was `(issuer, account_id)`,
    // so two rows can share `(provider_id, account_id)` when they differ by issuer — a provider
    // id that was pointed at a second upstream. Better Auth 1.7.3+ keys on the pair alone and
    // refuses a lookup that matches more than one row, and `issuer` is the only thing that
    // tells those rows apart, so dropping it turns a recoverable state into a lost one. Refuse
    // BEFORE anything irreversible: the store is exactly as it was, and rolling the deploy back
    // restores service. Never continue — a skipped drop would leave the `NOT NULL` column
    // failing every new sign-up, each one leaving a user with no account behind.
    assertNoAccountKeyCollisions(sql, true);
    sql.exec('DROP INDEX IF EXISTS account_issuer_account_id_idx');
    sql.exec('ALTER TABLE account DROP COLUMN issuer');
    upgrade.dropped.push('account.issuer');
  }

  // Add the same identity uniqueness guarantee fresh stores get from generated DDL.
  // Refuse duplicate historical identities rather than choosing an owner or deleting data.
  if (account.length > 0) {
    assertNoAccountKeyCollisions(sql);
    sql.exec('CREATE UNIQUE INDEX IF NOT EXISTS account_provider_id_account_id_unique ON account (provider_id, account_id)');
  }

  // Generic OIDC providers (#1213's follow-up): `identity_provider` grew `issuer`, `label`
  // and `endpoints`, and `IF NOT EXISTS` cannot add a column to a store that already has the
  // table. Nullable-with-no-backfill is correct here — every pre-existing row IS a catalogue
  // row, and NULL is exactly what marks one.
  // Guarded per column, not by `issuer` alone: nothing wraps these ALTERs in a transaction
  // on the Node runtime, so a boot that stopped between them must find the next one still
  // adding the columns it got to rather than skipping the block.
  const identityProvider = columnsOf(sql, 'identity_provider');
  if (identityProvider.length > 0) {
    for (const column of ['issuer', 'label', 'endpoints']) {
      if (identityProvider.includes(column)) continue;
      sql.exec(`ALTER TABLE identity_provider ADD COLUMN ${column} TEXT`);
      upgrade.added.push(`identity_provider.${column}`);
    }
  }

  // Per-client sign-in policy (`src/sign-in-policy.ts`): `session` grew `sign_in_provider`,
  // the method each session was established with, and `IF NOT EXISTS` cannot add a column to
  // a table that already exists. Nullable with NO backfill, deliberately: a session made
  // before this column existed has no honest value, and `policyAdmits` refuses a null under
  // any policy — so the upgrade costs those sessions one re-login at a restricted client and
  // never guesses a method on their behalf.
  const session = columnsOf(sql, 'session');
  const user = columnsOf(sql, 'user');
  if (user.length > 0 && !user.includes('phone_number')) {
    sql.exec('ALTER TABLE user ADD COLUMN phone_number TEXT');
    upgrade.added.push('user.phone_number');
  }
  if (session.length > 0 && !session.includes('sign_in_provider')) {
    sql.exec('ALTER TABLE session ADD COLUMN sign_in_provider TEXT');
    upgrade.added.push('session.sign_in_provider');
  }

  // The signing keys: `jwks` grew `alg` and `crv` with the 1.7 `jwt` plugin, and a store the
  // 1.6 issuer created has neither. This one does NOT fail the way the others do, which is
  // why it outlived them: drizzle quotes every identifier (`select "alg" … from "jwks"`), and
  // where SQLite still honours double-quoted strings — a Durable Object's does — a quoted
  // name that resolves to no column is read as the STRING `'alg'`, not refused. So the read
  // succeeds, the key comes back claiming the algorithm "alg", and `importJWK` rejects it
  // with `JOSENotSupported` — but only on the one path that signs, the `set-auth-jwt`
  // after-hook on `getSession`, which runs only when there IS a session. The visible symptom
  // was therefore "signed out, the login screen; signed in, a 400". better-sqlite3 is
  // compiled with that misfeature off and says `no such column` instead, so no node suite
  // could reproduce the symptom; the test pins the column.
  //
  // Nullable with NO backfill, because NULL is already what the plugin means by "a key from
  // before the column existed": it reads a null `alg` as `keyPairConfig.alg ?? 'EdDSA'`, and
  // the curve off the key's own JWK. The existing key keeps its `kid`, so nothing a relying
  // party has cached is invalidated. Guarded per column, like `identity_provider` above.
  const jwks = columnsOf(sql, 'jwks');
  if (jwks.length > 0) {
    for (const column of ['alg', 'crv']) {
      if (jwks.includes(column)) continue;
      sql.exec(`ALTER TABLE jwks ADD COLUMN ${column} TEXT`);
      upgrade.added.push(`jwks.${column}`);
    }
  }

  // Delegation channels (#3161): `delegation_grant` grew `channels`, the exchanges a grant
  // admits. Nullable with NO backfill: a grant delivered before the column existed was an
  // `mcp` grant, and NULL is exactly what `grantFor` reads as `mcp` alone. Writing `["mcp"]`
  // here would say the same thing, so nothing is gained by touching the rows.
  const delegationGrant = columnsOf(sql, 'delegation_grant');
  if (delegationGrant.length > 0 && !delegationGrant.includes('channels')) {
    sql.exec('ALTER TABLE delegation_grant ADD COLUMN channels TEXT');
    upgrade.added.push('delegation_grant.channels');
  }

  // A managed app's client paused with its archived app (D-94): \`managed_client\` grew
  // \`paused_disabled_before\`. Nullable with NO backfill: NULL is "not paused", which every client
  // registered before the column existed is.
  const managedClient = columnsOf(sql, 'managed_client');
  if (managedClient.length > 0 && !managedClient.includes('paused_disabled_before')) {
    sql.exec('ALTER TABLE managed_client ADD COLUMN paused_disabled_before INTEGER');
    upgrade.added.push('managed_client.paused_disabled_before');
  }

  // An app's machine client paused with its suspended app (#3134): \`app_machine_client\` grew
  // \`paused_disabled_before\`, the same column and the same meaning as \`managed_client\`'s.
  // Nullable with NO backfill: NULL is "not paused", which every client registered before the
  // column existed is.
  const appMachineClient = columnsOf(sql, 'app_machine_client');
  if (appMachineClient.length > 0 && !appMachineClient.includes('paused_disabled_before')) {
    sql.exec('ALTER TABLE app_machine_client ADD COLUMN paused_disabled_before INTEGER');
    upgrade.added.push('app_machine_client.paused_disabled_before');
  }

  return upgrade;
}

/**
 * Let a client name a person who is not in this object (K-71): on an issuer whose people are in
 * partitions, `oauth_client.user_id` without its foreign key to `user`, as `CONFIG_STATEMENTS`
 * (`src/partition-schema.ts`) declares it. No SQLite can hold that key across two objects, and
 * with it every client an administrator registers is refused. Run by the partition switch alone
 * (`src/partition-switch.ts`), so an issuer that is one object keeps the key.
 *
 * The column is dropped and added back, because SQLite cannot drop a constraint in place, and
 * dropping the TABLE would cascade to every row that references a client. It loses no value: the
 * switch turns on only while `user` is empty, and the key itself then admits nothing but NULL. A
 * second run finds no key and does nothing. Run it in a transaction: between the statements the
 * column is gone.
 */
export function releaseClientRegistrant(sql: SqlExec): void {
  const keys = sql.exec('PRAGMA foreign_key_list("oauth_client")').toArray() as { from: string }[];
  if (!keys.some((key) => key.from === 'user_id')) return;
  sql.exec('DROP INDEX IF EXISTS oauth_client_user_id_idx');
  sql.exec('ALTER TABLE oauth_client DROP COLUMN user_id');
  sql.exec('ALTER TABLE oauth_client ADD COLUMN user_id TEXT');
  sql.exec('CREATE INDEX oauth_client_user_id_idx ON oauth_client (user_id)');
}

/**
 * Take the personal number out of every BankID placeholder address (#2938). Accounts created
 * before the placeholder went random carry `<personal number>@bankid.placeholder.invalid`, and
 * `user.email` is read by far more than sign-in. BankID sign-in itself is untouched, because
 * it finds the person through `account`.
 *
 * Run AFTER the DDL, on every boot: an account already rewritten starts `bankid-`, so the
 * pattern no longer matches it and a second run changes nothing. Returns how many changed.
 */
export function rewritePlaceholderAddresses(sql: SqlExec, nowMs: number): number {
  return sql
    .exec(
      `UPDATE user SET email = 'bankid-' || lower(hex(randomblob(16))) || '@bankid.placeholder.invalid', updated_at = ?
       WHERE email GLOB '[0-9]*@bankid.placeholder.invalid' RETURNING id`,
      nowMs,
    )
    .toArray().length;
}
