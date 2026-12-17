import type { SqlExec } from './introspect.js';
import { clientActivityRows, readActivity, recordClientToken, recordLogin, type UserActivity } from './user-activity.js';

/**
 * The issuer's own reads and writes of ONE person's rows, by name (K-71).
 *
 * On a shared issuer split by person (`docs/rfc/tenant-scale.md` §10), a person's rows are in the
 * partition object their id carries, not in the issuer's own SQLite. The issuer's code reaches them
 * through `People` (`src/people.ts`), which runs one of these where the person is: on the issuer's
 * own SQLite for an issuer that is one object, or in the partition object by RPC, where a function
 * cannot travel and its name can.
 *
 * Each is a plain function over one store's SQLite, as the modules it comes from already are, and
 * reads or writes nothing but person rows: what it needs of the configuration (a client's name)
 * the caller adds, in the issuer's object.
 */

/** The columns of a user the Management API answers with. */
export interface ManagementUserRow {
  id: string;
  email: string;
  email_verified: number;
  name: string | null;
  image: string | null;
  phone_number: string | null;
  created_at: number;
  updated_at: number;
  banned: number | null;
}

/** A user as the Management API reads them: the row, the identities, the activity. */
export interface ManagementUser {
  row: ManagementUserRow;
  identities: { provider_id: string; account_id: string }[];
  activity: UserActivity;
}

const USER_COLUMNS = 'id, email, email_verified, name, image, phone_number, created_at, updated_at, banned';

/** One user, by id or by exact email, with what the Management API shows beside them. */
export function managementUser(sql: SqlExec, where: 'id' | 'email', value: string): ManagementUser | undefined {
  const row = sql.exec(`SELECT ${USER_COLUMNS} FROM user WHERE ${where === 'id' ? 'id' : 'email'} = ?`, value).toArray()[0] as
    | ManagementUserRow
    | undefined;
  if (!row) return undefined;
  const identities = sql
    .exec('SELECT provider_id, account_id FROM account WHERE user_id = ? ORDER BY created_at', row.id)
    .toArray() as { provider_id: string; account_id: string }[];
  return { row, identities, activity: readActivity(sql, row.id) };
}

export const PERSON_OPS = {
  recordLogin,
  recordClientToken,
  readActivity,
  clientActivityRows,
  managementUser,
} as const;

export type PersonOps = typeof PERSON_OPS;
export type PersonOpName = keyof PersonOps;

/** Run `name` over `sql`, refusing a name this issuer does not register. */
export function runPersonOp(sql: SqlExec, name: string, args: readonly unknown[]): unknown {
  if (!Object.hasOwn(PERSON_OPS, name)) throw new Error(`no person operation '${name}'`);
  return (PERSON_OPS[name as PersonOpName] as (sql: SqlExec, ...rest: unknown[]) => unknown)(sql, ...args);
}
