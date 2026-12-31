import type { EndedHere } from './app-logouts.js';
import { Hono, type Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { JSONWebKeySet, JWTPayload } from 'jose';
import { NotDone } from './erasure-mark.js';
import type { SqlExec } from './introspect.js';
import { ensureMachineResource, machineCaller, machineTokenVerifier, type MachineCallerDeps } from './machine-caller.js';
import { looksLikePersonalNumber, normalizePersonalNumber } from './personal-number.js';
import { bankidPlaceholderAddress, isPlaceholderAddress } from './placeholder-address.js';
import { wallClock } from './user-import.js';
import { localPeople, type People } from './people.js';
import { dryRunStore, peopleScimStore, SCIM_BAN_REASON, ScimConflict, ScimGone, type ScimPerson, type ScimStore, type ScimWrite } from './scim-store.js';

/**
 * A SCIM 2.0 server (RFC 7643, RFC 7644) for provisioning people ahead of their first sign-in
 * (#2941). The caller is an IDENTITY MASTER — a portal, or a vertical that manages its own
 * people — which owns each person and pushes them here; the `id` it gets back is the person's
 * `sub`, the one key every relying party already holds.
 *
 * What it adds over an ordinary user create is BankID. A person's personal number arrives in the
 * extension `urn:substrat:params:scim:schemas:extension:bankid:2.0:User` and becomes the `bankid`
 * account row a BankID sign-in looks up (`bankid-plugin.ts`), so the first BankID sign-in lands
 * on this account rather than on a placeholder that has to be merged later. That works with
 * sign-ups closed: the account exists, so nothing consults `ALLOW_SIGNUP` or BankID's
 * "may create accounts". The number is declared `writeOnly` / `returned: never` (RFC 7643 §7)
 * and never appears in a response, an error message or a log line; the response says only that
 * a BankID is `linked`.
 *
 * THE THREE RULES THAT GUARD A PERSON:
 *
 *  - A conflict is reported, never resolved. An address or a personal number another account
 *    holds is a 409 `uniqueness`; nothing is linked, merged or overwritten. This issuer is shared
 *    across a team's apps, so attaching a BankID to someone else's account would hand one
 *    vertical's writer that person in all of them.
 *  - SCIM WRITES only to accounts the same client provisioned (`scim_user.client_id`). Every
 *    other account — one that signed up, one another client provisioned, any administrator — can
 *    be found and read, never changed or deleted: changing an address is the first step of
 *    taking an account over.
 *  - An address set here is stored unverified: the master only claims it.
 *
 * DRY RUN is this server's extension, not SCIM's: `?dryRun=true` on every write and on `/Bulk`
 * judges every operation as the real run does, against a store that keeps each write in memory in
 * front of the real one (`dryRunStore`, `scim-store.ts`). So the answer is the real run's own — a
 * duplicate on operation 10 and operation 400 of one Bulk seen together, as the real run will see
 * them — and nothing persists, on an issuer that is one object or one in partitions alike. A would-be-created resource carries no `id`,
 * since the real run mints its own.
 *
 * WHO MAY CALL: a machine client's `client_credentials` token for the audience `{issuer}/scim/v2`
 * holding `users:provision`, which must also be in the operator's `MACHINE_SCOPES` ceiling. Both
 * are re-checked on every request (`machine-caller.ts`), as the Management API does.
 *
 * Every place this differs from the RFCs is a row in `SCIM.md`, beside `package.json`.
 */

export const SCIM_SCOPES = ['users:provision'] as const;
type ScimScope = (typeof SCIM_SCOPES)[number];

/** Where the server is mounted, relative to the issuer. */
export const SCIM_PATH = '/scim/v2';

/** The SCIM audience: the server's own base URL. */
export function scimAudience(issuer: string): string {
  return `${issuer.replace(/\/+$/, '')}${SCIM_PATH}`;
}

const RESOURCE_MARKER = JSON.stringify({ substrat: { scim: true } });

/** Register the SCIM audience, only while the ceiling holds a SCIM scope (`ensureMachineResource`). */
export function ensureScimResource(sql: SqlExec, issuer: string, machineScopes: readonly string[]): void {
  ensureMachineResource(
    sql,
    { identifier: scimAudience(issuer), name: 'SCIM provisioning', marker: RESOURCE_MARKER, scopes: SCIM_SCOPES },
    machineScopes,
  );
}

export function scimTokenVerifier(jwks: () => Promise<JSONWebKeySet>, issuer: string): (token: string) => Promise<JWTPayload | null> {
  return machineTokenVerifier(jwks, issuer, scimAudience(issuer));
}

export interface ScimDeps extends MachineCallerDeps {
  /** The issuer's public origin, for `meta.location`. */
  issuer: string;
  /** Run `fn` as one transaction: the DO's `transactionSync`, better-sqlite3's `transaction`. */
  transaction: <T>(fn: () => T) => T;
  /** Where the people are (K-71): by default the issuer's own SQLite, `sql`. */
  people?: People;
  /** Where a deactivation or an erasure notes whose apps to tell (`app-logouts.ts`). */
  ended?: EndedHere;
}

/* ---- the protocol's vocabulary ---- */

const USER_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:User';
export const BANKID_SCHEMA = 'urn:substrat:params:scim:schemas:extension:bankid:2.0:User';
const ERROR_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:Error';
const LIST_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:ListResponse';
const PATCH_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:PatchOp';
const BULK_REQUEST_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:BulkRequest';
const BULK_RESPONSE_SCHEMA = 'urn:ietf:params:scim:api:messages:2.0:BulkResponse';
const SPC_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig';
const RESOURCE_TYPE_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:ResourceType';
const SCHEMA_SCHEMA = 'urn:ietf:params:scim:schemas:core:2.0:Schema';

const MEDIA_TYPE = 'application/scim+json';
/** The response header that marks a dry run's answer. */
export const DRY_RUN_HEADER = 'Substrat-Dry-Run';

export const BULK_MAX_OPERATIONS = 1000;
export const BULK_MAX_PAYLOAD = 1_048_576;
const MAX_RESULTS = 200;


type ScimType =
  | 'invalidFilter'
  | 'invalidSyntax'
  | 'invalidPath'
  | 'invalidValue'
  | 'mutability'
  | 'uniqueness'
  | 'noTarget'
  | 'tooMany';

/** A refusal, in RFC 7644 §3.12's error shape. Its detail never carries a submitted value. */
class ScimError extends Error {
  constructor(
    readonly status: number,
    readonly detail: string,
    readonly scimType?: ScimType,
  ) {
    super(detail);
  }
}

const errorBody = (e: ScimError) => ({
  schemas: [ERROR_SCHEMA],
  status: String(e.status),
  ...(e.scimType ? { scimType: e.scimType } : {}),
  detail: e.detail,
});

function scim(c: Context, body: unknown, status: ContentfulStatusCode = 200, headers: Record<string, string> = {}): Response {
  return c.body(JSON.stringify(body), status, { 'content-type': MEDIA_TYPE, ...headers });
}

/* ---- people, as SCIM sees them ---- */

/**
 * What SCIM names a person by. A provisioned person keeps the `userName` their master gave them;
 * anyone else is named by their address, or, with none (a BankID sign-in that gave none), by
 * their `sub` — never by anything derived from a personal number.
 */
const userNameOf = (row: ScimPerson): string => row.user_name ?? (isPlaceholderAddress(row.email) ? row.id : row.email);

/** The `sub` of whoever SCIM names `userName`, matched case-insensitively (`caseExact: false`). */
async function idByUserName(store: ScimStore, userName: string): Promise<string | undefined> {
  const lowered = userName.trim().toLowerCase();
  const provisioned = await store.byUserName(lowered);
  if (provisioned !== undefined) return provisioned;
  for (const id of await store.byEmail(lowered)) {
    const row = await store.person(id);
    if (row && row.user_name === null && !isPlaceholderAddress(row.email)) return id;
  }
  const byId = await store.person(userName.trim());
  return byId && byId.user_name === null && isPlaceholderAddress(byId.email) ? byId.id : undefined;
}

const iso = (ms: number): string => new Date(Number(ms)).toISOString();

/** A person as a SCIM User resource. A BankID placeholder address is never served as an email. */
function toResource(row: ScimPerson, base: string): Record<string, unknown> {
  const placeholder = isPlaceholderAddress(row.email);
  const bankid = row.bankid;
  return {
    schemas: bankid ? [USER_SCHEMA, BANKID_SCHEMA] : [USER_SCHEMA],
    id: row.id,
    ...(row.external_id !== null ? { externalId: row.external_id } : {}),
    userName: userNameOf(row),
    name: {
      formatted: row.name,
      ...(row.given_name !== null ? { givenName: row.given_name } : {}),
      ...(row.family_name !== null ? { familyName: row.family_name } : {}),
    },
    displayName: row.name,
    ...(placeholder ? {} : { emails: [{ value: row.email, type: 'work', primary: true }] }),
    active: !row.banned,
    ...(bankid ? { [BANKID_SCHEMA]: { linked: true } } : {}),
    meta: {
      resourceType: 'User',
      created: iso(row.created_at),
      lastModified: iso(row.updated_at),
      location: `${base}/Users/${encodeURIComponent(row.id)}`,
    },
  };
}

/** A would-be-created resource, as a dry run answers it: the real run mints its own `id`. */
function withoutIdentity(resource: Record<string, unknown>): Record<string, unknown> {
  const { id: _id, meta, ...rest } = resource;
  const { location: _location, ...keptMeta } = meta as Record<string, unknown>;
  return { ...rest, meta: keptMeta };
}

/* ---- the state a write asks for ---- */

/**
 * Everything SCIM may set on a person. A create starts blank and a PATCH starts from the person
 * as they are; both then go through `writeUser`, which judges the whole result at once.
 */
interface Draft {
  userName: string | null;
  externalId: string | null;
  givenName: string | null;
  familyName: string | null;
  displayName: string | null;
  email: string | null;
  active: boolean;
  /** A number to attach, as submitted. Never read back from storage. */
  personalNumber?: string;
}

const blankDraft = (): Draft => ({
  userName: null,
  externalId: null,
  givenName: null,
  familyName: null,
  displayName: null,
  email: null,
  active: true,
});

function draftOf(row: ScimPerson): Draft {
  return {
    userName: userNameOf(row),
    externalId: row.external_id,
    givenName: row.given_name,
    familyName: row.family_name,
    displayName: row.name,
    email: isPlaceholderAddress(row.email) ? null : row.email,
    active: !row.banned,
  };
}

const CORE_PREFIX = `${USER_SCHEMA.toLowerCase()}:`;
const BANKID_KEY = BANKID_SCHEMA.toLowerCase();
const PERSONAL_NUMBER_PATH = `${BANKID_KEY}:personalnumber`;

/** An attribute path, lowercased (RFC 7643 §2.1: attribute names are case-insensitive), with the core schema's URN prefix dropped. */
function normalPath(path: string): string {
  const lowered = path.trim().toLowerCase();
  return lowered.startsWith(CORE_PREFIX) ? lowered.slice(CORE_PREFIX.length) : lowered;
}

function stringOrNull(value: unknown, attribute: string): string | null {
  if (value === null) return null;
  if (typeof value !== 'string') throw new ScimError(400, `${attribute} must be a string`, 'invalidValue');
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

/** `active`, as a boolean. Entra ID sends `"True"`/`"False"` as strings, and that spelling is accepted too. */
function booleanOf(value: unknown): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string' && /^(true|false)$/i.test(value)) return value.toLowerCase() === 'true';
  throw new ScimError(400, 'active must be a boolean', 'invalidValue');
}

/** The one address in an `emails` value. This server holds one address per person. */
function emailOfList(value: unknown): string | null {
  if (value === null) return null;
  if (!Array.isArray(value)) throw new ScimError(400, 'emails must be an array', 'invalidValue');
  if (value.length === 0) return null;
  const chosen = value.length === 1 ? value[0] : value.filter((e) => (e as { primary?: unknown })?.primary === true);
  const entry = Array.isArray(chosen) ? (chosen.length === 1 ? chosen[0] : undefined) : chosen;
  if (!entry || typeof entry !== 'object') {
    throw new ScimError(400, 'emails may hold one address, or several with exactly one primary', 'invalidValue');
  }
  for (const key of Object.keys(entry)) {
    if (!['value', 'type', 'primary', 'display'].includes(key.toLowerCase())) {
      throw new ScimError(400, `emails.${key} is not an attribute this server stores`, 'invalidValue');
    }
  }
  const raw = Object.entries(entry).find(([k]) => k.toLowerCase() === 'value')?.[1];
  return stringOrNull(raw ?? null, 'emails.value');
}

/** `emails[type eq "work"].value`, `emails[primary eq true].value`: Entra ID's spelling for the address. */
const EMAIL_VALUE_PATH = /^emails\[[^\]]*\]\.value$/;

