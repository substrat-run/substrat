/**
 * engine-invites — composed **by call**, not by event.
 *
 * The in-scope functions are the surface: `sendInvite`, `acceptInvite`,
 * `revokeInvite`, `listInvites`, `expireOverdue`. A vertical imports those into its
 * own operations and runs them inside its own transaction — the dashboard and every
 * hosted vertical need the same invitation surface, which is D-31's "two consumers
 * on day one" and the reason this is an engine at all
 * (`docs/engines/invites.md`).
 *
 * There are no consumers here. Nothing composes this engine by emitting at it.
 */
import {
  entityRef,
  moduleManifest,
  pageOverFold,
  permissionKey,
  substratError,
  type ListPage,
  type OrgId,
  type Page,
  subjectErasureOf,
} from '@substrat-run/contracts';

/**
 * The conflict reasons this engine raises — its own vocabulary, narrowing the platform's
 * `conflict` code (#113). Exported so a vertical can branch on WHY a refusal happened
 * without importing this engine's types or matching on its prose; `as const` so a typo
 * is a compile error here rather than a slug nobody ever matches.
 *
 * Additive only, like every other engine surface: new reasons may appear, existing ones
 * do not change spelling.
 */
export const INVITES_CONFLICT_REASONS = [
  'open_invite_limit',
] as const;
export type InvitesConflictReason = (typeof INVITES_CONFLICT_REASONS)[number];

/** `conflict(reason, message)` — reason first, so the classification reads before the prose. */
const conflict = (reason: InvitesConflictReason, message: string) => substratError('conflict', message, { reason });


// The entity registry is PUBLIC: a vertical composing this engine needs the
// entity-type constants its relation edges name, and the row schema to declare
// an operation's output against without retyping this engine's shape.
export { invitation, invitesEntities, invitationRow } from './entities.js';
import { invitation, invitationRow, invitesEntities } from './entities.js';
// The declared operation surface (#865): what each operation checks and takes,
// readable by the conformance kit and by a composing vertical's routes.
export { invitesOperations, INVITES_PERMISSIONS } from './operations.js';
import { invitesOperations } from './operations.js';
/**
 * The event contract (#696) — what a VERTICAL imports so that consuming this
 * engine by event is checked rather than guessed. `events.ts` says what these
 * are and what they are not: types only, vertical-facing only, and why no
 * payload here names a person. The payload schemas the module states for the
 * generated contract (`invitesEmittedPayloads`, #3367) are deliberately NOT
 * exported: a consumer parses with its own schema, never the producer's.
 */
export {
  type InvitesEvents,
  type InvitesEventType,
  type InvitesSentPayload,
  type InvitesAcceptedPayload,
  type InvitesRevokedPayload,
  type MemberAddRequestedPayload,
} from './events.js';
import { emitInvitesEvent, invitesEmitDeclarations, invitesEmittedPayloads } from './events.js';
import { columnsOf, returns } from './seam.js';
import { z } from 'zod';
import {
  assertAllowed,
  ulid,
  type ModuleRegistration,
  type OperationContext,
  type OperationHandler,
  operationsFor,
} from '@substrat-run/kernel';

// ============================================================================
// The invites engine (membership.md §6; mechanics from booking-social.md
// "invite, don't search").
//
// An invitation is how a person joins an org they are not already in. The engine
// owns the state machine; it does NOT own the membership — that is tenant-wide
// directory state, effected by the connector executor (K-22 §4.2) when an invite
// is accepted. The engine's job ends at "this person said yes".
//
// Two properties do the real work, and both are easy to lose:
//
//   1. Non-enumerable. Identifiers are stored HASHED and never returned. A
//      non-member and a decline are indistinguishable to the sender, so the
//      invite surface can never answer "is this person on the platform".
//   2. Accept-required. An invitation confers nothing until the recipient acts.
//      Being invited is not a relationship.
// ============================================================================

export const INVITES_PERM = {
  send: permissionKey.parse('invites:send'),
  read: permissionKey.parse('invites:read'),
  revoke: permissionKey.parse('invites:revoke'),
};

