/**
 * The `AuthProvider` contract — the ONLY thing a vertical's app depends on for identity.
 *
 * The application codes to this interface: OIDC bearer verification, the browser
 * relying-party flow, or a test mock all satisfy it. Swapping the implementation never touches the app.
 *
 *   - `handle` — the credential/session endpoints (`/api/auth/*`): sign-up, login, logout,
 *     callbacks. The worker forwards the raw request; the provider owns what's behind it.
 *   - `resolve` — turn the current request into a verified subject, or null. `sub` is the
 *     provider's stable subject id; mapping it to a Substrat `PrincipalId` is a SEPARATE,
 *     per-scope concern (the identity directory), not the provider's job.
 */
export interface AuthSubject {
  /** The provider's stable subject id — an OIDC `sub` */
  sub: string;
  email: string | null;
  name: string | null;
  /**
   * Whether the provider says `email` has been verified — **three states, not two**.
   * `true` and `false` are the provider asserting something; `undefined` is it saying
   * nothing, which is what an OIDC issuer that never emits `email_verified` looks like,
   * and what a session minted before this field existed looks like for the rest of its
   * life. Optional so a provider that cannot answer stays honest rather than guessing.
   *
   * Nothing resolves authorization from it yet. It is carried because an address becomes
   * an identifier in invite flows and on the staff roster, and a gate there cannot be
   * written against a claim nobody transported (#1359) — the caller that eventually
   * gates on it decides what `undefined` means.
   */
  emailVerified?: boolean;
  /**
   * When the credential that proved this subject stops being valid (ISO 8601): a session's
   * or a bearer's `exp`. Absent when the provider cannot say. Something held open past the
   * request on this subject's strength — a live-read socket (#938) — ends at it.
   */
  expiresAt?: string;
  /**
   * Present only when the credential is a DELEGATED token (#1824): another app, the actor,
   * is acting for this user, and may do so only within `scope` — permission keys of this
   * app, a ceiling over what the user may do rather than a grant. Absent means the user is
   * acting directly. A provider admits a delegated token only when the host opted in
   * (`OidcConfig.delegation`), so a caller that never reads this field never sees one.
   *
   * `ownKeys` (#3360): the grant named the person's OWN keys, so there is no ceiling beyond what
   * the person holds, and `scope` is empty — a caller that does not know the field reads that as a
   * ceiling admitting nothing. Only an MCP endpoint's channel admits one. `client`: the MCP client
   * the person was using at the actor, when the actor called through the person exchange.
   */
  delegation?: { actor: string; scope: string[]; ownKeys?: true; client?: string };
  /**
   * The MCP client this credential was issued to (#3705, `docs/rfc/mcp-code-mode.md` §6): the
   * bearer's authorized party (`azp`, else `client_id`), present only when the bearer was admitted
   * as an access token for an MCP endpoint of this app — its `aud` names one of this origin's MCP
   * resources, or the channel the request is served through (`ResolveOptions.delegated`). For a
   * delegated token it is the actor, which the exchange made the authorized party — or, when the
   * actor called through the person exchange (#3360), the MCP client the person was using at the
   * actor, which the issuer carried (`delegation.client`), so that client's policy holds here too.
   *
   * Absent on a cookie session, on this app's own `id_token`, on a peer call, and on a token whose
   * `azp` and `client_id` disagree. An MCP mount reads it to hold a request to the deployment's
   * policy for that client (`mcpScopeOptions` in `@substrat-run/vertical-host`). It identifies; it
   * grants nothing.
   */
  client?: string;
  /**
   * The session's id, present only on a COOKIE session that keeps a refresh token server-side
   * (`OidcRpConfig.refreshStore`, #3161): the key a master app hands `delegatedToken` to call a
   * plugin as this person. Absent on a bearer, on a session minted before the store was set, and
   * on one whose issuer sent no refresh token, which is to say the app cannot act for them.
   */
  sid?: string;
}

/** Per-request facts a caller may hand `resolve`. Additive: a provider ignores what it does not use. */
export interface ResolveOptions {
  /**
   * This request is being served by an MCP endpoint that holds a delegated token to its scope,
   * answering as `resource` (#1824) — `mcpChannelOf(c)` from `@substrat-run/vertical-host`,
   * which only that endpoint's own handler can see. A delegated bearer is admitted only when
   * this is passed, and only for exactly this resource. Absent or `null`, none is.
   *
   * A caller that serves its own MCP surface and passes a value here takes on the ceiling: the
   * subject's `delegation.scope` is then that caller's to enforce.
   */
  delegated?: { readonly resource: string } | null;
}