/** Set one attribute on a draft, from a POST body key or a PATCH path. `op` is how a PATCH reached it. */
function setAttribute(draft: Draft, path: string, value: unknown, op: 'set' | 'remove' = 'set'): void {
  const key = normalPath(path);
  const v = op === 'remove' ? null : value;
  switch (key) {
    case 'schemas':
    case 'id':
    case 'meta':
      // Read-only, and RFC 7643 §3.3 has a server ignore them in a body. A PATCH naming one by
      // path is refused in `applyPatch` before it gets here.
      return;
    case 'username': {
      const userName = stringOrNull(v, 'userName');
      if (userName === null) throw new ScimError(400, 'userName is required', op === 'remove' ? 'mutability' : 'invalidValue');
      draft.userName = userName;
      return;
    }
    case 'externalid':
      draft.externalId = stringOrNull(v, 'externalId');
      return;
    case 'displayname':
      draft.displayName = stringOrNull(v, 'displayName');
      return;
    case 'name.formatted':
      draft.displayName = stringOrNull(v, 'name.formatted');
      return;
    case 'name.givenname':
      draft.givenName = stringOrNull(v, 'name.givenName');
      return;
    case 'name.familyname':
      draft.familyName = stringOrNull(v, 'name.familyName');
      return;
    case 'name': {
      if (v === null) {
        draft.givenName = null;
        draft.familyName = null;
        return;
      }
      if (typeof v !== 'object' || Array.isArray(v)) throw new ScimError(400, 'name must be an object', 'invalidValue');
      for (const [sub, subValue] of Object.entries(v)) {
        if (!['formatted', 'givenname', 'familyname'].includes(sub.toLowerCase())) {
          throw new ScimError(400, `name.${sub} is not an attribute this server stores`, 'invalidValue');
        }
        setAttribute(draft, `name.${sub}`, subValue);
      }
      return;
    }
    case 'emails':
      draft.email = emailOfList(v);
      return;
    case 'active':
      if (op === 'remove') throw new ScimError(400, 'active cannot be removed', 'mutability');
      draft.active = booleanOf(v);
      return;
    case 'password':
      throw new ScimError(400, 'password is not supported: a person sets their own at the issuer', 'invalidValue');
    case BANKID_KEY: {
      if (v === null) throw new ScimError(400, 'a linked BankID cannot be removed over SCIM', 'mutability');
      if (typeof v !== 'object' || Array.isArray(v)) throw new ScimError(400, `${BANKID_SCHEMA} must be an object`, 'invalidValue');
      for (const [sub, subValue] of Object.entries(v)) {
        if (sub.toLowerCase() === 'linked') continue; // read-only
        if (sub.toLowerCase() !== 'personalnumber') {
          throw new ScimError(400, `${BANKID_SCHEMA}:${sub} is not an attribute this server stores`, 'invalidValue');
        }
        setAttribute(draft, `${BANKID_SCHEMA}:personalNumber`, subValue);
      }
      return;
    }
    case PERSONAL_NUMBER_PATH:
      if (v === null) throw new ScimError(400, 'a linked BankID cannot be removed over SCIM', 'mutability');
      if (typeof v !== 'string') throw new ScimError(400, 'personalNumber must be a string', 'invalidValue');
      draft.personalNumber = v;
      return;
    default:
      if (EMAIL_VALUE_PATH.test(key)) {
        draft.email = stringOrNull(v, 'emails.value');
        return;
      }
      throw new ScimError(400, `${path} is not an attribute this server stores`, op === 'remove' ? 'invalidPath' : 'invalidValue');
  }
}

