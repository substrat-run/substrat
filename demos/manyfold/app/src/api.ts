// The seam over Manyfold's generated client (`api.generated.ts`, emitted from `spec/model.ts`).
// Identity is the session cookie — the same in dev and in production, because both entrypoints
// run the same relying-party flow. The active site rides in `x-site` (localStorage-backed) and is
// SELECTION, not auth: it says which of the tenant's scopes to run against, and the kernel
// re-checks your authority there regardless. That header, and the walk over a paged read, are all
// this file adds to the generated methods.
import { createClient, ApiError, type Paged } from './api.generated.js';

export { ApiError };

const SITE_KEY = 'manyfold.site';

export const getSite = (): string => localStorage.getItem(SITE_KEY) ?? 'cafe';
export const setSite = (slug: string): void => localStorage.setItem(SITE_KEY, slug);

function headers(): Record<string, string> {
  const h: Record<string, string> = { 'content-type': 'application/json' };
  h['x-site'] = getSite(); // active site (scope) selector — auth is the session cookie
  return h;
}

const fetchWithSession: typeof fetch = (input, init) => fetch(input, { credentials: 'same-origin', ...init });

/** The generated client, as the active site. */
const client = createClient({ fetch: fetchWithSession, headers: () => ({ 'x-site': getSite() }) });

/**
 * Walk every page of a paged read and hand back the whole list.
 *
 * The screens this feeds have no pagination UI of their own — they render "all entries", the
 * same thing they rendered when these operations answered with a bare array. Following the
 * page's `next` link here keeps that true now that the wire answers a page at a time.
 */
async function walkAll<T>(first: Paged<T>): Promise<T[]> {
  const out = [...first.entries];
  for (let next = first.next; next; ) {
    const page = await client.follow<T>(next);
    out.push(...page.entries);
    next = page.next;
  }
  return out;
}

async function get<T>(path: string): Promise<T> {
  const res = await fetch(path, { headers: headers(), credentials: 'same-origin' });
  const body = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new ApiError(res.status, (body as { error?: string }).error ?? `${res.status}`, body);
  return body;
}

// OIDC-only (oidc-only-demos.md): the vertical hosts no credential endpoints. Login, sign-up,
// password, and reset all live at the issuer; the app redirects to `/api/auth/{login,logout}`
// (the relying-party flow). The first sign-in on a fresh instance still claims the owner seat
// (→ admin) via the worker's provider-agnostic sub→principal binding.
export const auth = {
  login: (returnTo = '/') => { location.assign(`/api/auth/login?returnTo=${encodeURIComponent(returnTo)}`); },
  /** Sign in as somebody else. `prompt=select_account` is what makes this work past an SSO
   *  session; the local dev issuer keeps none, so its picker appears either way. */
  switchUser: (returnTo = '/') => { location.assign(`/api/auth/login?prompt=select_account&returnTo=${encodeURIComponent(returnTo)}`); },
  logout: () => { location.assign('/api/auth/logout'); },
};

// A POST to one of the worker's own JSON routes (invites / accept), not the op transport.
async function postJson<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify(body) });
  const text = await res.text();
  let parsed: (T & { error?: string; detail?: string }) | undefined;
  try {
    parsed = text ? JSON.parse(text) : undefined;
  } catch {
    // A non-JSON body (a proxy page, a cold start) still carries a status worth acting on.
    if (!res.ok) throw new ApiError(res.status, `${res.status}`, text);
    throw new ApiError(res.status, 'unexpected non-JSON response', text);
  }
  if (!res.ok) throw new ApiError(res.status, parsed?.detail ?? parsed?.error ?? `${res.status}`, parsed);
  return parsed as T;
}

// ── Types mirrored from the vertical (kept minimal, only what the app renders) ──

export type EntryStatus = 'draft' | 'in_review' | 'approved' | 'published' | 'unpublished' | 'archived';

export interface Site { slug: string; name: string }
export interface Caps { read: boolean; author: boolean; review: boolean; publish: boolean; admin: boolean }
export type Me =
  | { mode: 'authed'; principal: string; display: string; site: string | null; can: Caps; role: string }
  | { mode: 'needs-setup'; firstSignInOpen: boolean; ownerAddressReserved: boolean }
  | { mode: 'anon' };

export function capsFromRole(role: string | null): Caps {
  const r = role ?? '';
  return {
    read: true,
    author: ['author', 'editor', 'publisher', 'admin'].includes(r),
    review: ['editor', 'publisher', 'admin'].includes(r),
    publish: ['publisher', 'admin'].includes(r),
    admin: r === 'admin',
  };
}
export const roleLabel = (c: Caps): string => (c.admin ? 'admin' : c.publish ? 'publisher' : c.review ? 'editor' : c.author ? 'author' : 'viewer');
export interface EntryListItem { id: string; type_key: string; status: EntryStatus; slug: string | null; title: string; updated_at: string }
export interface FieldDef { type: string; required?: boolean; index?: boolean; options?: string[]; target?: string; source?: string; maxLen?: number }
export interface ContentTypeDef { key: string; version: number; title: string; titleField: string; slugField?: string; fields: Record<string, FieldDef> }
export interface RevisionMeta { rev_no: number; frozen: number; hash: string | null; author: string; created_at: string }
export interface EntryDetail { entry: { id: string; type_key: string; status: EntryStatus; slug: string | null; draft_rev: number; published_rev: number | null; created_at: string; updated_at: string }; body: Record<string, unknown>; revisions: RevisionMeta[] }
export interface DeliveryItem { entry_id: string; type_key: string; slug: string | null; title: string; hash: string; published_at: string }
export interface Invite { principal: string; roleKey: string; email: string | null; createdAt: number }
export interface InvitesResult { roles: string[]; invites: Invite[] }
export interface CreatedInvite { principal: string; roleKey: string; email: string | null; acceptUrl: string }

