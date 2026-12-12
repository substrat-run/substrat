import { z } from 'zod';

// Branded ID types: invalid states unrepresentable at the SDK boundary (§5.6/§5.8).
// ULIDs everywhere — sortable, opaque, no PII. IDs are logged outside jurisdictions
// by Cloudflare (billing/debug), so they must never encode meaning.

const ULID = /^[0-9A-HJKMNP-TV-Z]{26}$/;

/** The id grammar every branded id above parses with — for a check that needs no brand. */
export const ULID_PATTERN = ULID;

export const tenantId = z.string().regex(ULID).brand<'TenantId'>();
export type TenantId = z.infer<typeof tenantId>;

export const scopeId = z.string().regex(ULID).brand<'ScopeId'>();
export type ScopeId = z.infer<typeof scopeId>;

export const principalId = z.string().regex(ULID).brand<'PrincipalId'>();
export type PrincipalId = z.infer<typeof principalId>;

// An organization inside a tenant — the subject of membership tuples and the target
// of `grantToOrg` (K-22). Branded like every other id: `orgId` was a free-form string
// until orgs became a real record, so `acme` and `Acme` silently addressed different
// orgs and a typo in a grant reached a phantom nothing would ever resolve to.
export const orgId = z.string().regex(ULID).brand<'OrgId'>();
export type OrgId = z.infer<typeof orgId>;

// A platform-staff actor — the subject of every control-plane mutation (D-30, K-20).
// Branded DISTINCTLY from PrincipalId on purpose: a platform actor is not a principal
// in any tenant, and the compiler must refuse to confuse the two.
export const platformActorId = z.string().regex(ULID).brand<'PlatformActorId'>();
export type PlatformActorId = z.infer<typeof platformActorId>;

export const eventId = z.string().regex(ULID).brand<'EventId'>();
export type EventId = z.infer<typeof eventId>;

// A platform-intent request (platform-intents.md) — the id of a durable `_substrat_platform_requests`
// row a vertical enqueues via `ctx.requestPlatform` and the platform later drains. Branded like every
// other id so a request id can't be confused with an event or scope id.
export const platformRequestId = z.string().regex(ULID).brand<'PlatformRequestId'>();
export type PlatformRequestId = z.infer<typeof platformRequestId>;

export const dataSubjectId = z.string().regex(ULID).brand<'DataSubjectId'>();
export type DataSubjectId = z.infer<typeof dataSubjectId>;

// A capability (#1672) — authority carried by a secret rather than held by a principal:
// "anyone with this link may read this folder until Friday". Branded distinctly from
// PrincipalId for the reason PlatformActorId is: whoever holds the link is not a person
// the checker knows, and an audit view that showed one as a principal would be lying.
// The id names the directory row; the SECRET is a separate value only its hash is kept of.
export const capabilityId = z.string().regex(ULID).brand<'CapabilityId'>();
export type CapabilityId = z.infer<typeof capabilityId>;

// npm-package-shaped, e.g. '@substrat-run/engine-workorder'
export const moduleId = z
  .string()
  .regex(/^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/)
  .brand<'ModuleId'>();
export type ModuleId = z.infer<typeof moduleId>;

/**
 * ISO 8601 with timezone (Z or offset). Stamped kernel-side, never caller-side.
 *
 * An offset is accepted on the wire and NORMALISED to UTC on the way through
 * (`+02:00` becomes the equivalent `Z` text), because every consumer of an
 * `Instant` compares it LEXICOGRAPHICALLY — grant liveness is `expires_at > now`
 * in JS and in SQL, in both adapters — and lexicographic order only agrees with
 * chronological order when the texts share a zone and a shape. Stored verbatim,
 * `2026-08-28T10:00:00+02:00` (08:00Z) sorts after `2026-08-28T09:00:00.000Z`
 * and an expired grant reads as live (#963).
 *
 * `.overwrite` rather than `.transform`: it normalises the value while the schema
 * stays a `ZodString`, so the brand, `.nullable()`, and the emitted JSON Schema
 * (`format: date-time`) are all unchanged. It runs even when the `datetime` check
 * above already failed, so it leaves an unparseable string alone — the caller must
 * get that string's `ZodError`, never a `RangeError` from here.
 *
 * A time to the minute (`2026-08-28T10:00Z`) is accepted, as ISO 8601 allows, and leaves with its
 * seconds like every other. zod refuses it from 4.5, and an app's lockfile decides its zod, so the
 * seconds are written in before zod looks: a lockfile bump is not the moment an app's callers are
 * turned away.
 */
export const instant = z
  .string()
  .overwrite((s) => s.replace(/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})(Z|[+-]\d{2}:\d{2})$/, '$1:00$2'))
  .datetime({ offset: true })
  .overwrite((s) => {
    const ms = Date.parse(s);
    return Number.isNaN(ms) ? s : new Date(ms).toISOString();
  })
  .brand<'Instant'>();