/** A POST body as a draft. The core schema is required, and an extension's attributes need its URN in `schemas`. */
function draftFromResource(body: unknown): Draft {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ScimError(400, 'the body must be a JSON object', 'invalidSyntax');
  const record = body as Record<string, unknown>;
  const schemas = Array.isArray(record.schemas) ? record.schemas.filter((s): s is string => typeof s === 'string') : [];
  if (!schemas.includes(USER_SCHEMA)) throw new ScimError(400, `schemas must include ${USER_SCHEMA}`, 'invalidSyntax');
  const draft = blankDraft();
  for (const [key, value] of Object.entries(record)) {
    if (key.toLowerCase() === BANKID_KEY && !schemas.includes(BANKID_SCHEMA)) {
      throw new ScimError(400, `schemas must include ${BANKID_SCHEMA} when its attributes are sent`, 'invalidSyntax');
    }
    setAttribute(draft, key, value);
  }
  return draft;
}

/** A PatchOp (RFC 7644 §3.5.2) applied to a draft. */
function applyPatch(draft: Draft, body: unknown): void {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ScimError(400, 'the body must be a JSON object', 'invalidSyntax');
  const record = body as { schemas?: unknown; Operations?: unknown };
  if (!Array.isArray(record.schemas) || !record.schemas.includes(PATCH_SCHEMA)) {
    throw new ScimError(400, `schemas must include ${PATCH_SCHEMA}`, 'invalidSyntax');
  }
  if (!Array.isArray(record.Operations) || record.Operations.length === 0) {
    throw new ScimError(400, 'Operations must be a non-empty array', 'invalidSyntax');
  }
  for (const operation of record.Operations as unknown[]) {
    const { op, path, value } = (operation ?? {}) as { op?: unknown; path?: unknown; value?: unknown };
    const verb = typeof op === 'string' ? op.toLowerCase() : '';
    if (!['add', 'replace', 'remove'].includes(verb)) throw new ScimError(400, 'op must be add, replace or remove', 'invalidSyntax');
    if (path !== undefined && typeof path !== 'string') throw new ScimError(400, 'path must be a string', 'invalidPath');
    if (path !== undefined && ['id', 'meta', 'schemas'].includes(normalPath(path))) {
      throw new ScimError(400, `${path} is read-only`, 'mutability');
    }
    if (verb === 'remove') {
      if (path === undefined) throw new ScimError(400, 'remove needs a path', 'noTarget');
      setAttribute(draft, path, undefined, 'remove');
      continue;
    }
    if (path !== undefined) {
      setAttribute(draft, path, value);
      continue;
    }
    // No path: the value is a partial resource, each of its attributes set in turn.
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new ScimError(400, 'an operation without a path needs an object value', 'invalidValue');
    }
    for (const [key, attributeValue] of Object.entries(value)) setAttribute(draft, key, attributeValue);
  }
}

