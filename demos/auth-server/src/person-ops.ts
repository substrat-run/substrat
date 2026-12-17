import type { SqlExec } from './introspect.js';
import { applyPlaceReportHere, dropMembers, membershipsOf } from './places.js';
import { scimApply, scimByEmail, scimByExternalId, scimByPersonalNumber, scimByUserName, scimPage, scimPerson, userCount } from './scim-store.js';
import { arriving, departing, mergeSide, takeAddress } from './account-merge.js';
import { adminsOtherThan, erasePersonRows, erasureSubject, eraseVerifications, roleOf, verificationsOf } from './user-erasure.js';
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

/**
 * Whether an `account` row is actually a way in — as a PREDICATE over the hash, never the hash.
 * The answer the screen and the unlink guard both need is "is there a password", and selecting
 * the column to work it out would put a bcrypt hash in a variable one careless `c.json(row)`
 * away from the wire.
 *
 * Only a `credential` row can be false today: an upstream row exists because somebody completed
 * a round trip with that provider. Deliberately NOT narrowed further to the providers this
 * issuer currently offers — disabling a provider leaves its `account` rows alone on purpose
 * (see the provider delete in `admin-api.ts`), and re-enabling it restores those sign-ins, so treating a
 * disabled provider's row as "not a way in" would turn a reversible state into a permitted,
 * irreversible unlink.
 */
const METHOD_IS_USABLE = "(provider_id <> 'credential' OR (password IS NOT NULL AND password <> ''))";

export interface SignInMethodRow {
  id: string;
  provider_id: string;
  account_id: string;
  created_at: number | null;
  usable: number;
}

/**
 * One person's `account` rows, in the shape both the read and the unlink need. One reader, so
 * the screen's idea of "this cannot be removed" and the server's refusal cannot drift apart.
 */
function readSignInMethods(sql: SqlExec, userId: string): SignInMethodRow[] {
  return sql
    .exec(
      `SELECT id, provider_id, account_id, created_at, ${METHOD_IS_USABLE} AS usable
         FROM account WHERE user_id = ? ORDER BY created_at ASC`,
      userId,
    )
    .toArray() as unknown as SignInMethodRow[];
}

/** Whether the person exists, and their sign-in methods: the admin screen's read and its unlink guard. */
export function signInMethods(sql: SqlExec, userId: string): { exists: boolean; rows: SignInMethodRow[] } {
  const exists = sql.exec('SELECT 1 FROM user WHERE id = ?', userId).toArray().length > 0;
  return { exists, rows: exists ? readSignInMethods(sql, userId) : [] };
}

/** Why `removeSignInMethod` removed nothing. */
export type SignInMethodRefusal = 'no-user' | 'not-theirs' | 'only-way-in';

/**
 * Delete one of the person's sign-in methods unless it is their last way in, answering what it
 * was — or why it stayed: the person is nobody, the method is not theirs, or it is the only
 * usable one (`METHOD_IS_USABLE`; a dead password row can always go).
 *
 * The guard and the delete are one synchronous call, so they are atomic where the person is: a
 * partition object's input gate cannot open between them (K-71). Read on one side of an RPC and
 * deleted on the other, two unlinks arriving together (the password and Google, say) would each
 * see the other method still usable, and both delete — the person left with no way in.
 */
export function removeSignInMethod(
  sql: SqlExec,
  userId: string,
  accountId: string,
): { refused: SignInMethodRefusal } | { removed: { provider_id: string; account_id: string } } {
  const { exists, rows } = signInMethods(sql, userId);
  if (!exists) return { refused: 'no-user' };
  const target = rows.find((row) => row.id === accountId);
  if (!target) return { refused: 'not-theirs' };
  const othersUsable = rows.some((row) => row.id !== accountId && Boolean(row.usable));
  if (Boolean(target.usable) && !othersUsable) return { refused: 'only-way-in' };
  sql.exec('DELETE FROM account WHERE id = ? AND user_id = ?', accountId, userId);
  return { removed: { provider_id: target.provider_id, account_id: target.account_id } };
}

/** What a token exchange needs to know of its subject: their address and whether they are banned. */
export function userAddress(
  sql: SqlExec,
  userId: string,
): { email: string; email_verified: number; banned: number | null; ban_expires: number | null } | undefined {
  return sql.exec('SELECT email, email_verified, banned, ban_expires FROM user WHERE id = ?', userId).toArray()[0] as
    | { email: string; email_verified: number; banned: number | null; ban_expires: number | null }
    | undefined;
}

/** The person's picture, for the page template's user. */
export function userImage(sql: SqlExec, userId: string): string | null {
  const row = sql.exec('SELECT image FROM user WHERE id = ?', userId).toArray()[0] as { image: string | null } | undefined;
  return row?.image ?? null;
}

/**
 * Forget a removed client in this store: its tokens, consents and per-application activity. The
 * issuer object deletes the client and its own rows of it; a person's rows of it are wherever the
 * person is, and on one object they are already gone, so there this deletes nothing.
 */
export function forgetClient(sql: SqlExec, clientId: string): void {
  // An access token names its refresh token, so it goes first.
  for (const table of ['oauth_access_token', 'oauth_refresh_token', 'oauth_consent', 'user_client_activity']) {
    sql.exec(`DELETE FROM "${table}" WHERE client_id = ?`, clientId);
  }
}

export const PERSON_OPS = {
  recordLogin,
  recordClientToken,
  readActivity,
  clientActivityRows,
  managementUser,
  signInMethods,
  removeSignInMethod,
  userAddress,
  userImage,
  forgetClient,
  membershipsOf,
  applyPlaceReportHere,
  dropMembers,
  erasureSubject,
  verificationsOf,
  eraseVerifications,
  erasePersonRows,
  roleOf,
  adminsOtherThan,
  scimPerson,
  scimByUserName,
  scimByEmail,
  scimByExternalId,
  scimByPersonalNumber,
  userCount,
  scimPage,
  scimApply,
  mergeSide,
  departing,
  arriving,
  takeAddress,
} as const;

export type PersonOps = typeof PERSON_OPS;
export type PersonOpName = keyof PersonOps;

/** Run `name` over `sql`, refusing a name this issuer does not register. */
export function runPersonOp(sql: SqlExec, name: string, args: readonly unknown[]): unknown {
  if (!Object.hasOwn(PERSON_OPS, name)) throw new Error(`no person operation '${name}'`);
  return (PERSON_OPS[name as PersonOpName] as (sql: SqlExec, ...rest: unknown[]) => unknown)(sql, ...args);
}
