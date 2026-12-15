/**
 * The auth seam — the only part of this client a person writes.
 *
 * Everything else is `api.generated.ts`: the types are the entities' `fields`, the
 * methods are the `http` declarations, and `pnpm lint:client` re-emits both from
 * `spec/model.ts`. What is genuinely not in the model is which identity a request
 * carries — here a session cookie set by the relying-party flow the server mounts, so
 * there is no header to add, only `credentials` to send it.
 */
import { ApiError, createClient } from './api.generated.js';
import { endingOnUnauthorized } from './feed.js';
import { feeds } from './live.js';

export { ApiError };
export { reads } from './api.generated.js';
// What keeps a page current (#4361 row 8): a page names its reads with `useLive`, and writes with `act`.
export { act, useLive } from '@substrat-run/app-client/react';
export type {
  AgentProfile,
  AiTurn,
  Contact,
  Conversation,
  KbArticle,
  KbSource,
  Message,
  Notification,
  Paged,
  SavedReply,
  Ticket0Client,
} from './api.generated.js';

// This vertical answers problem+json (`src/routes.ts`), whose message is `detail`.
const problemDetail = (body: unknown): string | undefined =>
  typeof body === 'object' && body !== null
    ? ((body as { detail?: string; title?: string }).detail ?? (body as { title?: string }).title)
    : undefined;

export interface Session {
  principal: string;
  display: string;
}

/**
 * A desk whose owner seat is unclaimed answers **200** `{ status: 'needs-setup' }`
 * rather than a bare 401 — so it is a distinct third answer here, not a session.
 * Reading it as one is how a fresh hosted desk came up showing the signed-in shell
 * with nobody signed in, and no way to reach the login at all.
 */
export interface NeedsSetup {
  status: 'needs-setup';
  /** Whether a plain sign-in still claims the seat (#925) — it closes on a window after
   *  provision; after that only a claim link from the dashboard binds the owner. */
  firstSignInOpen: boolean;
  /** The seat is reserved for the address its owner asked with (#3202): no window is open, yet a
   *  sign-in with that address claims it. */
  ownerAddressReserved: boolean;
}
export type Identity = Session | NeedsSetup | null;

export async function me(): Promise<Identity> {
  // Any refusal but a 401 is read as nobody too, as before the client had the read.
  const body = await api.me<Session>().catch(() => null);
  if (!body) return null;
  return 'principal' in body
    ? body
    : { status: 'needs-setup', firstSignInOpen: body.firstSignInOpen === true, ownerAddressReserved: body.ownerAddressReserved === true };
}

/**
 * Claim the desk's owner seat with the token from a dashboard-minted claim link (#925).
 * Throws with the status so the screen can tell "sign in first" (401) from a dead link (400).
 */
export async function claimOwner(token: string): Promise<void> {
  // boundary-lint-allow R14 the owner claim is the host's door (#925), not a declared operation
  const res = await fetch('/api/claim-owner', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token }),
  });
  // boundary-lint-end R14
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { detail?: string; error?: string } | null;
    throw Object.assign(new Error(body?.detail ?? body?.error ?? `${res.status}`), { status: res.status });
  }
}

/**
 * The desk's people — the four requests here that are not in the model, and could not
 * be.
 *
 * An invite mints a PRINCIPAL and grants it a role, and neither is something module
 * code may do: roles live in the kernel's admin surface, which an operation deliberately
 * cannot reach. So the flow is a host surface (`harness/invites.ts`, mounted by both the
 * dev server and the worker) rather than a declared operation, and this is its client.
 *
 * The staff DIRECTORY is a different thing and is in the model: `list-agents` reads the
 * profiles, and `agents.ts` is what resolves them into names. An invite is how somebody
 * comes to have one.
 */
export interface PendingInvite {
  principal: string;
  roleKey: string;
  email: string | null;
  created_at: string;
}

export interface CreatedInvite extends PendingInvite {
  /** The one-time link to hand over. Shown once — only its hash is kept. */
  acceptUrl: string;
}

async function inviteCall<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, { credentials: 'same-origin', ...init });
  const text = await res.text();
  // A body that is not JSON — a proxy's HTML 502, a gateway's plain text — must not
  // throw before the status is read: `accept` below tells "sign in first" from "spent
  // link" by the STATUS, and a `SyntaxError` carries none. So a parse failure degrades
  // to a null body and the response still becomes an `ApiError` with its status.
  let body: unknown = null;
  let parsed = true;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    parsed = false;
  }
  // `statusText` is EMPTY over HTTP/2 — which is what the hosted desk speaks — so it
  // cannot be the last resort: an empty message renders as no message at all on a
  // screen that decides whether to say anything by whether it has one.
  if (!res.ok)
    throw new ApiError(res.status, problemDetail(body) || res.statusText || `${res.status}`, parsed ? body : text);
  if (!parsed) throw new ApiError(res.status, 'The desk answered with something that is not JSON.', text);
  return body as T;
}