/* ---- the one write path ---- */

const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const localPart = (email: string): string => email.slice(0, email.indexOf('@'));

/**
 * Judge a write against every rule in this file's header, by reads alone, and answer the state it
 * leaves. Nothing is written here: the caller applies the answer as one `store.apply`.
 */
async function judgeWrite(store: ScimStore, draft: Draft, existing: ScimPerson | undefined, clientId: string, now: number): Promise<ScimWrite> {
  const self = existing?.id;

  const userName = draft.userName;
  if (userName === null) throw new ScimError(400, 'userName is required', 'invalidValue');
  if (userName.length > 255) throw new ScimError(400, 'userName is longer than 255 characters', 'invalidValue');
  if (looksLikePersonalNumber(userName)) {
    throw new ScimError(400, 'userName must not be a personal number: use the master’s own id for the person', 'invalidValue');
  }
  const named = await idByUserName(store, userName);
  if (named !== undefined && named !== self) throw new ScimError(409, 'userName is already in use', 'uniqueness');

  const email = draft.email?.toLowerCase() ?? null;
  if (email !== null) {
    if (email.length > 320 || !EMAIL_SHAPE.test(email) || isPlaceholderAddress(email)) {
      throw new ScimError(400, 'emails.value is not an email address', 'invalidValue');
    }
    const holder = (await store.byEmail(email))[0];
    if (holder !== undefined && holder !== self) throw new ScimError(409, 'That email address belongs to another account', 'uniqueness');
  }

  let personalNumber: string | undefined;
  if (draft.personalNumber !== undefined) {
    const normal = normalizePersonalNumber(draft.personalNumber);
    if ('refused' in normal) throw new ScimError(400, normal.refused, 'invalidValue');
    const linked = await store.byPersonalNumber(normal.value);
    if (linked !== undefined && linked !== self) throw new ScimError(409, 'That personal number belongs to another account', 'uniqueness');
    if (linked === undefined) {
      if (existing?.bankid) {
        throw new ScimError(400, 'This account already has a BankID; only an administrator can change it', 'mutability');
      }
      personalNumber = normal.value;
    }
  }
  const bankid = personalNumber !== undefined || existing?.bankid === true;
  if (email === null && !bankid) {
    throw new ScimError(400, 'A person needs an email address or a personal number to sign in with', 'invalidValue');
  }

  const wasActive = existing ? !existing.banned : true;
  if (existing && !wasActive && draft.active && existing.ban_reason !== SCIM_BAN_REASON) {
    throw new ScimError(400, 'An administrator blocked this account; only an administrator can unblock it', 'mutability');
  }

  const name =
    draft.displayName ??
    ([draft.givenName, draft.familyName].filter((p): p is string => p !== null).join(' ') ||
      (email !== null ? localPart(email) : userName));

  const currentEmail = existing && !isPlaceholderAddress(existing.email) ? existing.email : null;
  // A new address is a claim, so it is unverified; dropping the address gives the account a
  // placeholder, which only a BankID can sign in to (checked above).
  const emailChanged = !existing || email !== currentEmail;
  return {
    ...(self !== undefined ? { id: self } : {}),
    name,
    email: emailChanged ? (email ?? bankidPlaceholderAddress()) : existing!.email,
    emailChanged,
    user_name: userName.toLowerCase(),
    external_id: draft.externalId,
    given_name: draft.givenName,
    family_name: draft.familyName,
    client_id: clientId,
    ...(personalNumber !== undefined ? { personalNumber } : {}),
    active: wasActive && !draft.active ? 'ban' : !wasActive && draft.active ? 'lift' : 'keep',
    now,
  };
}