export const invitesManifest = moduleManifest.parse({
  id: '@substrat-run/engine-invites',
  // Versions the manifest SHAPE, not the package (#976): bumped only when this
  // declaration changes, and read by `src/model.ts`, which carries it into `model.json`.
  version: '0.0.2',
  kernelContract: '^0.0.1',
  permissions: [
    { key: 'invites:send', description: 'Invite someone to an organization' },
    { key: 'invites:read', description: 'List invitations and their state' },
    { key: 'invites:revoke', description: 'Withdraw an invitation before it is accepted' },
  ],
  events: {
    emits: invitesEmitDeclarations,
    consumes: [],
  },
  migrations: { journalDir: './migrations', compatibleFrom: '0.0.1' },
  attachmentTargets: [],
  // What a subject erasure reaches here (K-46), derived from the entities.
  erasure: subjectErasureOf(invitesEntities),
  entitlementKey: 'invites',
  ui: {
    routes: [
      { path: 'invitations', screen: './ui/InvitationList', permission: 'invites:read' },
    ],
    nav: [
      { label: 'invites.nav', icon: 'user-plus', to: 'invitations', permission: 'invites:read' },
    ],
    entityViews: [{ entityType: 'invitation', view: './ui/InvitationCard' }],
    // No accept route, deliberately. Accepting checks no permission — the
    // invitation itself is the authority (membership.md §6) — so an accept
    // screen belongs in the host app's unauthenticated routing, outside the
    // permission-keyed shell.
  },
});

export const invitesMigrations = [
  {
    version: '0001-init',
    sql: `
      CREATE TABLE invites_invitation (
        id              TEXT PRIMARY KEY,
        org_id          TEXT NOT NULL,
        identifier_hash TEXT NOT NULL,
        role_key        TEXT NOT NULL,
        state           TEXT NOT NULL,
        invited_by      TEXT NOT NULL,
        accepted_by     TEXT,
        created_at      TEXT NOT NULL,
        expires_at      TEXT NOT NULL,
        settled_at      TEXT
      );
      CREATE INDEX invites_by_org ON invites_invitation (org_id, state);
    `,
  },
];

/**
 * The seam schemas (#771/#970).
 *
 * `entities.ts` describes what is STORED, which is what the journal comparison
 * checks against, so `state` is a bare string there. The engine's own machine is
 * narrower than that, and the narrowing is the point: `state` decides whether an
 * invitation is acceptable, so a row that drifted to a state this engine does not
 * know must be a throw at the seam rather than a value `acceptInvite` compares
 * against and silently refuses.
 */
const inviteState = z.enum(['invited', 'accepted', 'revoked', 'expired']);
export type InviteState = z.infer<typeof inviteState>;

/** The stored row, hash included — never returned, only matched against. */
const invitationStored = invitationRow.extend({ state: inviteState });
export type InvitationRow = z.infer<typeof invitationStored>;

/** What crosses the seam: the row minus the hash (`entities.ts` omits it). */
const invitationPublished = invitation.extend({ state: inviteState });

/** Public shape: the hash never leaves the engine. */
export type Invitation = z.infer<typeof invitationPublished>;

/**
 * The SELECT lists, DERIVED from those schemas rather than transcribed (#771).
 *
 * `PUBLIC_COLUMNS` was a hand-written string, and it was the only thing keeping
 * the hash out of a read — one `SELECT *` and the property this engine exists to
 * hold would have been gone with nothing to notice. Deriving it from the schema
 * that already omits `identifier_hash` makes the omission structural.
 */
const PUBLIC_COLUMNS = columnsOf(invitationPublished);
const ROW_COLUMNS = columnsOf(invitationStored);

/** A stored row, parsed BEFORE anything is made of it. */
const storedInvitation = (r: InvitationRow): InvitationRow =>
  returns(invitationStored, `invitation row ${r.id}`, r);

/** A row on its way OUT, parsed by the shape a composing vertical declared. */
const publishedInvitation = (r: Invitation): Invitation =>
  returns(invitationPublished, `invitation ${r.id}`, r);

/** How long an unaccepted invitation stands. Bounded, because a standing offer should be. */
const DEFAULT_TTL_MS = 14 * 24 * 60 * 60 * 1000;

/** Open invitations one sender may hold per org — booking-social's rate limit. */
const MAX_OPEN_PER_SENDER = 25;

// Web Crypto + TextEncoder are runtime globals everywhere we run (Node >= 18,
// Workers, browsers); declared locally so the engine needs no platform types —
// the same convention engine-protocol uses for its content hash.
declare const crypto: {
  subtle: { digest(algorithm: 'SHA-256', data: Uint8Array): Promise<ArrayBuffer> };
};
declare const TextEncoder: new () => { encode(input: string): Uint8Array };