export const api = {
  sites: () => get<Site[]>('/api/sites'),
  /** Request a new site (needs `content:manage-sites`). Returns the platform-request id; the new
   *  site appears in `sites()` once the platform provisions it (poll after this). */
  createSite: (slug: string, name: string) => postJson<{ requestId: string }>('/api/sites', { slug, name }),
  /** Archive a site (needs `content:manage-sites`). It leaves the switcher immediately; the platform
   *  retires the scope. */
  archiveSite: (slug: string) => postJson<{ requestId: string }>(`/api/sites/${encodeURIComponent(slug)}/archive`, {}),
  // `{status:'needs-setup'} | {key,display,site,can} | 401` — one shape, because both
  // entrypoints now answer identically. It used to also accept a `{principal,name,role}`
  // variant that only the dev server produced.
  me: async (): Promise<Me> => {
    const b = await client.me<{ site?: string; can?: Caps }>();
    if (b === null) return { mode: 'anon' };
    if ('status' in b) return { mode: 'needs-setup', firstSignInOpen: b.firstSignInOpen === true, ownerAddressReserved: b.ownerAddressReserved === true };
    if (b.can) return { mode: 'authed', principal: b.principal, display: b.display || 'You', site: b.site ?? null, can: b.can, role: roleLabel(b.can) };
    return { mode: 'anon' };
  },
  /** `me` resolved against a specific site — powers the "roles are per site" rail (K-22):
   *  the same login is a different authority in each scope. */
  meForSite: async (slug: string): Promise<{ role: string | null }> => {
    try {
      const b = await createClient({ fetch: fetchWithSession, headers: () => ({ 'x-site': slug }) }).me<{ can?: Caps; role?: string }>();
      if (b === null || 'status' in b) return { role: null };
      if (b.role) return { role: b.role };
      if (b.can) return { role: roleLabel(b.can) };
    } catch {
      // A site the caller cannot reach answers an error status: no role there.
    }
    return { role: null };
  },
  listTypes: async () => walkAll(await client.listTypes()) as Promise<{ key: string; def: ContentTypeDef; sql: string }[]>,
  saveType: (def: { key: string; title: string; titleField: string; slugField?: string; fields: Record<string, FieldDef> }) =>
    client.saveType(def as Parameters<typeof client.saveType>[0]) as Promise<ContentTypeDef>,
  deleteType: (key: string) => client.deleteType({ key }),
  listEntries: async (input: { typeKey?: string; status?: EntryStatus } = {}) => walkAll<EntryListItem>(await client.listEntries(input)),
  reviewQueue: async () => walkAll<EntryListItem>(await client.reviewQueue()),
  getEntry: (entryId: string) => client.getEntry({ entryId }) as Promise<EntryDetail>,
  createEntry: (typeKey: string, body: Record<string, unknown>) => client.createEntry({ typeKey, body }) as Promise<EntryDetail['entry']>,
  saveDraft: (entryId: string, body: Record<string, unknown>) => client.saveDraft({ entryId, body }) as Promise<EntryDetail['entry']>,
  restore: (entryId: string, revNo: number) => client.restoreRevision({ entryId, revNo }) as Promise<EntryDetail['entry']>,
  submit: (entryId: string) => client.submitForReview({ entryId }),
  approve: (entryId: string) => client.approve({ entryId }),
  reject: (entryId: string, note: string) => client.reject({ entryId, note }),
  publish: (entryId: string) => client.publish({ entryId }),
  unpublish: (entryId: string) => client.unpublish({ entryId }),
  archive: (entryId: string) => client.archive({ entryId }),
  deliver: (typeKey: string, slug: string) => client.deliver({ typeKey, slug }),
  listDelivery: async (input: { typeKey?: string } = {}) => walkAll<DeliveryItem>(await client.listDelivery(input)),
  // Members & invites (worker routes; 404 on the dev server).
  listInvites: () => get<InvitesResult>('/api/invites'),
  createInvite: (email: string | undefined, roleKey: string) => postJson<CreatedInvite>('/api/invites', { email, roleKey }),
  revokeInvite: (principal: string) => postJson<null>(`/api/invites/${principal}/revoke`, {}),
  acceptInvite: (token: string) => postJson<{ ok: boolean }>('/api/accept-invite', { token }),
  /** Claim the owner seat with a dashboard-minted claim link's token (#925). */
  claimOwner: (token: string) => postJson<{ ok: boolean }>('/api/claim-owner', { token }),
};