/**
 * The account a write may change, or why not. SCIM writes only to whom the same client
 * provisioned, and never to an administrator — see the header.
 */
async function writable(store: ScimStore, id: string, clientId: string): Promise<ScimPerson> {
  const row = await store.person(id);
  if (!row) throw new ScimError(404, `User ${id} not found`);
  if (row.client_id !== clientId) {
    throw new ScimError(403, 'This account was not provisioned by this client, so SCIM cannot change it');
  }
  if (row.role === 'admin') throw new ScimError(403, 'An administrator cannot be changed over SCIM');
  return row;
}

/* ---- operations, shared by the single routes and Bulk ---- */

interface OpResult {
  status: 200 | 201 | 204;
  resource?: Record<string, unknown>;
  id?: string;
}

interface OpContext {
  /** The real store, or a dry run's in front of it (`dryRunStore`). */
  store: ScimStore;
  clientId: string;
  base: string;
  now: number;
}

/**
 * Apply a judged write. Where people are in partitions, a value judged free can be taken by another
 * request before this one claims it; that is the same conflict, reported the same way.
 */
async function applied(ctx: OpContext, write: ScimWrite): Promise<string> {
  try {
    return await ctx.store.apply(write);
  } catch (e) {
    if (e instanceof ScimConflict) throw new ScimError(409, 'A value in this request belongs to another account', 'uniqueness');
    if (e instanceof ScimGone) throw new ScimError(404, `User ${write.id} not found`);
    throw e;
  }
}

/** A person just written, read back as the store now has them. */
async function written(ctx: OpContext, id: string): Promise<Record<string, unknown>> {
  return toResource((await ctx.store.person(id))!, ctx.base);
}

async function createOp(ctx: OpContext, body: unknown): Promise<OpResult> {
  const draft = draftFromResource(body);
  const id = await applied(ctx, await judgeWrite(ctx.store, draft, undefined, ctx.clientId, ctx.now));
  return { status: 201, id, resource: await written(ctx, id) };
}

/**
 * A change of one person, from the read it is judged against to the claims it gives back, as the
 * only write of that person (`ScimStore.exclusive`, which an erasure holds too): another change or
 * an erasure running between its read and its apply could otherwise leave a value in the row that
 * no claim holds, or a claim owned by a person who no longer exists.
 */
async function patchOp(ctx: OpContext, id: string, body: unknown): Promise<OpResult> {
  return ctx.store.exclusive(id, async () => {
    const row = await writable(ctx.store, id, ctx.clientId);
    const draft = draftOf(row);
    applyPatch(draft, body);
    await applied(ctx, await judgeWrite(ctx.store, draft, row, ctx.clientId, ctx.now));
    return { status: 200, id, resource: await written(ctx, id) };
  });
}

/**
 * The console's erasure (`user-erasure.ts`): one list of what identifies a person, for every door.
 * It holds the person's lock itself, for the admin API's door as for this one.
 */
async function deleteOp(ctx: OpContext, id: string): Promise<OpResult> {
  const person = await writable(ctx.store, id, ctx.clientId);
  try {
    await ctx.store.erase(person.id);
  } catch (e) {
    throw e instanceof NotDone ? new ScimError(503, e.message) : e;
  }
  return { status: 204, id };
}

/* ---- filters ---- */

/**
 * The filters a provisioning client needs to look a person up before it creates them: one `eq`
 * on `userName`, `emails.value`, `externalId` or `id`. Anything else is `invalidFilter`, never a
 * filter half-applied.
 */
const FILTER = /^\s*([A-Za-z][\w.:]*)\s+eq\s+"((?:[^"\\]|\\.)*)"\s*$/i;

async function filterIds(store: ScimStore, filter: string): Promise<string[]> {
  const match = FILTER.exec(filter);
  if (!match) throw new ScimError(400, 'Only one eq comparison on userName, emails.value, externalId or id is supported', 'invalidFilter');
  const value = match[2]!.replace(/\\(.)/g, '$1');
  switch (normalPath(match[1]!)) {
    case 'username': {
      const id = await idByUserName(store, value);
      return id ? [id] : [];
    }
    case 'emails.value':
    case 'emails': {
      if (isPlaceholderAddress(value)) return [];
      return store.byEmail(value.trim().toLowerCase());
    }
    case 'externalid':
      return store.byExternalId(value);
    case 'id':
      return (await store.person(value)) ? [value] : [];
    default:
      throw new ScimError(400, 'Only one eq comparison on userName, emails.value, externalId or id is supported', 'invalidFilter');
  }
}