/**
 * Hash an identifier with the scope's own salt (Web Crypto, never a node-only
 * import).
 *
 * Scope-salted deliberately. A global salt would make the same address produce the
 * same hash in every tenant, which reintroduces cross-tenant correlation through the
 * back door — the property per-tenant identity pools exist to prevent (§4.3).
 * Normalised first, so `A@b.com` and `a@b.com ` are one person.
 */
export async function hashIdentifier(scopeSalt: string, identifier: string): Promise<string> {
  const normalised = identifier.trim().toLowerCase();
  const bytes = new TextEncoder().encode(`${scopeSalt}:${normalised}`);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * The one definition of "an unaccepted invitation past its deadline is expired"
 * (the `effectiveStateOf` shape engine-booking uses for a lapsed hold).
 *
 * `expires_at` already carries this fact; a read reports it rather than recording
 * it (#964). Exported so a vertical folding `listInvites` in its own operation
 * asks the same question the engine does instead of re-deriving the comparison.
 */
export function effectiveStateOf(state: InviteState, expiresAt: string, now: string): InviteState {
  return state === 'invited' && expiresAt <= now ? 'expired' : state;
}

/**
 * Settle this org's overdue invitations.
 *
 * Expiry is applied on TRANSITION rather than by a timer: an expired invitation
 * must never be acceptable, and the moment that matters is when someone acts. A
 * sweep would be a second source of truth for the same fact.
 *
 * It used to be applied on read as well, and that was the bug (#964): `listInvites`
 * runs under `invites:read`, so an invitation changed state because somebody looked
 * at a screen — a mutation inside a read, emitting nothing, and not idempotent under
 * a retry or a cache. A read now renders the state through `effectiveStateOf`; the
 * write paths still call this, which is what keeps `sendInvite`'s open-invitation
 * count and dedupe honest and keeps an overdue invitation unacceptable.
 */
export function expireOverdue(ctx: OperationContext, orgId: OrgId): void {
  ctx.sql.exec(
    `UPDATE invites_invitation SET state = 'expired', settled_at = ?
     WHERE org_id = ? AND state = 'invited' AND expires_at <= ?`,
    [ctx.now(), orgId, ctx.now()],
  );
}

export interface SendInviteInput {
  orgId: OrgId;
  /** Plaintext. Hashed before it touches storage, and never persisted. */
  identifier: string;
  roleKey: string;
  ttlMs?: number;
}

/**
 * Send an invitation. In-scope composition (K-16): a vertical calls this inside its
 * own operation, in the same transaction, having already checked its own permission.
 *
 * Returns only the invitation id. It deliberately does not report whether the
 * recipient already exists, is already a member, or declined before — the sender
 * learns that an invitation was recorded and nothing else. That is what keeps the
 * surface non-enumerable.
 */
export async function sendInvite(
  ctx: OperationContext,
  input: SendInviteInput,
): Promise<{ id: string }> {
  expireOverdue(ctx, input.orgId);

  const open = ctx.sql.query<{ n: number }>(
    `SELECT COUNT(*) AS n FROM invites_invitation
     WHERE org_id = ? AND invited_by = ? AND state = 'invited'`,
    [input.orgId, ctx.principal],
  );
  if ((open[0]?.n ?? 0) >= MAX_OPEN_PER_SENDER) {
    throw conflict('open_invite_limit', 
      `invite rate limit: ${MAX_OPEN_PER_SENDER} open invitations per sender per organization`,
    );
  }

  const hash = await hashIdentifier(ctx.scopeId, input.identifier);
  const existing = ctx.sql.query<{ id: string }>(
    `SELECT id FROM invites_invitation
     WHERE org_id = ? AND identifier_hash = ? AND state = 'invited'`,
    [input.orgId, hash],
  );
  // Re-inviting someone who already has an open invitation is a no-op that looks
  // exactly like a fresh send. Saying "already invited" would leak membership.
  if (existing[0]) return { id: existing[0].id };

  const id = ulid();
  const expiresAt = new Date(Date.parse(ctx.now()) + (input.ttlMs ?? DEFAULT_TTL_MS)).toISOString();
  ctx.sql.exec(
    `INSERT INTO invites_invitation
       (id, org_id, identifier_hash, role_key, state, invited_by, created_at, expires_at)
     VALUES (?, ?, ?, ?, 'invited', ?, ?, ?)`,
    [id, input.orgId, hash, input.roleKey, ctx.principal, ctx.now(), expiresAt],
  );

  emitInvitesEvent(ctx, {
    type: 'invites.sent',
    entity: entityRef.parse({ entityType: 'invitation', entityId: id }),
    piiClass: 'none', // the identifier is hashed; nothing here names a person
    payload: { invitationId: id, orgId: input.orgId, roleKey: input.roleKey, expiresAt },
  });
  return { id };
}

/**
 * Accept an invitation, as the principal in `ctx` — the recipient, not the sender.
 *
 * The identifier is re-hashed and compared rather than trusted: an invitation id
 * alone must not be enough, or a leaked id would be a bearer token for someone
 * else's invitation.
 *
 * Emits `member.add-requested`. The engine does not write the membership; the
 * connector executor does (K-22 §4.2), because membership is tenant-wide directory
 * state that this transaction cannot reach atomically.
 */
export async function acceptInvite(
  ctx: OperationContext,
  input: { invitationId: string; identifier: string },
): Promise<Invitation> {
  const raw = ctx.sql.query<InvitationRow>(
    `SELECT ${ROW_COLUMNS} FROM invites_invitation WHERE id = ?`,
    [input.invitationId],
  )[0];
  // One message for every failure mode — wrong id, wrong person, already settled,
  // expired. Distinguishing them would turn this into an oracle.
  const refuse = () => new Error('invitation is not acceptable');
  if (!raw) throw refuse();
  // Parsed before the state machine reads it: a `state` this engine does not know
  // is an engine fault, and answering `refuse()` for it would file that fault
  // under "not acceptable" — indistinguishable from a wrong identifier forever.
  const row = storedInvitation(raw);
  if (row.state !== 'invited') throw refuse();
  if (row.expires_at <= ctx.now()) {
    ctx.sql.exec(`UPDATE invites_invitation SET state = 'expired', settled_at = ? WHERE id = ?`, [
      ctx.now(),
      row.id,
    ]);
    throw refuse();
  }
  const hash = await hashIdentifier(ctx.scopeId, input.identifier);
  if (hash !== row.identifier_hash) throw refuse();

  ctx.sql.exec(
    `UPDATE invites_invitation SET state = 'accepted', accepted_by = ?, settled_at = ? WHERE id = ?`,
    [ctx.principal, ctx.now(), row.id],
  );

  emitInvitesEvent(ctx, {
    type: 'invites.accepted',
    entity: entityRef.parse({ entityType: 'invitation', entityId: row.id }),
    piiClass: 'none',
    // `principal` is who accepted — a ULID, not an identifier, so it names nobody
    // outside the platform. A vertical consuming this to create its own record
    // needs it, and without it the event describes an acceptance by no one.
    payload: {
      invitationId: row.id,
      orgId: row.org_id,
      roleKey: row.role_key,
      principal: ctx.principal,
    },
  });
  // Fat (D-19): the executor must never need a cross-module read to act.
  emitInvitesEvent(ctx, {
    type: 'member.add-requested',
    entity: entityRef.parse({ entityType: 'membership', entityId: ctx.principal }),
    piiClass: 'none',
    payload: {
      principal: ctx.principal,
      orgId: row.org_id,
      tenantId: ctx.tenantId,
      roleKey: row.role_key,
      invitationId: row.id,
    },
  });

  return publishedInvitation(
    ctx.sql.query<Invitation>(`SELECT ${PUBLIC_COLUMNS} FROM invites_invitation WHERE id = ?`, [
      row.id,
    ])[0]!,
  );
}

/** Withdraw an unaccepted invitation. Settled invitations are left alone. */
export function revokeInvite(ctx: OperationContext, invitationId: string): void {
  const changed = ctx.sql.query<{ id: string }>(
    `UPDATE invites_invitation SET state = 'revoked', settled_at = ?
     WHERE id = ? AND state = 'invited' RETURNING id`,
    [ctx.now(), invitationId],
  );
  if (!changed[0]) return; // already settled, or never existed — idempotent and silent
  emitInvitesEvent(ctx, {
    type: 'invites.revoked',
    entity: entityRef.parse({ entityType: 'invitation', entityId: invitationId }),
    piiClass: 'none',
    payload: { invitationId },
  });
}

/**
 * Invitations for an org, with state. The identifier hash is never returned — a
 * leaked hash lets its holder confirm an address offline, which is the enumeration
 * this design exists to prevent.
 *
 * A pure read (#964). An invitation whose `expires_at` has passed reports `expired`
 * without the row being touched, so the same call twice answers the same thing and
 * writes nothing either time. `settled_at` stays `null` for one of those, and that
 * is the fact: it stamps a transition somebody *recorded*, and time passing records
 * nothing. The row settles the next time a write path runs — `sendInvite`, or the
 * accept this state already refuses.
 */
export function listInvites(ctx: OperationContext, orgId: OrgId): Invitation[] {
  const now = ctx.now();
  // Newest first, ordered by `id` rather than `created_at` (#959). Same intent —
  // the id is a ULID, so it carries the same instant — but TOTAL: `created_at`
  // comes from `ctx.now()`, which is stable for a whole invocation, so a seed or
  // a batch that sends several invitations in one operation gives them all the
  // same value and leaves their relative order to SQLite. That is fine for a
  // whole-list read and fatal for the keyset walk `invites/list` now does, where
  // a cursor over a column with ties skips or repeats rows.
  return ctx.sql
    .query<Invitation>(
      `SELECT ${PUBLIC_COLUMNS} FROM invites_invitation WHERE org_id = ? ORDER BY id DESC`,
      [orgId],
    )
    // Rendered BEFORE the seam parse, not after: a `state` this engine does not
    // know is not `invited`, so it passes through untouched and `publishedInvitation`
    // still throws on it rather than the projection quietly normalising drift away.
    .map((r) => publishedInvitation({ ...r, state: effectiveStateOf(r.state, r.expires_at, now) }));
}

/**
 * One invitation by id, with state — a pure read like `listInvites`: an overdue
 * invitation reports `expired` without the row being touched, nothing is emitted, and
 * no rate limit or expiry sweep runs. `null` when there is no such invitation.
 * Like `listInvites` it checks no permission; the caller does, first.
 */
export function readInvitation(ctx: OperationContext, invitationId: string): Invitation | null {
  const r = ctx.sql.query<Invitation>(`SELECT ${PUBLIC_COLUMNS} FROM invites_invitation WHERE id = ?`, [invitationId])[0];
  return r ? publishedInvitation({ ...r, state: effectiveStateOf(r.state, r.expires_at, ctx.now()) }) : null;
}

// -- operations: the permission check plus one exported function (D-28) -------

/**
 * The declared `orgId` is any non-empty string (`operations.ts`), and nothing on
 * the way in proves it is an `OrgId`: the host parses the DECLARED schema, and a
 * brand is not in it. An erasing cast on the handler map hid that until #959
 * bound the map to the declaration. The brand is asserted here, where it can be
 * read, and nowhere else. Tightening the declaration to the ULID `orgId` schema
 * instead would refuse input the surface accepts today — a wire change, which is
 * a decision of its own rather than a side effect of a type fix.
 */
const wireOrgId = (id: string): OrgId => id as OrgId;

const sendOp: OperationHandler<Omit<SendInviteInput, 'orgId'> & { orgId: string }, { id: string }> = async (
  ctx,
  input,
) => {
  assertAllowed(await ctx.check(INVITES_PERM.send));
  return sendInvite(ctx, { ...input, orgId: wireOrgId(input.orgId) });
};

const acceptOp: OperationHandler<{ invitationId: string; identifier: string }, Invitation> = async (
  ctx,
  input,
) => {
  // No permission check, by design: the recipient is not a member of anything yet,
  // so there is no grant they could hold. The invitation IS the authority, and it is
  // proven by re-hashing the identifier they present.
  return acceptInvite(ctx, input);
};

// Paged (#959). `listInvites` above stays unpaged: a vertical composing it inside
// its own operation is reading one org's invitations to decide something, not
// rendering a table — the same split `listOrders` kept in #811.
const listOp: OperationHandler<{ orgId: string } & ListPage, Page<Invitation>> = async (
  ctx,
  input,
) => {
  assertAllowed(await ctx.check(INVITES_PERM.read));
  // Newest first, so the walk descends; the id is a ULID, unique and ordered the
  // same way `created_at` is.
  return pageOverFold(listInvites(ctx, wireOrgId(input.orgId)), input, (i) => i.id, 'desc');
};

const revokeOp: OperationHandler<{ invitationId: string }, void> = async (ctx, input) => {
  assertAllowed(await ctx.check(INVITES_PERM.revoke));
  revokeInvite(ctx, input.invitationId);
};

export const invitesModule: ModuleRegistration = {
  manifest: invitesManifest,
  migrations: invitesMigrations,
  // Each emitted event's payload schema (#3367), for the generated asyncapi.json; the host never reads it.
  emittedPayloads: invitesEmittedPayloads,
  ...operationsFor(invitesOperations)({
    'invites/send': sendOp,
    'invites/accept': acceptOp,
    'invites/list': listOp,
    'invites/revoke': revokeOp,
  }),
};