export const invites = {
  /** The roles a person may be invited at, and who is already invited and has not arrived. */
  list: () => inviteCall<{ roles: string[]; invites: PendingInvite[] }>('/api/invites'),
  create: (input: { email?: string; roleKey: string; contactId?: string }) =>
    inviteCall<CreatedInvite>('/api/invites', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(input),
    }),
  revoke: (principal: string) =>
    inviteCall<null>(`/api/invites/${encodeURIComponent(principal)}/revoke`, { method: 'POST' }),
  /**
   * Claim an invite with the token from its link. A 401 means "sign in first" and a
   * 400 means the link is spent — two different screens, so the status is what the
   * caller reads rather than the message.
   */
  accept: (token: string) =>
    inviteCall<{ ok: true; principal: string }>('/api/accept-invite', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token }),
    }),
};

export const auth = {
  login: (returnTo = '/') =>
    location.assign(`/api/auth/login?returnTo=${encodeURIComponent(returnTo)}`),
  /** Sign in as somebody else — `prompt=select_account` gets past an issuer's session. */
  switchUser: () => location.assign('/api/auth/login?prompt=select_account'),
  logout: () => location.assign('/api/auth/logout'),
};

export const api = createClient({
  // A 401 on any read ends every live feed the page opened (#938): each socket was opened
  // for the session that just ended, and must not outlive it.
  fetch: endingOnUnauthorized(
    (input: RequestInfo | URL, init?: RequestInit) => fetch(input, { credentials: 'same-origin', ...init }),
    feeds,
  ),
  errorMessage: problemDetail,
});

/**
 * Re-read one documentation source — the one request here that is not in the model.
 *
 * The model declares operations, and reading a docs site is not one: module code may
 * not fetch, so the read is a connector-shaped route both hosts mount
 * (`harness/kb-refresh.ts`). It marks the source `ingesting`, fetches, and records
 * what it found — or that it failed, as a 502 carrying the reason — before answering,
 * so the row is worth re-reading whichever way it went. `ingestKbSource` alone only
 * records the intent, which is how "Re-read" used to leave a row spinning for good.
 */
/** `GET /api/assistant/status` — the model this install runs, beside its failed turns. */
export interface AssistantStatus {
  /** As a turn records it: `cloudflare/@cf/…`, or `offline/extractive` when the platform cannot run the model. */
  model: string;
  /** False when the desk is quoting the documentation rather than generating. */
  generative: boolean;
  /** The desk's `provider:model` setting, defaulted. */
  spec: string;
  /** Whether the platform holds what that provider needs, and what is missing when not. */
  configured: boolean;
  missing: string[];
  /** Where inference runs and what is sent there. */
  hosting: { vendor: string; location: string; host: string; dataNote: string } | null;
  health: {
    since: string;
    turns: number;
    failed: number;
    /** Written and not sent — the count that separates a quiet desk from a working one. */
    drafted: number;
    /** This desk answers through the supervised principal: it drafts, a person sends. */
    supervised: boolean;
    recent: {
      id: string;
      conversation_id: string;
      subject: string;
      model: string;
      error: string | null;
      created_at: string;
    }[];
    /** Waiting for a person, at ANY age — not only inside the window above. */
    waitingTotal: number;
    /** The newest drafted answers, so the panel can send somebody to them. */
    waiting: {
      id: string;
      conversation_id: string;
      subject: string;
      model: string;
      created_at: string;
    }[];
  };
}

/**
 * Is the assistant working? The other request here that is not in the model, and for
 * the same reason as the one below: which model an install would answer with is a
 * fact about the host's environment, which module code cannot read. The host mounts
 * `harness/assistant-status.ts`, which invokes the declared `assistant-health` — so
 * `desk:configure` is what authorises this, exactly as for the failures it wraps.
 */
export async function assistantStatus(): Promise<AssistantStatus> {
  // boundary-lint-allow R14 the assistant's status is a harness route (harness/assistant-status.ts): which model answers is the host's fact, not the model's
  const res = await fetch('/api/assistant/status', { credentials: 'same-origin' });
  // boundary-lint-end R14
  const text = await res.text();
  const body: unknown = text ? JSON.parse(text) : null;
  if (!res.ok) throw new ApiError(res.status, problemDetail(body) ?? res.statusText, body);
  return body as AssistantStatus;
}

export async function refreshKbSource(
  sourceId: string,
): Promise<{ added: number; updated: number; unchanged: number }> {
  // boundary-lint-allow R14 the source refresh is a harness route that fetches the source, which module code may not do
  const res = await fetch(`/api/kb/sources/${encodeURIComponent(sourceId)}/refresh`, {
    method: 'POST',
    credentials: 'same-origin',
  });
  // boundary-lint-end R14
  const text = await res.text();
  const body: unknown = text ? JSON.parse(text) : null;
  if (!res.ok) throw new ApiError(res.status, problemDetail(body) ?? res.statusText, body);
  return body as { added: number; updated: number; unchanged: number };
}