/** `attributes` / `excludedAttributes` (RFC 7644 §3.4.2.5), on top-level attributes. `id` and `schemas` are always returned. */
function projectionOf(c: Context): ((r: Record<string, unknown>) => Record<string, unknown>) | undefined {
  const parse = (v: string | undefined) => (v ? new Set(v.split(',').map((a) => normalPath(a).split('.')[0]!).filter(Boolean)) : undefined);
  const only = parse(c.req.query('attributes'));
  const excluded = parse(c.req.query('excludedAttributes'));
  if (!only && !excluded) return undefined;
  const always = new Set(['id', 'schemas']);
  return (r) =>
    Object.fromEntries(
      Object.entries(r).filter(([key]) => {
        const k = key.toLowerCase();
        if (always.has(k)) return true;
        if (only) return only.has(k);
        return !excluded!.has(k);
      }),
    );
}

/* ---- discovery ---- */

const attribute = (name: string, type: string, extra: Record<string, unknown> = {}) => ({
  name,
  type,
  multiValued: false,
  required: false,
  caseExact: false,
  mutability: 'readWrite',
  returned: 'default',
  uniqueness: 'none',
  ...extra,
});

const USER_SCHEMA_DOC = {
  id: USER_SCHEMA,
  name: 'User',
  description: 'A person who signs in at this issuer. Only the attributes this server stores are listed.',
  attributes: [
    attribute('userName', 'string', { required: true, uniqueness: 'server', description: 'The master’s name for the person. Never a personal number.' }),
    attribute('name', 'complex', {
      subAttributes: [attribute('formatted', 'string'), attribute('givenName', 'string'), attribute('familyName', 'string')],
    }),
    attribute('displayName', 'string'),
    attribute('emails', 'complex', {
      multiValued: true,
      description: 'At most one address. An address set over SCIM is stored unverified.',
      subAttributes: [
        attribute('value', 'string', { uniqueness: 'server' }),
        attribute('type', 'string', { canonicalValues: ['work'] }),
        attribute('primary', 'boolean'),
      ],
    }),
    attribute('active', 'boolean', { description: 'false blocks the account and ends its sessions and stored tokens.' }),
  ],
};

const BANKID_SCHEMA_DOC = {
  id: BANKID_SCHEMA,
  name: 'BankID',
  description: 'A Swedish BankID to attach to the account, so the person’s first BankID sign-in lands on it.',
  attributes: [
    attribute('personalNumber', 'string', {
      caseExact: true,
      mutability: 'writeOnly',
      returned: 'never',
      uniqueness: 'server',
      description: 'Twelve digits, YYYYMMDDNNNN, with a valid check digit. Never returned or logged.',
    }),
    attribute('linked', 'boolean', { mutability: 'readOnly', description: 'True when a BankID is attached.' }),
  ],
};

/* ---- the app ---- */

type Env = { Variables: { scopes: readonly string[]; clientId: string } };

function requireScope(c: Context<Env>, scope: ScimScope): void {
  if (!c.get('scopes').includes(scope)) throw new ScimError(403, `Insufficient scope, expected ${scope}`);
}

/** Hold a request's query to the parameters this route takes: an unknown one is refused, never ignored. */
function refuseQuery(c: Context, accepted: readonly string[]): void {
  for (const key of new URL(c.req.url).searchParams.keys()) {
    if (!accepted.includes(key)) throw new ScimError(400, `Unsupported query parameter: ${key}`, 'invalidSyntax');
  }
}

function dryRunOf(c: Context): boolean {
  const value = c.req.query('dryRun');
  if (value === undefined || value === 'false') return false;
  if (value === 'true') return true;
  throw new ScimError(400, 'dryRun must be true or false', 'invalidValue');
}

async function bodyOf(c: Context): Promise<unknown> {
  const type = c.req.header('content-type')?.toLowerCase() ?? '';
  if (!type.startsWith(MEDIA_TYPE) && !type.startsWith('application/json')) {
    throw new ScimError(400, `The body must be ${MEDIA_TYPE} or application/json`, 'invalidSyntax');
  }
  const text = await c.req.text();
  if (text.length > BULK_MAX_PAYLOAD) throw new ScimError(413, `The body is larger than ${BULK_MAX_PAYLOAD} bytes`);
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new ScimError(400, 'The body is not JSON', 'invalidSyntax');
  }
}

