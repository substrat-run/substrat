/**
 * The door a deployed vertical's worker mounts: who is calling, and the routes that decide it.
 *
 * A vertical runs no credential store. Sign-in is the issuer's, the subject maps to a principal in
 * the tenant's identity directory, and the first person in takes the owner seat. Every deployed
 * worker carried that wiring by hand, and a project should not hold it: the template shipped none,
 * so a generated app answered 401 to everybody once hosted. So it lives here once, and a worker
 * supplies only what is its own: its bindings, how a request routes, and its declared settings.
 *
 * `scope` is the one way in. It hands `getScope` the address the issuer verified (K-61), so an
 * operation reads `ctx.verifiedEmail` and a worker cannot forget to pass it.
 *
 * It is also where a person arrives. The first time someone signed in reaches a scope, the door
 * runs the vertical's join, if it names one, and then gives them every shape its `permissions`
 * declare `bootstrap` with `holder: 'self'`, on their own record (`grantSelfShapesLocal`). A dev
 * server's seed does both; a deployed worker had nothing that did, so a hosted owner could sign in
 * and then not create anything. Both run again in a new isolate, and both are made safe to: a
 * join returns the row it already wrote, and a shape is given once, so a revoke stays revoked.
 *
 * On its own subpath because `IdentityDO` is a Durable Object: `cloudflare:workers` does not load
 * in the node server a vertical's dev loop runs, which imports this package's root.
 *
 * It admits an invited person too (K-61 phase 3). Someone signed in and bound to nobody in the scope,
 * whose issuer verified an address an open member invite names, is bound to that invite's principal
 * on their first request (`admitByAddress`), and then arrives as anyone does. No link is involved:
 * the address is the proof, as strong as the issuer's `email_verified`.
 *
 * A vertical may open sign-up (#3378): it names `signUp` with a role, and someone signed in whom
 * neither the owner seat nor an invite admits, and whose issuer verified their address, is given
 * that role as a new principal. With `record`, the vertical's own operation then runs once as them
 * and answers a record it made for them, and the door gives them the shapes declared on its type,
 * only if nobody holds them there yet. Off unless named: a vertical that names none admits nobody so.
 * With `setting`, a declared setting, each install opens or closes it for itself. With `admits`, the
 * vertical's own operation decides who it is open to (#4578): Todo's, to the addresses its own
 * invites name, so the mail an invite sends is true.
 *
 * And, when the worker names its `invites`, it mounts the two routes that make one:
 *
 *   POST /api/member-invites                     { email, roleKey } → 201 { principal, email, roleKey, expiresAt }
 *   POST /api/member-invites/:principal/withdraw                    → 204
 *
 * The invited principal and its role (bounded by the inviter's own) and a link that expires are
 * minted first. Then the vertical's own operation runs as the inviter: it decides who may invite,
 * records what its screens show, and queues the mail, which carries no secret. Only after it agrees
 * is the invite recorded where the door looks, so nobody is admitted by an invite the vertical
 * refused; a refusal takes the rest back. An address has one open invite at a time (a second is
 * 409). A withdrawal decides who may withdraw before anything is withdrawn: the platform's bound
 * over the invite's role, then the vertical's operation, which updates its own record; then the
 * platform's half goes, bounded by the roles the invited principal holds. Listing is the vertical's
 * own read.
 *
 * A worker that hands out invite LINKS instead mounts `mountInviteRoutes` beside this, with its own
 * admin gate; an invite naming an address is accepted there only by a verified holder of it.
 *
 * Files are reached the same way operations are (#3139). `attachments(c)` is the caller's file
 * surface, minted from the session as the stub is, so a route never names whose files it reads; and
 * when the worker names `attachments`, the door serves and removes a file itself at
 * `/api/attachments/:attachmentId`, streamed and seekable, as the signed-in person.
 *
 * A scope store is reached the way K-64 says, never from inside an operation (#3378). `storeCall(c,
 * …)` is the common case of check, mint, call, record: the vertical's own operation checks the key
 * and mints a one-use proof (`ctx.storeProof`), the door makes the call through the host's store door
 * on the routed scope as the same caller, which spends the proof, and the call is the store-call line
 * on the request (#2245). What the vertical records about the answer is a second operation of its own.
 *
 * A child scope (#2995) is reached from host code of its parent, never from an operation. `child(c, id)`
 * is the caller's stub on a child of the routed scope, and `storeCall`'s `child` makes the store call
 * there. Both go through the host's own child doors, which judge the link, so a route hands on the id
 * a request names and a scope that is not the routed scope's child is `not_found`.
 *
 * A vertical may take its people from another app of the tenant, its MASTER (#3161,
 * docs/rfc/dependent-people.md): it names `people`, and a person signed in here is let in as the
 * master says, through the person contract's door (`admitPerson`), never through the owner seat,
 * an invite or a join. Such a dependent owns no people, so it names neither `invites` nor `join`,
 * the owner-claim route is not mounted, and the platform's mint of a claim link is refused. The
 * master may also CALL it as the signed-in person: the dependent verifies the delegated token
 * the call carries (`platform.delegatedPeer`), and the call runs as the person, capped to the
 * token's scope. The master's half is `refreshTokens` and `peerAs`.
 *
 * The same call goes the other way (D-96). An app that owns its people takes one when it names
 * `delegations`: from an app one of them names on the `peer` channel, for a person it already knows
 * by its own directory, and read-only, since the door is not told whether one owner runs both apps.
 */