export interface AuthProvider {
  handle(request: Request): Promise<Response>;
  /**
   * `url` is the request's own URL, when the caller has it. Optional and additive: a
   * provider that needs the origin (an OIDC bearer on a shared issuer holds an MCP token
   * to this app's own resource, #1683) falls back to the `Host` header without it.
   */
  resolve(headers: Headers, url?: string, options?: ResolveOptions): Promise<AuthSubject | null>;
  /**
   * The person a peer call is made for (#3161): `token` is the delegated access token the
   * calling app put in `peerCallRequest.onBehalf`. Admits ONLY a token minted on the `peer`
   * channel for THIS app (its `aud` is this app's own client id), whose `act` is an actor the
   * host opted in for on that channel, so the subject always carries `delegation` — its `scope`
   * is the ceiling the caller must apply. Null for anything else, a plain sign-in token
   * included. Optional: a provider that cannot take delegated calls does not have it.
   *
   * `resolve` never admits such a token, and this never admits what `resolve` does: the two are
   * separate doors, so a route that only calls `resolve` cannot be reached as a delegated person.
   */
  resolveOnBehalf?(token: string): Promise<AuthSubject | null>;
}

/**
 * K-67 (#4144): a presented bearer the router would take as the person, recorded against the subject
 * it resolved to.
 *
 * The bearer door records a token here only when it verified it against `issuer` and it was issued to
 * `clientId`, this app's own client there, by the router's rule (every authorized party is the client,
 * or, naming none, its one audience is), carries an `exp`, and is no delegation: no `act`, no exchange
 * assertion. Anything else the bearer door admits (an MCP client's access token, a token a delivered
 * `audience` admits, any token of a hand-configured issuer) is not recorded.
 *
 * Kept beside the subject rather than on it, so spreading, serializing or printing a subject never
 * carries the token: the one reader is `presentedPersonToken`, which the door asks for a store call
 * and hands to the host's store door, which hands it to the router. The router verifies it again
 * against the issuer the platform recorded, and is the judge: this record only spares it a token it
 * would refuse.
 */
export interface PresentedPersonToken {
  readonly token: string;
  readonly issuer: string;
  readonly clientId: string;
}

const PRESENTED = new WeakMap<AuthSubject, PresentedPersonToken>();

/** Record what the bearer door verified for `subject`. Called by the bearer door alone. */
export function recordPresentedPersonToken(subject: AuthSubject, presented: PresentedPersonToken): void {
  PRESENTED.set(subject, Object.freeze({ token: presented.token, issuer: presented.issuer, clientId: presented.clientId }));
}

/**
 * #4532 (D-96 step 6): a presented bearer that is the person's own at this app's MCP endpoint, recorded
 * against the subject it resolved to, for the MCP chain's master to exchange at the team issuer.
 *
 * The bearer door records a token here only when it verified it against `issuer`, admitted it, it is no
 * delegation (no `act`, no exchange assertion, not a peer call's person token), and its audience names
 * an MCP resource of the request's own origin, held by one client: the MCP client the person uses,
 * whichever it is (the subject's `client`). That is the subject the issuer's person exchange takes; the
 * issuer still judges it (one audience, a resource registered to this app). It admits nothing: only a
 * token the bearer door already admitted is recorded.
 *
 * Kept beside the subject rather than on it, as `PresentedPersonToken` is, so spreading, serializing or
 * printing a subject never carries the token. The one reader is `presentedMcpBearer`, which the door's
 * `mcpApps` asks and hands to the issuer's token endpoint, nowhere else.
 */
export interface PresentedMcpBearer {
  readonly token: string;
  readonly issuer: string;
}

const PRESENTED_MCP = new WeakMap<AuthSubject, PresentedMcpBearer>();

/** Record the person's own bearer at this app's MCP endpoint for `subject`. Called by the bearer door alone. */
export function recordPresentedMcpBearer(subject: AuthSubject, presented: PresentedMcpBearer): void {
  PRESENTED_MCP.set(subject, Object.freeze({ token: presented.token, issuer: presented.issuer }));
}

/**
 * The person's own bearer at this app's MCP endpoint that `subject` was resolved from (see
 * `PresentedMcpBearer`). Undefined for a cookie session, a delegated token, a peer call and every bearer
 * whose audience names no MCP resource of this origin.
 */
export function presentedMcpBearer(subject: AuthSubject): PresentedMcpBearer | undefined {
  return PRESENTED_MCP.get(subject);
}

/**
 * The bearer `subject` was resolved from, when the bearer door recorded one for it (see
 * `PresentedPersonToken`). Undefined for a cookie session, a delegated token, a peer call and every
 * bearer not issued to this app's own client.
 */
export function presentedPersonToken(subject: AuthSubject): PresentedPersonToken | undefined {
  return PRESENTED.get(subject);
}