/** The SCIM app. Mount it at `/scim/v2`. */
export function createScimApi(deps: ScimDeps): Hono<Env> {
  const api = new Hono<Env>();
  const base = scimAudience(deps.issuer);

  api.onError((err, c) => {
    if (err instanceof ScimError) {
      const headers: Record<string, string> = err.status === 401 ? { 'www-authenticate': 'Bearer' } : {};
      return scim(c, errorBody(err), err.status as ContentfulStatusCode, headers);
    }
    // The message only: a request body, which may hold a personal number, is never logged.
    console.error('scim: unexpected error', err instanceof Error ? err.message : 'unknown');
    return scim(c, errorBody(new ScimError(500, 'Internal Server Error')), 500);
  });

  api.use('*', async (c, next) => {
    const match = /^Bearer\s+(\S+)$/i.exec(c.req.header('authorization') ?? '');
    if (!match?.[1]) throw new ScimError(401, 'Missing authentication');
    const caller = await machineCaller(deps, match[1]);
    if ('refused' in caller) throw new ScimError(401, caller.refused);
    c.set('scopes', caller.scopes);
    c.set('clientId', caller.clientId);
    requireScope(c, 'users:provision');
    await next();
  });

  const real = peopleScimStore(deps.people ?? localPeople(deps.sql, deps.transaction), {
    sql: deps.sql,
    transaction: deps.transaction,
    ...(deps.ended ? { ended: deps.ended } : {}),
  });
  /** A request's operations: on the real store, or a dry run's in front of it, kept for the whole request. */
  const opContext = (c: Context<Env>, dryRun: boolean): OpContext => ({
    store: dryRun ? dryRunStore(real) : real,
    clientId: c.get('clientId'),
    base,
    now: wallClock(),
  });

  /** Answer one write, as the real run would, marking a dry run's answer. */
  const answer = (c: Context, result: OpResult, dryRun: boolean): Response => {
    const headers: Record<string, string> = dryRun ? { [DRY_RUN_HEADER]: 'true' } : {};
    if (result.status === 204) return c.body(null, 204, headers);
    const resource = dryRun && result.status === 201 ? withoutIdentity(result.resource!) : result.resource!;
    if (result.status === 201 && !dryRun) headers.location = (result.resource!.meta as { location: string }).location;
    return scim(c, resource, result.status, headers);
  };

  api.get('/ServiceProviderConfig', (c) => {
    refuseQuery(c, []);
    return scim(c, {
      schemas: [SPC_SCHEMA],
      documentationUri: 'https://github.com/substrat-run/substrat/blob/main/demos/auth-server/SCIM.md',
      patch: { supported: true },
      bulk: { supported: true, maxOperations: BULK_MAX_OPERATIONS, maxPayloadSize: BULK_MAX_PAYLOAD },
      filter: { supported: true, maxResults: MAX_RESULTS },
      changePassword: { supported: false },
      sort: { supported: false },
      etag: { supported: false },
      authenticationSchemes: [
        {
          type: 'oauthbearertoken',
          name: 'OAuth Bearer Token',
          description: `A client_credentials access token for the audience ${base}, holding users:provision`,
          specUri: 'https://www.rfc-editor.org/info/rfc6750',
          primary: true,
        },
      ],
      meta: { resourceType: 'ServiceProviderConfig', location: `${base}/ServiceProviderConfig` },
    });
  });

  const userType = {
    schemas: [RESOURCE_TYPE_SCHEMA],
    id: 'User',
    name: 'User',
    endpoint: '/Users',
    description: 'A person who signs in at this issuer',
    schema: USER_SCHEMA,
    schemaExtensions: [{ schema: BANKID_SCHEMA, required: false }],
    meta: { resourceType: 'ResourceType', location: `${base}/ResourceTypes/User` },
  };
  const list = (resources: unknown[]) => ({
    schemas: [LIST_SCHEMA],
    totalResults: resources.length,
    startIndex: 1,
    itemsPerPage: resources.length,
    Resources: resources,
  });
  api.get('/ResourceTypes', (c) => (refuseQuery(c, []), scim(c, list([userType]))));
  api.get('/ResourceTypes/:id', (c) => {
    if (c.req.param('id') !== 'User') throw new ScimError(404, 'Resource type not found');
    return scim(c, userType);
  });
  const schemaDocs = [USER_SCHEMA_DOC, BANKID_SCHEMA_DOC].map((s) => ({
    schemas: [SCHEMA_SCHEMA],
    ...s,
    meta: { resourceType: 'Schema', location: `${base}/Schemas/${s.id}` },
  }));
  api.get('/Schemas', (c) => (refuseQuery(c, []), scim(c, list(schemaDocs))));
  api.get('/Schemas/:id', (c) => {
    const doc = schemaDocs.find((s) => s.id === c.req.param('id'));
    if (!doc) throw new ScimError(404, 'Schema not found');
    return scim(c, doc);
  });

  api.get('/Users', async (c) => {
    refuseQuery(c, ['filter', 'startIndex', 'count', 'attributes', 'excludedAttributes']);
    const startIndex = Math.max(1, Number.parseInt(c.req.query('startIndex') ?? '1', 10) || 1);
    const count = Math.min(MAX_RESULTS, Math.max(0, Number.parseInt(c.req.query('count') ?? String(MAX_RESULTS), 10) || 0));
    const filter = c.req.query('filter');
    let total: number;
    let ids: string[];
    if (filter !== undefined) {
      const all = await filterIds(real, filter);
      total = all.length;
      ids = all.slice(startIndex - 1, startIndex - 1 + count);
    } else {
      total = await real.count();
      ids = await real.page(startIndex - 1, count);
    }
    const project = projectionOf(c) ?? ((r) => r);
    const people = await Promise.all(ids.map((id) => real.person(id)));
    const resources = people.flatMap((row) => (row ? [project(toResource(row, base))] : []));
    return scim(c, { schemas: [LIST_SCHEMA], totalResults: total, startIndex, itemsPerPage: resources.length, Resources: resources });
  });

  api.get('/Users/:id', async (c) => {
    refuseQuery(c, ['attributes', 'excludedAttributes']);
    const row = await real.person(c.req.param('id'));
    if (!row) throw new ScimError(404, `User ${c.req.param('id')} not found`);
    const project = projectionOf(c) ?? ((r) => r);
    return scim(c, project(toResource(row, base)));
  });

  api.post('/Users', async (c) => {
    refuseQuery(c, ['dryRun']);
    const dryRun = dryRunOf(c);
    const body = await bodyOf(c);
    return answer(c, await createOp(opContext(c, dryRun), body), dryRun);
  });

  api.patch('/Users/:id', async (c) => {
    refuseQuery(c, ['dryRun']);
    const dryRun = dryRunOf(c);
    const body = await bodyOf(c);
    return answer(c, await patchOp(opContext(c, dryRun), c.req.param('id'), body), dryRun);
  });

  api.delete('/Users/:id', async (c) => {
    refuseQuery(c, ['dryRun']);
    const dryRun = dryRunOf(c);
    return answer(c, await deleteOp(opContext(c, dryRun), c.req.param('id')), dryRun);
  });

  api.post('/Bulk', async (c) => {
    refuseQuery(c, ['dryRun']);
    const dryRun = dryRunOf(c);
    const body = (await bodyOf(c)) as { schemas?: unknown; Operations?: unknown; failOnErrors?: unknown } | null;
    if (!body || typeof body !== 'object' || !Array.isArray(body.schemas) || !body.schemas.includes(BULK_REQUEST_SCHEMA)) {
      throw new ScimError(400, `schemas must include ${BULK_REQUEST_SCHEMA}`, 'invalidSyntax');
    }
    if (!Array.isArray(body.Operations) || body.Operations.length === 0) {
      throw new ScimError(400, 'Operations must be a non-empty array', 'invalidSyntax');
    }
    if (body.Operations.length > BULK_MAX_OPERATIONS) {
      throw new ScimError(413, `A Bulk request may hold at most ${BULK_MAX_OPERATIONS} operations`);
    }
    const failOnErrors = body.failOnErrors;
    if (failOnErrors !== undefined && (typeof failOnErrors !== 'number' || !Number.isInteger(failOnErrors) || failOnErrors < 1)) {
      throw new ScimError(400, 'failOnErrors must be a positive integer', 'invalidValue');
    }
    const operations = body.Operations as unknown[];
    const results = await (async () => {
      const ctx = opContext(c, dryRun);
      const created = new Map<string, string>();
      const out: Record<string, unknown>[] = [];
      let errors = 0;
      for (const raw of operations) {
        const op = (raw ?? {}) as { method?: unknown; bulkId?: unknown; path?: unknown; data?: unknown };
        const method = typeof op.method === 'string' ? op.method.toUpperCase() : '';
        const bulkId = typeof op.bulkId === 'string' ? op.bulkId : undefined;
        const entry: Record<string, unknown> = { method, ...(bulkId !== undefined ? { bulkId } : {}) };
        try {
          const result = await bulkOperation(ctx, method, op.path, op.data, bulkId, created);
          if (result.status === 201 && bulkId !== undefined) created.set(bulkId, result.id!);
          const location = result.id ? `${base}/Users/${encodeURIComponent(result.id)}` : undefined;
          if (!(dryRun && result.status === 201) && location && result.status !== 204) entry.location = location;
          entry.status = String(result.status);
          if (result.resource) entry.response = dryRun && result.status === 201 ? withoutIdentity(result.resource) : result.resource;
        } catch (e) {
          if (!(e instanceof ScimError)) throw e;
          entry.status = String(e.status);
          entry.response = errorBody(e);
          errors += 1;
        }
        out.push(entry);
        if (failOnErrors !== undefined && errors >= failOnErrors) break;
      }
      return out;
    })();
    return scim(c, { schemas: [BULK_RESPONSE_SCHEMA], Operations: results }, 200, dryRun ? { [DRY_RUN_HEADER]: 'true' } : {});
  });

  // Everything else — `PUT`, `/Groups`, `/Me`, `/.search` — is not served, and says so.
  api.all('*', (c) => {
    throw new ScimError(501, `${c.req.method} ${new URL(c.req.url).pathname} is not supported by this SCIM server`);
  });

  return api;
}