import type { Context, Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import {
  BACKCHANNEL_LOGOUT_PATH,
  PEER_CLIENT_OPERATION,
  SIGN_IN_UNAVAILABLE_DETAIL,
  channelsOf,
  entityRef,
  errorCodeOf,
  isStoreProofShape,
  offerDelegations,
  peerClientAnswer,
  principalId,
  scopeId,
  substratError,
  WORLD_BUILD_FAILED,
  WORLD_BUILD_NONE,
  WORLD_BUILD_RUNNING,
  countOf,
  type BecomeLinkState,
  type BoundedBecomeMint,
  type BoundedBecomeRevoke,
  type BoundedUnbind,
  type CapabilityExchange,
  type CapabilityExchangeOptions,
  type CapabilityId,
  type Coverage,
  type EntityRef,
  type EnvVarSpec,
  type PermissionKey,
  type PersonProfileInput,
  type PrincipalBecomeCapabilityInput,
  type PrincipalId,
  type ScopeId,
  type TenantId,
  type CarriedServiceAccounts,
  type CarryServiceAccountsBody,
} from '@substrat-run/contracts';
import {
  globalFetch,
  copyServicePrincipal,
  personaPrincipal,
  samePeerVertical,
  seatWorldWith,
  ulid,
  type ChildScopeCaller,
  type LiveReadSurface,
  type ScopeAttachments,
  type ScopeHost,
  type ScopeStub,
  type ScopeStubOptions,
  type SeedWorld,
} from '@substrat-run/kernel';
import {
  AuthConfigError,
  IdentityDO,
  authorizationServersOf,
  instanceAuthFor,
  mintOwnerClaimLink,
  placesReporter,
  reportScopeMembers,
  verifiedEmailOf,
  type AuthProvider,
  type AuthSubject,
  type IdentityStub,
  type InstanceAuth,
  type OwnerClaimMintHost,
} from '@substrat-run/vertical-auth';
import {
  MEMBER_INVITE_LABEL,
  admitByAddress,
  membersHook,
  mountInviteRoutes,
  mountMemberInvites,
  mountUnbindRoute,
  type MemberInvitation,
  type MemberInviteHost,
  type MemberInvites,
} from '@substrat-run/vertical-auth/invite-routes';
import { mountOwnerClaim, type OwnerClaimRouteDeps } from '@substrat-run/vertical-auth/owner-claim-routes';
import { mountSession, sessionAnswer } from '@substrat-run/vertical-auth/session-route';
import { noAccessPage } from './no-access-page.js';
import { admitDelegated, admitPerson, erasePerson, identityPeopleStore, type PeopleDeps } from '@substrat-run/vertical-auth/people';
import { DelegatedTokenError, delegatedToken, personTokenCache, sessionToken } from '@substrat-run/vertical-auth/delegate';
import { identityRefreshStore } from '@substrat-run/vertical-auth/session-refresh';
import { presentedMcpBearer, presentedPersonToken } from '@substrat-run/vertical-auth/provider';
import { hardenFileResponse, serveAttachment } from './attachment-serve.js';
import { mountDownloadLinkRedeem } from './download-link.js';
import { problemResponse, scopeMovedProblem } from './errors.js';
import { mcpChannelOf, mcpScopeOptions, type McpChannel } from './mcp.js';
import { carriesAct } from './mcp-guard.js';
import type { McpAppRoute } from './mcp-apps.js';
import { peerClient, peerTargetLabel, type PeerTarget } from './peer-client.js';
import { callPluginAsPerson, pluginAnswering, type PluginDoorHost } from './plugin-inside.js';
import type { MembersHook, PlatformSurfaceDeps, SeedWorldHook } from './index.js';

export { IdentityDO };

/** The (tenant, scope) a request routed to. */
export interface DoorNode {
  tenantId: TenantId;
  scopeId: ScopeId;
}

/** What a worker supplies: only what is its own. */
export interface WorkerDoorDeps<E extends object> {
  /** The tenant's identity directory: `env.AUTH.get(env.AUTH.idFromName(node.tenantId))`. */
  directory: (env: E, node: DoorNode) => IdentityStub;
  /** The routed (tenant, scope), from the router's assertion. */
  nodeFor: (req: Request, env: E) => DoorNode;
  hostFor: (env: E) => Pick<ScopeHost, 'getScope'> & OwnerClaimMintHost & ReturnType<OwnerClaimRouteDeps<E, DoorNode>['host']> & SelfShapeHost & ServedScopeHost & DoorInviteHost & PersonaSeatHost & PeopleSeatHost & InviteLinkHost & UnbindHost & SignUpHost & { readonly liveReads?: LiveReadSurface<Request, Response> } & Partial<Pick<ScopeHost, 'attachments'>> & Partial<Pick<ScopeHost, 'getScopeStore' | 'getChildScope' | 'getChildScopeStore'>> & Pick<ScopeHost, 'openDownloadLink'> & PluginDoorHost;
  /** The vertical's declared settings, resolved per scope with the delivered values. */
  envSpec: EnvVarSpec[];
  /**
   * The vertical's join, if it has one: `(scope, who) => scope.invoke('todo/join', { displayName:
   * who.display })`. Run when a person first reaches a scope, and only when the issuer verified
   * their address, since a join records it from `ctx.verifiedEmail`. Their own-record shapes are
   * given after it succeeds. A refusal is logged and tried again on their next request.
   *
   * It can run more than once for one person (a new isolate, two first requests at once), so the
   * join has to return the row it already wrote rather than fail, as `todo/join` does.
   */
  join?: (scope: ScopeStub, who: { display: string }) => Promise<unknown>;
  /**
   * The vertical's sample world (`src/world.ts`, #3108). Named, it is what a seeded preview of
   * this deployment holds: the platform seats its personas there, builds its records once, and
   * lets a member of the team sign in as any of them. Seated nowhere else: the route that seats
   * it refuses every scope but a clean-room preview.
   */
  world?: SeedWorld;
  /**
   * The world's `build` for the scope being seated, run elsewhere than in this script (25d A): an entry
   * that holds the world as data (`readWorldDeclaration`) names its cast in `world` with no `build`, and
   * hands the routes facet's here (`routesWorldBuild`), handed the node the platform's seeding call names.
   * Refused beside a `world` that has a `build` of its own: which one runs would be a guess.
   */
  worldBuild?: (node: { tenantId: TenantId; scopeId: ScopeId }) => NonNullable<SeedWorld['build']>;
  /**
   * How long an open world build reads as still running (25d A), before it reads as one that never
   * finished. Default `WORLD_BUILD_RUNNING_MS`: past the routes facet's own bound, with room for a
   * build run in this script.
   */
  worldBuildRunningMs?: number;
  /**
   * The waits between tries at closing a completed world build (25d A), by the instant it was opened
   * with, so a repeat closes nothing else. Default `WORLD_BUILD_CLOSE_DELAYS_MS`. Past the last, the
   * seating answers `unavailable` and the build stays open, read as never finished once it is old.
   */
  worldBuildCloseDelaysMs?: readonly number[];
  /**
   * Member invites through the door (K-61 phase 3): the two routes above, and the vertical's own
   * operations they run as the caller. Omit it and neither route is mounted; a person a member
   * invite names (made by the dashboard, say) is still admitted by their verified address.
   */
  invites?: DoorInvites;
  /**
   * Invite LINKS (#1150, #1686), for a vertical whose screens hand a teammate a link rather than
   * naming their address: `mountInviteRoutes`' four routes, over this door's node, host and sign-in.
   *
   *   GET  /api/invites                       → { roles, invites }
   *   POST /api/invites                       { email?, roleKey } → { principal, roleKey, email, acceptUrl }
   *   POST /api/invites/:principal/revoke
   *   POST /api/accept-invite                 { token }
   *
   * The first three are the vertical's to gate: `admits` is asked of the caller's own scope, and a
   * caller it refuses is 403. Every role conferred is bounded by what the inviter holds. Not with
   * `people`: a dependent owns no people.
   */
  inviteLinks?: DoorInviteLinks;
  /**
   * Let the platform manage this vertical's members (#1150), the dashboard's Members section:
   * `door.platform.members`, over the tenant's directory. `roles` are those a person may be invited
   * at or moved to. Omit it and every `/internal/members*` route answers 501. Not with `people`: a
   * dependent's roles are its master's to give, so the platform may not seat one here.
   */
  members?: { roles: readonly string[] };
  /**
   * What `/api/me` says beyond who is signed in (#3524): the vertical's own reading of the caller, a
   * role or a capability map a screen needs before its first operation, asked of their own scope.
   * Set beside the standard fields, which win over a field of the same name.
   */
  me?: (scope: ScopeStub, who: { node: DoorNode; principal: PrincipalId }) => Promise<Record<string, unknown>>;
  /**
   * `/api/me` tells a page "nobody is signed in" from "signed in, but no seat here" (#4640): both
   * answer 200, `{ status: 'signed-out' }` and `{ status: 'no-access', principal: null, display,
   * email? }`, in place of the 401 they share without it. What `no-access` carries is the caller's
   * own name and address, and that they hold nothing here, which the 401 said already. A page that
   * sends a signed-out visitor straight to the issuer needs it (`<sub-auth-gate>`), or it loops.
   */
  unbound?: true;
  /**
   * A sign-in that binds nobody here ends on the host's own page (`no-access-page.ts`): who the
   * person is signed in as, that this account has no access, and what to do — another account,
   * sign out, or ask the owner. On by default, so no page of the app has to tell this case apart:
   * a page that only offers "sign in" would send them back to the issuer, whose own session signs
   * them straight in again. `false` returns the callback to the page the sign-in began on, as
   * before: for an app that shows this case itself (`unbound` and `<sub-auth-gate>`), or one with
   * a public front a signed-in visitor without a seat may use.
   */
  noAccessPage?: false;
  /**
   * The tenant's scopes are picked in-app (#3524, multi-scope-manyfold.md): a request may select
   * another scope of the ROUTED tenant, by id in `x-scope` or by slug in `x-site`, resolved through
   * the tenant's own site registry, which this door fills as the platform provisions each scope.
   * The selected scope is trusted only as one of the asserted tenant's: the registry is the
   * tenant's, and `getScope` re-checks the (tenant, scope) pair, so no header reaches another
   * tenant. A header naming nothing the tenant has selects the routed scope.
   *
   * Who a person is, their stub, their invites and the owner claim are the selected scope's. Sign-in
   * stays the routed scope's: a tenant has one login across its scopes, and the caller is resolved
   * before a scope can be selected, so the issuer is read from the scope the router asserted. Only
   * the routed scope is reported as a place (#1670): the platform registers no other.
   */
  sites?: true;
  /**
   * The door's own file routes (#3139), over `attachments(c)`:
   *
   *   GET    /api/attachments/:attachmentId   → 200 the file, streamed; 206 for a byte range
   *   DELETE /api/attachments/:attachmentId   → 204
   *   GET    /api/attachment-downloads/:attachmentId/:secret   → a download link's file (`mountDownloadLinkRedeem`)
   *
   * Each as the signed-in person, so a read is gated by the target's `readPermission` and a removal
   * by its `writePermission`, on the entity the file hangs on. Served as `serveAttachment` serves a
   * file: hardened, always a download, and playable from an `<audio>` or `<video>` element, which
   * seeks with byte ranges. Omit it and none of the three is mounted; `attachments(c)` is there either way.
   */
  attachments?: true;
  /**
   * Take this vertical's people from another app of the tenant, its master (#3161). Named, a
   * person signed in here is asked about at the master (a peer call as this app, kept in the
   * tenant's identity directory for `ttlSeconds`) and let in as it says, and the master may call
   * this app as a signed-in person with a delegated token. A refusal is 403, a master that does
   * not answer 503, and a master the platform cannot pick an instance of 409 (#3436). Not with
   * `invites` or `join`: a dependent owns no people.
   */
  people?: DoorPeople;
  /**
   * Take calls another app of the tenant makes for a person, in an app that owns its people (D-96):
   * this vertical's declared `delegations`, as {@link DoorPeople.delegations} takes a dependent's.
   * The caller is an app one of them names on the `peer` channel, which the modules' `peers` admit
   * and `substrat.calls` names (its client id is asked of it). The person is who this app's own
   * directory says the login is: a login bound to nobody here is refused, never let in, and claims
   * no seat. The call reads within the declared keys, and writes within them only when the router
   * says the registry holds both apps under one owner (D-96). Omit it and every such call is
   * refused. Not with `people`.
   */
  delegations?: DoorPeople['delegations'];
  /**
   * Take a call another app makes to this app's MCP endpoint for a person (#4532, D-96): this
   * vertical's declared `delegations`, every registered module's, of which the door reads only the
   * entries naming an app with `mcp` among their channels (absent channels are `mcp` alone). Its own
   * option, never `delegations`: naming that one for the `peer` channel opens nothing here.
   *
   * Admitted only on the MCP endpoint's channel (`mcpChannelOf`), with a token the issuer minted for
   * that endpoint whose actor is the client of an app an entry names (asked of the app itself, so it
   * must be in `substrat.calls`), for a login this directory already binds: nobody is admitted,
   * seated or joined by it. The token's keys are capped to the ones this version declares for that
   * app, and the call is held to them by the endpoint's per-tool check and by the kernel
   * (`mcpScopeOptions`). Everywhere else such a token is refused, as without it. Not with `people`.
   */
  mcpDelegations?: DoorPeople['delegations'];
  /**
   * D-89 (row 14 step 3-2): this vertical's `offers`, every registered module's: `MODULES.flatMap((m) =>
   * m.manifest.offers ?? [])`. An install a tenant bound here for one of the contracts may act for the
   * person signed in to it with the keys the offer opens, on the `peer` channel, as a `delegations`
   * entry naming the contract would let it (`offerDelegations`); a declared one for the same contract
   * stands instead. The scope host counts the keys only for an install it finds bound, and the team's
   * auth-server exchanges a person's token only for one whose use of the contract is as the person.
   * Given alone, it is the only delegation this door takes. With `people` (D-89 part C), the master is the
   * one caller a dependent takes a person's call from, and its install bound here for an offered contract
   * may act with that contract's keys beside the ones `people.delegations` names for it.
   */
  offers?: readonly { readonly contract: string; readonly permissions: readonly string[] }[];
  /**
   * Keep each session's refresh token in the tenant's identity directory (#3161), so `peerAs`
   * can call another app as the signed-in person. Sign-in then also asks for `offline_access`.
   */
  refreshTokens?: true;
  /**
   * K-67 (#3567): who a `storeCall` naming no `onBehalf` is made for, asked per request so a
   * platform switch can decide it. `'person'` makes it as `onBehalf: 'session'` would: the
   * signed-in person's own live token, which the router verifies and strips. It also keeps each
   * session's refresh token, as `refreshTokens` does, while it answers `'person'`, and logout deletes
   * a kept one whatever it answers. A caller with no session here who presented a bearer (#4144) has
   * it made with that very token, but only one the bearer door verified at this instance's issuer as
   * issued to its own client, with no `act` (`presentedPersonToken` in vertical-auth): the router
   * verifies it again and is the judge. Any other request with no session of its own here (a
   * delegated bearer, one issued to another client such as an MCP client's, or a session signed in
   * before it answered `'person'`, which keeps no refresh token) makes the app's call, as before, and
   * so does an instance that signs nobody in at an issuer. Absent, or
   * `'app'`: the app's, as before. A generated entry writes it for an app that declares scope stores,
   * from the platform's `SUBSTRAT_STORE_CALL_PERSON`.
   */
  storeCalls?: (env: E) => 'person' | 'app';
  /**
   * The vertical's service accounts (#3524): principals it acts as where nobody is signed in, such
   * as a support desk's chat widget, its assistant and its mail relay. Each holds the one role its
   * name says and no other, so a public door can do only what that role allows.
   *
   * The door mints them at provision, once each and idempotently: a role missing from the record
   * is minted, written down in the tenant's identity directory under `record`, and only then given
   * its role, so a failure in between leaves a recorded principal the next reconcile grants rather
   * than an orphan holding a key. `service(c, role)` is a stub acting as one, and
   * `servicePrincipals` is what the host is told, so a reconcile does not count them as people.
   * A role added later reaches every scope on its next reconcile.
   */
  services?: DoorServices;
  /** What the owner-claim route says and does beyond seating the owner (#3524). */
  ownerClaim?: DoorOwnerClaim;
  /**
   * `false` turns off admission by verified address (K-61 phase 3): a person bound to nobody here
   * is let in only through the owner seat or an accepted link, never by an open invite naming their
   * address. For a vertical whose own invite flow acts on the accept, as ticket0's records a staff
   * profile and binds a customer to their contact: admitted by address first, the invitee's accept
   * would find the invite already spent. A seat a manager reserved for the address is still claimed.
   */
  admitByAddress?: false;
  /**
   * Open sign-up (#3378): someone signed in and bound to nobody here, whom neither the owner seat
   * nor an invite admits, and whose issuer verified their address, is admitted as a new principal
   * holding `role` alone. Off unless named. Not with `people`: a dependent owns no people. With
   * `setting`, each install opens or closes it for itself.
   */
  signUp?: DoorSignUp;
  /**
   * Mount vertical-auth's unbind route (#1686) over this door, for a vertical that binds a person
   * to a record through an invite: `POST /api/bindings/:entityType/:entityId/unbind`, for any
   * signed-in caller, bounded by the scope (`unbindEntityHolderBounded`).
   */
  unbind?: true;
}

/**
 * A vertical's open sign-up (#3378): the role a newcomer is given and, optionally, the record made
 * for them.
 *
 * The role is seated through a person's door, so one holding a key reserved to a system principal
 * is refused (#2430). It may be neither a service account's role nor, as the entry's renderer
 * holds, the owner seat's.
 *
 * `record` is the vertical's own operation, run once as the newcomer before anyone is bound to
 * them, answering the record it made for them (a shop's customer). The door then gives them every
 * shape the host's `permissions` declare `bootstrap` on that record's type, other than a `'self'`
 * one, and only where nobody holds that shape's marker or a key of it, live or tombstoned
 * (`grantSignUpShapesLocal`): an operation that answers somebody else's record gives the newcomer
 * nothing there, and they are refused. A throw from the operation is the request's answer, and
 * nothing is bound, so their next request tries again as a new principal. The first binding wins
 * a race between two first requests; the other's role is taken back, and a record its operation
 * made stays, held by a principal nobody is bound to.
 */
export interface DoorSignUp {
  /** The role a newcomer is given: one of the vertical's `ROLES`. */
  role: string;
  /** The vertical's operation, run once as the newcomer, answering the record made for them. */
  record?: (scope: ScopeStub) => Promise<unknown>;
  /**
   * The vertical's own word on who sign-up is open to (#4578): its operation, run once as the newcomer
   * before anything is written for them, with no input. They hold no role yet, so it checks nothing
   * that needs one (it declares `narrows` with `unchecked`, as an invitation's accept does): what it
   * reads is theirs, as the issuer-verified address on the stub. A refusal (`permission_denied` or
   * `forbidden`) admits nobody, as if sign-up were closed: nothing was seated, nothing is bound, and
   * the request is answered 401, so a stranger's every request costs the scope one read and no row.
   * Any other throw is the request's answer, as the record's is. For a vertical whose own records say
   * who is expected, as Todo's invites name an address before its owner joins. It only narrows:
   * whoever it answers for still gets `role` alone.
   */
  admits?: (scope: ScopeStub) => Promise<unknown>;
  /**
   * The declared setting (a key of `envSpec`, not a secret) that opens or closes sign-up on one
   * install: the install's own value, delivered from its Settings → Environment, then the binding,
   * then the declared default, as every setting resolves. `open` (trimmed, in any case) or no value
   * (unset, or the empty string) keeps sign-up open; `closed`, a value of blanks only, or any other
   * value closes it there, so a mistyped value never admits anyone. Absent: sign-up is open on every
   * install, as before.
   */
  setting?: string;
  /**
   * The declared `kind: 'count'` setting (a key of `envSpec`, not a secret) that limits how many new
   * people this install admits a minute (#2773): the install's own value, then the binding, then the
   * declared default. No value (unset, or the empty string) is no limit. `0`, and any value that is
   * not a whole number, admits nobody: a mistyped limit never reads as no limit. Counted in the identity
   * object's memory (`IdentityStub.takeSignUp`), so exact until it is evicted. A refused newcomer is
   * answered as sign-up closed is, a 401: nothing says a limit exists.
   */
  rateSetting?: string;
}

/** The values a sign-up `setting` takes (#3378): `open` (or none) admits newcomers, anything else does not. */
export const SIGN_UP_OPEN = 'open';
export const SIGN_UP_CLOSED = 'closed';

/**
 * Whether one install's settings leave its sign-up open (#3378): always, when the vertical names no
 * setting; otherwise only for `open` (trimmed, in any case) or no value (unset, or exactly empty). A
 * value of blanks only is a value, and closes it.
 */
export function signUpOpenOn(open: Pick<DoorSignUp, 'setting'>, settings: Readonly<Record<string, string | undefined>>): boolean {
  if (open.setting === undefined) return true;
  const value = settings[open.setting];
  if (value === undefined || value === '') return true;
  return value.trim().toLowerCase() === SIGN_UP_OPEN;
}

/**
 * How many new people one install's sign-up admits a minute (#2773): null for no limit (the vertical names
 * no `rateSetting`, or its value is unset or empty), otherwise a whole number, 0 admitting nobody. A value
 * that is not a whole number reads as 0, never as no limit.
 */
export function signUpLimitOn(open: Pick<DoorSignUp, 'rateSetting'>, settings: Readonly<Record<string, string | undefined>>): number | null {
  if (open.rateSetting === undefined) return null;
  const value = settings[open.rateSetting];
  if (value === undefined || value === '') return null;
  return countOf(value) ?? 0;
}

/** The host verb a sign-up with a `record` gives its shapes with (#3378). `CloudflareScopeHost` has it. */
export interface SignUpHost {
  grantSignUpShapesLocal?(scopeId: ScopeId, principal: PrincipalId, entity: EntityRef): Promise<boolean>;
}

/** A vertical's service accounts (#3524): the roles, and where their principals are recorded. */
export interface DoorServices {
  /** One principal per role, each holding that role alone. Roles of the provision module's `ROLES`. */
  roles: readonly string[];
  /**
   * The key in the scope's configuration, in the tenant's identity directory, the principals are
   * recorded under as a JSON object of role → principal. Fixed for the life of the vertical: a new
   * key would mint a second set and leave the first holding its keys.
   */
  record: string;
}

/** The owner-claim route's options of a vertical's own (#3524). */
export interface DoorOwnerClaim {
  /** What the claimed thing is called in the signed-out refusal ("sign in before claiming this desk"). */
  noun?: string;
  /**
   * Run once the owner is seated, as the owner, before the answer: a support desk puts its first
   * colleague in its directory. A throw is answered; the seat is already bound by then.
   */
  onClaimed?: (scope: ScopeStub, who: { node: DoorNode; principal: PrincipalId; subject: AuthSubject }) => Promise<void>;
}

/** The host verb the unbind route needs (#1686). `CloudflareScopeHost` has it; optional for a worker naming no `unbind`. */
export interface UnbindHost {
  unbindEntityHolderBounded?(tenantId: TenantId, scopeId: ScopeId, caller: PrincipalId, entity: EntityRef): Promise<BoundedUnbind>;
}

/** The signed-in caller, as the door resolved them (#3524). */
export interface DoorCaller {
  node: DoorNode;
  principal: PrincipalId;
  subject: AuthSubject;
  /** When the credential that proved them expires, where the provider says. */
  expiresAt?: string;
}

/**
 * A vertical's own invite flow, over this door's scope (#3524): the tenant's invite rows and the
 * host's verbs an invite runs. Each verb that confers or withdraws authority is bounded by the
 * `caller` it names, as the door's own invite links are; `revokeScopeRole` is the undo of a grant
 * the same request made and could not record.
 */
export interface DoorInviteDesk {
  node: DoorNode;
  directory: Pick<
    IdentityStub,
    | 'listInvites'
    | 'legacyInviteCount'
    | 'createInvite'
    | 'inviteLink'
    | 'revokeInvite'
    | 'inviteMatches'
    | 'claimInviteByCapability'
    | 'claimInvite'
  >;
  assignScopeRoleBounded(caller: PrincipalId, assignee: PrincipalId, roleKey: string): Promise<Coverage>;
  revokeScopeRole(principal: PrincipalId, roleKey: string): Promise<unknown>;
  mintBecomeCapabilityBounded(caller: PrincipalId, input: PrincipalBecomeCapabilityInput): Promise<BoundedBecomeMint>;
  revokeBecomeCapability(caller: PrincipalId, capabilityId: CapabilityId): Promise<BoundedBecomeRevoke>;
  /** A link's secret exchanged in this scope, `become` only. */
  exchangeCapability(secret: string): Promise<CapabilityExchange | null>;
}

/** What a vertical names to hand out invite links through the door (#1150, #1686). */
export interface DoorInviteLinks {
  /** The role keys a teammate may be invited at: the vertical's own `ROLES`. */
  roles: readonly string[];
  /** Whether the signed-in caller may list, create and revoke invites, asked of their own scope. */
  admits: (scope: ScopeStub) => Promise<boolean>;
}

/**
 * The two scope verbs invite links need beyond `DoorInviteHost` (#1686). `CloudflareScopeHost` has
 * both; they are optional so a worker that names no `inviteLinks` need not.
 */
export interface InviteLinkHost {
  exchangeCapability?(tenantId: TenantId, scopeId: ScopeId, secret: string, options?: CapabilityExchangeOptions): Promise<CapabilityExchange | null>;
  becomeLinkStates?(tenantId: TenantId, scopeId: ScopeId, ids: readonly CapabilityId[]): Promise<BecomeLinkState[]>;
}

/** Where this vertical's people come from (#3161): the master app and its person contract. */
export interface DoorPeople {
  /** The master's vertical slug, as this app's `substrat.calls` names it. */
  master: string;
  /** The master's resolve operation (`identity.person@1`), e.g. `todo/resolve-person`. */
  resolveOperation: string;
  /**
   * The master's profile operation (`identity.person@1`'s second question, K-63), e.g.
   * `todo/person-profile`. Named, the door asks it about each person it lets in, whenever their
   * answer is renewed, and keeps the name in the tenant's identity directory: the platform's profile
   * copy, which an erasure at the master removes. A master that does not answer it shuts nobody out.
   */
  profileOperation?: string;
  /** The master's role keys mapped onto this vertical's own. A key it does not name maps to nothing. */
  roles(masterRoles: readonly string[]): readonly string[];
  /**
   * How long an answer is kept, the bound on how late a block lands. Defaults to the door's 300 s
   * and is clamped to it (K-63): shorter is allowed, longer is not. Keep it equal to the
   * `substrat.people.ttlSeconds` the push declares, which is refused above 300.
   */
  ttlSeconds?: number;
  /**
   * This vertical's declared `delegations`, every registered module's: `MODULES.flatMap((m) =>
   * m.manifest.delegations ?? [])`. A call the master makes for a person is capped to the keys the
   * entries for the master on the `peer` channel name, whatever the token's `scope` says, so a
   * narrowing lands with the version that declares it rather than when the issuer next hears of it.
   * No such entry refuses every such call. Passed in because the door has no read of the host's
   * registered manifests. An entry of the person's own keys (`'own'`, #3360) caps nothing here: the
   * peer door has no per-tool gate, so they never reach it, as the issuer refuses a peer exchange for them.
   */
  delegations: readonly { actor?: string; contract?: string; permissions: readonly string[] | 'own'; channels?: readonly string[] }[];
}

/**
 * The keys `actor` may be delegated on the `peer` channel by `delegations`, or null when no entry
 * names it there (absent `channels` is `mcp` alone, as for a delivered grant).
 */
function peerDelegationCeiling(delegations: DoorPeople['delegations'], actor: string): ReadonlySet<string> | null {
  // An entry naming a contract (D-89, row 14) names no app, so it is never this one's by name.
  const entries = delegations.filter(
    (d): d is typeof d & { permissions: readonly string[] } => d.actor === actor && (d.channels ?? []).includes('peer') && d.permissions !== 'own',
  );
  return entries.length === 0 ? null : new Set(entries.flatMap((d) => d.permissions));
}

/**
 * D-89 (row 14): the keys each contract this vertical delegates through may carry on the `peer`
 * channel, one entry per contract. Whichever install a tenant bound here for it may act with them;
 * the scope host is what checks the binding.
 */
function contractDelegations(delegations: DoorPeople['delegations']): { contract: string; keys: ReadonlySet<string> }[] {
  const out = new Map<string, Set<string>>();
  for (const d of delegations) {
    if (d.contract === undefined || d.permissions === 'own' || !(d.channels ?? []).includes('peer')) continue;
    const keys = out.get(d.contract) ?? new Set<string>();
    for (const k of d.permissions) keys.add(k);
    out.set(d.contract, keys);
  }
  return [...out].map(([contract, keys]) => ({ contract, keys }));
}

/** The scope-local verbs a dependent seats and unseats a person's roles with (#3161). */
export interface PeopleSeatHost {
  revokeScopeRole?(scopeId: ScopeId, principal: PrincipalId, roleKey: string): Promise<boolean>;
}

/**
 * What a sign-in is told when the platform cannot tell which instance of the master to ask (#3436):
 * the tenant runs several and this app binds none, or the bound one is gone. A tenant admin settles
 * it on this app's page, so it names the remedy rather than asking for a retry.
 */
const masterConflictMessage = (master: string): string =>
  `this tenant runs more than one instance of '${master}', which this app takes its people from, and this app is not ` +
  `bound to one that is live; a tenant admin binds the instance on this app's page`;

/** How long another app's answer to `PEER_CLIENT_OPERATION` is kept, per isolate. */
const PEER_CLIENT_TTL_MS = 60_000;

/** Where the door serves and removes a file when `attachments` is named (#3139). */
export const DOOR_ATTACHMENT_PATH = '/api/attachments/:attachmentId';

/** What a worker names to let its people invite by address through the door (K-61 phase 3). */
export type DoorInvites = MemberInvites;

/** An open member invite, as the vertical's operations are told about it. */
export type DoorInvitation = MemberInvitation;

/** The host call that gives a person the shapes declared for their own record. */
export interface SelfShapeHost {
  grantSelfShapesLocal(scopeId: ScopeId, principal: PrincipalId): Promise<EntityRef[]>;
}

/** What an issuer's sign-out asks first. `CloudflareScopeHost` has it; a host without it records the sign-out wherever it arrived. */
export interface ServedScopeHost {
  /** Refuses as moved where the scope is served by another deployment. */
  refuseUnlessServed?(scopeId: ScopeId): Promise<void>;
}

/**
 * The scope-local verbs a seeded preview's personas are seated with (#3108). `CloudflareScopeHost`
 * has both; they are optional so a worker that names no `world` need not.
 */
export interface PersonaSeatHost {
  assignScopeRole?(scopeId: ScopeId, principal: PrincipalId, roleKey: string, door?: 'person' | 'platform'): Promise<void>;
  grantEntityShapeLocal?(scopeId: ScopeId, principal: PrincipalId, entity: EntityRef, permissions: readonly PermissionKey[]): Promise<void>;
  hasScopeRoleLocal?(tenantId: TenantId, scopeId: ScopeId, principal: PrincipalId): Promise<boolean>;
  /**
   * 25d A: the world build open in a scope, read from and written to the scope's own storage. When
   * it began (null for none open), open one (false when one is open already), close the one opened
   * at `at`. A host without them seats as before: the people's roles are the only sign of a build.
   */
  worldBuildOpenedAtLocal?(scopeId: ScopeId): Promise<string | null>;
  openWorldBuildLocal?(scopeId: ScopeId, at: string): Promise<boolean>;
  closeWorldBuildLocal?(scopeId: ScopeId, at: string): Promise<boolean>;
  /**
   * #2993: whether `roleKey` exists on `scopeId`'s type — true on a host that declares no types, and for
   * a role no type names. The service accounts are minted and seated only for the roles that do. A host
   * without it predates the question, and every service role is seated as before.
   */
  scopeTypeHasRole?(scopeId: ScopeId, roleKey: string): Promise<boolean>;
  /** #4322: seat a role in a copy, leaving a revoked seat revoked; refused where the scope is not one. */
  seatCopyScopeRole?(scopeId: ScopeId, principal: PrincipalId, roleKey: string): Promise<void>;
}

/**
 * The host verbs admission and the invite routes run (K-61 phase 3) — the scope's own, bounded
 * where a person is the one asking. `CloudflareScopeHost` has every one.
 */
export interface DoorInviteHost extends MemberInviteHost {
  /** A member invite's link exchanged by id, for one carrying `label` (`MEMBER_INVITE_LABEL`) only. */
  exchangeBecomeLinkById(tenantId: TenantId, scopeId: ScopeId, capabilityId: CapabilityId, label: string): Promise<CapabilityExchange | null>;
}

type DoorHooks<E> = Required<
  Pick<
    PlatformSurfaceDeps<E>,
    | 'onProvision'
    | 'onConfigure'
    | 'onUnconfigure'
    | 'onReadPreviewConfig'
    | 'serviceAccounts'
    | 'onDeleteScope'
    | 'resolveOwner'
    | 'ownerSeat'
    | 'mintOwnerClaim'
    | 'transferOwner'
    | 'completeOwnerTransfer'
    | 'abandonOwnerTransfer'
  >
>;

/**
 * What {@link WorkerDoor.storeCall} makes: the operation that mints, and the store call it mints for.
 * Every field is the route's own choice, written in route code. Never take `mint`, `binding` or
 * `operation` from the request: which store operation a route makes is the app's decision, and the
 * key the mint checks is what limits who may make it.
 */
export interface DoorStoreCall {
  /** The vertical's own operation that calls `ctx.storeProof(binding, operation)` and returns the proof. */
  mint: string;
  /** Its input. */
  mintInput?: unknown;
  /** The store's binding, as `runtimeNeeds.scopeStores[].binding` declares it. */
  binding: string;
  /** The store operation. */
  operation: string;
  /** The store operation's input. */
  input?: unknown;
  /**
   * K-67: make the call for the signed-in person rather than as the app, by presenting the access
   * token the issuer gave this app for the person's session. The router verifies it against the
   * issuer the platform records for this app, signs the pseudonymous person for the store and strips
   * the token; a token it cannot verify refuses the call (`substrat.person_refused`), and so does an
   * app with no recorded issuer, which is every app until the platform records one. Absent, the call
   * is the app's, as before.
   *
   * `'session'` has the door obtain that token itself: the signed-in session's own live `id_token`,
   * bought with its kept refresh token at this app's issuer (`sessionToken` in vertical-auth), so a
   * route never handles a token. It needs `refreshTokens: true`; without it, the call is refused
   * before anything is minted. A session that keeps no refresh token is 401 (sign in again), an
   * issuer that refuses is 403, and one that cannot be reached 503, all before the mint.
   *
   * `'app'` makes the call as the app even where the door's `storeCalls` makes a call naming no
   * `onBehalf` the person's: work no person is behind, or a store session several people share.
   */
  onBehalf?: { token: string } | 'session' | 'app';
  /**
   * Make the call in this child of the routed scope rather than in the routed scope (#2995, K-64):
   * `mint` runs on the caller's stub in the child, under the child's own checks, and the store is the
   * child's. Unlike the fields above it may come from the request: the host refuses a scope that is
   * not the routed scope's child (`not_found`) before anything is minted.
   *
   * A child's call naming no `onBehalf` is the app's, whatever the door's `storeCalls` says: the
   * router refuses a person in a child's store, where an erasure could not find them yet.
   */
  child?: string;
}

/** This app's register of the apps a person reaches through its MCP endpoint (#4532): each one's name and MCP resource. */
export type DoorMcpAppRoutes<E extends object> = (c: Context<{ Bindings: E }>) => readonly McpAppRoute[] | Promise<readonly McpAppRoute[]>;

/** `MountMcpOptions.apps` as the door makes it (#4532): the register, and a token for one of its resources as the person. */
export interface DoorMcpApps<E extends object> {
  readonly routes: DoorMcpAppRoutes<E>;
  readonly token: (c: Context<{ Bindings: E }>, resource: string) => Promise<string>;
}

export interface WorkerDoor<E extends object> {
  /**
   * `/api/auth/*` (the login round-trip), `/api/me`, `/api/claim-owner`, `/api/member-invites*` when
   * `invites` is named, and `/api/attachments/:attachmentId` when `attachments` is.
   */
  mount(app: Hono<{ Bindings: E }>): void;
  /** The caller's scope stub, with their verified address. 401 for nobody. */
  scope(c: Context<{ Bindings: E }>, options?: ScopeStubOptions): Promise<ScopeStub>;
  /**
   * The caller's stub on a child of the routed scope (#2995, K-64), with their verified address: the
   * host's child door (`getChildScope`) opened as the signed-in person. The host judges the link, so
   * `childScopeId` may come from the request. A scope that is not the routed scope's child is
   * `not_found`, and a child type that does not accept its parent is `forbidden`.
   *
   * It grants nothing: every check is the person's own grants in the child, and one who holds a role
   * in the parent alone is refused there. The door seats nobody in a child, neither by `join` nor by a
   * declared `self` shape: the vertical gives its people their place there. An ordered exchange is two
   * invocations with no transaction between them: the parent's operation commits what it intends, the
   * route calls the child, and a second operation in the parent records the outcome. 401 for nobody.
   */
  child(c: Context<{ Bindings: E }>, childScopeId: string, options?: ScopeStubOptions): Promise<ScopeStub>;
  /**
   * The caller's files on this scope (#3139): read, upload and remove as them, each gated by the
   * file's target as `ctx.check` would gate it. The id comes from the session, as the stub's does,
   * so a route never names whose files it reads. 401 for nobody. Serve one with `serveAttachment`.
   */
  attachments(c: Context<{ Bindings: E }>): Promise<ScopeAttachments>;
  /**
   * One scope-store call as the signed-in caller, K-64's check, mint, call, record for the common
   * case (#3378). `mint` is the vertical's own operation, run on the caller's stub, that calls
   * `ctx.storeProof(binding, operation)` and returns the proof: it checks the key the vertical
   * declared for the store operation and records a proof in its committed transaction. The door then
   * opens the host's store door (`getScopeStore`) on the routed scope as the same caller, which spends
   * the proof before the store is reached, and answers what the store answered. The call is the
   * store-call line on this request (#2245); what the vertical records about the answer is a second
   * operation of its own. With `child`, all of it is in that child of the routed scope, through the
   * host's child doors (`getChildScope`, `getChildScopeStore`). 401 for
   * nobody; a mint that answers anything but a proof for this binding and operation is refused before
   * the door. That check only catches a mis-wired mint early: the store door is the authority, and it
   * spends the proof once, for this binding, operation, principal and scope, or refuses.
   *
   * Who the store is told the call is for (K-67) is the route's `onBehalf`, else the door's
   * `storeCalls`: the app, or the signed-in person, whom the router verifies. A call with `child`
   * that names nobody is the app's.
   *
   * The mint and the call are made as the same resolved principal, on the same scope. Neither
   * the proof nor the mint's input is answered or logged: the answer is the store's, and the line
   * carries the store call's binding, operation and outcome alone.
   */
  storeCall(c: Context<{ Bindings: E }>, call: DoorStoreCall): Promise<unknown>;
  /**
   * The declared settings for one scope: delivered value, then binding, then default. Read them
   * here and never off `env`: a default rides as a binding every install of a script shares.
   */
  settings(env: E, node: DoorNode): Promise<InstanceAuth['settings']>;
  /**
   * Call another app of the tenant AS the signed-in person (#3161): a peer call carrying a
   * delegated token for `target`, obtained at the issuer from the session's kept refresh token
   * (`refreshTokens`). `target` is an app's slug, or `{ contract }` for a contract this app uses
   * (D-89): the call then reaches the install this one is bound to for it, `operation` names one of
   * the contract's members, and the app this install was bound to is never named in its code. `scope` asks for fewer of the target's keys than were granted. `scopeId` names
   * the scope of the target the call means (D-96, `PeerInvokeOptions.scopeId`). 401 for
   * nobody, or a session that keeps no refresh token (sign in again); 403 when the issuer or the
   * target refuses; 503 when the issuer cannot be reached.
   */
  peerAs<O = unknown>(
    c: Context<{ Bindings: E }>,
    target: PeerTarget,
    operation: string,
    input?: unknown,
    options?: { scope?: readonly string[]; scopeId?: ScopeId; idempotencyKey?: string },
  ): Promise<O>;
  /**
   * The master's half of the MCP chain (#4532, D-96 step 6): what `mountOperations` takes as
   * `mcp.apps`, so `/api/mcp` lists `apps_search` and `apps_call` for the person's other apps.
   * `routes` is this app's own register, read per request; the door adds the `token`: the bearer the
   * person presented at this endpoint, exchanged at this install's own issuer, as this install's own
   * client, for a token naming one route's resource (vertical-auth's `personToken`, kept a minute per
   * bearer and resource by `personTokenCache`). Only the bearer this door verified as the person's own
   * at this MCP endpoint is exchanged, from whichever MCP client holds it, never one with `act`
   * (vertical-auth's `presentedMcpBearer`): a cookie session, a delegated token and a bearer for another
   * audience get no token, and that app answers as unavailable. It admits nobody and grants nothing
   * here: the target decides every call, as it decides one made to it directly.
   */
  mcpApps(routes: DoorMcpAppRoutes<E>): DoorMcpApps<E>;
  /**
   * The signed-in caller bound in this scope, or null for nobody (#3524): who `scope(c)` acts as,
   * without opening a scope. For a route that needs the principal itself, a live feed's subscriber
   * say, and asks no operation.
   */
  caller(c: Context<{ Bindings: E }>): Promise<DoorCaller | null>;
  /**
   * Who the issuer says is signed in, bound here or not, or null (#3524). Resolves nobody to a
   * principal and seats nothing: for accepting an invite, which is how a person comes to be bound.
   */
  subject(c: Context<{ Bindings: E }>): Promise<AuthSubject | null>;
  /**
   * One of the vertical's service accounts on the routed scope (`services`): its principal and a
   * stub acting as it, or null before the scope's provision minted it (#3524). For a public door
   * nobody signed in to.
   */
  service(c: Context<{ Bindings: E }>, role: string, options?: ScopeStubOptions): Promise<{ principal: PrincipalId; scope: ScopeStub } | null>;
  /** The service accounts recorded for a scope, role → principal, or null before its provision minted any. */
  services(env: E, node: DoorNode): Promise<Readonly<Record<string, PrincipalId>> | null>;
  /** Every service account recorded for a scope: what the host is told (`servicePrincipals`). */
  servicePrincipals(env: E, node: DoorNode): Promise<PrincipalId[]>;
  /**
   * The host's live-read surface, or undefined on a host without one (#3524). Subscribe as
   * `caller(c)` or as a `service` principal, never as anyone a request names.
   */
  liveReads(env: E): LiveReadSurface<Request, Response> | undefined;
  /** The routed scope's invite rows and the host's invite verbs, for a vertical's own invite flow (#3524). */
  inviteDesk(c: Context<{ Bindings: E }>): Promise<DoorInviteDesk>;
  /** Spread into `mountPlatformSurface`, so what the platform delivers lands in the directory. */
  platform: DoorHooks<E> &
    Required<Pick<PlatformSurfaceDeps<E>, 'peerClient' | 'pluginSettings'>> &
    Pick<PlatformSurfaceDeps<E>, 'delegatedPeer' | 'erasePerson' | 'loginsOf'> & { seedWorld?: SeedWorldHook<E>; members?: MembersHook<E> };
}

/**
 * How long an open world build reads as still running (25d A): five minutes, past the routes facet's
 * bound (`WORLD_BUILD_TIMEOUT_MS`, a minute) with room for a build run in the script, which has none of
 * its own. After it, an open build is one that never finished.
 */
export const WORLD_BUILD_RUNNING_MS = 5 * 60_000;

/** The waits between tries at closing a completed world build (25d A): three tries in all. */
export const WORLD_BUILD_CLOSE_DELAYS_MS: readonly number[] = [100, 500];

export function workerDoor<E extends object>(deps: WorkerDoorDeps<E>): WorkerDoor<E> {
  const worldBuildRunningMs = deps.worldBuildRunningMs ?? WORLD_BUILD_RUNNING_MS;
  const worldBuildCloseDelaysMs = deps.worldBuildCloseDelaysMs ?? WORLD_BUILD_CLOSE_DELAYS_MS;
  if (deps.worldBuild && (!deps.world || deps.world.build)) {
    throw new Error('workerDoor: worldBuild runs a world\'s build elsewhere, so it goes beside a `world` that names its cast and no build of its own');
  }
  if (deps.people && (deps.invites || deps.inviteLinks || deps.members || deps.join)) {
    throw new Error('workerDoor: an app that takes its people from another app (`people`) owns none, so it names neither `invites`, `inviteLinks`, `members` nor `join`');
  }
  if (deps.people && deps.signUp) {
    throw new Error('workerDoor: an app that takes its people from another app (`people`) owns none, so it opens no `signUp`');
  }
  if (deps.people && deps.delegations) {
    throw new Error("workerDoor: an app that takes its people from another app (`people`) declares the master's delegations there, so it names no `delegations` of its own");
  }
  if (deps.people && deps.mcpDelegations) {
    throw new Error('workerDoor: an app that takes its people from another app (`people`) takes no MCP call made for one of them, so it names no `mcpDelegations`');
  }
  if (deps.signUp && deps.services?.roles.includes(deps.signUp.role)) {
    throw new Error(`workerDoor: signUp gives '${deps.signUp.role}', a service account's role; a person signing up never holds one`);
  }
  if (deps.signUp?.setting !== undefined) {
    const declared = deps.envSpec.find((s) => s.key === deps.signUp!.setting);
    if (!declared) throw new Error(`workerDoor: signUp.setting names '${deps.signUp.setting}', which envSpec does not declare`);
    if (declared.secret) throw new Error(`workerDoor: signUp.setting names '${deps.signUp.setting}', a secret; whether sign-up is open is no secret`);
  }
  if (deps.signUp?.rateSetting !== undefined) {
    const declared = deps.envSpec.find((s) => s.key === deps.signUp!.rateSetting);
    if (!declared) throw new Error(`workerDoor: signUp.rateSetting names '${deps.signUp.rateSetting}', which envSpec does not declare`);
    if (declared.secret) throw new Error(`workerDoor: signUp.rateSetting names '${deps.signUp.rateSetting}', a secret; a rate is no secret`);
    // Only a count is refused where it is written, so a malformed one never reaches a reader as no limit.
    if (declared.kind !== 'count') throw new Error(`workerDoor: signUp.rateSetting names '${deps.signUp.rateSetting}', which is not kind 'count'`);
  }
  const people = deps.people;
  /** K-67: whether a store call naming no `onBehalf` is the signed-in person's on this request's env. */
  const storeCallsPerson = (env: E): boolean => deps.storeCalls?.(env) === 'person';
  /** Whether sessions keep their refresh token: declared (`refreshTokens`), or for a person's store call. */
  const keepsRefresh = (env: E): boolean => deps.refreshTokens === true || storeCallsPerson(env);

  /**
   * `delegation` admits a delegated token on the one channel it names: the `peer` channel for the
   * peer call door, the `mcp` channel for an MCP call made for a person (#4532).
   * `headers` are the request's, where its session is what is being asked about.
   */
  const wiring = (env: E, node: DoorNode, delegation?: { actors: readonly string[]; channels: ['peer'] | ['mcp'] }, headers?: Headers): Promise<InstanceAuth> => {
    const directory = deps.directory(env, node);
    return instanceAuthFor({
      directory,
      scopeId: node.scopeId,
      envSpec: deps.envSpec,
      env: env as unknown as Record<string, unknown>,
      // Wired whenever this door may have kept a token, so logout deletes it even once the switch is
      // off (K-67); whether sign-in keeps a new one is the switch's.
      ...(deps.refreshTokens || deps.storeCalls ? { refreshStore: identityRefreshStore(directory) } : {}),
      ...(deps.refreshTokens || !deps.storeCalls || keepsRefresh(env) ? {} : { keepRefreshTokens: false as const }),
      ...(delegation ? { delegation } : {}),
      ...(headers ? { headers } : {}),
    });
  };

  /** Person tokens for the MCP chain's master half (`mcpApps`), one per bearer and resource for at most a minute. */
  const personTokens = personTokenCache();

  /** This instance's own OIDC client, or null when it signs nobody in at an issuer. */
  const clientOf = (instance: InstanceAuth) =>
    instance.identity?.mode === 'oidc' && instance.identity.issuer && instance.identity.clientId
      ? { issuer: instance.identity.issuer, clientId: instance.identity.clientId, clientSecret: instance.identity.clientSecret ?? '' }
      : null;

  /**
   * Another app's answer to `PEER_CLIENT_OPERATION`, kept per isolate for a minute: a client id
   * changes only when the app's sign-in is reconfigured. A failure is not kept, and throws.
   */
  const clientIds = new Map<string, { clientId: string | null; until: number }>();
  const peerClientIdOf = async (tenantId: TenantId, vertical: PeerTarget, scopeId?: ScopeId): Promise<string | null> => {
    // By scope when one is named (D-96): two scopes of one app may sign people in at two clients.
    const named = scopeId === undefined ? undefined : { scopeId };
    // A contract's key is its own (an app's slug never starts with `@`), and so is the client it reaches.
    const key = `${tenantId}/${peerTargetLabel(vertical)}/${scopeId ?? ''}`;
    const held = clientIds.get(key);
    if (held && held.until > Date.now()) return held.clientId;
    const { clientId } = peerClientAnswer.parse(await peerClient(vertical).invoke(PEER_CLIENT_OPERATION, undefined, named));
    if (clientIds.size >= 1_000) clientIds.clear();
    clientIds.set(key, { clientId, until: Date.now() + PEER_CLIENT_TTL_MS });
    return clientId;
  };

  /** The person contract's door over the tenant's directory and this scope's role verbs. */
  const peopleDeps = (env: E, node: DoorNode, directory: IdentityStub, master: DoorPeople, install?: ScopeId): PeopleDeps => {
    const host = deps.hostFor(env);
    // D-96: a call one install of the master made is answered by that install, and no other.
    const named = install === undefined ? undefined : { scopeId: install };
    return {
      resolve: (login) => peerClient(master.master).invoke(master.resolveOperation, login, named),
      ...(master.profileOperation === undefined
        ? {}
        : {
            profile: (person: PersonProfileInput) => peerClient(master.master).invoke(master.profileOperation!, person, named),
            onProfileUnavailable: (error: unknown) =>
              console.warn(
                JSON.stringify({
                  host: 'door-people-profile-unavailable',
                  ...node,
                  master: master.master,
                  code: errorCodeOf(error) ?? (error instanceof Error ? error.name : typeof error),
                }),
              ),
          }),
      store: identityPeopleStore(directory),
      roles: master.roles,
      bind: (sub, principal) => directory.bindPersona(node.scopeId, sub, principal),
      // K-63: what takes back an admission that raced an erasure of the same person.
      unbind: async (principal) => void (await directory.unbindPrincipal(node.scopeId, principal)),
      // The master decided; seated as a PERSON's role, so a role holding a key reserved to a
      // system principal is refused here whatever the master's mapping says (#2447).
      seat: async (principal, { add, remove }) => {
        const { assignScopeRole, revokeScopeRole } = host;
        if (!assignScopeRole || !revokeScopeRole) {
          throw substratError('unavailable', "this scope host cannot seat a person's roles — redeploy it");
        }
        for (const roleKey of remove) await revokeScopeRole.call(host, node.scopeId, principal, roleKey);
        for (const roleKey of add) await assignScopeRole.call(host, node.scopeId, principal, roleKey, 'person');
      },
      now: () => new Date(),
      ...(master.ttlSeconds === undefined ? {} : { ttlSeconds: master.ttlSeconds }),
      onUnavailable: (error) =>
        console.warn(
          JSON.stringify({
            host: 'door-people-unavailable',
            ...node,
            master: master.master,
            code: errorCodeOf(error) ?? (error instanceof Error ? error.name : typeof error),
          }),
        ),
    };
  };

  /** The issuer this instance's sign-ins name: what the master is told a login comes from. */
  const issuerOf = (instance: InstanceAuth): string | null =>
    authorizationServersOf({ identity: instance.identity, settings: instance.settings })[0] ?? null;

  /** A signed-in person of a dependent, as its master says, or the refusal as a problem. */
  const personOf = async (env: E, node: DoorNode, directory: IdentityStub, instance: InstanceAuth, subject: AuthSubject, master: DoorPeople) => {
    const answer = await admitPerson(peopleDeps(env, node, directory, master), node.scopeId, {
      issuer: issuerOf(instance),
      sub: subject.sub,
      verifiedEmail: verifiedEmailOf(subject),
    });
    if (answer.admitted) return answer.principal;
    if (answer.reason === 'unavailable') {
      throw substratError('unavailable', `'${master.master}', which this app takes its people from, did not answer; retry`);
    }
    if (answer.reason === 'master-conflict') throw substratError('conflict', masterConflictMessage(master.master));
    throw substratError('forbidden', `'${master.master}' does not let this sign-in in here (${answer.reason})`);
  };

  /** The scope this request is for: the routed one, or another of its tenant's the app selected (`sites`). */
  const nodeOf = async (req: Request, env: E, routed = deps.nodeFor(req, env)): Promise<DoorNode> => {
    if (!deps.sites) return routed;
    const byId = scopeId.safeParse(req.headers.get('x-scope'));
    if (byId.success) return { tenantId: routed.tenantId, scopeId: byId.data };
    const site = req.headers.get('x-site');
    if (site) {
      const bySlug = scopeId.safeParse(await deps.directory(env, routed).resolveSiteScope(site));
      if (bySlug.success) return { tenantId: routed.tenantId, scopeId: bySlug.data };
    }
    return routed;
  };

  /**
   * The provider a configuration selects; a refusal is its HTTP status, not a 500. Its message names
   * settings and issuers, so it is logged for the operator and the caller reads a neutral one (#3462).
   */
  const providerOf = (instance: InstanceAuth, node: DoorNode): AuthProvider => {
    try {
      return instance.provider();
    } catch (err) {
      if (!(err instanceof AuthConfigError)) throw err;
      console.error(
        JSON.stringify({ host: 'door-sign-in-unavailable', tenantId: node.tenantId, scopeId: node.scopeId, status: err.status, message: err.message }),
      );
      throw new HTTPException(err.status, { message: SIGN_IN_UNAVAILABLE_DETAIL });
    }
  };
  const authProvider = async (env: E, req: Request): Promise<AuthProvider> => {
    const node = deps.nodeFor(req, env);
    return providerOf(await wiring(env, node, undefined, req.headers), node);
  };

  /**
   * The people who have arrived, per isolate. Arriving is safe to repeat, so this only saves the
   * calls; it is cleared rather than left to grow.
   */
  const arrived = new Set<string>();
  const arrive = async (env: E, node: DoorNode, principal: PrincipalId, subject: AuthSubject, scope: ScopeStub) => {
    const key = `${node.tenantId}/${node.scopeId}/${principal}`;
    if (arrived.has(key)) return;
    if (deps.join) {
      // Not yet a person here: they are signed in, and they join once the issuer vouches.
      if (verifiedEmailOf(subject) === null) return;
      try {
        await deps.join(scope, { display: sessionAnswer(principal, subject).display });
      } catch (err) {
        console.error(
          JSON.stringify({ host: 'door-join-failed', ...node, principal, message: err instanceof Error ? err.message : String(err) }),
        );
        return;
      }
    }
    await deps.hostFor(env).grantSelfShapesLocal(node.scopeId, principal);
    if (arrived.size >= 10_000) arrived.clear();
    arrived.add(key);
  };

  /** The caller's stub, carrying the address the issuer verified (K-61). */
  const scopeFor = (env: E, node: DoorNode, principal: PrincipalId, subject: AuthSubject, options?: ScopeStubOptions) =>
    deps.hostFor(env).getScope(principal, node.tenantId, node.scopeId, { ...options, verifiedEmail: verifiedEmailOf(subject) });

  const callerOf = async (env: E, req: Request) => {
    const routed = deps.nodeFor(req, env);
    const node = await nodeOf(req, env, routed);
    // Sign-in is the routed scope's (`sites`): one login across a tenant's scopes.
    const instance = await wiring(env, routed, undefined, req.headers);
    const place = node.scopeId === routed.scopeId;
    const subject = await providerOf(instance, routed).resolve(req.headers);
    const directory = deps.directory(env, node);
    if (people) {
      // A dependent: the master's answer, never the owner seat or an invite.
      const principal = subject ? await personOf(env, node, directory, instance, subject, people) : null;
      return { node, subject, principal, identity: instance.identity, instance, place };
    }
    let principal = subject ? await directory.resolvePrincipal(node.scopeId, subject.sub) : null;
    if (subject && !principal) {
      principal = deps.admitByAddress === false
        ? await directory.claimOwnerByAddress(node.scopeId, subject.sub, verifiedEmailOf(subject))
        : await admit(env, node, directory, subject);
      // The routed scope's settings: whether sign-up is open is the install's, like its sign-in.
      if (!principal && deps.signUp && signUpOpenOn(deps.signUp, instance.settings)) {
        principal = await signUp(env, node, directory, subject, deps.signUp, signUpLimitOn(deps.signUp, instance.settings));
      }
    }
    return { node, subject, principal, identity: instance.identity, instance, place };
  };

  /**
   * The parameters a link's token rides on in the page a sign-in returns to: an owner claim and a
   * member invite (`ownerClaimPath`, `invitePath`), and `token`, which an app's own link pages use.
   */
  const LINK_PARAMS = ['claim', 'invite', 'token'] as const;

  /**
   * The login callback's redirect, or the no-access page in its place (`noAccessPage`). The
   * session the callback just set is resolved the way any later request resolves it, so the
   * owner's claim by address, an invite and open sign-up all bind here first, and only a person
   * none of them binds gets the page. It carries the callback's cookies, so they are signed in and
   * "Sign out" ends the issuer's session too. Anything that fails while deciding returns the
   * redirect unchanged: this page never stands between anyone and a sign-in.
   */
  const landing = async (env: E, req: Request, res: Response): Promise<Response> => {
    try {
      // A sign-in made to redeem a link (`/?claim=`, `/?invite=`) binds nobody until the page it
      // returns to redeems the token, so it goes back there as before.
      const back = new URL(res.headers.get('location') ?? '/', req.url);
      if (LINK_PARAMS.some((name) => back.searchParams.has(name))) return res;
      const set = (res.headers as unknown as { getSetCookie(): string[] }).getSetCookie();
      const fresh = set.map((c) => c.split(';', 1)[0]!).filter((pair) => !pair.endsWith('='));
      if (fresh.length === 0) return res;
      const headers = new Headers(req.headers);
      headers.set('cookie', fresh.join('; '));
      const { node, subject, principal } = await callerOf(env, new Request(req.url, { headers }));
      if (!subject || principal) return res;
      const seat = await deps.directory(env, node).ownerSeat(node.scopeId);
      const { display, email } = sessionAnswer('', subject);
      const returnTo = res.headers.get('location') ?? '/';
      return noAccessPage(
        {
          display,
          ...(email ? { email } : {}),
          ...(seat.state === 'unclaimed'
            ? { seat: seat.addressReserved ? ('reserved' as const) : seat.firstSignIn?.open ? ('open' as const) : ('unclaimed' as const) }
            : {}),
          returnTo: returnTo.startsWith('/') && !returnTo.startsWith('//') ? returnTo : '/',
        },
        set,
      );
    } catch (err) {
      console.error(JSON.stringify({ host: 'door-landing-failed', message: err instanceof Error ? err.message : String(err) }));
      return res;
    }
  };

  /**
   * Someone signed in and bound to nobody here, admitted by the address their issuer verified: as
   * the owner, when a manager provisioned this tenant for that address (#3202), or by an open
   * member invite naming it (K-61 phase 3). Null for everybody else, who is answered as before. A second first request racing this one can lose the invite's single use to it, so a
   * refusal asks the directory once more: the winner's binding is theirs too.
   */
  const admit = async (env: E, node: DoorNode, directory: IdentityStub, subject: AuthSubject): Promise<string | null> => {
    const email = verifiedEmailOf(subject);
    if (email === null) return null;
    const owner = await directory.claimOwnerByAddress(node.scopeId, subject.sub, email);
    if (owner) {
      console.log(JSON.stringify({ host: 'door-owner-claimed', ...node, principal: owner }));
      return owner;
    }
    const host = deps.hostFor(env);
    const { principal, contested } = await admitByAddress(
      { directory, exchangeById: (id) => host.exchangeBecomeLinkById(node.tenantId, node.scopeId, id, MEMBER_INVITE_LABEL) },
      node.scopeId,
      subject.sub,
      email,
    );
    if (principal) {
      console.log(JSON.stringify({ host: 'door-admitted', ...node, principal }));
      return principal;
    }
    // Only a refused exchange or bind can mean a racing request bound them meanwhile.
    return contested ? directory.resolvePrincipal(node.scopeId, subject.sub) : null;
  };

  /**
   * Open sign-up (#3378): someone signed in whom nothing else admitted, with a verified address, if
   * `open.admits` agrees (asked before anything is written), as a new principal holding `open.role`,
   * then the record `open.record` makes for them, then bound.
   * Bound last, so a refusal or a throw on the way leaves nobody signed in as a half-made newcomer;
   * the role given on the way is taken back. Null for an unverified address and for a record
   * somebody already holds a shape on.
   */
  const signUp = async (env: E, node: DoorNode, directory: IdentityStub, subject: AuthSubject, open: DoorSignUp, limit: number | null): Promise<string | null> => {
    if (verifiedEmailOf(subject) === null) return null;
    // A limit of 0 admits nobody, and asks nothing of the scope or the directory.
    if (limit === 0) return null;
    const host = deps.hostFor(env);
    const { assignScopeRole, revokeScopeRole, grantSignUpShapesLocal } = host;
    if (!assignScopeRole || !revokeScopeRole || (open.record && !grantSignUpShapesLocal)) {
      throw substratError('unavailable', 'this scope host cannot seat a newcomer — redeploy it');
    }
    const newcomer = principalId.parse(ulid());
    // Before anything is written for them: a refusal, the common answer to a stranger, leaves no row
    // (a revoked role is a tombstone, so seating first grew the scope by one per refused request).
    if (open.admits) {
      try {
        await open.admits(await scopeFor(env, node, newcomer, subject));
      } catch (err) {
        const code = errorCodeOf(err);
        if (code !== 'permission_denied' && code !== 'forbidden') throw err;
        console.log(JSON.stringify({ host: 'door-sign-up-not-admitted', ...node }));
        return null;
      }
    }
    // After `admits`, so a stranger it refuses spends none of the install's minute; before the first write.
    if (limit !== null && !(await directory.takeSignUp(node.scopeId, limit))) {
      console.log(JSON.stringify({ host: 'door-sign-up-rate-limited', ...node, limit }));
      return null;
    }
    let admitted = false;
    try {
      // A person's door, so a role holding a key reserved to a system principal is refused (#2430).
      await assignScopeRole.call(host, node.scopeId, newcomer, open.role, 'person');
      if (open.record) {
        const record = entityRef.parse(await open.record(await scopeFor(env, node, newcomer, subject)));
        if (!(await grantSignUpShapesLocal!.call(host, node.scopeId, newcomer, record))) {
          console.error(JSON.stringify({ host: 'door-sign-up-record-held', ...node, entityType: record.entityType, entityId: record.entityId }));
          return null;
        }
      }
      const bound = await directory.bindNewcomer(node.scopeId, subject.sub, newcomer);
      admitted = bound === newcomer;
      if (admitted) console.log(JSON.stringify({ host: 'door-signed-up', ...node, principal: newcomer, role: open.role }));
      return bound;
    } finally {
      if (!admitted) {
        await revokeScopeRole.call(host, node.scopeId, newcomer, open.role).catch((err: unknown) =>
          console.error(JSON.stringify({ host: 'door-sign-up-unwind-failed', ...node, principal: newcomer, message: err instanceof Error ? err.message : String(err) })),
        );
      }
    }
  };

  /** The caller, bound here, with their stub — 401 for nobody. */
  const signedIn = async (c: Context<{ Bindings: E }>, options?: ScopeStubOptions) => {
    const { node, subject, principal, instance } = await callerOf(c.env, c.req.raw);
    if (!principal || !subject) throw new HTTPException(401, { message: 'unauthorized' });
    const who = principalId.parse(principal);
    return { node, subject, principal: who, instance, scope: await scopeFor(c.env, node, who, subject, options) };
  };
  /** A failure to obtain a token for the person, as the error the route answers. Names the step and the issuer's code, never a token. */
  const tokenFailure = (err: unknown): never => {
    if (!(err instanceof DelegatedTokenError)) throw err;
    throw substratError(err.kind === 'reauth' ? 'unauthenticated' : err.kind === 'refused' ? 'forbidden' : 'unavailable', err.message);
  };
  /** K-67: the signed-in session's own live token at this app's issuer, for `storeCall`'s `onBehalf: 'session'`. */
  const sessionTokenOf = async (env: E, node: DoorNode, subject: AuthSubject, instance: InstanceAuth): Promise<string> => {
    // The route's wiring, not the caller's request: an internal error, never one read from the sentence.
    if (!keepsRefresh(env)) throw substratError('internal', "workerDoor: storeCall's onBehalf 'session' needs `refreshTokens: true`, or no session keeps what it needs");
    if (!subject.sid) throw substratError('unauthenticated', 'sign in again to make this call as yourself');
    const own = clientOf(instance);
    if (!own) throw substratError('forbidden', 'this app signs nobody in at an issuer, so it cannot make a call as a person');
    try {
      return (await sessionToken({ ...own, store: identityRefreshStore(deps.directory(env, node)), fetch: globalFetch }, { sid: subject.sid })).token;
    } catch (err) {
      return tokenFailure(err);
    }
  };
  /**
   * K-67 (#4144): the bearer a caller with no session here presented, when the bearer door recorded it
   * as issued to this instance's own client by its issuer, with no `act`. Handed to the store door as
   * it came, never copied onto anything a route or a line can read; the router verifies it again.
   */
  const presentedBearerOf = (subject: AuthSubject, own: { issuer: string; clientId: string }): { token: string } | undefined => {
    const presented = presentedPersonToken(subject);
    if (!presented || subject.delegation || presented.issuer !== own.issuer || presented.clientId !== own.clientId) return undefined;
    return { token: presented.token };
  };
  /** Who a child door is asked for: the routed scope, which the host holds to be the parent, and the caller. */
  const childCaller = (node: DoorNode, principal: PrincipalId): ChildScopeCaller => ({ parentScopeId: node.scopeId, actor: { kind: 'person', principal } });
  /** The caller's stub on a child of `node`'s scope, through the host's child door (#2995). */
  const childStub = (env: E, node: DoorNode, principal: PrincipalId, subject: AuthSubject, child: ScopeId, options?: ScopeStubOptions) => {
    const host = deps.hostFor(env);
    if (!host.getChildScope) throw substratError('unavailable', 'this scope host reaches no child scope (ScopeHost.getChildScope)');
    return host.getChildScope(childCaller(node, principal), node.tenantId, child, { ...options, verifiedEmail: verifiedEmailOf(subject) });
  };
  /** K-64's common store call as the caller, once they have arrived as `scope` has them arrive (#3378). */
  const storeCallOf = async (c: Context<{ Bindings: E }>, call: DoorStoreCall): Promise<unknown> => {
    // One resolution: the mint and the call are made as this principal, on this scope.
    const { node, subject, principal, instance, scope } = await signedIn(c);
    await arrive(c.env, node, principal, subject, scope);
    // K-67: who the call is for. A route's own word wins; naming none, the door's `storeCalls` decides.
    // A session here makes it with its own live token; a bearer caller (#4144) with the very token it
    // presented, when the bearer door verified it as one the router takes for the person. Anyone else
    // (a session from before, a delegated or another client's bearer) or an instance with no issuer of
    // its own has no person the door can name, so its call stays the app's, as before.
    // Nor has a child's: the router takes no person into a child's store.
    const own = storeCallsPerson(c.env) && call.child === undefined ? clientOf(instance) : null;
    const presented = own && !subject.sid ? presentedBearerOf(subject, own) : undefined;
    const asked = call.onBehalf ?? (own && subject.sid ? 'session' : presented ? presented : 'app');
    // The person's own token first, so a session that must sign in again mints nothing.
    const onBehalf = asked === 'session' ? { token: await sessionTokenOf(c.env, node, subject, instance) } : asked === 'app' ? undefined : asked;
    // #2995: in a child of the routed scope when the route names one. The host judges the link, before the mint.
    const child = call.child === undefined ? undefined : scopeId.parse(call.child);
    const target = child ? await childStub(c.env, node, principal, subject, child) : scope;
    // Check and mint: the vertical's operation, in a transaction of its own that commits first.
    const minted = (await target.invoke(call.mint, call.mintInput)) as { proof?: unknown; binding?: unknown; operation?: unknown } | null;
    if (!minted || !isStoreProofShape(minted.proof) || minted.binding !== call.binding || minted.operation !== call.operation) {
      throw substratError(
        'internal',
        `'${call.mint}' did not answer a store proof for '${call.operation}' on ${call.binding}: a mint operation returns what ctx.storeProof('${call.binding}', '${call.operation}') returned`,
      );
    }
    // Call: the host's store door, on the same scope, as the same caller. It is the authority: it
    // spends the proof once, or refuses. The proof is handed to it and to nothing else.
    const host = deps.hostFor(c.env);
    if (child) {
      if (!host.getChildScopeStore) throw substratError('unavailable', "this scope host reaches no child's store (ScopeHost.getChildScopeStore)");
      const store = await host.getChildScopeStore(childCaller(node, principal), node.tenantId, child, call.binding, onBehalf ? { onBehalf } : undefined);
      return store.invoke(call.operation, call.input, minted.proof);
    }
    if (!host.getScopeStore) throw substratError('unavailable', 'this scope host reaches no scope store (ScopeHost.getScopeStore)');
    // K-67: options only for a person's call, so a call without a token reaches the door exactly as before.
    const store = onBehalf
      ? await host.getScopeStore(principal, node.tenantId, node.scopeId, call.binding, { onBehalf })
      : await host.getScopeStore(principal, node.tenantId, node.scopeId, call.binding);
    return store.invoke(call.operation, call.input, minted.proof);
  };
  /** The caller's files, once they have arrived as `scope` has them arrive (#3139). */
  const attachmentsOf = async (c: Context<{ Bindings: E }>, reached: { scopeId?: string } = {}): Promise<ScopeAttachments> => {
    const { node, subject, principal, scope } = await signedIn(c);
    reached.scopeId = node.scopeId;
    await arrive(c.env, node, principal, subject, scope);
    const host = deps.hostFor(c.env);
    if (!host.attachments) throw substratError('unavailable', 'this scope host serves no files (ScopeHost.attachments)');
    return host.attachments(principal, node.tenantId, node.scopeId);
  };



  /**
   * The clients a delegated token from `vertical` may name as its actor: its own, asked of it. A
   * failure is the operator's line and fails closed: `conflict` when the platform cannot pick which
   * instance to ask, `unavailable` for anything else.
   */
  const actorsOf = async (
    node: DoorNode,
    vertical: string,
    host: string,
    named: Record<string, string>,
    /** D-96: the install to ask, when the call was made by one; absent, the one a call by name reaches. */
    install?: ScopeId,
  ): Promise<{ actors: string[] } | { refused: 'conflict' | 'unavailable' }> => {
    try {
      const clientId = await peerClientIdOf(node.tenantId, vertical, install);
      return { actors: clientId === null ? [] : [clientId] };
    } catch (err) {
      const code = errorCodeOf(err);
      console.error(JSON.stringify({ host, ...node, ...named, code: code ?? (err instanceof Error ? err.name : typeof err) }));
      return { refused: code === 'conflict' ? 'conflict' : 'unavailable' };
    }
  };

  /**
   * A peer call made for a person (#3161): admitted only from the master, with a token the
   * issuer minted for THIS app on the `peer` channel whose actor is the master's own client.
   * That client id is asked of the master itself, and only for a call the master made: a call
   * from any other app is refused as `not-master` before anything is read. A master that does
   * not say which client it is fails closed, as `unavailable`.
   */
  const delegatedPeer = (master: DoorPeople): NonNullable<PlatformSurfaceDeps<E>['delegatedPeer']> =>
    async (env, node, caller, token, facts) => {
      // A push pinned to the tenant registers `<tenantSlug>/<slug>`: the same master, spelled as
      // `substrat.calls` and the peer door spell it.
      const callerVertical = samePeerVertical(caller.vertical, master.master, caller.tenantSlug ?? null) ? master.master : caller.vertical;
      // This version's own declaration caps the call (#3161), before the token is read.
      const ceiling = peerDelegationCeiling(master.delegations, master.master);
      // D-89 part C: a contract this app offers delegates its keys to the master's install bound here for
      // it, as `bound`: the scope host counts them only once it finds that install's live marker.
      const throughContracts = contractDelegations([...master.delegations, ...offerDelegations(master.delegations, deps.offers ?? [])]);
      if (callerVertical === master.master && ceiling === null && throughContracts.length === 0) return { admitted: false, reason: 'token-refused' };
      let actors: string[] = [];
      if (callerVertical === master.master) {
        const asked = await actorsOf(node, master.master, 'door-master-client-unavailable', { master: master.master }, caller.scope);
        // A conflict is the platform unable to pick the master's instance (#3436), not an outage.
        if ('refused' in asked) return { admitted: false, reason: asked.refused === 'conflict' ? 'master-conflict' : 'unavailable' };
        actors = asked.actors;
      }
      const instance = await wiring(env, node, { actors, channels: ['peer'] });
      const provider = providerOf(instance, node);
      // D-96: the install that made the call answers who the person is, and its answer is kept for its calls alone.
      const answer = await admitDelegated(peopleDeps(env, node, deps.directory(env, node), master, caller.scope), node.scopeId, { token, callerVertical, install: caller.scope }, {
        master: master.master,
        issuer: issuerOf(instance),
        verify: async (t) => (provider.resolveOnBehalf ? provider.resolveOnBehalf(t) : null),
      });
      // Admitted only from the master, whose entry or contract was found above.
      if (!answer.admitted) return answer;
      const bound = throughContracts
        .map((c) => ({ contract: c.contract, keys: answer.scope.filter((k) => c.keys.has(k)) }))
        .filter((c) => c.keys.length > 0);
      return {
        ...answer,
        scope: ceiling === null ? [] : answer.scope.filter((k) => ceiling.has(k)),
        ...(bound.length > 0 ? { bound } : {}),
        ...(facts?.boundHost === true || facts?.oneOwner === true ? {} : { readOnly: true as const }),
      };
    };

  /**
   * A peer call made for a person of an app that owns its people (D-96): admitted from an app its
   * `delegations` name, with a token the issuer minted for THIS app whose actor is that app's own
   * client, for a login this directory already binds. The read of the binding claims no seat, and
   * nothing is admitted or written. Read-only whatever the keys, as {@link WorkerDoorDeps.delegations}
   * says, unless the router says one owner holds the caller's app and this one (`facts.oneOwner`):
   * then the call may write, within the same keys (D-96).
   */
  const delegatedToOwner = (delegations: DoorPeople['delegations']): NonNullable<PlatformSurfaceDeps<E>['delegatedPeer']> =>
    async (env, node, caller, token, facts) => {
      // The entry's own spelling, for a caller pushed pinned to the tenant, as above.
      const actor = delegations.find((d) => d.actor !== undefined && samePeerVertical(caller.vertical, d.actor, caller.tenantSlug ?? null))?.actor;
      const ceiling = actor === undefined ? null : peerDelegationCeiling(delegations, actor);
      // D-89 (row 14): an entry naming a contract delegates to whichever install a tenant bound here for it.
      // The door cannot read the bindings; it hands the keys on as `bound`, and the scope host counts them
      // only once it finds this caller's install bound for that contract (`delegationThroughBindings`).
      const throughContracts = contractDelegations(delegations);
      if (ceiling === null && throughContracts.length === 0) return { admitted: false, reason: 'not-delegated' };
      // The client to verify the token's actor against: the named app's, or, for a contract, the calling install's own.
      const asked = actor !== undefined
        ? await actorsOf(node, actor, 'door-caller-client-unavailable', { caller: actor })
        : await actorsOf(node, caller.vertical, 'door-caller-client-unavailable', { caller: caller.vertical }, caller.scope);
      if ('refused' in asked) return { admitted: false, reason: asked.refused === 'conflict' ? 'caller-conflict' : 'unavailable' };
      const provider = providerOf(await wiring(env, node, { actors: asked.actors, channels: ['peer'] }), node);
      const subject = provider.resolveOnBehalf ? await provider.resolveOnBehalf(token) : null;
      if (!subject?.delegation) return { admitted: false, reason: 'token-refused' };
      const principal = await deps.directory(env, node).boundPrincipal(node.scopeId, subject.sub);
      if (principal === null) return { admitted: false, reason: 'unknown' };
      const delegated = subject.delegation.scope;
      const bound = throughContracts
        .map((c) => ({ contract: c.contract, keys: delegated.filter((k) => c.keys.has(k)) }))
        .filter((c) => c.keys.length > 0);
      return {
        admitted: true,
        principal: principalId.parse(principal),
        scope: ceiling === null ? [] : delegated.filter((k) => ceiling.has(k)),
        ...(bound.length > 0 ? { bound } : {}),
        actor: subject.delegation.actor,
        ...(facts?.oneOwner === true ? {} : { readOnly: true as const }),
      };
    };

  /**
   * #4532 (D-96): the entries naming an app that may call this app's MCP endpoint for a person, as
   * this version declares them. Absent channels are `mcp` alone (contracts' `channelsOf`).
   */
  const mcpEntries = (deps.mcpDelegations ?? []).filter(
    (d): d is typeof d & { actor: string } => d.actor !== undefined && channelsOf({ channels: d.channels as never }).includes('mcp'),
  );

  /**
   * A call another app makes to this app's MCP endpoint for a person (#4532), on the endpoint's
   * channel. Each declared app is asked which client it is; the token must have been minted by this
   * install's issuer for this endpoint with one of those clients as its actor (the verifier's whole
   * delegated-token check). The person is the one this directory already binds the login to, and the
   * keys are the token's within what this version declares for that app. Anything else is 401, or 403
   * for a person this app does not know; nothing is admitted, seated, joined or written.
   */
  const mcpDelegatedScope = async (c: Context<{ Bindings: E }>, channel: McpChannel, options?: ScopeStubOptions): Promise<ScopeStub> => {
    const env = c.env;
    const req = c.req.raw;
    // The routed scope alone: the token's audience is this endpoint, so no header selects another (`sites`).
    const node = deps.nodeFor(req, env);
    const appOfClient = new Map<string, string | null>();
    for (const app of new Set(mcpEntries.map((d) => d.actor))) {
      const asked = await actorsOf(node, app, 'door-mcp-actor-client-unavailable', { actor: app });
      if ('refused' in asked) continue;
      // Two apps answering one client cannot be told apart, so that client acts for neither.
      for (const id of asked.actors) appOfClient.set(id, appOfClient.has(id) && appOfClient.get(id) !== app ? null : app);
    }
    const actors = [...appOfClient].flatMap(([id, app]) => (app === null ? [] : [id]));
    const instance = await wiring(env, node, { actors, channels: ['mcp'] }, req.headers);
    const subject = await providerOf(instance, node).resolve(req.headers, c.req.url, { delegated: channel });
    const app = subject?.delegation ? appOfClient.get(subject.delegation.actor) : undefined;
    if (!subject?.delegation || typeof app !== 'string') throw new HTTPException(401, { message: 'unauthorized' });
    const principal = await deps.directory(env, node).boundPrincipal(node.scopeId, subject.sub);
    if (principal === null) {
      console.log(JSON.stringify({ host: 'door-mcp-delegated-unknown', ...node, actor: app }));
      throw substratError('forbidden', 'this person is not known to this app, so no app may call it for them');
    }
    // This version's declaration caps the call (D-96), whatever the token's scope says.
    const declared = mcpEntries.filter((d) => d.actor === app);
    const given = subject.delegation;
    const delegation = declared.some((d) => d.permissions === 'own')
      ? given
      : (() => {
          const keys = new Set(declared.flatMap((d) => (d.permissions === 'own' ? [] : d.permissions)));
          return {
            actor: given.actor,
            scope: given.ownKeys ? [...keys] : given.scope.filter((k) => keys.has(k)),
            ...(given.client === undefined ? {} : { client: given.client }),
          };
        })();
    return scopeFor(env, node, principalId.parse(principal), subject, {
      ...options,
      ...mcpScopeOptions(c, { delegation, ...(subject.client === undefined ? {} : { client: subject.client }) }),
    });
  };

  /**
   * Seat the world in a seeded preview (#3108). A persona is linked in this tenant's identity
   * directory, which a sign-in reads, and seated as a principal derived from the scope and its
   * `sub`: every push binds a new script whose directory starts empty while the scope's data is
   * carried, so the same persona must come back as the same principal. The role goes through the
   * person's door, so a role holding a key reserved to a system principal is refused (#2430).
   */
  const seedWorld = (world: SeedWorld): SeedWorldHook<E> => ({
    personas: world.personas
      .filter((p) => !p.elsewhere)
      .map((p) => ({ sub: p.sub, name: p.name, email: p.email, ...(p.role ? { role: p.role } : {}), ...(p.note ? { note: p.note } : {}) })),
    seat: async (env, b) => {
      const directory = deps.directory(env, b);
      const host = deps.hostFor(env);
      const { assignScopeRole, grantEntityShapeLocal } = host;
      if (!assignScopeRole || !grantEntityShapeLocal) {
        throw new HTTPException(501, { message: 'this deployment cannot seat a sample world — redeploy it' });
      }
      // Built once per scope's data. The platform says when the scope is new; a scope it reuses
      // is built too while none of the world's role holders holds a role in it yet, as a preview
      // created before it was first seeded has none. Read before seating, which gives them one.
      //
      // A build is not idempotent, and the people are seated before it runs, so their roles alone
      // cannot tell a completed build from one still running or one that never finished (an attempt
      // whose answer was lost, a push racing this one). A host that keeps the scope's world-build
      // marker says which: it is opened before anyone is seated and closed once the build completes,
      // so an open one is refused, as running while it is younger than its bound and as never
      // finished after, and a scope whose people are seated with none open was built. A host without
      // it refuses a build asked over seated people, the most the roles can say. A host with it, asked to
      // build over seated people with none open, only seats them: a build completed there.
      //
      // `keepWorld` is the way past a build that never finished, for a scope whose data must stay (a named
      // environment): the open build is closed by its own instant and nothing is built, so every record
      // stays as it is. A build still within its bound is refused as running even so. It keeps only what
      // a build left. On a new scope (`build`) it is ignored, and the world is built as on any. On a scope
      // that is not new with no build open there is nothing to keep, so it is refused before anything is
      // seated, built or changed (`WORLD_BUILD_NONE`): it never seeds a scope that was never seeded. And a
      // build open with none of the world's people seated never reached its records, since a seating
      // seats everyone before it builds: there is no world to keep, so it is built under a key of its own
      // rather than people seated over an unbuilt one.
      //
      // The build in this script has no bound of its own: one running past `worldBuildRunningMs` is read
      // by the next seating as never finished.
      const marker = host.worldBuildOpenedAtLocal && host.openWorldBuildLocal && host.closeWorldBuildLocal
        ? { read: host.worldBuildOpenedAtLocal, open: host.openWorldBuildLocal, close: host.closeWorldBuildLocal }
        : null;
      const isRunning = (opened: string) => Date.now() - Date.parse(opened) < worldBuildRunningMs;
      const openRefusal = (opened: string) =>
        isRunning(opened)
          ? substratError(
              'conflict',
              `seed world: a build of the sample world began in scope ${b.scopeId} at ${opened} and is still running ` +
                '(another seating, such as a push racing this one): seat it again once that build has finished',
              { reason: WORLD_BUILD_RUNNING },
            )
          : substratError(
              'conflict',
              `seed world: a build of the sample world began in scope ${b.scopeId} at ${opened} and never finished, so the ` +
                'scope may hold part of it. It is not built again over it',
              { reason: WORLD_BUILD_FAILED },
            );
      const closeBuild = async (at: string) => {
        for (let attempt = 0; ; attempt++) {
          try {
            await marker!.close.call(host, b.scopeId, at);
            return;
          } catch (e) {
            if (attempt >= worldBuildCloseDelaysMs.length) {
              throw substratError(
                'unavailable',
                `seed world: the sample world in scope ${b.scopeId} was built, and recording that failed ` +
                  `(${e instanceof Error ? e.message : String(e)}), so a later seating reads it as never finished`,
              );
            }
            await new Promise((r) => setTimeout(r, worldBuildCloseDelaysMs[attempt]));
          }
        }
      };
      /** Whether `keepWorld` closed a build left open here, which is all it keeps. */
      let kept = false;
      const leftOpen = marker ? await marker.read.call(host, b.scopeId) : null;
      if (leftOpen !== null) {
        if (!b.keepWorld || isRunning(leftOpen)) throw openRefusal(leftOpen);
        await closeBuild(leftOpen); // kept as it stands: closed by its own instant, and nothing built
        kept = true;
      } else if (b.keepWorld && !b.build) {
        throw substratError(
          'conflict',
          `seed world: keepWorld keeps a world build left open in scope ${b.scopeId}, and ` +
            (marker ? 'none is open there' : 'this host records no world build to keep') +
            ', so nothing was seated, built or changed. Push without it',
          { reason: WORLD_BUILD_NONE },
        );
      }
      let build = b.build && !kept;
      const holders = world.personas.filter((p) => p.role && !p.elsewhere && !p.invited);
      const anyHeld = async () =>
        holders.length > 0 && !!host.hasScopeRoleLocal &&
        (
          await Promise.all(
            holders.map(async (p) => host.hasScopeRoleLocal!(b.tenantId, b.scopeId, await personaPrincipal(b.scopeId, p.sub))),
          )
        ).some(Boolean);
      if (holders.length > 0 && host.hasScopeRoleLocal) {
        const held = await anyHeld();
        // Seated people read as a completed build only while no build is open: a seating racing this one
        // may have opened one and seated its people since the read above, and its build may still run.
        // Asked again now, after the roles, for a build asked over them and the ordinary reuse alike.
        if (held && marker) {
          const openNow = await marker.read.call(host, b.scopeId);
          if (openNow !== null) throw openRefusal(openNow);
        }
        // The build kept never seated anyone, so it never built: nothing of the world is here to keep.
        if (kept && !held) {
          kept = false;
          build = true;
        }
        if (build && held && marker) {
          build = false; // seated with no build open: a build completed here, so only the people are seated again
        } else if (build && held) {
          throw substratError(
            'conflict',
            `seed world: scope ${b.scopeId} was asked to build its sample world, and its people are already seated, so an ` +
              'earlier seating got that far and what it built is unknown. It is not built again over it',
            { reason: WORLD_BUILD_FAILED },
          );
        }
        if (!b.build && !kept) build = !held;
      }
      let opened: string | null = null;
      if (build && marker) {
        const at = new Date().toISOString();
        if (!(await marker.open.call(host, b.scopeId, at))) throw openRefusal((await marker.read.call(host, b.scopeId)) ?? at);
        opened = at;
        // A seating racing this one may have opened, built and closed between the read above and this
        // open: its people are seated now, so this one closes what it opened and only seats them.
        if (await anyHeld()) {
          await closeBuild(at);
          opened = null;
          build = false;
        }
      }
      try {
        await seatWorldWith(
          {
            resolve: async (sub) => {
              const bound = await directory.boundPrincipal(b.scopeId, sub);
              return bound ? principalId.parse(bound) : null;
            },
            principalFor: (sub) => personaPrincipal(b.scopeId, sub),
            seat: async (persona, principal) => {
              if (persona.role) await assignScopeRole.call(host, b.scopeId, principal, persona.role, 'person');
              await directory.bindPersona(b.scopeId, persona.sub, principal);
            },
            grantShape: ({ principal, entity, permissions }) => grantEntityShapeLocal.call(host, b.scopeId, principal, entity, permissions),
            invoke: async (persona, principal, operation, input) =>
              (await host.getScope(principal, b.tenantId, b.scopeId, { verifiedEmail: persona.email })).invoke(operation, input),
          },
          { world: deps.worldBuild ? { personas: world.personas, build: deps.worldBuild({ tenantId: b.tenantId, scopeId: b.scopeId }) } : world, build },
        );
      } catch (e) {
        if (!build) throw e;
        // Thrown, or past the routes facet's bound: the scope may hold part of the world, and its
        // people are seated, so a later seating would read it as built. Said as itself, so the
        // platform does not retry it as a blip and discards the preview instead.
        throw substratError(
          'conflict',
          `seed world: building the sample world in scope ${b.scopeId} did not finish (${e instanceof Error ? e.message : String(e)}), ` +
            'so the scope may hold part of it',
          { reason: WORLD_BUILD_FAILED },
        );
      }
      // The build completed: closed, so the next seating reads it as built. Left open by a throw above.
      if (opened !== null) await closeBuild(opened);
    },
  });

  /**
   * The service accounts recorded for a scope (`services`), role → principal, or null when none are.
   * A record that is not an object of principals is read as none, as a scope not yet provisioned is:
   * the next reconcile mints what is missing.
   */
  const servicesOf = async (env: E, node: DoorNode): Promise<Record<string, PrincipalId> | null> => {
    if (!deps.services) return null;
    const raw = (await deps.directory(env, node).getScopeConfig(node.scopeId))[deps.services.record];
    if (!raw) return null;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return null;
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
    const out: Record<string, PrincipalId> = {};
    for (const [role, value] of Object.entries(parsed)) {
      const id = principalId.safeParse(value);
      if (!id.success) return null;
      out[role] = id.data;
    }
    return out;
  };

  /** The service roles that exist on the scope's type (#2993). */
  const serviceRolesAt = async (env: E, node: DoorNode, services: DoorServices): Promise<readonly string[]> => {
    const host = deps.hostFor(env);
    const has = host.scopeTypeHasRole;
    if (!has) return services.roles;
    return (await Promise.all(services.roles.map(async (role) => ((await has.call(host, node.scopeId, role)) ? [role] : [])))).flat();
  };

  /**
   * Mint the service accounts a scope is missing, record them, then give each its role (#3524).
   * Recorded FIRST: the directory and the scope are two stores, and a principal granted with no
   * record would hold its key forever while a retry, finding nothing, minted another. A role
   * granted again is a no-op, so every recorded one is granted on every pass.
   *
   * Only the roles the scope's type has (#2993): a role the app declares on other scope types only
   * does not exist here, and seating it is refused, which failed the whole provision and every
   * reconcile of such a scope. Its account is neither minted nor seated here; a recorded one is kept.
   */
  const mintServices = async (env: E, node: DoorNode, services: DoorServices): Promise<void> => {
    const host = deps.hostFor(env);
    if (!host.assignScopeRole) throw substratError('unavailable', 'this scope host cannot seat a service account — redeploy it');
    const roles = await serviceRolesAt(env, node, services);
    const existing = (await servicesOf(env, node)) ?? {};
    const missing = roles.filter((role) => !existing[role]);
    const all = { ...existing, ...Object.fromEntries(missing.map((role) => [role, principalId.parse(ulid())])) };
    if (missing.length > 0) {
      await deps.directory(env, node).setScopeConfig(node.scopeId, [{ key: services.record, value: JSON.stringify(all) }]);
    }
    for (const role of roles) await host.assignScopeRole(node.scopeId, all[role]!, role);
  };

  /**
   * The service accounts of a copy (#4322), whose data holds its source's seats while this version's
   * directory starts empty: the source's record, so the copy acts as the principals its data names.
   * Only a role the source has no account for is minted, as a promote's reconcile would, derived so
   * every push of the copy finds the same one. A seat the source revoked stays revoked. A source that
   * could not say which it has (`accounts` null) gives the copy nothing new: a principal minted beside
   * one it does have could hold a role that one lost.
   */
  const carryServices = async (env: E, body: CarryServiceAccountsBody, services: DoorServices): Promise<CarriedServiceAccounts> => {
    const host = deps.hostFor(env);
    if (!host.seatCopyScopeRole) throw substratError('unavailable', 'this scope host cannot seat a copy\'s service account — redeploy it');
    const roles = await serviceRolesAt(env, body, services);
    const existing = (await servicesOf(env, body)) ?? {};
    const all: Record<string, PrincipalId> = { ...body.accounts, ...existing };
    if (body.accounts) for (const role of roles) all[role] ??= await copyServicePrincipal(body.scopeId, role);
    if (Object.keys(all).some((role) => !existing[role])) {
      await deps.directory(env, body).setScopeConfig(body.scopeId, [{ key: services.record, value: JSON.stringify(all) }]);
    }
    for (const role of roles) if (all[role]) await host.seatCopyScopeRole(body.scopeId, all[role], role);
    return { missing: roles.filter((role) => !all[role]) };
  };

  /** The host's invite-link verb, or a refusal naming it: a host without it was deployed before #1686. */
  const linkVerb = <K extends keyof InviteLinkHost>(env: E, verb: K): NonNullable<InviteLinkHost[K]> => {
    const host = deps.hostFor(env);
    const fn = host[verb];
    if (typeof fn !== 'function') throw substratError('unavailable', `this scope host has no ${verb}, which invite links need — redeploy it`);
    return fn.bind(host) as NonNullable<InviteLinkHost[K]>;
  };

  /** `mountInviteRoutes` over this door: its node, its host, its sign-in, and the vertical's gate. */
  const mountInviteLinks = (app: Hono<{ Bindings: E }>, links: DoorInviteLinks) =>
    mountInviteRoutes(app, {
      nodeFor: nodeOf,
      requireAdmin: async (c) => {
        const { principal, scope } = await signedIn(c);
        if (!(await links.admits(scope))) throw new HTTPException(403, { message: 'only an admin can manage invites' });
        return { principal };
      },
      roles: links.roles,
      directory: deps.directory,
      assignScopeRoleBounded: (env, node, caller, assignee, roleKey) =>
        deps.hostFor(env).assignScopeRoleBounded(node.tenantId, node.scopeId, caller, assignee, roleKey),
      revokeScopeRole: async (env, scopeId, principal, roleKey) => {
        const host = deps.hostFor(env);
        if (!host.revokeScopeRole) throw substratError('unavailable', 'this scope host has no revokeScopeRole, which invite links need — redeploy it');
        return host.revokeScopeRole(scopeId, principal, roleKey);
      },
      revokeScopeRolesBounded: (env, node, caller, principal) =>
        deps.hostFor(env).revokeScopeRolesBounded(node.tenantId, node.scopeId, caller, principal),
      // The invite's link is a `become` capability in the scope (#1686).
      mintBecomeCapabilityBounded: (env, node, caller, input) =>
        deps.hostFor(env).mintBecomeCapabilityBounded(node.tenantId, node.scopeId, caller, input),
      revokeBecomeCapability: (env, node, capabilityId, by) =>
        deps.hostFor(env).revokeBecomeCapability(node.tenantId, node.scopeId, capabilityId, by),
      exchangeCapability: (env, node, secret) => linkVerb(env, 'exchangeCapability')(node.tenantId, node.scopeId, secret, { mode: 'become' }),
      becomeLinkStates: (env, node, ids) => linkVerb(env, 'becomeLinkStates')(node.tenantId, node.scopeId, ids),
      authProvider,
    });

  return {
    mount(app) {
      app.on(['GET', 'POST'], '/api/auth/*', async (c) => {
        // A session the issuer ended is recorded where the scope is served: the issuer says it once, and a copy a move
        // left keeps it to itself. The record is not in the scope's store, so that store is asked first.
        if (c.req.method === 'POST' && c.req.path === BACKCHANNEL_LOGOUT_PATH) {
          const { scopeId: routed } = deps.nodeFor(c.req.raw, c.env);
          try {
            await deps.hostFor(c.env).refuseUnlessServed?.(routed);
          } catch (err) {
            return scopeMovedProblem(c, err, routed) ?? problemResponse(c, err);
          }
        }
        const res = await (await authProvider(c.env, c.req.raw)).handle(c.req.raw);
        if (deps.noAccessPage === false || c.req.path !== '/api/auth/callback' || res.status !== 302) return res;
        return landing(c.env, c.req.raw, res);
      });
      mountSession(app, {
        caller: (c) => callerOf(c.env, c.req.raw),
        directory: deps.directory,
        // Every screen asks this first, so it is where a person signed in from a browser arrives.
        extra: async (c, { node, principal, subject }) => {
          const who = principalId.parse(principal);
          const scope = await scopeFor(c.env, node, who, subject);
          await arrive(c.env, node, who, subject, scope);
          return deps.me ? deps.me(scope, { node, principal: who }) : {};
        },
        ...(deps.unbound ? { unbound: {} } : {}),
      });
      if (!people) {
        const claim = deps.ownerClaim;
        mountOwnerClaim(app, {
          nodeFor: nodeOf,
          authProvider,
          directory: deps.directory,
          host: deps.hostFor,
          ...(claim?.noun === undefined ? {} : { noun: claim.noun }),
          ...(claim?.onClaimed
            ? {
                onClaimed: async (c, { node, principal, subject }) => {
                  const owner = principalId.parse(principal);
                  await claim.onClaimed!(await scopeFor(c.env, node, owner, subject), { node, principal: owner, subject });
                },
              }
            : {}),
        });
      }
      if (deps.unbind) {
        mountUnbindRoute(app, {
          nodeFor: nodeOf,
          callerOf: async (c) => {
            const { principal } = await callerOf(c.env, c.req.raw);
            if (!principal) throw new HTTPException(401, { message: 'unauthorized' });
            return { principal: principalId.parse(principal) };
          },
          unbindEntityHolderBounded: (env, node, caller, entity) => {
            const host = deps.hostFor(env);
            if (!host.unbindEntityHolderBounded) {
              throw substratError('unavailable', 'this scope host has no unbindEntityHolderBounded, which unbinding needs — redeploy it');
            }
            return host.unbindEntityHolderBounded(node.tenantId, node.scopeId, caller, entity);
          },
        });
      }
      if (deps.invites) {
        mountMemberInvites(app, { signedIn, directory: deps.directory, host: deps.hostFor, invites: deps.invites });
      }
      if (deps.inviteLinks) mountInviteLinks(app, deps.inviteLinks);
      if (deps.attachments) {
        app.get(DOOR_ATTACHMENT_PATH, async (c) => {
          hardenFileResponse(c);
          const reached: { scopeId?: string } = {};
          try {
            return await serveAttachment(c, await attachmentsOf(c, reached), c.req.param('attachmentId'));
          } catch (err) {
            // A read the scope's copy refused at its entry, as no longer the one served: nothing ran, so the router may send it again.
            return (reached.scopeId !== undefined ? scopeMovedProblem(c, err, reached.scopeId) : null) ?? problemResponse(c, err);
          }
        });
        // A download link needs no session: the file is read as the person who minted it.
        mountDownloadLinkRedeem(app, { host: (c) => deps.hostFor(c.env), node: (c) => nodeOf(c.req.raw, c.env) });
        app.delete(DOOR_ATTACHMENT_PATH, async (c) => {
          try {
            const removed = await (await attachmentsOf(c)).remove(c.req.param('attachmentId'));
            if (!removed) throw substratError('not_found', 'no such file');
            return c.body(null, 204);
          } catch (err) {
            return problemResponse(c, err);
          }
        });
      }
    },

    async scope(c, options) {
      // #4532: a bearer naming an actor, on this app's MCP endpoint, is a call another app makes for a person.
      // Read without the signature to pick the path only: that path verifies everything, and every other
      // path refuses such a token, as without `mcpDelegations`.
      const channel = mcpEntries.length > 0 ? mcpChannelOf(c) : null;
      if (channel && carriesAct(c.req.header('authorization'))) return mcpDelegatedScope(c, channel, options);
      const { node, subject, principal, scope } = await signedIn(c, options);
      // Before the operation, so a client that never asks `/api/me` (MCP, a script) has arrived too.
      await arrive(c.env, node, principal, subject, scope);
      return scope;
    },

    async child(c, childScopeId, options) {
      const { node, subject, principal, scope } = await signedIn(c);
      // They arrive in the parent, as at `scope`; nothing seats them in the child.
      await arrive(c.env, node, principal, subject, scope);
      return childStub(c.env, node, principal, subject, scopeId.parse(childScopeId), options);
    },

    attachments: attachmentsOf,

    storeCall: storeCallOf,

    async caller(c) {
      const { node, subject, principal } = await callerOf(c.env, c.req.raw);
      if (!principal || !subject) return null;
      return { node, principal: principalId.parse(principal), subject, ...(subject.expiresAt ? { expiresAt: subject.expiresAt } : {}) };
    },

    subject: async (c) => (await authProvider(c.env, c.req.raw)).resolve(c.req.raw.headers),

    async service(c, role, options) {
      const node = deps.nodeFor(c.req.raw, c.env);
      const principal = (await servicesOf(c.env, node))?.[role];
      return principal ? { principal, scope: await deps.hostFor(c.env).getScope(principal, node.tenantId, node.scopeId, options) } : null;
    },

    services: servicesOf,

    servicePrincipals: async (env, node) => Object.values((await servicesOf(env, node)) ?? {}),

    liveReads: (env) => deps.hostFor(env).liveReads,

    async inviteDesk(c) {
      const node = await nodeOf(c.req.raw, c.env);
      const host = deps.hostFor(c.env);
      return {
        node,
        directory: deps.directory(c.env, node),
        assignScopeRoleBounded: (caller, assignee, roleKey) => host.assignScopeRoleBounded(node.tenantId, node.scopeId, caller, assignee, roleKey),
        revokeScopeRole: async (principal, roleKey) => {
          if (!host.revokeScopeRole) throw substratError('unavailable', 'this scope host has no revokeScopeRole, which invites need — redeploy it');
          return host.revokeScopeRole(node.scopeId, principal, roleKey);
        },
        mintBecomeCapabilityBounded: (caller, input) => host.mintBecomeCapabilityBounded(node.tenantId, node.scopeId, caller, input),
        revokeBecomeCapability: (caller, capabilityId) => host.revokeBecomeCapability(node.tenantId, node.scopeId, capabilityId, caller),
        exchangeCapability: (secret) => linkVerb(c.env, 'exchangeCapability')(node.tenantId, node.scopeId, secret, { mode: 'become' }),
      };
    },

    async peerAs<O>(
      c: Context<{ Bindings: E }>,
      vertical: PeerTarget,
      operation: string,
      input?: unknown,
      options?: { scope?: readonly string[]; scopeId?: ScopeId; idempotencyKey?: string },
    ): Promise<O> {
      if (!deps.refreshTokens) throw new Error('workerDoor: peerAs needs `refreshTokens: true`, or no session keeps what it needs');
      const { node, subject, principal, instance } = await callerOf(c.env, c.req.raw);
      if (!principal || !subject) throw new HTTPException(401, { message: 'unauthorized' });
      const own = clientOf(instance);
      // D-84: a contract a plugin inside this app answers never leaves the script, so nothing below is asked for it.
      const inside = typeof vertical === 'string' ? undefined : pluginAnswering(instance.config, vertical.contract);
      if (inside && typeof vertical !== 'string' && (options?.scopeId === undefined || options.scopeId === inside.scopeId)) {
        return callPluginAsPerson<O>(
          deps.hostFor(c.env),
          node,
          { principal: principalId.parse(principal), issuer: own?.issuer ?? null, sub: subject.sub, verifiedEmail: verifiedEmailOf(subject) },
          inside,
          {
            contract: vertical.contract,
            member: operation,
            input,
            keys: options?.scope,
            ...(options?.idempotencyKey === undefined ? {} : { options: { idempotencyKey: options.idempotencyKey } }),
          },
        );
      }
      if (!subject.sid) throw substratError('unauthenticated', 'sign in again to act at another app');
      if (!own) throw substratError('forbidden', 'this app signs nobody in at an issuer, so it cannot act for a person');
      const audience = await peerClientIdOf(node.tenantId, vertical, options?.scopeId);
      if (audience === null) throw substratError('forbidden', `'${peerTargetLabel(vertical)}' takes no calls for a person`);
      let token: string;
      try {
        ({ token } = await delegatedToken(
          { ...own, store: identityRefreshStore(deps.directory(c.env, node)), fetch: globalFetch },
          { sid: subject.sid, audience, ...(options?.scope ? { scope: options.scope } : {}) },
        ));
      } catch (err) {
        // The error names the step and the issuer's code, never what was sent.
        return tokenFailure(err);
      }
      return peerClient(vertical).invoke<O>(operation, input, {
        onBehalf: { token },
        ...(options?.scopeId === undefined ? {} : { scopeId: options.scopeId }),
        ...(options?.idempotencyKey === undefined ? {} : { idempotencyKey: options.idempotencyKey }),
      });
    },

    mcpApps(routes) {
      return {
        routes,
        token: async (c, resource) => {
          const routed = deps.nodeFor(c.req.raw, c.env);
          const instance = await wiring(c.env, routed, undefined, c.req.raw.headers);
          // Resolved with no `delegated` option: a delegated bearer is nobody here, so it is never exchanged again.
          const subject = await providerOf(instance, routed).resolve(c.req.raw.headers, c.req.url);
          if (!subject) throw new HTTPException(401, { message: 'unauthorized' });
          const own = clientOf(instance);
          if (!own) throw substratError('forbidden', 'this app signs nobody in at an issuer, so it cannot act for a person');
          // The person's own bearer at this endpoint, held by whichever MCP client they use: the subject
          // the issuer's person exchange takes. A bearer for another audience is not one.
          const presented = presentedMcpBearer(subject);
          if (!presented || subject.delegation || presented.issuer !== own.issuer) {
            throw substratError('unauthenticated', "reach your other apps with a bearer token for this app's MCP endpoint");
          }
          // A refusal is vertical-auth's `DelegatedTokenError` as it came: `apps_call` names the issuer's code, and
          // the error carries no token.
          return (await personTokens({ ...own, fetch: globalFetch }, { bearer: presented.token, resource })).token;
        },
      };
    },

    settings: async (env, node) => (await wiring(env, node)).settings,

    platform: {
      onProvision: async (env, b) => {
        const directory = deps.directory(env, b);
        // #3202: what the seat answers about a reserved address is the route's to check.
        const seat = await directory.setPendingOwner(b.scopeId, b.owner, b.parentScopeId, b.ownerEmail);
        // The vertical's service accounts (`services`), here rather than on a request: a principal
        // minted on a request path is one minted by whoever got there first. A reconcile reaches it too.
        if (deps.services) await mintServices(env, b, deps.services);
        // Into the tenant's site registry (`sites`), so the app can list and select it. Idempotent.
        if (deps.sites && b.slug && b.name) await directory.recordSite(b.scopeId, b.slug, b.name);
        // The places repair (#1670): a no-op before an issuer is delivered, and it never throws.
        const { identity } = await wiring(env, b);
        await reportScopeMembers(directory, placesReporter({ identity }), b.scopeId);
        return seat;
      },
      onConfigure: (env, b) => deps.directory(env, b).setScopeConfig(b.scopeId, b.entries),
      // Only what the platform delivered: the service accounts' record is the app's own, under a key it
      // chose, so a removal naming it leaves it where it is.
      onUnconfigure: async (env, b) => {
        const keys = b.keys.filter((key) => key !== deps.services?.record);
        await deps.directory(env, b).removeScopeConfig(b.scopeId, keys);
        return keys;
      },
      onReadPreviewConfig: (env, b) => deps.directory(env, b).getScopeConfig(b.scopeId),
      pluginSettings: {
        read: (env, home) => deps.directory(env, home).getScopeConfig(home.scopeId),
        write: (env, home, key, value) => deps.directory(env, home).setScopeConfig(home.scopeId, [{ key, value }]),
      },
      serviceAccounts: {
        read: async (env, node) => (await servicesOf(env, node)) ?? {},
        carry: async (env, body) => (deps.services ? carryServices(env, body, deps.services) : { missing: [] }),
      },
      onDeleteScope: async (env, scopeId, tenantId) => {
        if (tenantId) await deps.directory(env, { tenantId, scopeId }).deleteScopeConfig(scopeId);
      },
      resolveOwner: async (env, ref) => {
        const owner = await deps.directory(env, ref).getOwnerOfRecord(ref.scopeId);
        return owner ? principalId.parse(owner) : null;
      },
      ownerSeat: (env, ref) => deps.directory(env, ref).ownerSeat(ref.scopeId),
      mintOwnerClaim: people
        ? async () => {
            throw substratError('conflict', `this app takes its people from '${people.master}', so it has no owner seat to claim`);
          }
        : (env, ref, input) =>
            mintOwnerClaimLink({ directory: deps.directory(env, ref), host: deps.hostFor(env) }, ref, input.origin, input.actor),
      transferOwner: (env, ref, input) =>
        deps.directory(env, ref).transferOwner(ref.scopeId, input.from, input.to, input.toHoldsRole),
      completeOwnerTransfer: (env, ref, input) =>
        deps.directory(env, ref).completeOwnerTransfer(ref.scopeId, input.from, input.to),
      abandonOwnerTransfer: (env, ref, input) =>
        deps.directory(env, ref).abandonOwnerTransfer(ref.scopeId, input.from, input.to, input.toHoldsRole),
      ...(deps.world ? { seedWorld: seedWorld(deps.world) } : {}),
      ...(deps.members ? { members: membersHook({ roles: deps.members.roles, directory: deps.directory }) as MembersHook<E> } : {}),
      peerClient: async (env, node) => ({ clientId: clientOf(await wiring(env, node))?.clientId ?? null }),
      ...(people
        ? { delegatedPeer: delegatedPeer(people) }
        : deps.delegations || deps.offers
          ? { delegatedPeer: delegatedToOwner([...(deps.delegations ?? []), ...offerDelegations(deps.delegations ?? [], deps.offers ?? [])]) }
          : {}),
      // K-67: the logins a person signs in with here, which an erasure turns into their store actors.
      loginsOf: (env: E, node: DoorNode, principal: PrincipalId, limit: number) =>
        deps.directory(env, node).loginsOf(node.scopeId, principal, limit),
      // K-63 (#3624): the master erased a person; their rows here go, through the same seat verbs.
      ...(people
        ? {
            erasePerson: (env: E, node: DoorNode, principal: PrincipalId) => {
              const directory = deps.directory(env, node);
              const { store, seat, unbind } = peopleDeps(env, node, directory, people);
              return erasePerson({ store, seat, unbind: unbind! }, node.scopeId, principal);
            },
          }
        : {}),
    },
  };
}