export type Instant = z.infer<typeof instant>;

/**
 * A calendar date — `YYYY-MM-DD`, no time, no zone (#117).
 *
 * The other half of the platform's time contract. An `instant` is a moment,
 * stored as UTC ISO 8601 text; a `calendarDate` is a day on a wall calendar —
 * a leave day, a due date, an accounting period boundary — and it carries NO
 * implicit midnight: the same date is a different instant in every zone, and
 * which one is a question for the screen rendering it, never for storage.
 * The two must never be compared with, or coerced into, each other: an instant
 * truncated to its first ten characters is the UTC day, which is the wrong
 * day for every user east or west of Greenwich part of the time.
 *
 * `z.iso.date()` rather than a shape regex: it checks the month and the day,
 * so `2026-02-30` is refused, and it emits `format: date` in the OpenAPI a
 * vertical publishes. Deliberately UNBRANDED, unlike `instant`: a date is
 * already its own shape, a `"2026-02-28"` cannot be mistaken for an instant
 * or an id, and staying a plain `string` lets an engine adopt this for a
 * field it already exposes without changing any caller's type.
 */
export const calendarDate = z.iso.date();
export type CalendarDate = z.infer<typeof calendarDate>;

/**
 * The longest permission key, in bytes (#1655). Not a style choice: the checker finds
 * a subject's grants with `relation LIKE 'granted:<key>%'`, and a Durable Object's
 * SQLite refuses any LIKE pattern over 50 bytes — node's allows 50 000, so no node
 * suite can see it. `granted:` is 8 bytes and `%` is 1, leaving 41. A longer key would
 * parse, deploy, and then make every check of it throw on a hosted scope. The key
 * alphabet is ASCII, so characters are bytes; it has no `_` or `%`, so it needs no
 * escaping inside the pattern either.
 */
export const PERMISSION_KEY_MAX_LENGTH = 41;

// Module-namespaced permission key, e.g. 'workorder:create'
export const permissionKey = z
  .string()
  .regex(/^[a-z0-9-]+:[a-z0-9-]+$/)
  .max(PERMISSION_KEY_MAX_LENGTH)
  .brand<'PermissionKey'>();
export type PermissionKey = z.infer<typeof permissionKey>;

export const slug = z.string().regex(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/);

/**
 * A scope's `kind` or `name` as provisioning takes it: any string with something other than
 * whitespace in it. Not trimmed, so the value stored is the one sent. One schema for every place
 * that accepts one (the kernel's `resolveScopeRecord`, `POST /scopes`, the provision-tenant and
 * provision-sibling payloads), so a payload cannot pass a value the kernel then refuses.
 */
export const scopeText = z.string().refine((s) => s.trim().length > 0, { message: 'must not be empty or whitespace' });

/**
 * A VERTICAL's registry id (builder-plane.md §2). A bare `slug`, optionally prefixed by
 * an owning tenant's slug: `<tenantSlug>/<name>`. The prefix makes a customer-chosen name
 * globally unique BY CONSTRUCTION — no claim race on the bare word — while a platform
 * vertical (owner_tenant = null) stays bare (`callout`). Exactly ONE `/` is allowed: both
 * halves are plain slugs. A builder never types the prefix; the control plane forms it
 * from the authenticated tenant (§5). It flows into `deploymentRefFor`, which flattens the
 * `/` to stay a valid CF script name; hostnames are per-instance and never carry it.
 */
export const verticalSlug = z
  .string()
  .regex(/^([a-z0-9](?:[a-z0-9-]*[a-z0-9])?\/)?[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/);
export type VerticalSlug = z.infer<typeof verticalSlug>;

/**
 * Whether `s` is well-formed UTF-16: every high surrogate followed by a low one, and no low one
 * on its own. A lone surrogate is a string JavaScript holds and nothing else does: SQLite's JSON
 * functions, a JSON encoder and a UTF-8 store each write it differently, so an id holding one is
 * not the same id once it has crossed a store.
 */
export function isWellFormedText(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const next = s.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
      i++;
    } else if (c >= 0xdc00 && c <= 0xdfff) {
      return false;
    }
  }
  return true;
}

/**
 * The id pairing an audited change's admin-log rows (#2064): its intent and its outcome. The
 * routes mint a ULID. The contract holds any id to being non-empty and well-formed text, because
 * the id is matched in SQL and in memory, and only well-formed text reads the same in both.
 */
export const auditOperationId = z
  .string()
  .min(1)
  .refine(isWellFormedText, { message: 'an audit operation id must be well-formed text (no lone surrogate)' });