/** One Bulk operation (RFC 7644 §3.7). A path may name a user created earlier in the same request as `bulkId:<id>`. */
async function bulkOperation(
  ctx: OpContext,
  method: string,
  path: unknown,
  data: unknown,
  bulkId: string | undefined,
  created: Map<string, string>,
): Promise<OpResult> {
  if (typeof path !== 'string') throw new ScimError(400, 'path must be a string', 'invalidPath');
  if (method === 'POST') {
    if (path !== '/Users') throw new ScimError(400, 'POST is supported on /Users only', 'invalidPath');
    if (bulkId === undefined) throw new ScimError(400, 'A POST operation needs a bulkId', 'invalidSyntax');
    return createOp(ctx, data);
  }
  const match = /^\/Users\/([^/]+)$/.exec(path);
  if (!match) throw new ScimError(400, `${method} is supported on /Users/{id} only`, 'invalidPath');
  let id = decodeURIComponent(match[1]!);
  if (id.startsWith('bulkId:')) {
    const resolved = created.get(id.slice('bulkId:'.length));
    if (!resolved) throw new ScimError(409, `${id} names no user created earlier in this request`, 'invalidValue');
    id = resolved;
  }
  if (method === 'PATCH') return patchOp(ctx, id, data);
  if (method === 'DELETE') return deleteOp(ctx, id);
  throw new ScimError(501, `${method} is not supported in a Bulk request`);
}

/** The whole surface, mounted at `/scim/v2`. */
export function scimApp(deps: ScimDeps): Hono {
  return new Hono().route(SCIM_PATH, createScimApi(deps));
}
