import { z } from 'zod';
import {
  eventId,
  instant,
  orgId,
  permissionKey,
  platformActorId,
  principalId,
  scopeId,
  slug,
  tenantId,
  auditOperationId,
  verticalSlug,
} from './ids.js';
// #36's tenant export speaks the platform's own vocabulary rather than restating it, so
// it composes the schemas that already define these shapes. One-way imports only —
// none of these modules imports this one, so no cycle.
import { org, scope, scopeStatus, tenant, tenantStatus } from './tenancy.js';
import { tenantRole } from './permission.js';
import { entityRef } from './events.js';
import { erasedEntityCount, erasureHookCount, erasureRemainder, keptEntity, notDeclared, receiptUndeclared, unreachedEntity } from './subject-erasure.js';
import { dependentErasure, dependentNotReached } from './people.js';
import { hostnameBinding } from './routing.js';
import {
  connectLinkId,
  connectLinkStatus,
  connection,
  connectionId,
  connectionProbe,
  connectionProvider,
  connectionSecret,
  connectionStatus,
} from './connections.js';
import {
  scopeDump,
  type EntityHistoryInput,
  type EventCauseInput,
  type EventEffectsInput,
  type InvocationEventsInput,
  type DeadLettersInput,
  type EventFacetInput,
  type EventFacetResult,
  type QueryScopeInput,
  type ReadScopeTableInput,
} from './introspection.js';
import type { DenialFilter } from './denial.js';
import { becomeLinkState, type CapabilityFilter } from './capability.js';
import type { LifecycleFlowInput } from './lifecycle-flow.js';
import type { OperationSeriesInput } from './operation-series.js';
import { errorCode } from './errors.js';
import { impersonationStamp } from './impersonation.js';
import { platformRequestFailureOrigin } from './platform-request.js';
import { currencyCode, moneyAmount } from './money.js';
import { sourceBindingMode } from './source-upload.js';

// The control plane — the shared layer across N per-vertical deployments (D-30,
// control-plane.md). This file carries the audit contract that every effecting
// mutation writes; the tenant registry, lifecycle, and entitlement store land in
// later slices (control-plane.md §4.1–4.3).

/** Admin actions a log may hold and no host writes any more (see {@link adminAction}). */
export const HISTORIC_ADMIN_ACTIONS = ['uploadStoreKindRelease', 'rollOutStoreKind', 'rollBackStoreKind'] as const;

// One row per control-plane mutation. Extended additively as §4.2/§4.3 add
// lifecycle and entitlement actions (new enum members are additive — D-28).
export const adminAction = z.enum([
  'defineRole',
  'assignRole',
  'unassignRole', // the inverse of assignRole — tombstones the role tuple (K-21)
  'grant',
  'grantEntityShape', // #2071 — a declared shape's keys plus its holder marker, on one entity
  'revokeEntityGrant', // #4586 — one per-entity grant tombstoned by staff (K-21), the inverse of an entity `grant`
  'reconcileEntityGrantShapes', // #2071 — holders topped up to the declared shape; logged only when it changed something
  'grantToOrg',
  'addMember',
  'removeMember', // K-21 — tombstones the membership tuple, never deletes it
  // K-82 — a scope whose roles are its own copied a person's roles to the tenant node, at a later position
  'copyScopeMembership',
  'createOrg', // K-22 — orgs are a real record, not a free-form string
  'registerIdentityPool',
  'registerVertical', // #31 — the vertical + version registry
  'publishVersion',
  'admitVersion',
  'rejectVersion',
  'setVerticalListed', // marketplace-publish.md §5 — publish/unpublish to the public marketplace
  'requestPublish', // marketplace-publish.md §5 — a builder requests listing (awaiting staff review)
  'setVerticalInstallsBlocked', // the staff kill-switch — block/unblock NEW installs of a vertical
  'setVerticalTenantProvisioner', // #412 — grant/revoke the tenant-provisioner capability (manager verticals)
  'setVerticalEmailSender', // #303 — grant/revoke the email-sender capability (relay-sends transactional mail)
  'setVerticalTraceSampling', // #3358 — the owner's Workers trace rate for the app's serving and preview scripts
  'setVersionRetirement', // #3374 (c) — a version's retirement date (K-58 step 7), at least 90 days out, never moved earlier
  'pruneVersionBundle', // the archive-script retention marked a version's archive script for deletion; the version is kept, marked unservable
  'unpruneVersionBundle', // the retention took its mark back: a hold read after the mark still needed the script, which it kept
  'deleteStoreScript', // D-70 option 1: the store-script retention deleted a (driver, app) store script nothing had held for 30 days
  'deleteVertical', // remove a vertical + its versions/channels; refused while any scope is bound
  'bindScopeVersion',
  // #1172 — the receipt that a scope's provision hook ran against a given version. Its
  // own action, not folded into `bindScopeVersion`: pointing a scope at code and having
  // run the vertical's own provision against that code are different facts, and the
  // whole feature exists because they can be out of step.
  'markScopeProvisioned',
  'promoteVersion',
  // #286 — in-place deploys: the stable serving script's state moves, and a scope's
  // routing is pointed at the script its data now lives in (provision / adopt-serving).
  'setVerticalServing',
  'setScopeServingRef',
  'setScopeExpiresAt', // preview-and-snapshots.md §9 — push a fork's GC deadline forward on reuse, or pin it (null)
  'recordScopeSignIn', // K-67 — the sign-in issuer and client an instance was delivered, which the router verifies a person against
  'resolveKeptCopy', // #1722 — a staff resolution of a copy a carry kept for a write it never copied: discarded or restored forward
  // #1722 — a copy made before the copy ledger existed, recorded `retained` by the staff backfill. Its id is
  // the backfill's clock: a subject erased in that scope before it never reached the recorded copy.
  'backfillScopeCopy',
  'markScopeStoresFenced', // D-71 — a deletion is about to fence this scope's stores, which cannot be undone
  'bindHostname', // K-26 — the hostname map
  'setHostnameStatus', // #31 step 2 — where the two human checkpoints fire
  'setHostnameIssuance', // #305 §4.7 — a Cloudflare-for-SaaS issuance step (create/poll) result
  'unbindHostname', // the inverse of bindHostname — a hard delete; the history is this log
  // K-24 — shipping access rows to Tier 2 is a data EGRESS, so it is evidence in its own
  // right: the admin log is where "these rows left the platform, at this time, to this
  // object" is recorded. It is also what licenses the prune below — nothing may be deleted
  // that this action did not first place somewhere durable.
  'drainAccessLog',
  // #1334 — the same reasoning one tier down. Shipping DOMAIN payloads to Tier 2 is
  // a larger egress than the access log's metadata, not a smaller one, so declaring
  // a batch shipped is evidence in its own right: without this action nothing durable
  // says who marked a customer's events as having left the platform, or when.
  'drainEvents',
  // #1334 — the inverse, and evidence for the same reason. Clearing `drained_at` makes
  // rows that already left the platform eligible to leave AGAIN: a second egress of a
  // customer's payloads, done on purpose, typically to rebuild a lake table that lost
  // them. The receipt names the window it reopened, so "why is this event in the lake
  // twice" and "who put history back" both have a durable answer.
  'redrainEvents',
  // #1334 — the retention prune: drained outbox rows deleted once their window ran out and
  // nothing in the scope still needed them. A deletion of a tenant's events, so it is recorded.
  'pruneEvents',
  // K-70 (tenants × time data leaves the objects): which directory data sets capture their rows
  // into the outbox to the lake, switched on or off. A switch that decides what leaves the platform.
  'setDirectoryLakeCapture',
  // K-70: queued directory rows the lake confirmed, deleted from the outbox. The egress receipt, as
  // `drainAccessLog` is for the access log: what left, up to where, and where it landed.
  'drainDirectoryOutbox',
  // K-70: a backfill walked a capturing data set to its end, so the rows it held before capture
  // began have reached the lake too.
  'backfillDirectoryLake',
  // K-70: the admin archive's own backfill walked the admin log to where the archive began, each row
  // sealed whole under its owner's key, so every admin row is in the lake whole.
  'backfillAdminArchive',
  // K-70: directory rows older than the window deleted, once the lake held them. A deletion of the
  // record of tenants' activity from the directory, so it is recorded: how many, of what, before when.
  'pruneDirectoryLake',
  // K-70: one owner's archive key destroyed (`tenant:<id>` or `platform`), so every whole admin row of
  // that owner sealed into the lake is unreadable for good. A destruction of evidence, like
  // `shredSubject`, so it is recorded in both logs.
  'shredAdminArchive',
  'pruneAccessLog', // K-24 — deleting drained access rows is itself a mutation // K-23 — a provider declares its topology before it may link
  'createTenant', // §4.1
  // §4.1/§4.8 — before/after carry the transitioned status. Starting the delete grace
  // window (→ deleting) and un-deleting (→ active) are ordinary status transitions here,
  // exactly as suspend/unsuspend are — the reap that follows is its own action below.
  'setTenantStatus',
  'setTenantName', // §4.1 — display rename only; the slug (in registry ids) never moves
  'setServingHold', // D-88 serving ceiling: a payer's apps held from serving, or released, team-wide
  'setEgressPolicy', // D-91 answer 4: a tenant's own narrowing of the hosts one of its apps may call
  'setBackgroundPause', // D-88 hard cap at the allowance: a payer's background work paused, or resumed, team-wide
  // §4.8 — the terminal tenant reap: wipe every scope's storage (via reapScope) and clear
  // the tenant's PII/config directory rows, keeping the `tenants` row + admin log as a
  // tombstone. Irreversible, so it only leaves `deleting`, never `active`. The tenant-level
  // analogue of reapScope.
  'reapTenant',
  'provisionScope', // §4.2 — the first scope-lifecycle transition (→ active)
  'provisionTenantStore', // #301 — mint a per-tenant relational store for a hosted vertical
  'provisionBlobStore', // #473 — mint a per-tenant blob store for attachment bytes
  'importScope', // preview-and-snapshots.md §3 — provision a scope + load a dump (fork)
  'restoreScope', // §8's write half — load a dump into an EXISTING scope in place (backup restore / backout)
  'rewindScope', // #286's backout — PITR-rewind a scope to a pre-migration bookmark (schema AND data)
  'rewindDirectoryObject', // D-78 — PITR-rewind a directory object (the registry or a tenant's) to a point in time
  'restoreDirectoryObject', // D-78 — load a tenant's exported directory object into a fresh one, under a new epoch
  'setDirectoryMirrorStopped', // K-68 — staff stops the directory's dual-write at once, or lifts the stop
  'deleteSnapshot', // preview-and-snapshots.md §9 — reap an expired fork: storage + directory row
  'suspendScope', // §4.2
  'unsuspendScope', // §4.2
  'archiveScope', // §4.2
  'unarchiveScope',
  // §4.4 — the terminal reap: wipe an archived scope's DO storage (Cloudflare never GCs a
  // DO) while keeping its directory row as a tombstone. Irreversible, so it only leaves
  // `archived`, never `active`. Unlike `deleteSnapshot` this reaps a PRIMARY scope, not a fork.
  'reapScope',
  'activateScope', // §4.2 — an explicit restore, never a silent flag flip
  'grantEntitlement', // §4.3 — the SKU flag turned on for a tenant
  'revokeEntitlement', // §4.3
  // #3316 — a row added to the markup schedule: what a tenant is charged over cost. Rows are
  // never edited, so this is the only write the schedule has; `after` is the row.
  'setMarkup',
  'linkIdentity', // D-16 — bind an external identity to a principal
  'unlinkIdentity', // the inverse — sever a principal's login from a tenant
  // #101 — the integrations hub. The credential itself is NEVER in before/after:
  // this log is append-only, so a secret written here could never be removed.
  'createConnection',
  'updateConnectionSecret', // OAuth refresh — logged as an event, never with the token
  'revokeConnection',
  // connections.md §3.5.4 — a vertical's mailed connect link. Every move is logged, consume
  // and restore included: restore clears the row's `used_at`, so without these rows the
  // directory would forget that a link was ever spent.
  'mintConnectLink',
  'revokeConnectLink',
  'consumeConnectLink',
  'restoreConnectLink',
  // #97 — a connection may hold a permission, so granting one is a mutation the
  // log has to be able to name.
  'grantToConnection',
  // #2732 — its inverse on ONE scope: the connection stays live and keeps every other grant.
  'revokeFromConnection',
  // #383 — a module's system principal may hold a permission (for scheduled work),
  // so granting one is a named, audited mutation like every other grant.
  'grantToSystem',
  // #1666 — the schedule kill switch, and its lever back. A pair of named actions rather
  // than a grant and a revoke, because the switch is module-wide on one scope and carries
  // a required `reason`: the row answers who turned a tenant's schedules off, and why.
  'revokeFromSystem',
  'restoreToSystem',
  // #1674 — the directory's record of a switched-off module put back into a scope that lost
  // it (a wipe, a restore of an older dump). Its own action, not a `revokeFromSystem`, so the
  // status read's who/why join still names the operator who pulled the switch.
  'reassertSystemSwitch',
  // #1706 — the same switch for a PEER vertical on one scope: a tenant turning another
  // app's calls into this one off, and back on, without a push. Same reason-carrying
  // pair, same intent-then-outcome rows.
  'revokeFromPeer',
  'restoreToPeer',
  // #2029 — `reassertSystemSwitch` for a peer: the directory's record of a switched-off peer
  // put back into a scope that lost it (a wipe, a restore, a PITR rewind).
  'reassertPeerSwitch',
  // #1705 PR 3 — the replay lever: a consumer's watermark on one cross-vertical edge moved
  // by hand (replay from a point, or skip to now). A replay runs handlers again, so the row
  // answers who did that, when and why. It carries the `replayId` that names the journal
  // rows the replay moved aside into `_substrat_import_replays`.
  'moveImportCursor',
  // #40 — the directory's own disaster-recovery write: replace THE DIRECTORY (tenants,
  // scopes, hostnames, verticals, identities) with a stored dump. Carries no tenant,
  // because its blast radius is every tenant. The entry lands in the log it just
  // replaced, which is exactly right: the restored log is the pre-restore history, and
  // this row is the first thing after it — the seam is legible instead of silent.
  'restoreDirectory',
  // #37 — erase one data subject. Both a mutation AND a destruction of evidence, which is
  // exactly why it is named here: the spine payloads keyed to that subject are redacted and
  // the subject's encryption key is destroyed, so every platform-retained copy sealed under
  // it becomes unreadable. The `after` carries the receipt (how many events, whether a key
  // existed) — an erasure that records no proof it happened is not a fulfilled DSAR.
  'shredSubject',
  // K-63 (#3624) — what an erasure did at the apps that take their people from the erased
  // person's master: one row per attempt to reach them, the outcomes as `after`. Its own row,
  // because a dependent not reached is retried long after the shred's row was written.
  'eraseAtDependents',
  // #37 — which copies forked from the erased scope (previews, snapshots, copies of either) an
  // erasure held as owed, and what was true of each when it was asked; its own row, as above.
  'eraseAtForks',
  // #37 — a subject erasure the platform owes: one row per try still owed, and one when a row tried
  // before settles (done, or refused for a real no), with the outcome as `after`.
  'subjectShredOwed',
  // D-74: one data subject's package handed to the controller, with its receipt as `after`.
  'subjectAccess',
  // #1233 — the issues lifecycle: a staff verdict on a fingerprint-grouped failure class.
  'setIssueStatus',
  // K-42 (#868) — opening a session that acts as a principal, and closing one.
  // The BEGIN is a mutation in its own right even though it writes no scope data:
  // it is the moment a staff member acquired the ability to act as somebody else,
  // and it is recorded BEFORE the session can be used, so the log entry precedes
  // every row the session goes on to touch (K-33's failure ordering).
  'beginImpersonation',
  'endImpersonation',
  // #1672 — the platform minting a `become` capability on a scope (the shape claim links
  // and invites will move onto), and revoking any capability — the operator's lever for a
  // leaked link. Neither the secret nor its hash is ever in before/after: this log is
  // append-only, so a credential written here could never be removed.
  'mintCapability',
  'revokeCapability',
  // #1665 — an owner hand-over: the scope's owner of record moved from one principal to
  // another, the new one seated in the owner role and the old one's taken back. The row names
  // both principals and, like every row, the actor from the request. Written intent-first then
  // outcome, like the schedule switch, since the move happens in the vertical's own deployment.
  'transferOwner',
  'issueProjectClone',
  // #2005 — a scope the directory says is not primary, marked a copy in its own storage, where a
  // host with no directory reads it. A one-time repair of copies that predate the marker; the
  // row names the scope and whether this pass stamped it or found it already stamped.
  'markScopeCopy',
  // #2005 — the correction for a mistaken mark: a scope the directory says IS primary, its copy
  // marker removed by staff, one scope at a time. Refused for a scope the directory calls a copy.
  'clearScopeCopyMark',
  // #1748 — the findings lifecycle: a verdict on one tenant finding (acknowledge / resolve /
  // reopen), a suppress rule created or revoked, and an open finding the retention pass
  // resolved as stale instead of deleting it. Each row names the tenant.
  'setFindingStatus',
  'createFindingRule',
  'revokeFindingRule',
  'resolveStaleFinding',
  // D-92 Q3 — a tenant's admin gave one app's developer a time-bound read of the tenant's traces,
  // or ended it early; and each read the developer made under it. Every row names the granting
  // tenant and the app, so the tenant's own log says who read what, and when. Ids only, no content.
  'giveSupportGrant',
  'revokeSupportGrant',
  'readUnderSupportGrant',
  // #1150 — an installed vertical's member invited, moved between roles or removed from the
  // dashboard. The change happens in the vertical's own deployment, bounded there by the person
  // named in `caller` (who is also the row's `onBehalfOf`), so the control plane writes it
  // intent-first then outcome, like `transferOwner`.
  'manageScopeMember',
  // Staff took a hosted issuer back to an earlier point of its own data, and ended what that brought back:
  // changes in the issuer's own deployment, written intent-first then outcome (`issuer-rewind.ts`).
  'rewindIssuer',
  'endIssuerRewind',
  // #1720 — a tenant admin chooses or clears the instance one calling app reaches.
  'setPeerBinding',
  'bindConnectionScope',
  // #4823 (D-99) — a scope added to a tenant connection's share list, or taken off it.
  'shareConnectionScope',
  // #2297/#2300 — a store driver's release: its bytes stored (by sha256, before or after the pin
  // lands), rolled out across the verticals that declare the driver, or rolled back to the
  // immediately previous good release. Each row names the driver, the sha256 and the rollout.
  'uploadStoreDriverRelease',
  // D-65: recorded separately from upload; neither action has a writer until its route ships.
  'approveStoreDriverRelease',
  'revokeStoreDriverRelease',
  'rollOutStoreDriver',
  'rollBackStoreDriver',
  // #2309 — a staff request ran a pass of the platform's rebuild of every script of a driver at the
  // release it runs (after a key list changed). Names the driver and what the pass walked.
  'rebuildStoreDriver',
  // #2614 (outside-connectors.md §2) — an outside connector's release: its bytes stored under the
  // digest the control plane took of them, a person's approval of that digest, and its revoke. Each
  // row names the provider and the digest; the approval and the revoke name the approval's id too.
  'uploadOutsideConnectorRelease',
  'approveOutsideConnectorRelease',
  'revokeOutsideConnectorRelease',
  // #2614 (outside-connectors.md §3, Q2) — a connection chose the release it runs, or moved between
  // two approved ones. Before names the digest it held, after the one it holds and that one's approval.
  'selectOutsideConnectorRelease',
  // #2314 — the platform's pass over one scope's attachment bytes found objects no row names, and
  // condemned and deleted them (or, in a dry run, reported the ones it would). Names the scope, the
  // pass's counts and every key it deleted or would delete.
  'sweepOrphanAttachments',
  // #4379 — staff ran a page of the studio's one-off backfill of projects removed before removals were
  // marked: a dry run, or a run that marked them. Studio-wide, so it names no tenant: the page's cursor,
  // its counts and the ids of the projects listed as removed. Never anything of a project's record.
  'backfillStudioRemovedProjects',
  // #4379 — staff dropped a studio project's removal mark before the purge, deleting nothing: the way
  // back for a project marked by mistake. Under the mark's team; names the project and whether a mark
  // was there to drop.
  'keepStudioRemovedProject',
  // #3365 — staff re-drove a delivery that gave up: a `failed` connector intent or a dead-lettered
  // executor delivery. Names the scope, the intent or the (event, executor), and whether a row moved.
  'redriveDelivery',
  // #4379 — staff counted (a dry run) or erased one person's messages in the builder studio: its
  // record and the team agents' copies. Counts only: never the person, their sender id or their words.
  'eraseBuilderSender',
  // Track B (scope-facets.md §6) — staff registered a move of one scope into a facet, withdrew one not
  // yet run, or rolled a moved scope back into its own object. Names the scope, what the scope
  // answered and the class serving it after. No data: the move copies within the app's deployment.
  'requestScopeFacetMove',
  'withdrawScopeFacetMove',
  'rollBackScopeFacet',
  // Track B — staff registered a rollback that the moved scope's own wakes run, or withdrew one. As above.
  'requestScopeFacetRollback',
  'withdrawScopeFacetRollback',
  // #3474 — a person resent or discarded a message the app's delivery broker gave up on (K-74): the
  // tenant's admin from the dashboard, or staff from the console. Names the app instance it was asked
  // through, the message, the receiver when one was named, and how many deliveries moved. No content.
  'resendBrokerDeadLetter',
  'discardBrokerDeadLetter',
  // #3877 — a person ended a receiver's pause now, or made a waiting message due now, on the app's
  // delivery broker queue. Names the app instance, the receiver or message, and how much moved. No content.
  'resumeBrokerReceiver',
  'sendBrokerMessageNow',
  // RFC wire-signing §7 (Q8) — the capability record of one upload: what the uploader gave the
  // script it went to (the state, the audience, the key ids of each list, or why it gave none).
  // Names the vertical, the script and the version; never a key.
  'recordWireAuth',
  // #2351 — the control plane read a version's migrations from its bundle and recorded their
  // digest. Names the vertical, the version and the digest.
  'recordMigrationsExtracted',
  // RFC wire-signing follow-on 4 — a person ran a pass of the fleet walk, which brings every script's
  // key lists, audience and state to what the control plane gives now: dry run or applied, the
  // cursor it started from and the one it ended at, the scripts it changed, held, released or failed
  // on, each by name. Never a key or a binding's value; each script it changed also writes its own
  // `recordWireAuth` row.
  'walkWireAuth',
  // D-83 (#3530 step 3) — an app's tagged, pinned preview named one of its environments, or the name
  // taken off it. Names the app and the preview's scope; never the environment's name, which a person typed.
  'defineEnvironment',
  'removeEnvironment',
  // #3530 step 4 — an environment's own serving script recorded after an upload onto it. Names the
  // app, the preview's scope, the script and the version, before and after; never the environment's name.
  'setEnvironmentServing',
  // #3530 step 6: a named environment given connections of its own, or that taken back.
  'setEnvironmentEffects',
  // D-83 (#3530): a named environment given a recording to answer its calls to an app with no pair, or that
  // taken away. Names the app, the preview's scope and the target app; never the recording, which holds its data.
  'setEnvironmentPeerRecording',
  // D-93 Q3: a named environment given a recording of a connector's provider, or that taken away. Names the
  // app, the preview's scope and the provider; never the recording, which holds what the provider answered.
  'setEnvironmentConnectorRecording',
  // D-83 (#3530): a named environment paired with an environment of another name of a target app, or
  // paired by name again. Names the app, the preview's scope, the target app and the pair.
  'setEnvironmentPeerPair',
  // D-83 (#3530): a named environment given its own value for a declared setting, or that taken away.
  // Names the app, the preview's scope and the key, and whether it is held as a secret; never the value.
  'setEnvironmentSetting',
  // D-94 — the platform let a login build in the studio for a scope, because the app holding it
  // answered `@substrat/studio.builder@1` with `allowed`. Written to the tenant holding the scope;
  // names the scope, the app, the version that answered, and the login's issuer and subject.
  'admitStudioBuilder',
  // D-94 — a login the app lets build for a scope confirmed the install of a plugin built for it.
  // Written to the tenant holding the scope before the install is made; names the scope, the plugin,
  // its version and scope, the digest of the review confirmed, and the login's issuer and subject.
  'confirmStudioInstall',
  // D-77 — staff stopped the platform sending to a deployment region (no health poll, directory or send), or started it
  // again. Platform rows; a pause names how many live scopes were placed there, which staff had to name to make it.
  'pauseRegion',
  'resumeRegion',
  // Historic, never written: the same three actions as #2300 wrote them, before K-53 renamed a
  // store's code its driver. Kept so a log that already holds one still reads.
  ...HISTORIC_ADMIN_ACTIONS,
]);
export type AdminAction = z.infer<typeof adminAction>;
/** An action a host writes today: every {@link AdminAction} but the historic ones. */
export type WrittenAdminAction = Exclude<AdminAction, (typeof HISTORIC_ADMIN_ACTIONS)[number]>;

/**
 * One change to a scope's copy marker (#2005), as its admin-log row: a `mark` (`markScopeCopy`)
 * by the repair or a reactivation, or a staff `clear` (`clearScopeCopyMark`) of a mistaken one.
 */
export const copyMarkAudit = z.discriminatedUnion('action', [
  z
    .object({
      action: z.literal('mark'),
      tenantId,
      scopeId,
      /** `marked`: this call stamped it. `already`: it carried the marker before. */
      outcome: z.enum(['marked', 'already']),
    })
    .strict(),
  z
    .object({
      action: z.literal('clear'),
      tenantId,
      scopeId,
      /** `cleared`: this call removed it. `absent`: there was none to remove. */
      outcome: z.enum(['cleared', 'absent']),
    })
    .strict(),
]);
export type CopyMarkAudit = z.infer<typeof copyMarkAudit>;

/**
 * One pass of the platform's orphan-attachment sweep over one scope (#2314), as its admin-log row
 * (`sweepOrphanAttachments`). Written only when the pass found an orphan or deleted one, so a scope
 * with nothing to collect leaves no row. `keys` are the objects deleted, or in a dry run the ones a
 * pass would delete; the pass bounds them by its own limit.
 */
/**
 * #3365: what a staff re-drive names — a `failed` connector intent by its id, or a dead-lettered
 * executor delivery by its event and executor. The body of `POST /tenants/:t/scopes/:s/redrive`.
 */
export const deliveryRedriveInput = z.union([
  z.object({ intentId: z.string().min(1).max(64) }).strict(),
  z.object({ eventId: z.string().min(1).max(64), executorId: z.string().min(1).max(200) }).strict(),
]);
export type DeliveryRedriveInput = z.infer<typeof deliveryRedriveInput>;

/** #3365: one staff re-drive, as the admin log keeps it — what was named, and whether a row moved. */
export const deliveryRedriveAudit = z
  .object({
    tenantId,
    scopeId,
    intentId: z.string().min(1).optional(),
    eventId: z.string().min(1).optional(),
    executorId: z.string().min(1).optional(),
    moved: z.boolean(),
  })
  .strict();
export type DeliveryRedriveAudit = z.infer<typeof deliveryRedriveAudit>;

const count = z.number().int().nonnegative();
/**
 * #4379: one staff run of the builder studio's sender erasure, as the admin log keeps it — the run's
 * id (null for a dry run, which changes nothing), how much it found or erased, what nobody can be
 * named for, the team agents it reached, and whether some is left. Counts only: the person, their
 * sender id and their words are never on the log.
 */
export const builderSenderErasureAudit = z
  .object({
    runId: z.string().min(1).max(64).nullable(),
    dryRun: z.boolean(),
    projects: count,
    threads: count,
    messages: count,
    historyEntries: count,
    titles: count,
    unattributed: z.object({ messages: count, historyEntries: count, titles: count }).strict(),
    agents: z.object({ visited: count, busy: count, failed: count }).strict(),
    more: z.boolean(),
  })
  .strict();
export type BuilderSenderErasureAudit = z.infer<typeof builderSenderErasureAudit>;

/**
 * Track B: one staff move on a scope's place (scope-facets.md §6), as the admin log keeps it, written
 * after the scope's own answer. `outcome` is that answer (`registered`, `withdrawn`, `rolled-back`, or
 * the refusal it named); `class` is the class serving the scope after, where the answer said.
 */
export const facetMoveAudit = z
  .object({
    tenantId,
    scopeId,
    action: z.enum(['request', 'withdraw', 'rollback', 'request-rollback', 'withdraw-rollback']),
    outcome: z.string().min(1).max(64),
    class: z.enum(['object', 'supervised']).optional(),
  })
  .strict();
export type FacetMoveAudit = z.infer<typeof facetMoveAudit>;
/** The admin-log action each staff move on a scope's place is kept under. */
export const FACET_MOVE_ADMIN_ACTIONS = {
  request: 'requestScopeFacetMove',
  withdraw: 'withdrawScopeFacetMove',
  rollback: 'rollBackScopeFacet',
  'request-rollback': 'requestScopeFacetRollback',
  'withdraw-rollback': 'withdrawScopeFacetRollback',
} as const satisfies Record<FacetMoveAudit['action'], string>;

export const orphanSweepAudit = z
  .object({
    tenantId,
    scopeId,
    dryRun: z.boolean(),
    listed: z.number().int().nonnegative(),
    candidates: z.number().int().nonnegative(),
    orphans: z.number().int().nonnegative(),
    deleted: z.number().int().nonnegative(),
    keys: z.array(z.string().min(1)),
    /** Set when the restore fence held the pass before its deletes. */
    fencedUntil: z.string().min(1).optional(),
  })
  .strict();
export type OrphanSweepAudit = z.infer<typeof orphanSweepAudit>;

/**
 * One page of the studio's backfill of removed projects (#4379), as its admin-log row. Ids and counts.
 * A run (not a dry run) writes two: one before the studio marks anything (`answered: false`, counts
 * zero), naming every project it sends to be judged, and one from the studio's answer. A run whose
 * answer was lost leaves the first alone, and it names every project the run may have marked.
 */
export const studioRecordBackfillAudit = z
  .object({
    dryRun: z.boolean(),
    /** The page's start (`after`), and where the next one starts; null at either end. */
    cursor: z.string().min(1).max(64).nullable(),
    nextCursor: z.string().min(1).max(64).nullable(),
    judged: z.number().int().nonnegative(),
    removed: z.number().int().nonnegative(),
    listed: z.number().int().nonnegative(),
    unreadable: z.number().int().nonnegative(),
    already: z.number().int().nonnegative(),
    /** The projects listed as removed: marked, or in a dry run what a run would mark. */
    projectIds: z.array(z.string().min(1).max(64)).max(100),
    /** The projects found marked already, by an earlier run or a removal, between the page read and the run. */
    alreadyIds: z.array(z.string().min(1).max(64)).max(100),
    /** Whether the row is the studio's answer, or written before it was asked. */
    answered: z.boolean(),
    /** The projects sent to the studio to be judged: every one this page may mark. */
    askedIds: z.array(z.string().min(1).max(64)).max(100),
  })
  .strict();
export type StudioRecordBackfillAudit = z.infer<typeof studioRecordBackfillAudit>;

/** A studio project's removal mark dropped by staff (#4379), as its admin-log row. */
export const studioRemovalKeptAudit = z
  .object({
    projectId: z.string().min(1).max(64),
    /** The mark's team; null when there was no mark to drop, and on the row written before asking. */
    tenantId: tenantId.nullable(),
    dropped: z.boolean(),
    /**
     * Whether the row is the studio's answer, or the attempt written before it was asked (`dropped`
     * false, no team). A retry after a lost answer finds no mark, so the attempt row is what names the
     * staff action that dropped it.
     */
    answered: z.boolean(),
  })
  .strict();
export type StudioRemovalKeptAudit = z.infer<typeof studioRemovalKeptAudit>;

/**
 * A scope's kind and lineage as the platform's directory records them (#2005) — what every
 * request to change a scope's copy marker carries, so the vertical that holds the scope applies
 * the same `isPrimaryScope` rule before it touches the marker: it marks only a scope classified
 * non-primary, and clears only one classified primary.
 */
export const scopeLineage = z.object({ kind: z.string(), forkedFrom: scopeId.nullable() }).strict();
export type ScopeLineage = z.infer<typeof scopeLineage>;

/** One scope store's answer to `substrat.erase` (#2068). */
export const storeErasure = z.object({
  binding: z.string().regex(/^[A-Z][A-Z0-9_]*$/),
  erased: z.number().int().nonnegative(),
});
export type StoreErasure = z.infer<typeof storeErasure>;

/**
 * What a `shredSubject` did (#37) — the receipt a DSAR response is written from.
 *
 * Deliberately counts rather than ids: naming the events erased about a person would
 * rebuild, in the append-only admin log, a pointer to exactly what was supposed to
 * disappear. The counts are what proves the erasure ran; the `subjectId` (a ULID, already
 * pseudonymous) is what ties it to the request.
 */
/** #37: one copy forked from an erased scope, and what came of its erasure: `owed` until it lands. */
export const forkErasure = z.object({
  scopeId,
  /** Archived (or archiving): it is erased when it is restored, before it serves. */
  archived: z.boolean(),
  outcome: z.enum(['erased', 'owed']),
  /** What its own erasure's receipt names as not declared. Absent when there is none, or while it is owed. */
  notDeclared: z.array(notDeclared).optional(),
});
export type ForkErasure = z.infer<typeof forkErasure>;

/**
 * #5537: a copy of an erased scope that was removed while the script holding its storage could not delete it, so
 * some of it is left. `reason` says so in words, for the receipt and the status.
 */
export const strandedCopy = z.object({
  scopeId,
  reason: z.string().min(1),
});
export type StrandedCopy = z.infer<typeof strandedCopy>;

/**
 * #37: a database or file bucket an app keeps for the tenant outside its scopes, which no subject erasure reaches. By
 * app, binding and kind; never its id, nor anything it holds. `reason` says in words what that means for the person.
 */
const unreachedTenantStore = z.object({
  vertical: verticalSlug,
  binding: z.string().regex(/^[A-Z][A-Z0-9_]*$/),
  kind: z.enum(['relational', 'blob']),
  reason: z.string().min(1),
});
/** A storage class of the app's own, beside the one its scopes are kept in, which the erasure did not ask. */
const unreachedClass = z.object({
  vertical: verticalSlug,
  kind: z.literal('class'),
  className: z.string().min(1),
  reason: z.string().min(1),
});
/** A store the app binds itself, which every team of the app shares. */
const unreachedSharedStore = z.object({
  vertical: verticalSlug,
  kind: z.enum(['d1', 'kv_namespace', 'r2_bucket', 'analytics_engine', 'queue']),
  binding: z.string().min(1),
  reason: z.string().min(1),
});
/** The shared stores of the versions an erased scope has run, as they were read when its receipt was made. */
export const earlierStorage = z.object({
  /** `holdsNoPeople`: what the newest version that spoke of the store said. */
  bindings: z.array(unreachedSharedStore.omit({ reason: true }).extend({ holdsNoPeople: z.string().min(1).optional() })),
  /** Set where the read stopped at its limit: what came after `from` and before `to` is read when the erasure is asked again. */
  readOn: z.object({ from: z.string().min(1), to: z.string().min(1) }).optional(),
  /** What could not be read, in words. */
  unread: z.string().min(1).optional(),
});
export type EarlierStorage = z.infer<typeof earlierStorage>;
export const unreachedStore = z.union([unreachedTenantStore, unreachedClass, unreachedSharedStore]);
export type UnreachedStore = z.infer<typeof unreachedStore>;

/** A store or a class as the app's own code names it. */
export const unreachedStoreName = (s: UnreachedStore): string => (s.kind === 'class' ? s.className : s.binding);

/** What an app said holds no people, by name, with its reason. The app's own word: nobody has checked it. */
export const saidToHoldNoPeople = z.object({ vertical: verticalSlug, name: z.string().min(1), reason: z.string().min(1) });
export type SaidToHoldNoPeople = z.infer<typeof saidToHoldNoPeople>;

export const subjectShredReceipt = z.object({
  subjectId: z.string().min(1),
  /** Outbox rows whose payload this call redacted. Zero on a re-run — the first one did it. */
  eventsRedacted: z.number().int().nonnegative(),
  /**
   * Platform-intent rows whose payload this call redacted (#1600) — the spine's OTHER copy
   * of an event, which a CP-less host writes whenever it routes a connector delivery it
   * cannot run. Counted separately from `eventsRedacted` rather than folded into it,
   * because the two answer different questions for a DSAR: one says how much was said
   * about the person, the other says how many copies of it were queued for a third party.
   *
   * Defaulted, so a receipt minted before this field existed still parses as the zero it
   * honestly was — nothing had redacted an intent then.
   */
  intentsRedacted: z.number().int().nonnegative().default(0),
  /**
   * Job runs (#1632) whose record held a copy of a redacted event — in the run's payload or
   * cursor, or in a step of its ledger — and were rewritten. Counted per run. Defaulted for
   * `intentsRedacted`'s reason: a receipt minted before this field existed parses as the
   * zero it honestly was.
   */
  jobRunsRedacted: z.number().int().nonnegative().default(0),
  /**
   * The module tables a declared erasure reached (#2068), one line per declaring entity — a
   * zero included, because "this entity was looked at and held nothing of theirs" is the fact
   * a DSAR answer needs, and an absent line cannot say it. Counts, never ids, for the reason
   * this receipt carries counts at all. Defaulted: a receipt minted before the hook existed
   * parses as the nothing it honestly reached.
   */
  verticalRows: z.array(erasedEntityCount).default([]),
  /** Each module `onSubjectErased` hook that ran, with the rows its statements changed. */
  hookRows: z.array(erasureHookCount).default([]),
  /**
   * Entities holding `erasable` fields that no erasure reaches — neither declared subject
   * columns nor claimed by a hook. Named on every receipt so an incomplete erasure is visible
   * where the erasure is read, not only in the model. Defaulted, as above.
   */
  unreachedEntities: z.array(unreachedEntity).default([]),
  /**
   * Whether a subject key existed to destroy. False means nothing platform-retained was ever
   * sealed for this subject — either it was never exported, or a prior shred already ran.
   */
  keyDestroyed: z.boolean(),
  /** True once the subject is tombstoned: no future seal may mint a key under this id. */
  tombstoned: z.boolean(),
  /**
   * Scope stores this call erased (#2068). One line per binding, a zero included
   * when the store was asked and held nothing. `erased` is what THIS attempt removed:
   * a re-run counts zero because erase is idempotent, and a retry after a partial
   * failure lists a binding the earlier attempt already erased with zero. A store that
   * may be held and cannot be asked refuses the erasure and keeps the key (#2242), so an
   * empty list means no store was asked. That is "none held" everywhere except two shred
   * paths that run on the control plane's own host without asking a deployment (no ref
   * resolver, or no deployment and no live copy); there it means only that this host held
   * none. Defaulted so a receipt from before scope stores parses as the empty list it
   * honestly reached.
   */
  storeErasures: z.array(storeErasure).default([]),
  /**
   * The apps that take their people from this scope's app, and what became of the person in each
   * (K-63): their login and seat rows, removed by the dependent's door. One line per dependent
   * scope of the tenant. An `outstanding` line is kept by the platform and retried until the door
   * answers; it is never reported as erased before then. Defaulted: a receipt from before
   * dependents were reached, or for an app nothing depends on, carries none.
   */
  dependents: z.array(dependentErasure).default([]),
  /**
   * K-63: apps further down the chain left out because the link to them is in the past or cannot be read
   * (`dependentNotReached`): no door asked, nothing erased there. Absent when none was.
   */
  notReached: z.array(dependentNotReached).optional(),
  /**
   * The app's other scripts that could have held a store of the scope and are gone from the platform, with whatever they
   * held: nothing was left there to erase. Answered by the call that found it, and not kept with the stored receipt.
   * Absent when there is none.
   */
  scriptsGone: z.array(z.string().min(1)).optional(),
  /**
   * What the erasure left in the scope (`erasureRemainder`): files on the records it reached, files
   * uploaded under the person's id, and the free-text columns a blank keeps. Absent: not counted, as
   * on a receipt from an app deployed before the count existed, never read as nothing left.
   */
  remaining: erasureRemainder.optional(),
  /** What nothing declares in the places the erasure reached. Absent on a receipt made before it, and then not known. */
  undeclared: receiptUndeclared.optional(),
  /** What the app says it keeps of the person, each with its reason. Absent when there is none. */
  kept: z.array(keptEntity).optional(),
  /** `remaining` in words (`erasureRemainderNotes`), the "not counted" case included. Absent on a receipt minted before it. */
  remainingNotes: z.array(z.string()).optional(),
  /**
   * #37: each copy forked from the scope (its `forkedFrom` chain reaches it, through a deleted copy
   * between), held as owed in the same step as the erasure, and its outcome. Absent: not searched, as
   * on a receipt from before forks were. Empty: searched, none found. What was not searched is in
   * `forkNotes`. The route keeps them in their own admin row (`eraseAtForks`), and the status read
   * answers each fork's outcome as it is now.
   */
  forks: z.array(forkErasure).optional(),
  /** `forks` in words: what was not searched, and each fork still owed. Absent on a receipt minted before it. */
  forkNotes: z.array(z.string()).optional(),
  /**
   * #5537: copies of the scope (a `forkedFrom` any of their rows names leads to it) that were removed with some of
   * their storage left, because the script holding it could not delete it (`strandedCopy`), whenever they were made
   * and whatever was erased in them. The person may still be in them, and no erasure can reach them. Absent when
   * there is none.
   */
  stranded: z.array(strandedCopy).optional(),
  /** #5537: such copies could not all be read or followed back, so whether one holds the person is not known. */
  strandedUnread: z.string().min(1).optional(),
  /**
   * #37: the tenant's databases and file buckets of this app, and of each app that takes its people from it, which the
   * erasure did not reach (`unreachedStore`). The `ATTACHMENTS` bucket is named here and keeps no status open. Absent
   * when there is none, and on a receipt from before they were named: there it is not known.
   */
  unreachedStores: z.array(unreachedStore).optional(),
  /** #37: the stores could not be read, so whether one may hold the person is not known. */
  unreachedStoresUnread: z.string().min(1).optional(),
  /** The stores and classes left out of `unreachedStores` on the app's own word. Absent when there is none. */
  saidToHoldNoPeople: z.array(saidToHoldNoPeople).optional(),
  /** The shared stores of the versions this scope has run. Absent on a receipt made before they were kept, and then not known. */
  earlierStorage: earlierStorage.optional(),
});
export type SubjectShredReceipt = z.infer<typeof subjectShredReceipt>;

/**
 * A subject erasure the platform owes: one that could not finish when it was asked for, for a
 * reason that passes (the scope's transition claim held, a copy move in flight, a deployment or
 * store out of reach), and that it tries again on its own until every copy has answered. It is
 * never given up on, and is never reported as erased before it has been. The row names the
 * person by the opaque subject id alone.
 */
export const owedErasure = z.object({
  tenantId,
  scopeId,
  subjectId: z.string().min(1),
  /** Tries so far. Zero is one held when it was asked for and not tried yet. */
  attempts: z.number().int().nonnegative(),
  /** When the erasure was first asked for. */
  firstAt: instant,
  /** When the platform tries it next. */
  nextAt: instant,
  /** The last try's reason, in the platform's words. */
  reason: z.string(),
});
export type OwedErasure = z.infer<typeof owedErasure>;

/** The erasure route's answer when the erasure is owed (`202`): the row, and where to read it. */
export const subjectShredOwed = z.object({
  owed: owedErasure,
  /** The erasure's status: `GET` it for the row while it is owed, and the receipt once it is done. */
  status: z.string(),
  /** #37: the forks found and held as owed with it, as on the receipt; absent when none were found or searched. */
  forks: z.array(forkErasure).optional(),
  forkNotes: z.array(z.string()).optional(),
});
export type SubjectShredOwed = z.infer<typeof subjectShredOwed>;

/** One erasure still owed to a dependent, with when it was first owed, its next try and last reason. */
export const owedDependentErasureEntry = z.object({
  tenantId,
  subjectId: z.string().min(1),
  vertical: verticalSlug,
  scopeId,
  attempts: z.number().int().nonnegative(),
  firstAt: instant,
  nextAt: instant,
  reason: z.string(),
});
export type OwedDependentErasureEntry = z.infer<typeof owedDependentErasureEntry>;

/** Everything a tenant is owed in erasures: at its scopes, and at the dependents of its masters. */
export const owedErasureList = z.object({
  erasures: z.array(owedErasure),
  dependents: z.array(owedDependentErasureEntry),
});
export type OwedErasureList = z.infer<typeof owedErasureList>;

/**
 * What the status says when it finds no erasure but the directory was restored from a copy: an erasure
 * asked between the copy and the restore is not in the record it reads.
 */
export const SHRED_STATUS_UNKNOWN_NOTE =
  'no erasure of this person at this scope is in the record, but the record was restored from a copy: ' +
  'an erasure asked between the time the copy was taken and the restore is not in it, so this record cannot say ' +
  '(the newest 20 restores are named)';

/**
 * What the status says when the person's receipts at the scope were read back to the page cap without reaching one: the
 * record further back was not read, so whether an erasure ran there is not known (its gap runs from `null` to the oldest
 * row read).
 */
export const shredStatusUnreadNoteOf = (rows: number): string =>
  `no erasure of this person at this scope is in the newest ${rows} erasure rows of the scope, and the record was not read further back, so this record cannot say whether one ran before them`;

/**
 * One erasure's status: owed (with its row), done (with the receipt the admin log holds), neither, or
 * `unknown`: neither is recorded, and the directory was restored from a copy, so an erasure asked in a
 * gap between a copy and its restore (`gaps`, newest first; `from` null where the restore named no copy
 * time) is not in the record. Only gaps that close after the scope's own provision are named: a scope
 * provisioned after a restore answers `none`. Also `unknown`, never `none`, when the scope's erasure rows were read back
 * to the page cap without reaching one of the person: a gap from `null` to the oldest row read
 * (`shredStatusUnreadNoteOf`). The gaps are the fleet's restore times, for staff only: the
 * route is staff's, and they are not for a tenant or builder door.
 */
/**
 * K-63: why a dependent app is named under `stillOwed.unconfirmed`, as a code. The two cases the status read tells apart:
 * - `not-found`: an app further down the chain found nothing under the person's id, at its door or in its own data. The
 *   app it takes its people from may know the person by an id of its own, which an erasure under this id cannot reach.
 * - `own-data-unknown`: the app's own data is not known to be erased: no receipt of an erasure there since its newest door
 *   row that erased the person, and no owed row, while its scope is still installed (as on an erasure from before
 *   dependents' own data was erased).
 * - `earlier-record-not-read`: as `not-found` now, but the records that would show an earlier erasure finding the person
 *   there were not read in full (only their newest rows are read), so an earlier find may lie beyond them. The status's
 *   `recordUnread` names that read.
 */
export const SHRED_UNCONFIRMED_REASONS = ['not-found', 'own-data-unknown', 'earlier-record-not-read'] as const;
export const shredUnconfirmedReason = z.enum(SHRED_UNCONFIRMED_REASONS);
export type ShredUnconfirmedReason = z.infer<typeof shredUnconfirmedReason>;

/** What to do next about an app named under `unconfirmed`, by reason, in fixed words. */
export const SHRED_UNCONFIRMED_NEXT: Readonly<Record<ShredUnconfirmedReason, string>> = {
  'not-found':
    'Do not wait for done: nothing retries this app, and the status names it until a newer erasure confirms the person there. ' +
    'Check the id first: the app it takes its people from (via) may know the person by an id of its own, and an erasure under ' +
    'this id does not reach that one.',
  'own-data-unknown':
    "Ask the erasure again at the scope this status is about: it erases the app's own data and records the receipt that " +
    'confirms it. An app uninstalled since is no longer named.',
  'earlier-record-not-read':
    'Nothing was found there now, and an earlier find may lie beyond the records read (recordUnread). Check the person\'s ' +
    "earlier erasure receipts at the app's scope, or the admin log for this person, for an erasure that found them there; " +
    'this status names the app until a newer erasure confirms the person there.',
};

/** K-63: one app named under `unconfirmed`, with its slug, why, and what to do next. No personal data and no other app's error text. */
export const shredUnconfirmedApp = z.object({
  vertical: verticalSlug,
  scopeId,
  /** The app it takes its people from, when that is not the app the person was erased at (as on the dependent line). */
  via: verticalSlug.optional(),
  reason: shredUnconfirmedReason,
  /** `SHRED_UNCONFIRMED_NEXT` for the reason. */
  next: z.string().min(1),
});
export type ShredUnconfirmedApp = z.infer<typeof shredUnconfirmedApp>;

/** The `unconfirmedApps` line of a dependent line, for `reason`. */
export function shredUnconfirmedAppOf(line: { readonly vertical: string; readonly scopeId: string; readonly via?: string }, reason: ShredUnconfirmedReason): ShredUnconfirmedApp {
  return shredUnconfirmedApp.parse({ vertical: line.vertical, scopeId: line.scopeId, ...(line.via === undefined ? {} : { via: line.via }), reason, next: SHRED_UNCONFIRMED_NEXT[reason] });
}

/**
 * What an erasure still owes beyond its own scope, for one person: each fork of the scope still owed it,
 * and each dependent app still owed it (the dependents' ledger is keyed by tenant and person, so a
 * dependent owed for this person by an erasure at another of the tenant's masters is named too).
 */
export const subjectShredStillOwed = z.object({
  forks: z.array(scopeId),
  dependents: z.array(z.object({ vertical: verticalSlug, scopeId })),
  /**
   * K-63: every other scope of the tenant the person's erasure is still owed at, beyond this scope's forks: the dependent
   * apps' own data, their forks, and any other erasure of the person not landed yet. Read from the owed-erasure ledger by
   * subject, so it holds after a directory restore. Absent when there is none, and on an answer from before it.
   */
  ownData: z.array(scopeId).optional(),
  /**
   * K-63: each dependent app where the erasure of the person is not confirmed. Its line says `not-found` (nothing was
   * found there under the person's id, which the app between may have replaced with one of its own), or its own data
   * is not known to be erased: no receipt of an erasure there since its newest door row that erased the person, and no
   * owed row, while its scope is still installed. A line from before dependents' own data was erased is such a line;
   * asking the erasure again erases it. Nothing is retried for it; the status is never `done` while one is named.
   * Absent when there is none.
   */
  unconfirmed: z.array(scopeId).optional(),
  /**
   * K-63: the same apps as `unconfirmed`, in the same order, each with its slug, the reason code and what to do next
   * (`SHRED_UNCONFIRMED_NEXT`). Additive: `unconfirmed` stays as it was for a reader that knows only it. Absent when
   * `unconfirmed` is, and on an answer from before it.
   */
  unconfirmedApps: z.array(shredUnconfirmedApp).optional(),
  /**
   * K-63: the apps only a past link that is contradicted or cannot be read leads to (`dependentNotReached`),
   * which the erasure did not reach and nothing retries. Judged by the tenant's installs as they stand when the status is
   * read, not when the erasure ran; one where the person has been erased since (its key a tombstone) is not named. The
   * status is never `done` while one is named. Absent when there is none.
   */
  notReached: z.array(dependentNotReached).optional(),
  /** K-63: the installs could not be read, so the status cannot tell what was left out; never `done` while present. */
  notReachedUnread: z.string().min(1).optional(),
  /**
   * K-63: the admin record the answer rests on (this scope's erasure rows, the tenant's rows of the apps that take their
   * people from it, a dependent scope's erasure rows) was read back page by page to the page cap without reaching the
   * time the answer needs, so what the erasure leaves open is not known in full: what was not read, in words. Never
   * `done` while present. Absent when every read reached its time.
   */
  recordUnread: z.string().min(1).optional(),
  /**
   * #5537: the removed copies of the scope whose storage was left (`strandedCopy`), as on the receipt, which the
   * erasure did not reach and nothing retries. Judged when the status is read. The status is never `done` while one
   * is named, so an erasure that read `done` before reads not done once such a copy is found. Absent when there is none.
   */
  stranded: z.array(strandedCopy).optional(),
  /**
   * #5537: such copies could not all be read or followed back (a read failed, too many, an origin nothing records,
   * a chain past the limit or the read budget), so the status cannot tell whether one holds the person; never `done`
   * while present.
   */
  strandedUnread: z.string().min(1).optional(),
  /**
   * #37: the stores on the receipt that the app declared itself, as the ledger has them when the status is read. No
   * erasure reaches one, nothing retries it, and an app has no way to say that it erased the person there, so the status
   * is not `done` for as long as one exists. The `ATTACHMENTS` bucket is on the receipt alone. Absent when there is none.
   */
  unreachedStores: z.array(unreachedStore).optional(),
  /** #37: the stores could not be read, so the status cannot tell; never `done` while present. */
  unreachedStoresUnread: z.string().min(1).optional(),
  /**
   * What the receipts of this scope, of the apps that take their people from it and of the copies of each name as not declared (`notDeclaredOf`):
   * nothing asked it and nothing says whether it holds people. Never `done` while one is named: the app declares it, is
   * pushed, and the erasure is asked again. Absent when there is none.
   */
  notDeclared: z.array(notDeclared.extend({ scopeId })).optional(),
  /**
   * The scopes among them whose receipt says that an app version could not say which tables it does not erase or keeps
   * (`undeclared.partly`): never `done` while one is named. A receipt from before the tables were recorded is not one.
   */
  notDeclaredUnread: z.array(scopeId).optional(),
});
export type SubjectShredStillOwed = z.infer<typeof subjectShredStillOwed>;

/** An `erased` status's note when something is still open: the opening (`shredStillOwedNoteOf`), then `SHRED_STATUS_ERASED_NOTE`. */
export function shredErasedNoteOf(open: string): string {
  return `${open} Here, ${SHRED_STATUS_ERASED_NOTE}.`;
}

/**
 * The opening of a `done-here` status's `note`: that this scope is done, that the erasure is not finished, and what is
 * still owed, not confirmed or not known, by app slug or count, each naming the `stillOwed` field that has the detail.
 * Read before "Done here means …", so a reader of the note alone does not take `done-here` for finished.
 */
export function shredStillOwedNoteOf(s: SubjectShredStillOwed): string {
  const slugs = (lines: readonly { vertical: string }[]) => [...new Set(lines.map((l) => l.vertical))].join(', ');
  const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  const parts: string[] = [];
  if (s.forks.length > 0) parts.push(`it is still owed at ${count(s.forks.length, 'fork', 'forks')} of this scope (forks)`);
  const takes = new Set(s.dependents.map((d) => d.vertical)).size === 1 ? 'takes its' : 'take their';
  if (s.dependents.length > 0) parts.push(`it is still owed at ${slugs(s.dependents)}, which ${takes} people from here (dependents)`);
  if ((s.ownData ?? []).length > 0) parts.push(`it is still owed at ${count(s.ownData!.length, 'other scope', 'other scopes')} of the tenant (ownData)`);
  const apps = s.unconfirmedApps ?? [];
  const notFound = apps.filter((a) => a.reason === 'not-found');
  const unknownOwn = apps.filter((a) => a.reason === 'own-data-unknown');
  if (notFound.length > 0) parts.push(`it is not confirmed at ${slugs(notFound)}: nothing was found there under the person's id (unconfirmedApps)`);
  if (unknownOwn.length > 0) parts.push(`it is not confirmed at ${slugs(unknownOwn)}: the app's own data is not known to be erased (unconfirmedApps)`);
  const shallow = apps.filter((a) => a.reason === 'earlier-record-not-read');
  if (shallow.length > 0) parts.push(`it is not confirmed at ${slugs(shallow)}: nothing was found there now, and an earlier find may lie beyond the records read (unconfirmedApps, recordUnread)`);
  if (apps.length === 0 && (s.unconfirmed ?? []).length > 0) parts.push(`it is not confirmed at ${count(s.unconfirmed!.length, 'app', 'apps')} (unconfirmed)`);
  if ((s.notReached ?? []).length > 0) parts.push(`it did not reach ${slugs(s.notReached!)}, and nothing retries them (notReached)`);
  if (s.notReachedUnread !== undefined) parts.push("what it leaves out is not known: the tenant's installs could not be read (notReachedUnread)");
  if (s.recordUnread !== undefined) parts.push('what is left open is not known in full: the record was not read back far enough (recordUnread)');
  if ((s.stranded ?? []).length > 0) parts.push(`it may still be held by ${count(s.stranded!.length, 'removed copy', 'removed copies')} of this scope whose storage was left, which nothing retries (stranded)`);
  if (s.strandedUnread !== undefined) parts.push('whether a removed copy of this scope still holds the person is not known (strandedUnread)');
  if ((s.unreachedStores ?? []).length > 0) parts.push(`it does not reach ${s.unreachedStores!.map((u) => `${unreachedStoreName(u)} of ${u.vertical}`).join(', ')}, which may still hold the person and which nothing retries (unreachedStores)`);
  if (s.unreachedStoresUnread !== undefined) parts.push("whether a store kept for the tenant still holds the person is not known (unreachedStoresUnread)");
  if ((s.notDeclared ?? []).length > 0) {
    parts.push(`${[...new Set(s.notDeclared!.map((d) => `'${d.module}'`))].join(', ')} ${new Set(s.notDeclared!.map((d) => d.module)).size === 1 ? 'has' : 'have'} ` +
      'records nothing was asked about and nothing declares: declare them, push the app and erase again. Those in a script the app has left stay until its copy is deleted (notDeclared)');
  }
  if ((s.notDeclaredUnread ?? []).length > 0) {
    parts.push(`an app version at ${count(s.notDeclaredUnread!.length, 'scope', 'scopes')} could not say which of its tables it does not erase or keeps: push the app and erase again (notDeclaredUnread)`);
  }
  return `This scope is done, but the erasure is not finished: ${parts.length > 0 ? parts.join('; ') : 'see stillOwed'}.`;
}

/**
 * Whether an erasure's `stillOwed` leaves nothing open for the person, so its status may say `done`: the one place that
 * decides it. Every field is judged, the schema's and any other the value carries, and a field is clear only when absent
 * or an empty list, so a field added to `subjectShredStillOwed` keeps an erasure open with no change here.
 */
export function stillOwedIsClear(stillOwed: SubjectShredStillOwed): boolean {
  const keys = new Set([...Object.keys(subjectShredStillOwed.shape), ...Object.keys(stillOwed)]);
  return [...keys].every((key) => {
    const value = (stillOwed as Record<string, unknown>)[key];
    return value === undefined || (Array.isArray(value) && value.length === 0);
  });
}

/** What the status says when the record has no receipt but the scope's key for the person is a tombstone. */
export const SHRED_STATUS_ERASED_NOTE =
  "this person's key at this scope is recorded as destroyed, so an erasure ran here, but its receipt is not in the record " +
  '(the record was restored from a copy, or the erasure predates receipts): its counts and time are not known';

export const subjectShredStatus = z.discriminatedUnion('state', [
  z.object({ state: z.literal('owed'), owed: owedErasure }),
  /**
   * Done here and nothing left open: no fork of the scope and no dependent app is still owed it, unconfirmed or not
   * reached. `note` (`shredStatusNoteOf`): what done covers and that some records are kept, with why the file events
   * were not counted when they were not. Optional only so a status read before it parses.
   */
  z.object({
    state: z.literal('done'),
    at: instant,
    receipt: subjectShredReceipt,
    note: z.string().optional(),
    /**
     * When the last part of the erasure finished: the newest of this scope's receipt (`at`), each fork's receipt, each
     * dependent's door row that erased the person and each dependent's own-data receipt. `at` is when the erasure landed
     * at this scope only; the forks and the dependents can finish much later. Read from rows already stored. Absent on an
     * answer from before it, and when a fork's receipt was not within the rows read back, so it is never named too early.
     * A door row names the tenant, not the master, so an erasure of the same person from another of the tenant's scopes
     * can make it later than this erasure's own finish, never earlier.
     */
    finishedEverywhereAt: instant.optional(),
  }),
  /** Done at this scope, with `stillOwed` naming the forks and dependent apps it is still owed at, or not confirmed at. `note` as on `done`. */
  z.object({ state: z.literal('done-here'), at: instant, receipt: subjectShredReceipt, stillOwed: subjectShredStillOwed, note: z.string().optional() }),
  /** No receipt in the record, but the key is a tombstone: erased, receipt lost. `stillOwed` as on `done-here`. */
  z.object({ state: z.literal('erased'), receipt: z.null(), note: z.string(), stillOwed: subjectShredStillOwed }),
  z.object({ state: z.literal('none') }),
  z.object({
    state: z.literal('unknown'),
    gaps: z.array(z.object({ from: instant.nullable(), to: instant })).min(1),
    note: z.string(),
  }),
]);
export type SubjectShredStatus = z.infer<typeof subjectShredStatus>;

/**
 * One entitlement grant, widened from a bare SKU flag to express a plan (#33):
 * quota, expiry, tier. The paying customer is the vertical builder (D-33), so
 * these fields describe the builder's subscription — the tenants underneath are
 * what the plan is measured in.
 *
 * `expiresAt` is the subscription boundary and the one field the kernel itself
 * enforces: an expired grant fails closed at the per-invoke gate, exactly as if
 * revoked — checked lazily at read like permission tuples, never swept. The row
 * stays visible in `listEntitlements` so a lapsed trial can be renewed.
 *
 * `quota` and `plan` are expression only: the store records "500 work orders/mo
 * on 'pro'" but counting usage against it is the consumer's job (the builder
 * portal, control-plane.md §5's meters). A null quota is today's boolean flag;
 * a null plan is an ungrouped key.
 */
export const entitlementGrant = z.object({
  // min(1), not the manifest's key regex: this shape READS the store back, and a
  // console-granted legacy key must round-trip rather than brick the list.
  entitlementKey: z.string().min(1),
  /** Null = perpetual. ISO instant, compared lexically against now at the gate. */
  expiresAt: instant.nullable(),
  /** Plan quantity for this key. Null = plain on/off SKU flag. Never enforced here. */
  quota: z.number().int().positive().nullable(),
  /** Tier grouping ('pro') — makes a plan data instead of operator convention. */
  plan: z.string().min(1).nullable(),
  /** Stamped platform-side at grant. Null only on rows born before #33. */
  grantedAt: instant.nullable(),
  grantedBy: platformActorId.nullable(),
});
export type EntitlementGrant = z.infer<typeof entitlementGrant>;

/**
 * What an operation handler reads through `ctx.entitlement(key)` / `ctx.entitlements()`
 * (#304) — the request-time, in-scope view of a grant. A deliberately narrower shape than
 * `entitlementGrant`: it drops the audit fields (`grantedAt`/`grantedBy`) a running vertical
 * has no business acting on, and it only ever names a **currently-held** entitlement —
 * expiry is applied at read (an expired grant is absent from the view, exactly as it is
 * absent from the gate), so a returned view is by construction live.
 *
 * `plan` and `quota` are carried but **not** enforced by the kernel (#33): the vertical
 * reads the number and enforces its own quota; the kernel enforces only presence + expiry.
 * On a hosted vertical this is read from the scope-local projection (scope-local-permissions.md),
 * never a control-plane binding.
 */
export const entitlementView = z.object({
  /** The entitlement/SKU key. */
  key: z.string().min(1),
  /** Tier grouping ('pro'), or null for an ungrouped key. Expression only — not enforced. */
  plan: z.string().min(1).nullable(),
  /** Plan quantity, or null for a plain on/off flag. Expression only — the vertical counts usage. */
  quota: z.number().int().positive().nullable(),
  /** Null = perpetual. A non-null value is always in the future (an expired grant is not viewable). */
  expiresAt: instant.nullable(),
});
export type EntitlementView = z.infer<typeof entitlementView>;

/**
 * The plan half of a grant call. PATCH semantics, deliberately: an omitted field
 * PRESERVES what the row already carries, an explicit null clears it. Re-granting
 * on an idempotent path (re-provisioning grants keys freely) must not silently
 * turn a trial perpetual by erasing its expiry.
 */
export const entitlementGrantInput = z.object({
  expiresAt: instant.nullable().optional(),
  quota: z.number().int().positive().nullable().optional(),
  plan: z.string().min(1).nullable().optional(),
  /**
   * A note for this change alone (#3186): written to the change's admin-log row (`after.note`) and never
   * stored on the grant, so no scope's copy of the grant carries it. A grant with a note is always a change
   * to record, even when its fields are unchanged.
   */
  note: z.string().trim().min(1).max(1000).optional(),
});
// `z.input`, not `z.infer`: callers hand in plain ISO strings; the adapters
// parse (and brand) at the boundary.
export type EntitlementGrantInput = z.input<typeof entitlementGrantInput>;

/**
 * The neutral identity seam (D-16; control-plane.md §6 "principal derivation").
 * An auth adapter at the edge (Better Auth, an OIDC issuer, …) authenticates a
 * user and maps its external identity to a Substrat principal + home node. The
 * kernel never learns HOW a caller authenticated, only WHO they are — the
 * mechanism stays a swappable adapter. Authentication only: authorization is
 * roles/grants, and `provider` keeps N adapters (and OIDC upstreams) distinct.
 */
export const identityLink = z.object({
  provider: z.string().min(1), // 'better-auth' | 'oidc:<issuer>' | …
  externalId: z.string().min(1), // the provider's stable user id (e.g. the OIDC `sub`)
  principal: principalId,
  tenantId,
  scopeId: scopeId.optional(), // omitted = tenant-level home
});
export type IdentityLink = z.infer<typeof identityLink>;

/**
 * One tenant's identity link as it travels INTO a deployment (#406) — the shape the
 * platform delivers with provisioning/reconcile and the vertical projects into its
 * scope, alongside entitlements (#310). No `tenantId`: the payload is already scoped
 * to one tenant, and carrying it per-row would invite a mismatch with the address the
 * platform provisioned. The control plane stays the audited source of truth; a
 * projected link is a read-time copy, replaced wholesale on the next projection.
 */
export const projectedIdentityLink = identityLink.omit({ tenantId: true });
export type ProjectedIdentityLink = z.infer<typeof projectedIdentityLink>;

/**
 * A hosted scope's OWNER SEAT as the platform sees it (#925). The seat is minted empty at
 * provision — the platform knows the principal it minted but not the login the tenant's
 * issuer will emit — and bound later by a verified subject. `unclaimed` is the state that
 * used to be invisible: an instance nobody has signed in to, reachable by whoever signs in
 * first. `firstSignIn` says whether that plain path is still open (it closes on a window
 * after provision); `claimLink` says whether a platform-minted claim link is outstanding.
 * `unknown` ⇒ the vertical keeps no record of this scope (never provisioned through its
 * directory). Read from the vertical's `/internal/owner-seat`, relayed to the dashboard.
 *
 * `peopleFrom` is added by the control plane, never by the vertical: the app whose people this
 * one takes (K-63, `docs/rfc/dependent-people.md`), read off the running version's `people`
 * declaration. Such an app has no owner seat of its own to claim, whatever `state` its directory
 * reports, and its door refuses a claim link. ABSENT = not a dependent, or a control plane older
 * than the field.
 *
 * `peopleChoice` is added beside `peopleFrom` when no binding of the install records that master
 * (`peer_bindings.people`), which the directory refuses its calls to the master for (K-63):
 * `ambiguous` (several installs of the master: the tenant chooses on the peers panel), `not-installed`
 * (none), `bound-unavailable` (the bound one went away), `unbound` (the tenant has one live install of
 * it, which an install or a promote would bind, and none has yet). ABSENT = bound, or not a dependent.
 *
 * `addressReserved` is the vertical's (#3202): present, `true`, only while the seat is unclaimed and
 * reserved for an address, so a sign-in whose issuer verified that address claims it though
 * `firstSignIn` is closed. The address itself is never part of the answer. ABSENT = not reserved,
 * which is every app from before #3730; the dashboard's Visit sends those through a claim link once
 * the window has closed (#3723).
 */
export const ownerSeat = z.object({
  state: z.enum(['claimed', 'unclaimed', 'unknown']),
  owner: principalId.nullable(),
  firstSignIn: z.object({ open: z.boolean(), until: z.string().nullable() }).nullable(),
  claimLink: z.object({ expiresAt: z.string() }).nullable(),
  addressReserved: z.literal(true).optional(),
  peopleFrom: verticalSlug.optional(),
  peopleChoice: z.enum(['ambiguous', 'not-installed', 'bound-unavailable', 'unbound']).optional(),
});
export type OwnerSeat = z.infer<typeof ownerSeat>;

/**
 * A freshly minted owner-claim link (#925): the URL the installer opens to bind their login
 * to the seat, and when it stops working. The token is IN the URL and nowhere else — the
 * vertical stores only its hash, and no caller persists this shape; it rides one exchange
 * from the vertical through the control plane to the dashboard's screen.
 */
export const ownerClaimLink = z.object({
  claimUrl: z.string().url(),
  expiresAt: z.string(),
});
export type OwnerClaimLink = z.infer<typeof ownerClaimLink>;

/**
 * An installed vertical's MEMBERS, as the platform may see them (#1150) — read from the
 * vertical's `/internal/members` for one scope and relayed to the dashboard. `roles` are the
 * roles the vertical lets a person be invited at (its declared, human-assignable set, not
 * every role it defines). A member is a principal holding a scope-level role: `logins` counts
 * the verified subjects bound to it in the vertical's identity directory (0 = nobody signs in
 * as it yet), `email` is the address its invite named, if any, and `owner` marks the owner
 * of record — whom removal refuses (hand the seat over instead, #1665). `invites` are the
 * open ones, never with a token; each carries the role it was minted at and the roles its
 * principal holds now, which can differ, and only the second authorizes anything.
 */
export const scopeMember = z.object({
  principal: principalId,
  roles: z.array(z.string()),
  logins: z.number().int().nonnegative(),
  email: z.string().nullable(),
  owner: z.boolean(),
});
export const scopeMemberInvite = z.object({
  principal: principalId,
  /** The role the invite was minted at — what its link and email were sent for. Display only. */
  roleKey: z.string(),
  /** The scope roles its pre-minted principal holds NOW — what every bound is asked about. */
  roles: z.array(z.string()),
  email: z.string().nullable(),
  createdAt: z.number(),
  /**
   * Where the invite's link stands (#1686) — so a link the scope revoked or that expired is
   * never shown as open. Null for an invite minted before links were capabilities; absent from a
   * vertical that predates it.
   */
  link: becomeLinkState.nullable().optional(),
});
export const scopeMembers = z.object({
  roles: z.array(z.string()),
  members: z.array(scopeMember),
  invites: z.array(scopeMemberInvite),
});
export type ScopeMember = z.infer<typeof scopeMember>;
export type ScopeMembers = z.infer<typeof scopeMembers>;

/** A member invite the platform asked for (#1150): shown once, like an owner-claim link. */
export const memberInviteLink = z.object({
  principal: principalId,
  roleKey: z.string(),
  email: z.string().nullable(),
  acceptUrl: z.string().url(),
});
export type MemberInviteLink = z.infer<typeof memberInviteLink>;

/** The dashboard's member writes (#1150). The scope comes from the address; the caller from the token. */
export const memberInviteInput = z.object({ email: z.string().email().optional(), roleKey: z.string().min(1) }).strict();
export const memberRoleInput = z.object({ from: z.string().min(1), to: z.string().min(1) }).strict();

/** What a removal took (#1150): the scope roles revoked, the logins unbound, whether an open invite went. */
export const memberRemoval = z.object({
  revoked: z.array(z.string()),
  unbound: z.number().int().nonnegative(),
  inviteWithdrawn: z.boolean(),
});
export type MemberRemoval = z.infer<typeof memberRemoval>;

/**
 * #3721: what the stored definition of a seated role says about who may hold it. `person` and
 * `system` are recorded holders; `unrecorded` is a row stored before holders were recorded (#2480),
 * whose seats a person and a vertical's host principal made alike; `none`, no definition stored.
 */
export const roleSeatHolder = z.enum(['person', 'system', 'unrecorded', 'none']);
export type RoleSeatHolder = z.infer<typeof roleSeatHolder>;

/**
 * #3721: one live scope-level role seat, with what the role's stored definition says of its holder
 * and whether the principal is the scope's owner of record. Staff read it before taking one back.
 */
export const roleSeat = z.object({
  principal: principalId,
  roleKey: z.string().min(1),
  holder: roleSeatHolder,
  owner: z.boolean(),
}).strict();
export const roleSeats = z.object({ seats: z.array(roleSeat) }).strict();
export type RoleSeat = z.infer<typeof roleSeat>;
export type RoleSeats = z.infer<typeof roleSeats>;

/**
 * #3721: the one seat a take-back names. Never a list: a take-back takes one seat, never in bulk.
 * `systemHeld` is the caller's explicit word that it means to take a seat in a role stored
 * `holder: 'system'` — the app's own automation working — which is refused without it.
 */
export const roleSeatTakeBackInput = z.object({
  principal: principalId,
  roleKey: z.string().min(1),
  systemHeld: z.literal(true).optional(),
}).strict();
export type RoleSeatTakeBackInput = z.infer<typeof roleSeatTakeBackInput>;

/** #3721: what a take-back left: the scope roles the principal still holds there. */
export const roleSeatTakeBack = z.object({
  principal: principalId,
  roleKey: z.string().min(1),
  remaining: z.array(z.string()),
}).strict();
export type RoleSeatTakeBack = z.infer<typeof roleSeatTakeBack>;

/**
 * What the control plane's answer to an AUDITED change carries beside its result (#2064): the
 * owner hand-over and the member changes. `operationId` pairs the change's admin-log rows.
 * `auditWarning` is present only when the change went through but its outcome row could not be
 * written. The answer is still a success, because the change happened: a client shows the
 * result and the warning, and must not offer to make the change again.
 */
export interface AuditedAnswer {
  operationId: string;
  auditWarning?: string;
}

/**
 * An owner HAND-OVER request (#1665): the current owner of record and the member who takes
 * over. Two principals in the scope's own identity directory. The scope comes from the address.
 * One principal on both sides is refused here, before anything is reached. `abandon: true`
 * instead closes the OPEN hand-over `from → to` without finishing it (staff's way out of one
 * that can no longer finish), writing no seat or revoke.
 */
export const ownerTransferPair = z.object({ from: principalId, to: principalId, abandon: z.literal(true).optional() });
/** The one refusal both hand-over bodies share: `ownerTransferInput` and vertical-host's. */
export const distinctOwnerTransfer: [(b: { from: string; to: string }) => boolean, { message: string; path: string[] }] = [
  (b) => b.from !== b.to,
  { message: '`from` and `to` must be different principals', path: ['to'] },
];
export const ownerTransferInput = ownerTransferPair.strict().refine(...distinctOwnerTransfer);

/**
 * What the vertical's identity directory answered to the record half of a hand-over (#1665).
 * `transferred` moved `owner_of_record` and opened the hand-over; `already` found this same
 * `from → to` still open (a retry, which the flow finishes); `done` found it finished (a repeat,
 * which seats and revokes nothing). `refused` wrote nothing: the scope has no owner here
 * (`unknown`), the seat is still unclaimed, `from` is not the owner this record was handed from,
 * no login is bound to `to` (`not-member`), `to` holds no role here (`no-role`), ANOTHER hand-over is still open (`in-flight`), or THIS one is open but
 * can no longer finish because `to` has since been removed (`wedged`: abandon it).
 */
export const ownerTransferOutcome = z.enum(['transferred', 'already', 'done', 'abandoned']);
export const ownerTransferRecord = z.discriminatedUnion('outcome', [
  z.object({ outcome: ownerTransferOutcome.exclude(['abandoned']), owner: principalId }),
  z.object({
    outcome: z.literal('refused'),
    owner: principalId.nullable(),
    reason: z.enum(['unknown', 'same-principal', 'unclaimed', 'not-owner', 'not-member', 'no-role', 'in-flight', 'wedged']),
    /** On `in-flight` / `wedged`: the hand-over still open — to resend, or to abandon. */
    inFlight: z.object({ from: principalId, to: principalId }).optional(),
  }),
]);
export type OwnerTransferRecord = z.infer<typeof ownerTransferRecord>;

/**
 * What the directory answered to an abandon (#1665): `abandoned` closed the open hand-over;
 * `not-open` found no open hand-over with that pair; `healthy` found it open and still able to
 * finish (`to` still signs in and holds a role), which is resent, not abandoned. Only
 * `abandoned` wrote anything.
 */
export const ownerTransferAbandon = z.enum(['abandoned', 'not-open', 'healthy']);

/**
 * A completed hand-over (#1665), as `/internal/owner-transfer` answers it. `owner` is the new
 * owner of record. `outcome` is the directory's: `transferred` (this call moved it), `already`
 * (this call finished one a failure had left open) or `done` (it was finished before, and this
 * call changed nothing), or `abandoned` (this call closed the open hand-over without finishing
 * it, seating and revoking nothing). `fromRevoked` is false when `from` held no live scope-level owner seat
 * to take back — on a `done`, always. It says nothing about the TENANT level: a role `from` holds
 * there (projected into the scope) is not the vertical's to revoke, so `false` can mean `from`
 * still acts as owner through it. Take that one back on the platform (the tenant's role
 * assignments) if the hand-over is meant to remove them.
 */
export const ownerTransferResult = z.object({
  scopeId: scopeId,
  from: principalId,
  owner: principalId,
  outcome: ownerTransferOutcome,
  fromRevoked: z.boolean(),
});
export type OwnerTransferResult = z.infer<typeof ownerTransferResult>;

/** How much error text a `refused`/`failed`/`unknown` audit row keeps (#2064: one cap for every
 *  intent-then-outcome audit): the append-only log is no place for a vertical's whole response,
 *  and the caller got that in full already. */
export const AUDIT_ERROR_MAX = 300;
/** @deprecated Since #2064 one cap serves every audited change: use `AUDIT_ERROR_MAX`. */
export const OWNER_TRANSFER_AUDIT_ERROR_MAX = AUDIT_ERROR_MAX;
/**
 * One row of an owner hand-over's audit (#1665), for `HostAdmin.recordOwnerTransfer`: an
 * `intent`, then `applied`, `refused` (the vertical's 409) or `failed`, paired by `operationId`.
 * `unknown` is the platform sweep's row for an intent whose outcome was never written (#2064):
 * the call's result is not known to the log, and `error` says so. A real outcome landing after
 * it is the later row, and the one to read.
 * No `id`, `at` or actor: the adapter stamps the first two and the request supplies the third.
 */
const ownerTransferAuditRow = <T extends z.ZodRawShape>(phase: T) =>
  z
    .object({
      ...phase,
      tenantId,
      scopeId,
      operationId: auditOperationId,
      from: principalId,
      to: principalId,
      /** Present on every row of an abandon, so the log tells one from a hand-over. */
      abandon: z.literal(true).optional(),
    })
    .strict();
export const ownerTransferAudit = z.discriminatedUnion('phase', [
  ownerTransferAuditRow({ phase: z.literal('intent') }),
  ownerTransferAuditRow({ phase: z.literal('applied'), outcome: ownerTransferOutcome, fromRevoked: z.boolean() }),
  ownerTransferAuditRow({ phase: z.enum(['refused', 'failed', 'unknown']), error: z.string().max(AUDIT_ERROR_MAX) }),
]);
export type OwnerTransferAudit = z.infer<typeof ownerTransferAudit>;

/**
 * One row of a dashboard member change's audit (#1150), for `HostAdmin.recordMemberChange`: an
 * `intent`, then `applied`, `refused` (the vertical's 4xx: nothing written) or `failed`, paired by
 * `operationId`. `principal` is the member changed — on an invite's intent, not yet minted.
 * `unknown` is the platform sweep's row for an intent with no outcome, as `ownerTransferAudit`'s.
 * No `id`, `at` or actor, for `ownerTransferAudit`'s reason.
 */
export const memberChangeAudit = z
  .object({
    phase: z.enum(['intent', 'applied', 'refused', 'failed', 'unknown']),
    tenantId,
    scopeId,
    operationId: auditOperationId,
    // #3721: `take-back` is staff taking back one named scope seat, made by no person in the scope,
    // so it is the one change with no `caller`; the admin row's actor says who asked.
    change: z.enum(['invite', 'role', 'remove', 'take-back']),
    caller: principalId.optional(),
    principal: principalId.optional(),
    roleKey: z.string().optional(),
    from: z.string().optional(),
    to: z.string().optional(),
    revoked: z.array(z.string()).optional(),
    /** #3721: on a take-back, the caller acknowledged the seat is in a role stored `holder: 'system'`. */
    systemHeld: z.literal(true).optional(),
    error: z.string().max(AUDIT_ERROR_MAX).optional(),
  })
  .strict()
  .refine((row) => (row.change === 'take-back') === (row.caller === undefined), {
    message: "a member change names its caller, and only a staff take-back ('take-back') names none",
    path: ['caller'],
  });
export type MemberChangeAudit = z.infer<typeof memberChangeAudit>;

/** Intent and outcome of one tenant's explicit peer-instance choice (#1720). */
export const peerBindingAudit = z.object({
  phase: z.enum(['intent', 'applied', 'refused', 'failed', 'unknown']),
  tenantId,
  scopeId,
  operationId: auditOperationId,
  vertical: z.string().min(1),
  targetScopeId: scopeId.nullable(),
  previousScopeId: scopeId.nullable().optional(),
  changed: z.boolean().optional(),
  error: z.string().max(AUDIT_ERROR_MAX).optional(),
  /** App contracts step 5b: the contracts a contract binding writes, sorted. Absent on a peer or people binding. */
  contracts: z.array(z.string().min(1)).optional(),
  /** K-63: the write records the target as the caller's people master. Absent on every other write. */
  people: z.literal(true).optional(),
}).strict();
export type PeerBindingAudit = z.infer<typeof peerBindingAudit>;

/** Intent and outcome of an explicit poll-connector landing binding, or of taking one off. */
export const connectionBindingAudit = z.object({
  phase: z.enum(['intent', 'applied', 'refused', 'failed', 'unknown']),
  /** Set when the binding was taken off: `operation` and `permission` are what it held. */
  removed: z.literal(true).optional(),
  tenantId,
  scopeId,
  operationId: auditOperationId,
  connectionId,
  provider: z.string().min(1),
  operation: z.string().min(1),
  permission: permissionKey,
  /** Fortnox landing kind; absence is the legacy ledger binding. */
  kind: z.enum(['ledger', 'supplier-invoice']).optional(),
  /** What a Fortnox ledger binding lands: the monthly sums, or the whole SIE file. */
  form: z.enum(['summary', 'sie']).optional(),
  /** How many years before the current one a Fortnox ledger binding keeps. */
  years: z.union([z.literal('all'), z.number().int().nonnegative()]).optional(),
  /** How far back a Fortnox invoice binding's first pass reads: days, or `all`. */
  firstPass: z.union([z.literal('all'), z.number().int().positive()]).optional(),
  /** The operations a Fortnox invoice binding writes back through. */
  writeback: z.object({ read: z.string().min(1), record: z.string().min(1) }).optional(),
  organizationId: z.number().int().positive().nullable().optional(),
  currency: z.string().regex(/^[A-Z]{3}$/).optional(),
  window: z.object({ fromYear: z.number().int(), toYear: z.number().int() }).nullable().optional(),
  horizonYears: z.number().int().min(0).optional(),
  /** microsoft365 (#2101): the channel folder's drive path the binding names. */
  folder: z.string().min(1).max(400).optional(),
  /**
   * #4315 (§11 Q4): set when the tenant changed the folder's mode, `read` or `read-write`: the mode
   * it was set to. `operation` and `permission` are the binding's, which the change leaves as they were.
   */
  mode: sourceBindingMode.optional(),
  error: z.string().max(AUDIT_ERROR_MAX).optional(),
  /**
   * #2732: the tenant principal whose in-scope, permission-checked act asked for this binding or
   * unbinding through the connection relay (§3.5.1), beside the platform actor that effected it.
   */
  requestedBy: z.string().min(1).max(200).optional(),
}).strict();
export type ConnectionBindingAudit = z.infer<typeof connectionBindingAudit>;

/**
 * #4823 (D-99): one scope added to a tenant connection's share list, or taken off it. Written once
 * the list moved. A removal also says whether it took the scope's binding off (`unbound`).
 */
export const connectionShareAudit = z.object({
  tenantId,
  scopeId,
  connectionId,
  provider: z.string().min(1),
  /** `true`: the scope may now bind the connection. `false`: it may not, and its use has ended. */
  shared: z.boolean(),
  unbound: z.boolean().optional(),
  /** The tenant principal who asked: the connection's holder for a share, anyone permitted for a removal. */
  requestedBy: z.string().min(1).max(200).optional(),
}).strict();
export type ConnectionShareAudit = z.infer<typeof connectionShareAudit>;

/**
 * How an identity pool relates to tenants (K-23) — the fact that decides whether the
 * same `externalId` seen in two tenants is one human or two.
 *
 * `central`: one pool serving many tenants. The same external subject IS the same
 * person everywhere, which is what lets one login belong to several tenants (§4.3's
 * staff case, and a branded multi-tenant consumer product like RallyPoint).
 *
 * `tenant-bound`: one pool serving exactly one tenant. Subject ids are unique only
 * within it, so the same `externalId` in another tenant is a DIFFERENT person — the
 * white-label case, where a consumer of two shops is correctly two accounts.
 *
 * Topology, not audience. The audiences in §4.3 are descriptive; this is enforceable.
 */
export const poolTopology = z.enum(['central', 'tenant-bound']);
export type PoolTopology = z.infer<typeof poolTopology>;

/**
 * Persisted central identity-pool key shared by the dashboard and the control plane.
 * It is independent of the runtime OIDC issuer. Existing identity links use this value.
 */
export const PLATFORM_IDENTITY_PROVIDER = 'authhero';

/**
 * A registered identity provider. `provider` names exactly one pool, so separate
 * per-tenant deployments take distinct provider strings (`oidc:<issuer>`) — which the
 * `identityLink` comment above already assumed.
 *
 * `tenantId` is non-null exactly when `topology` is `tenant-bound`: it is the one
 * tenant that pool may serve, and linking into any other is refused.
 */
export const identityPool = z
  .object({
    provider: z.string().min(1),
    topology: poolTopology,
    tenantId: tenantId.nullable(),
  })
  .refine((p) => (p.topology === 'tenant-bound') === (p.tenantId !== null), {
    message: 'tenant-bound pools name their tenant; central pools must not',
  });
export type IdentityPool = z.infer<typeof identityPool>;

/**
 * What the directory knows about an authenticated external identity, once the caller
 * has said WHICH tenant's pool it came from.
 *
 * No `tenantId` here on purpose. The lookup takes the tenant as input (§4.3: with one
 * auth pool per white-label tenant, an external subject id is unique only *within* its
 * pool), so echoing it back would invite the very mental model this fixes — that the
 * directory derives the tenant from the identity. You tell it which tenant; it tells
 * you who.
 */
export const resolvedIdentity = z.object({
  principal: principalId,
  scopeId: scopeId.nullable(),
});
export type ResolvedIdentity = z.infer<typeof resolvedIdentity>;

/**
 * One tenant a central-pool login belongs to, with everything a team switcher and a
 * per-request resolve need beside it — so "which teams, who am I in each, and where do
 * I land" is ONE directory read instead of one per tenant.
 *
 * Unlike `resolvedIdentity` this DOES carry the tenant, and that is the point rather
 * than a contradiction of the note above: the read it rides is the cross-tenant one
 * (`listIdentityMemberships`), which exists only on a central pool, where the same
 * `externalId` is by declaration the same person in every tenant.
 *
 * The tenant arrives whole, `status` included, and non-active tenants are NOT filtered
 * out: whether a `deleting` team should still resolve is the caller's policy. `scope`
 * is the scope the link was made in, joined to its directory row so the caller can tell
 * which vertical it runs without a second read; null when the link named no scope or
 * the scope row is gone.
 */
export const identityMembership = z.object({
  tenant,
  principal: principalId,
  scope: z
    .object({ id: scopeId, vertical: z.string().nullable(), status: z.string() })
    .nullable(),
});
export type IdentityMembership = z.infer<typeof identityMembership>;

/**
 * On whose behalf a control-plane action was taken (#977) — the person, where the executing
 * `actor` is the client that carried it out.
 *
 * "Who did this" is a chain of up to three parties, and the audit row keeps all of them:
 * the platform identity that EXECUTED it (`actor`: the dashboard's service, a CI token, the
 * sweep, a staff member in the console), the customer principal whose session and authority
 * it ran under (`principal` + `tenantId`), and — when the two differ — the staff member who
 * was really at the keyboard (`impersonation`, the K-42 stamp the outbox and the denial log
 * already carry). Collapsing the chain into one actor would drop which client acted, and
 * leave impersonation nowhere to go.
 *
 * Never supplied by a caller: it is read off a credential the control plane verified — the
 * dashboard's tenant token carries it, signed at mint — exactly as `actor` is stamped
 * platform-side.
 */
export const onBehalfOf = z.object({
  principal: principalId,
  tenantId,
  /** K-42: a staff member acting as `principal`. Absent the ordinary case. */
  impersonation: impersonationStamp.optional(),
});
export type OnBehalfOf = z.infer<typeof onBehalfOf>;

/**
 * One staff READ of the directory (K-24). Separate from `adminLogEntry` because a
 * mutation is permanent evidence and a read is operational history — one table would
 * force one retention policy on both.
 *
 * `resultCount` is what separates navigation from an incident: "called listScopes"
 * against "enumerated 4,000 tenants".
 *
 * `drainedAt` marks a row shipped to Tier 2. Only drained rows may be pruned —
 * expiring on age alone would destroy evidence while calling itself retention.
 *
 * `onBehalfOf` (#2860) is the person a delegated read was made for — the dashboard reads a
 * team's data over the team's credential, so `actor` is the platform's service actor and
 * the person rides beside it, exactly as on `adminLogEntry`. Null when no customer session
 * carried the read (a staff read, where the actor IS the person; a sweep). OPTIONAL on the
 * wire: a row written before the column reads as "not recorded". Like the admin log's, it
 * is a pseudonymous key (principal and tenant ids, and K-42's stamp when staff acted as the
 * person), and subject erasure does not reach it; the row's own lifetime is the drain and
 * the shipped batches' retention.
 */
export const accessLogEntry = z.object({
  id: z.string().min(1),
  actor: platformActorId,
  method: z.string().min(1),
  tenantId: tenantId.nullable(),
  scopeId: scopeId.nullable(),
  params: z.string().nullable(),
  resultCount: z.number().int().nonnegative(),
  onBehalfOf: onBehalfOf.nullable().optional(),
  drainedAt: instant.nullable(),
  at: instant,
});
export type AccessLogEntry = z.infer<typeof accessLogEntry>;

/**
 * Every method a host writes into the access log (#3481). A closed list, so the hosts' writers take
 * an `AccessLogMethod` rather than any string: a new read cannot be recorded until it is named
 * here, and the directory lake's projection (`ACCESS_LOG_LAKE_PROJECTION` in the kernel) is keyed
 * on this list, so naming it here is what makes the compiler ask what of its params the lake may
 * keep. `accessLogEntry.method` stays a string: rows written before a method was renamed or
 * removed still parse.
 */
export const ACCESS_LOG_METHODS = [
  'accessLog', 'appStaffRead', 'assistantAsk', 'auditLog', 'auditedOperations', 'bindingImpact', 'brokerDeadLetters', 'brokerQueue', 'compareMeterDays', 'contractBindingTargets', 'contractBindingsTo',
  'deadLetters', 'directoryLakeBackfill', 'directoryLakeCapture', 'directoryLakeCensus', 'directoryOutbox',
  'dueDependentErasures', 'dueOwedErasures', 'entityHistory', 'eventCause', 'eventEffects', 'exportDirectory', 'exportScope', 'facetEvents',
  'fleetEntitlements',
  'getConnectLink', 'getIdentityPool', 'getOrg', 'getScopeRecord', 'getStoreDriverRelease',
  'getTenant', 'getVersion', 'homeScopeOf', 'importState', 'invocationEvents', 'keptAddresses', 'lakeDirectory', 'lakeEvents',
  'lifecycleFlow', 'listBlobStores', 'listCapabilities', 'listChannelHistory', 'listChannels',
  'listConnectLinks', 'listConnectionGrants', 'listConnections', 'listCostDays',
  'listCostRollupDays', 'listDenials', 'listEntitlements', 'listEnvironments', 'listFindingRules', 'listFindings', 'listFleetScopes', 'listSupportGrants',
  'listHostnames', 'listIdentityLinks', 'listIdentityMemberships', 'listIdentityTenants',
  'listImpersonations', 'listIssues', 'owedErasures', 'listMarkup', 'listMembers', 'listMeterDayTakes',
  'listMeterDays', 'listModelUsage', 'listOpsFailures', 'listOrgs', 'listRefusals', 'listRegistryTenants',
  'listRequestDays', 'listRequestMeterDays', 'listRequestRollupDays', 'listRoles',
  'listScopeObjectsDue', 'listScopeStorage', 'listScopeStorageAttempts', 'listScopeTables',
  'listScopes', 'listScopesReadable', 'listShreddedSubjects', 'listStaleScopeTakes',
  'listStaleScopes', 'listSweepRuns', 'listConnectorSweepStreaks', 'listSystemSwitches', 'listTenantBuildUsage',
  'listTenantModelUsageMeter', 'listTenantRequestMeter', 'listTenantStores', 'listTenants',
  'listVersions', 'listVerticalOwners', 'listVerticals', 'listWireAuth', 'liveStoreDriverApproval',
  'openAdminArchive', 'openEnvironmentSecrets', 'openSubjectPayloads', 'operationSeries', 'outsideConnectorReleases', 'passReceiptPrior', 'peerBinding', 'peerBindings', 'peerGrantsStatus',
  'peerSwitchCarry', 'promotionImpact', 'queryScope', 'readExportedEvents', 'readHostnameClaim', 'readMeters',
  'readScopeTable', 'readSubject', 'readTenantStorageGauge', 'readUndrainedEvents',
  'redrainEvents', 'scopeAppliedMigrations', 'scopeAttachmentBytes', 'scopeDatabaseSize',
  'scopeMigrationBookmarks', 'scopeStoreSizes', 'sealAdminArchive', 'sealSubjectPayloads', 'secretBoxCanaryPreflight', 'shredAdminArchive', 'shredSubject',
  'storeDriverApprovals', 'storeDriverAttestation', 'storeDriverDeclarations', 'storeDriverGoodRollout', 'storeDriverRebuild', 'storeDriverRevokeWalk',
  'storeDriverRolloutPending', 'storeDriverRolloutWalked', 'storeDriverState', 'studioAdmission', 'studioAdmittedScopes', 'sumCostDays',
  'summarizeDenials', 'summarizeModelUsage', 'summarizedReads', 'systemGrantsStatus',
  'tenantHeldSystemModules', 'versionManifest', 'versionMigrations', 'versionMigrationsExtracted',
  'verticalScopeStores', 'verticalServing', 'wireDownChannel', 'wireWalkPasses',
] as const;
export type AccessLogMethod = (typeof ACCESS_LOG_METHODS)[number];

/**
 * The scope reads a control plane may record on a vertical's behalf (#1357).
 *
 * A **closed set**, and that is the point rather than tidiness. Recording an access
 * entry from outside an adapter is a new power — until now only an adapter could add a
 * row — so the seam is built so it cannot be used to write an arbitrary one: the method
 * comes from here, and the actor comes from the request context, never from a body.
 *
 * Every member is the name the CO-LOCATED branch already logs for the same read, so an
 * auditor cannot tell which branch served a request from the row it left. That is the
 * whole objective: today a hosted vertical — which is every real deployment — leaves a
 * `getScopeRecord` entry and nothing saying what was read.
 */
export const delegatedReadMethod = z.enum([
  'readScopeTable',
  'listScopeTables',
  'queryScope',
  'listDenials',
  'summarizeDenials',
  'listCapabilities',
  'entityHistory',
  'facetEvents',
  'eventCause',
  'eventEffects',
  'invocationEvents',
  'deadLetters',
  'lifecycleFlow',
  'operationSeries',
]);
export type DelegatedReadMethod = z.infer<typeof delegatedReadMethod>;

/** The route input each delegated read is made with — what `delegatedReadParams` projects. */
export interface DelegatedReadInput {
  readScopeTable: ReadScopeTableInput;
  listScopeTables: null;
  queryScope: QueryScopeInput;
  listDenials: DenialFilter | undefined;
  summarizeDenials: DenialFilter | undefined;
  listCapabilities: CapabilityFilter | undefined;
  entityHistory: EntityHistoryInput;
  facetEvents: EventFacetInput;
  eventCause: EventCauseInput;
  eventEffects: EventEffectsInput;
  invocationEvents: InvocationEventsInput;
  deadLetters: DeadLettersInput;
  lifecycleFlow: LifecycleFlowInput;
  operationSeries: OperationSeriesInput;
}

/**
 * The part of a read's ANSWER its row also carries — only a facet's (#1762): what it held
 * back is what an auditor needs to see, since a refused or withheld grouping otherwise
 * reads as a query that simply found little.
 */
export interface DelegatedReadAnswer {
  facetEvents: Pick<EventFacetResult, 'withheldPersonal' | 'withheldReason'>;
}

/**
 * What the K-24 row for each read carries as `params` — ONE definition, so a delegated
 * row and a co-located row for the same request are the same row.
 *
 * Each projection is exactly what the adapters' co-located branch logs for that method
 * today, and the two are deliberately not the same as "the whole input": a paged history
 * read logs the entity and not its `limit`/`cursor`, a cause walk logs the event and not
 * its `maxDepth`. Log the full input on one branch and the row would carry the paging
 * arguments only when a vertical served it — and an auditor could tell the branches
 * apart, which is the property the seam exists to deny. The API applies this on the
 * delegated path and a test drives every method both ways and compares the rows.
 */
export const delegatedReadParams: {
  [M in DelegatedReadMethod]: (
    input: DelegatedReadInput[M],
    answer?: M extends keyof DelegatedReadAnswer ? DelegatedReadAnswer[M] : unknown,
  ) => unknown;
} = {
  readScopeTable: (i) => ({ table: i.table, limit: i.limit, offset: i.offset }),
  listScopeTables: () => null,
  queryScope: (i) => ({ sql: i.sql }),
  listDenials: (f) => f ?? null,
  summarizeDenials: (f) => f ?? null,
  listCapabilities: (f) => f ?? null,
  entityHistory: (i) => ({ entityType: i.entityType, entityId: i.entityId }),
  // What the answer withheld, then the request — on both branches, so the row stays one
  // row. The withheld fields go FIRST: both adapters cut the stored params at 500 chars,
  // and `type`/`since`/`until` are unbounded, so a long request would otherwise cut them off.
  facetEvents: (i, a) =>
    a === undefined
      ? i
      : { withheldPersonal: a.withheldPersonal, ...(a.withheldReason ? { withheldReason: a.withheldReason } : {}), ...i },
  eventCause: (i) => ({ eventId: i.eventId }),
  eventEffects: (i) => ({ eventId: i.eventId }),
  invocationEvents: (i) => ({ invocationId: i.invocationId }),
  // A page of the scope's dead letters names no subject, so there is nothing to log
  // beyond the method — the page itself is left out, as every other read leaves it.
  deadLetters: () => null,
  // The entity and the window — not the declaration, which is the caller's copy of the
  // running model and would crowd everything else out of the 500-char cut the adapters make.
  lifecycleFlow: (i) => ({ entityType: i.entityType, since: i.since, until: i.until }),
  // The window and which entities were counted — not every operation name, which would
  // crowd the window out of the same 500-char cut.
  operationSeries: (i) => ({
    entityTypes: [...new Set(i.moves.map((m) => m.entityType))],
    since: i.since,
    until: i.until,
  }),
};

/**
 * What the control plane reports after a read it delegated to a vertical.
 *
 * Deliberately carries no `id` and no `at`: the adapter stamps both, so a caller cannot
 * backdate a row or collide one with another. `params` is the same argument object the
 * co-located branch logs, truncated by the adapter exactly as that path truncates it.
 *
 * The second arm is the lake read (#1334): the control plane answered it itself, from the
 * Tier-2 lake rather than from any scope, so no adapter could have written its row and
 * there is no co-located twin to match. It is one tenant's read and may span every one of
 * its scopes, so its scope is nullable — and only on this arm, so a scope read still
 * cannot be recorded without naming its scope.
 *
 * The third arm is a read of the lake's directory table (K-70, tenants × time data leaves the
 * objects): the history of the directory's own logs, read by staff once it is older than the
 * directory keeps. A staff-wide read names no tenant, and K-70 asks that it be recorded all the
 * same, so the tenant is nullable on this arm alone.
 */
export const delegatedReadRecord = z.union([
  z.object({
    method: delegatedReadMethod,
    tenantId,
    scopeId,
    params: z.unknown(),
    resultCount: z.number().int().nonnegative(),
  }),
  z.object({
    method: z.literal('lakeEvents'),
    tenantId,
    scopeId: scopeId.nullable(),
    params: z.unknown(),
    resultCount: z.number().int().nonnegative(),
  }),
  // #3474: a read of an app's delivery-broker dead letter, through one of its instances. The broker
  // lives only in the app's deployment, so there is no co-located twin. `params` says whether the
  // reader was given content, which only the tenant's own credential is.
  z.object({
    method: z.literal('brokerDeadLetters'),
    tenantId,
    scopeId,
    params: z.unknown(),
    resultCount: z.number().int().nonnegative(),
  }),
  // #3877: a read of an app's delivery-broker queue, through one of its instances, as the dead letter's.
  z.object({
    method: z.literal('brokerQueue'),
    tenantId,
    scopeId,
    params: z.unknown(),
    resultCount: z.number().int().nonnegative(),
  }),
  z.object({
    method: z.literal('lakeDirectory'),
    tenantId: tenantId.nullable(),
    scopeId: scopeId.nullable(),
    params: z.unknown(),
    resultCount: z.number().int().nonnegative(),
  }),
  // K-68: the staff team list and a hostname's claim, read from the directory registry rather than
  // through `HostAdmin`. Neither names a tenant: a list spans them, and a lookup starts from a hostname.
  z.object({
    method: z.enum(['listRegistryTenants', 'readHostnameClaim']),
    tenantId: tenantId.nullable(),
    scopeId: scopeId.nullable(),
    params: z.unknown(),
    resultCount: z.number().int().nonnegative(),
  }),
  // #4737: a read an app declares it serves to staff (`staffReads`), asked through the control plane
  // for one scope. The deployment answers it from its own code, so there is no co-located twin.
  z.object({
    method: z.literal('appStaffRead'),
    tenantId,
    scopeId,
    params: z.unknown(),
    resultCount: z.number().int().nonnegative(),
  }),
  // A question to the console's assistant, written before the model is asked. It names no tenant: the
  // reads it leads to each leave their own row, as the person who asked. `params` is closed, and the
  // question's own words are not in it: how many characters and turns, and the id its usage line has.
  z.object({
    method: z.literal('assistantAsk'),
    tenantId: z.null(),
    scopeId: z.null(),
    params: z.object({ askId: z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/), chars: z.number().int().positive(), turns: z.number().int().positive() }).strict(),
    resultCount: z.literal(0),
  }),
]);
export type DelegatedReadRecord = z.infer<typeof delegatedReadRecord>;

/**
 * #4737: the reads an app serves to staff. An app declares each one by NAME on its platform surface
 * (`staffReads`), and the control plane asks for it at exactly one route, `STAFF_READ_PATH` + name.
 * The name is a single segment of lower-case letters, digits and hyphens, so no name can reach any
 * other `/internal/*` route: what staff can reach is what the app declared, and nothing the platform
 * serves there.
 */
export const staffReadName = z.string().regex(/^[a-z][a-z0-9-]{0,62}$/, 'a staff read is named in lower-case letters, digits and hyphens');
/** The one route a staff read is served at, followed by its name. */
export const STAFF_READ_PATH = '/internal/staff-read/';
/** The route that lists the names an app declares. */
export const STAFF_READS_LIST_PATH = '/internal/staff-reads';
/** The query names the platform sets on a staff read; staff cannot set them. */
export const STAFF_READ_RESERVED_QUERY = ['tenantId', 'scopeId'] as const;
/** How many query parameters staff may hand a read, and how long each value may be. */
export const STAFF_READ_QUERY_MAX = 20;
export const STAFF_READ_QUERY_VALUE_MAX = 500;
/** The largest answer the control plane hands on, in bytes; a larger one is withheld whole. */
export const STAFF_READ_ANSWER_MAX_BYTES = 1024 * 1024;
/** How long the control plane waits for a staff read, the request and its whole answer. */
export const STAFF_READ_DEADLINE_MS = 30_000;

/**
 * One principal's membership of one org, as the directory holds it (K-21).
 *
 * `revokedAt` non-null is a **tombstone**: the tuple is still here and still
 * readable, and the permission walk skips it. Deletion is not an option — an
 * operated compliance product has to show both that access was revoked and the
 * trail proving it was once granted (D-32), and a deleted row shows neither.
 *
 * Listing defaults to live members only; revoked rows are the evidence view.
 */
export const orgMembership = z.object({
  principal: principalId,
  orgId,
  revokedAt: instant.nullable(),
  /** When the membership lapses on its own (#2047), or `null` for never. */
  expiresAt: instant.nullable().default(null),
});
export type OrgMembership = z.infer<typeof orgMembership>;

/**
 * One recorded operational failure (#559) — the durable answer to "what broke, when,
 * and whose fault was it" that the 2026-08-08 preview-restore incident had nowhere
 * to live. Deliberately NOT the admin log: the audit spine answers "who changed
 * what", and a failure changed nothing — so this is a separate, RETENTION-BOUNDED
 * record (the admin log is the never-swept compliance witness; this is operational
 * telemetry, pruned after `OPS_FAILURE_RETENTION_DAYS` in the adapters).
 *
 * `reference` is the upstream provider's own trace handle when the message carried
 * one (Cloudflare's `internal error; reference = <id>`) — extracted into its own
 * column because it is the one identifier a support ticket needs and the one a
 * CI log hands the operator to search by.
 */
export const opsFailureEntry = z.object({
  id: z.string().min(1), // ULID, stamped platform-side; sortable = chronological
  /** Who initiated the failed operation — recorded, never the authz gate. */
  actor: platformActorId,
  /** Semantic where routes know it (`deploy.upload`), `METHOD /route/:path` otherwise. */
  operation: z.string().min(1),
  /** The step inside the operation that failed, when the route can name one. */
  stage: z.string().nullable(),
  tenantId: tenantId.nullable(),
  scopeId: scopeId.nullable(),
  vertical: z.string().nullable(),
  /**
   * The version-registry id (ULID) the failure happened under, when the writer
   * held one — the signals `version` dimension (#1231), what lets a failure be
   * read against the push that produced it. Null where no version is in play
   * (a tenant-wide action) or the writer predates the column.
   */
  version: z.string().nullable(),
  /** The HTTP status the failure was answered with (or carried from upstream). */
  status: z.number().int().nullable(),
  /**
   * WHO refused (#1233): `platform` (a taxonomy code or a ControlPlaneError — ours),
   * `provider` (a real upstream answer), `unknown` (a socket, a bug, a thrown
   * string). Null = the writer predates the columns or did not classify — never
   * a guess nobody made.
   */
  origin: platformRequestFailureOrigin.nullable(),
  /** The taxonomy code when the refusal was one of ours — the error SHAPE a fingerprint groups by, so a reader never regexes `message`. */
  code: errorCode.nullable(),
  message: z.string(),
  /** The upstream provider's trace reference, when the message carried one. */
  reference: z.string().nullable(),
  /** The grouping key (#1233) — `opsFailureFingerprint` of (operation, stage, code). Null = the row predates the column. */
  fingerprint: z.string().nullable(),
  at: instant,
});
export type OpsFailureEntry = z.infer<typeof opsFailureEntry>;

/**
 * The grouping key for the Issues view (#1233): operation + stage + taxonomy code —
 * deliberately NEVER the message, which is free text full of ULIDs, provider prose
 * and `reference = <id>` handles, and would make every occurrence its own group.
 * U+001F (unit separator) joins the parts: unambiguous with no escaping dance, and
 * the key stays readable in a log line.
 */
export function opsFailureFingerprint(f: {
  operation: string;
  stage?: string | null;
  code?: string | null;
}): string {
  return [f.operation, f.stage ?? '', f.code ?? ''].join('\u001f');
}

/**
 * #2540: how a withheld failure's staff row names an upstream trace handle (Cloudflare's
 * `reference = <id>`, #559). A tenant-readable row and answer carry only the platform's own
 * reference; the upstream's is kept at the very start of the staff row's text, so a bounded row
 * never cuts it off and staff's reference search (an exact match at position 1) finds it.
 */
export function upstreamReferenceMarker(id: string): string {
  return `[upstream reference = ${id}]`;
}

/** The upstream handle a staff row's text begins with (`upstreamReferenceMarker`), or null. */
export function upstreamReferenceOf(message: string): string | null {
  return /^\[upstream reference = ([a-z0-9]{1,64})\]/i.exec(message)?.[1] ?? null;
}

/** A staff row's text past the upstream reference marker it may begin with (`withUpstreamReference`, #2556). */
export function withoutUpstreamReference(message: string): string {
  const handle = upstreamReferenceOf(message);
  return handle === null ? message : message.slice(upstreamReferenceMarker(handle).length + 1);
}

/**
 * The upstream's own trace handle a failure text carries: Cloudflare's `internal error; reference
 * = <id>` shape (#559). At most 64 characters, so a marker made from it always fits a bounded row,
 * and never one spelled as part of a marker (`upstream reference =`), so a text cannot name its own.
 */
export function upstreamHandleIn(text: string): string | null {
  return /(?<!upstream\s+)\breference\s*=\s*([a-z0-9]{1,64})(?![a-z0-9])/i.exec(text)?.[1] ?? null;
}

/** `text` with anything spelling the marker's opening neutralised, so no text can pose as a marker. */
export function neutralUpstreamMarkers(text: string): string {
  return text.replace(/\[(\s*upstream\s+reference\s*=)/gi, '($1');
}

/**
 * A failure's text as a staff row keeps it: anything spelling the marker's opening neutralised
 * first, then, when the text carries an upstream handle (`upstreamHandleIn`), the marker for it
 * first, so only a genuine handle makes one and a bounded row keeps it. #2556: `opening`, the
 * platform's own words about the failure, goes after the marker and before the text, neutralised
 * the same way; the handle is read from `raw` alone, since an opening may quote a caller's input.
 */
export function withUpstreamReference(raw: string, opening = ''): string {
  const neutral = neutralUpstreamMarkers(raw);
  const handle = upstreamHandleIn(neutral);
  const text = `${neutralUpstreamMarkers(opening)}${neutral}`;
  return handle ? `${upstreamReferenceMarker(handle)} ${text}` : text;
}

/**
 * An issue's lifecycle (#1233, Sentry's shape): `new` on first sight; `resolved`
 * and `ignored` are staff verdicts; `regressed` is ingest's word only — a fresh
 * arrival on a resolved issue flips it back into attention, which is the
 * lifecycle's whole retention trick. A fresh arrival on an ignored issue changes
 * nothing: ignoring is a verdict about the future.
 */
export const issueStatus = z.enum(['new', 'regressed', 'resolved', 'ignored']);
export type IssueStatus = z.infer<typeof issueStatus>;
/** What a staff verdict may SET — `regressed` is never an input. */
export const issueStatusInput = z.enum(['new', 'resolved', 'ignored']);
export type IssueStatusInput = z.infer<typeof issueStatusInput>;

/**
 * One fingerprint-grouped failure class (#1233). The row OWNS its counters:
 * `count`/`firstSeen` must survive the evidence beneath them, which self-prunes
 * at 90 days — so they are materialized at ingest, never derived by query.
 */
export const issueEntry = z.object({
  fingerprint: z.string().min(1),
  operation: z.string().min(1),
  stage: z.string().nullable(),
  origin: platformRequestFailureOrigin.nullable(),
  code: errorCode.nullable(),
  status: issueStatus,
  count: z.number().int().positive(),
  firstSeen: instant,
  lastSeen: instant,
  /** The newest exemplar's message — a sample for the reader, never the group's identity. */
  lastMessage: z.string(),
  lastVertical: z.string().nullable(),
  /**
   * The newest version-stamped occurrence's version-registry id (#1236) — kept
   * through unstamped arrivals (a writer that cannot say says nothing). With
   * `resolvedVersion` this is the regression's whole sentence: "resolved under
   * X, seen again under Y".
   */
  lastVersion: z.string().nullable(),
  /** What `lastVersion` was when the `resolved` verdict landed — the X of the sentence above. */
  resolvedVersion: z.string().nullable(),
  /** Set by a `resolved` verdict; kept through a regression as "when somebody last thought this was over". */
  resolvedAt: instant.nullable(),
});
export type IssueEntry = z.infer<typeof issueEntry>;

/**
 * What a sweep pass touched (#1232). More kinds arrive with the views that read them.
 *
 * `vertical-events` (#1705) is one cross-vertical edge: a consumer scope and the producer
 * vertical it imports from. `unit` is `<consumerScopeId>:<producer slug>`. A row is written
 * for every pass that moved something, and for every pass the edge could not run: paused,
 * unresolved or failed, with the reason in `error`. A paused edge is silent by
 * construction, because nothing is lost and nothing throws, so this row is where a person
 * first sees it. An idle pass writes nothing, or the strip would be one green row per edge
 * per tick.
 *
 * `platform-request` (#1840) is the platform-intent drain's account of one WHOLE pass:
 * `unit` is the constant `fleet`, because the pass's totals are a fleet-wide sum and
 * that is the only granularity the number has. Unlike every other kind it is written on
 * every pass, idle ones included — its reader wants "how many were still pending as of
 * the last pass", and an idle pass that wrote nothing would leave an older, larger number
 * standing as the answer.
 *
 * `model-reconcile` (#1054) is one closed UTC day of model usage reconciled against what
 * Cloudflare saw: `unit` is the day, `YYYY-MM-DD`. The `ok` row is what says the day is done,
 * so a later pass does not file its findings again; a `failed` row is retried.
 *
 * `connector-attempt` (#3324) is one connection's sweep, noted as `started` BEFORE the sweeper
 * runs: `unit` is the connection id, the unit its `connector` row names. A sweep that finishes
 * writes its `connector` row after it, so an attempt with no `connector` row newer than it is one
 * the pass died in (an isolate reset leaves no other trace), and the sweep backs that connection
 * off instead of running it again on the next pass. Staff's alone: the row carries no tenant, so a
 * tenant's read never meets it, and its readers are the sweep itself and the console.
 *
 * `connector-limit` is a notice, not a sweep, about a connection's daily sweep limits: `error` says
 * that its scheduled syncs stopped and until when, or that it uses the part all connections share.
 * `unit` is the connection id. It is no `connector` row's
 * outcome, so it ends no attempt and no run of failures, and says nothing about the connection's
 * health.
 */
export const sweepRunKind = z.enum(['connector', 'schedule', 'freshness', 'vertical-events', 'platform-request', 'model-reconcile', 'connector-attempt', 'connector-limit']);
export type SweepRunKind = z.infer<typeof sweepRunKind>;
/** `skipped` records a pass with nothing to poll; `unsupported` records a known binding
 * awaiting a connector capability, without counting it as a failed poll. `started` is the
 * `connector-attempt` row's only outcome (#3324): work begun, its outcome on the row after it.
 * `partial` is a `platform-request` row's alone: the pass finished, and every scope it could not
 * count has been missing for the same reason for a day or more. It is not a success. */
export const sweepRunOutcome = z.enum(['ok', 'failed', 'skipped', 'unsupported', 'started', 'partial']);
export type SweepRunOutcome = z.infer<typeof sweepRunOutcome>;
/** A stored value read back. One only a newer build writes reads as `unknown`, so a build that is behind
 * (a rolled-back one) still answers the page that holds it. Never written, and no filter takes it. */
const orUnknown = <T extends z.ZodType<string>>(known: T) => z.union([known, z.string().min(1).transform(() => 'unknown' as const)]);

/** Why a scope's queue is missing from a pass's totals. */
export const missingScopeKind = z.enum(['drain-failed', 'migration-failed', 'no-deployment', 'row-unreadable']);
export type MissingScopeKind = z.infer<typeof missingScopeKind>;

/**
 * A scope whose queue one pass could not count, on that pass's `platform-request` row. The reason is a
 * kind and a status and nothing else: what an app answered is its own text, and never lands here.
 */
export const missingScope = z.object({
  /** As the directory holds it: a row that does not read as a scope may not hold a scope id. */
  scopeId: z.string(),
  kind: orUnknown(missingScopeKind),
  /** The HTTP status the drain was answered with, on a `drain-failed` that had one. */
  status: z.number().int().optional(),
  /** The first pass in the unbroken run that has missed it for this kind and status. */
  since: instant,
});
export type MissingScope = z.infer<typeof missingScope>;

/** How many missing scopes one row names. */
export const MISSING_SCOPES_NAMED = 50;

/**
 * One pass of the platform-intent drain, summed over every active scope it reached
 * (#1840) — the kernel's `PlatformRequestDrainTotals`, as a `platform-request` sweep
 * row carries it. `pending` is what was still pending in those scopes when the pass
 * finished with them: an intent a thrown handler left for the next pass. A scope whose
 * drain could not run at all counts nothing in those four; `skipped` and `unreachable`
 * say how many were missed, and the row's `outcome` says the count is a floor.
 */
export const platformRequestDrainTotals = z.object({
  /** Active scopes that had at least one intent drained. */
  scopes: z.number().int().nonnegative(),
  /** Intents seen across all scopes. */
  drained: z.number().int().nonnegative(),
  done: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  pending: z.number().int().nonnegative(),
  /**
   * Active scopes stepped over for a failed migration — their queues are not counted.
   * Defaulted, like `unreachable`, so a row stored before the two existed still parses.
   */
  skipped: z.number().int().nonnegative().default(0),
  /** Active scopes with no reachable deployment — their queues are not counted either. */
  unreachable: z.number().int().nonnegative().default(0),
  /**
   * Pending intents the drain could neither run nor settle (#1637): their stored id is not an
   * id, so no settle can address them. They stay pending, and are counted on every pass for as
   * long as they do. Not in `drained`.
   */
  unsettleable: z.number().int().nonnegative().default(0),
  /** The scopes not in these counts, longest missing first, at most `MISSING_SCOPES_NAMED`. Absent when none is. */
  missing: z.array(missingScope).optional(),
  /** How many more are missing than `missing` names. Absent when it names them all. */
  missingUnnamed: z.number().int().nonnegative().optional(),
});
export type PlatformRequestDrainTotalsEntry = z.infer<typeof platformRequestDrainTotals>;

/**
 * One unit outcome of one platform sweep pass (#1232) — the durable answer to
 * "when was this connection last swept, and how did it go", which the in-memory
 * `PlatformSweepReport` could never give once its log line rolled off. Per UNIT,
 * never a JSON report per pass: the view's questions ("last run per schedule",
 * "recent-runs strip per connection") are one indexed walk over these rows.
 *
 * Retention-bounded like ops failures, but shorter (`SWEEP_RUN_RETENTION_DAYS`):
 * this is high-frequency telemetry, and the strip plus an incident window is the
 * whole point of keeping it.
 *
 * Every dimension is nullable, and each null is structural, not lazy: a
 * CONNECTION row carries no scope (a connection spans scopes by construction,
 * connections.ts) and no version; a schedule row carries both. `unit` is the
 * identity swept — a connection id, or `<scopeId>:<operation>` for a schedule,
 * matching the id convention the sweep's error entries already use.
 */
export const sweepRunEntry = z.object({
  id: z.string().min(1), // ULID, stamped platform-side; sortable = chronological
  kind: orUnknown(sweepRunKind),
  unit: z.string().min(1),
  outcome: orUnknown(sweepRunOutcome),
  tenantId: tenantId.nullable(),
  scopeId: scopeId.nullable(),
  vertical: z.string().nullable(),
  /** The version-registry id bound at sweep time — the signals dimension (#1231). */
  version: z.string().nullable(),
  /** `sweep.connector:<provider>`, or the schedule's own declared operation. */
  operation: z.string().nullable(),
  /**
   * The signals `eventType` dimension (#1232), on a freshness row — the domain
   * event type whose staleness was judged. Its OWN column, never smuggled into
   * `operation`: the vocabulary keeps them distinct, and the drain is exactly
   * where a conflation would become durable. Null on every other kind.
   */
  eventType: z.string().nullable(),
  /**
   * The newest matching evidence at evaluation time (#1232) — "last receipt
   * 3h ago" on a HEALTHY row, which `error` could never carry by construction.
   * Null = no event of this type has ever landed (the `skipped` outcome), or
   * any non-freshness row.
   */
  observedAt: instant.nullable(),
  connectionId: z.string().nullable(),
  error: z.string().nullable(),
  elapsedMs: z.number().int().nonnegative().nullable(),
  /**
   * The drain pass's totals (#1840), on a `platform-request` row; null on every other
   * kind, and on the row of a pass that threw before it counted anything. Optional as well as
   * nullable only so a row built before the column existed still parses — both adapters always
   * read it back, as null where it is absent.
   */
  platformRequests: platformRequestDrainTotals.nullable().optional(),
  at: instant,
});
export type SweepRunEntry = z.infer<typeof sweepRunEntry>;

/**
 * The CP-less pass's exit (#1232): a hosted vertical's scope sweeper runs its
 * schedules with no control plane in reach, so its outcomes travel as a platform
 * intent the drain lands into `_substrat_sweep_runs` — the model-usage road.
 */
export const SWEEP_RUNS_KIND = 'sweep-runs';

/**
 * How many `sweep-runs` intents may sit pending in one scope before the sweeper
 * DROPS the next report instead of enqueuing it. Telemetry has a room of its own,
 * apart from the module intents' `MAX_PENDING_PLATFORM_REQUESTS`: a report never
 * takes a place a `provision-sibling` needs, and a scope whose module intents fill
 * theirs still reports how its schedules ran. A drop is silent by design: a pass
 * must never fail, or even slow, because its record could not be queued. The next
 * drained pass reports again, and the gap reads as exactly what it was.
 */
export const MAX_PENDING_SWEEP_RUNS = 8;

/**
 * How long a scope may hold back a schedule's idle ok runs (`idle` on a sweep-runs entry) after the
 * last row it filed for that schedule: at most one row per this window per schedule while nothing
 * changes. Only for a report whose sender says it pulses a scope whose pass ran nothing else
 * (`idlePulse`): the pulse then carries the scope's liveness, which these rows used to carry. Without
 * that word the scope holds `SWEEP_IDLE_HOLD_LEGACY_MS`, as before. A run is held only while the last
 * filing is younger than this window less `SWEEP_IDLE_HOLD_SLACK_MS`, so a run one window later is
 * always filed, whatever a pass's length did to the two instants.
 *
 * The dashboard's schedule panel takes a schedule's last run from these rows and judges it overdue
 * past the last row plus the cadence plus a grace (`overdueGraceMinutes`) that follows this window for a
 * schedule that runs at least as often. So a schedule that stopped while its sweeper runs is found after
 * its cadence plus about an hour, not its cadence plus fifteen minutes. A failed run is filed at once and
 * a stopped sweeper is silent after 32 minutes, as before. The dashboard must know the grace before an
 * app holds this long: it ships with the platform, an app takes the window with its next version.
 */
export const SWEEP_IDLE_HOLD_MS = 60 * 60_000;
/** The window a scope holds an idle run for when its report does not say its sweeper pulses idle-only passes. */
export const SWEEP_IDLE_HOLD_LEGACY_MS = 10 * 60_000;
/** One pass, taken off the window a run is held for, so the run due one window after a filing is filed. */
export const SWEEP_IDLE_HOLD_SLACK_MS = 2 * 60_000;

/**
 * How long a freshness verdict may go unrecorded before the evaluator writes a
 * heartbeat row even though nothing changed (#1232). Freshness writes on CHANGE,
 * not per pass — its steady state is `ok`, so per-pass rows would flood the strip
 * with green (the inverse of the schedule flood, and inside the strip's filter).
 * The heartbeat is what keeps "no rows" unambiguous: a missing hourly row is a
 * stopped evaluator, at exactly the resolution a 24-hour expectation needs.
 */
export const FRESHNESS_HEARTBEAT_MINUTES = 60;

/**
 * The pulse of a scope whose schedules were all simply not due (K-69 cost audit). A pass that
 * ran nothing and failed nothing records nothing: a row per schedule per scope per pass was the
 * largest write load on the directory, and said only "not yet". What a reader still needs from
 * those rows is that the sweeper reached the scope (the dashboard's "sweeper silent" verdict reads
 * the newest row of any outcome, and goes silent after 30 minutes), so one `skipped` schedule row
 * per scope lands when a pass falls in the first {@link SCHEDULE_PULSE_WINDOW_MS} of each
 * {@link SCHEDULE_PULSE_MINUTES}. It is a function of the pass's own time, so it needs no state
 * to remember the last one, and the scope and the control plane read it the same way: the control
 * plane drops a reason-less `skipped` schedule row from an older scope that falls outside it.
 */
export const SCHEDULE_PULSE_MINUTES = 10;
export const SCHEDULE_PULSE_WINDOW_MS = 3 * 60_000;
export const schedulePulseDue = (atMs: number): boolean =>
  atMs % (SCHEDULE_PULSE_MINUTES * 60_000) < SCHEDULE_PULSE_WINDOW_MS;

/**
 * One scope's schedule outcomes for ONE pass, batched — a pass every couple of
 * minutes times N schedules against the 32-pending journal cap cannot be one
 * intent each. Deliberately carries NO tenant/scope/vertical: the drain proves
 * those from the scope the intent physically lives in (the model-usage rule),
 * so a payload cannot mislabel its origin. `at` is PASS time — the drain runs
 * up to a cron window later, and a freshness view must not be told drain time.
 */
export const sweepRunsPayload = z.object({
  /** The version whose code actually ran — `env.SUBSTRAT_VERSION_ID`, or null;
   *  the drain falls back to the scope's bound version (its documented
   *  approximation) when null. */
  version: z.string().min(1).nullable(),
  entries: z
    .array(
      z
        .object({
          /** Defaulted so every pre-#1232-freshness payload keeps meaning what it meant. */
          kind: sweepRunKind.default('schedule'),
          operation: z.string().min(1).optional(),
          eventType: z.string().min(1).optional(),
          outcome: sweepRunOutcome,
          at: instant,
          observedAt: instant.nullable().optional(),
          error: z.string().nullable().optional(),
          elapsedMs: z.number().int().nonnegative().nullable().optional(),
          /**
           * A schedule run that went ok and did nothing: emitted no event and asked the platform for
           * nothing. The scope that files the report may hold it back instead of filing a row for each
           * (`SWEEP_IDLE_HOLD_MS`). Only the sender's word to the scope: the scope removes it before the
           * report is filed, so a control plane never sees it.
           */
          idle: z.literal(true).optional(),
        })
        .superRefine((e, ctx) => {
          // The identity field follows the kind: a schedule entry names its
          // operation, a freshness entry names its event type — never the other
          // way around, per the signals vocabulary. Every OTHER kind is refused
          // outright: a scope-drained batch is stamped with that one scope's
          // identity, and 'schedule'/'freshness' are the only kinds that fact is
          // true of — an allowlist rather than a per-kind refusal, so a kind added
          // to sweepRunKind later is refused by default instead of silently
          // passing through (#1851).
          if (e.kind !== 'schedule' && e.kind !== 'freshness') {
            ctx.addIssue({
              code: z.ZodIssueCode.custom,
              path: ['kind'],
              message: `${e.kind} rows are recorded directly by the platform sweep, never through a scope-drained batch`,
            });
          }
          // …and each kind carries ONLY its own fields: sweepRunEntry documents the
          // other kind's columns as null, so a smuggled cross-kind field would
          // contradict the read contract the moment the drain persisted it.
          if (e.kind === 'schedule') {
            if (!e.operation) {
              ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['operation'], message: 'a schedule entry names its operation' });
            }
            if (e.eventType !== undefined || e.observedAt !== undefined) {
              ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['eventType'], message: 'a schedule entry carries no freshness fields' });
            }
          }
          // #3324: `started` is the platform's note of an attempt it is about to make, never a
          // scope's verdict: a schedule or freshness row says how something went.
          if (e.outcome === 'started') {
            ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['outcome'], message: 'a scope-drained entry says how a run went, never that one started' });
          }
          if (e.outcome === 'partial') {
            ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['outcome'], message: 'partial is the outcome of a pass over every scope, never of one run' });
          }
          if (e.kind === 'freshness') {
            if (!e.eventType) {
              ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['eventType'], message: 'a freshness entry names its event type' });
            }
            if (e.operation !== undefined) {
              ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['operation'], message: 'a freshness entry carries no operation' });
            }
          }
        }),
    )
    .min(1)
    .max(64),
  /**
   * The liveness pulse of a whole script's pass, in the one report that carries it: the scopes the sweeper
   * reached that had nothing due, each with the schedule operation a stamp is named by. Not rows: the
   * drain holds each as the scope's pulse stamp. A scope the sweeper did not reach is not named, so one it
   * has lost still ages to silent. Optional, and an older drain that does not know it ignores it: the
   * `entries` of such a report carry the one scope's own pulse as before.
   */
  pulses: z.array(z.object({ scopeId, operation: z.string().min(1) })).max(1000).optional(),
  /**
   * The sender's word to the scope that its sweeper pulses a scope whose pass ran only idle ok runs, so
   * the scope may hold those for `SWEEP_IDLE_HOLD_MS` instead of `SWEEP_IDLE_HOLD_LEGACY_MS`. The scope
   * removes it before the report is filed. An older scope host ignores it and holds as it always did.
   */
  idlePulse: z.literal(true).optional(),
});
export type SweepRunsPayload = z.infer<typeof sweepRunsPayload>;

/**
 * An append-only admin audit row (control-plane.md §4.4). Every field except
 * `before`/`after` is stamped platform-side — never supplied by the caller —
 * for the same reason the kernel is trusted at all (K-4): a surface that can act
 * without a durable record of who acted is worse than no surface.
 *
 * `target` is `(tenantId, scopeId?, vertical?)`. `scopeId`/`vertical` are null
 * for tenant-wide actions; `vertical` stays null until §4.2 lifecycle actions
 * (provision/suspend) that name one.
 */
export const adminLogEntry = z.object({
  id: z.string().min(1), // ULID, stamped host-side; sortable = chronological
  actor: platformActorId,
  action: adminAction,
  // Nullable for PLATFORM-level actions that target no tenant — registering a central
  // identity pool is the first (K-23). Every tenant-scoped action still carries one;
  // null means "the platform itself", not "unknown".
  tenantId: tenantId.nullable(),
  scopeId: scopeId.nullable(),
  vertical: z.string().nullable(),
  before: z.unknown().nullable(), // prior state where cheaply readable (e.g. a redefined role)
  after: z.unknown().nullable(), // payload or audited intent/outcome envelope
  /**
   * The domain event that caused this action, when one did (K-22 §4.2).
   *
   * The connector seam splits a change across two halves: a module emits inside its
   * own transaction, and a privileged executor outside module code effects it. That
   * splits the trail too — control-plane.md §3 named it as the main thing the pattern
   * worsens. This is the join, and it is the EVENT ID rather than a new correlation
   * field: the envelope already carries a kernel-stamped unique id that is the
   * idempotency key downstream, so reusing it avoids widening a frozen contract
   * (D-5/D-28) to say something it already says.
   *
   * Null for the ordinary case — a staff member acting directly caused nothing but
   * themselves.
   */
  causedBy: eventId.nullable(),
  /**
   * #977: the person the action was taken for, when a credential said so — see
   * `onBehalfOf`. Null for an action no customer session carried (staff in the console,
   * a sweep, a CI push). OPTIONAL on the wire: a row, or a store, from before the column
   * reads as "not recorded", never as a parse failure.
   */
  onBehalfOf: onBehalfOf.nullable().optional(),
  at: instant,
  /**
   * #2064: on a row of an audited change (`transferOwner`, `manageScopeMember`, since #2089
   * the four kill-switch actions, since #2114 `moveImportCursor`, and since #1686
   * `revokeCapability`, and since #2527 the seven scope permission actions — kernel
   * `AUDITED_CHANGE_ACTIONS`), the outcome its
   * operation stands at, resolved by the admin-log read surface and never stored. The raw rows
   * stay as written. This says how to read them: a real outcome (`applied`, `refused`, `failed`)
   * beats a settle's `unknown` whichever was written first, and two real outcomes for one
   * operation read `conflicting`, which the audit must never hold.
   */
  audited: z
    .object({
      operationId: auditOperationId,
      /** The operation's effective outcome; `pending` while it has none. */
      outcome: z.enum(['pending', 'applied', 'refused', 'failed', 'unknown', 'conflicting']),
      /** True on an `unknown` row that a real outcome of the same operation beat. */
      superseded: z.boolean(),
    })
    .optional(),
});
export type AdminLogEntry = z.infer<typeof adminLogEntry>;

/** How many files one relayed message may carry (#2098). */
export const EMAIL_RELAY_MAX_ATTACHMENTS = 20;

/**
 * The body a hosted vertical POSTs to the control plane's `/internal/email/send` relay (#303).
 * A vertical that holds the `emailSender` grant cannot bind `send_email` itself (WfP dispatch
 * scripts have no such binding and the §4 sandbox refuses it), so it hands the message here and
 * the platform sends it. `(tenantId, scopeId)` name the caller so the relay can resolve the
 * scope's vertical and check the grant against THAT vertical — holding the shared PLATFORM_SECRET
 * is not enough. With no `from`, the FROM address is the platform's onboarded sender and `fromName`
 * is only its display name. Both `html` and `text` are required — the transport port enforces a
 * text part so no provider can drop it.
 *
 * `from` (#2098) asks to send as a tenant's own address instead. It is never taken on the
 * caller's word: the relay sends only through a live connection of the tenant whose mail sender
 * says it may send as that address, and only for a caller the platform has proven (#2103).
 * Attachments ride with `from` only, named by id and read as that connection.
 */
export const emailRelayRequest = z.object({
  tenantId,
  scopeId,
  to: z.string().email(),
  subject: z.string().min(1),
  html: z.string().min(1),
  text: z.string().min(1),
  /** Optional display name for the FROM (e.g. "Substrat Auth"). */
  fromName: z.string().min(1).optional(),
  /** Send as this address, through the tenant's mail connection that covers it (#2098). */
  from: z.string().email().optional(),
  /** Files from the sending scope, by attachment id. Only with `from`. */
  attachments: z
    .array(z.object({ attachmentId: z.string().min(1) }).strict())
    .max(EMAIL_RELAY_MAX_ATTACHMENTS)
    .optional(),
});
export type EmailRelayRequest = z.infer<typeof emailRelayRequest>;

/**
 * The body a hosted vertical POSTs to the control plane's `/internal/connections/upsert`
 * relay (connections.md §3.5.2). Connecting a provider is a TENANT ADMIN's act (§3.5, D-31):
 * the vertical proves it with its own `ctx.check` before the credential ever leaves the
 * operation, then hands the secret here so the platform can seal it into the connection
 * store — the one place plaintext is allowed to rest. Same trust posture as the email
 * relay: `(tenantId, scopeId)` name the caller, the relay re-derives the VERTICAL from the
 * platform's own scope record, and the shared PLATFORM_SECRET never gets to say which
 * vertical it is acting for — so the caller cannot plant a credential on a foreign
 * vertical, and grants cannot reach outside the connection's own (tenant, vertical).
 *
 * Upsert semantics keyed (tenant, vertical, provider, externalAccountRef): no live
 * connection → create; one live → rotate its secret in place (the connection id — and
 * with it every `grantToConnection` tuple — survives rotation). `createdBy` is the
 * authorizing tenant principal, recorded on the connection (create) and in the audit
 * metadata (rotate) — never the platform actor, which would launder the act (§3.5.1).
 */
export const connectionRelayRequest = z.object({
  tenantId,
  scopeId,
  provider: connectionProvider,
  /** Human label for a console; defaults to the provider slug. Rotation never changes it. */
  label: z.string().min(1).max(200).optional(),
  /** The provider's own account identifier, for multi-account providers — part of the upsert key. */
  externalAccountRef: z.string().min(1).optional(),
  /** Provider scopes/permissions the credential carries, as the provider names them. */
  scopes: z.array(z.string()).max(64).default([]),
  /** When the grant itself lapses, if known. */
  expiresAt: instant.optional(),
  /**
   * The credential — sealed by the platform's SecretBox, never stored or echoed in the clear.
   * Empty only for a vertical-defined provider whose declaration makes every field optional
   * (#3855): the relay judges that against the declaration, which this schema cannot see.
   */
  secret: connectionSecret,
  /**
   * Permission keys to grant the connection on the calling scope (`grantToConnection`,
   * #97) — e.g. `protocol:record-signature` so the connector may write back. Applied on
   * every upsert (idempotent tuples), so a re-connect also heals a missing grant.
   */
  grants: z.array(permissionKey).max(16).default([]),
  /** The tenant principal whose permission-checked act authorized this connect/rotation. */
  createdBy: z.string().min(1),
  /**
   * Whose connection this is (#2732). `tenant`, the default, is the upsert as it always was.
   * `scope` creates or rotates the calling scope's OWN connection, keyed apart from the tenant's and
   * every other scope's. It is for a provider the scope's running version lands `on-request`, and
   * one whose connector opens a scope's own connection; the scope then binds it
   * (`/internal/connections/bind`).
   */
  owner: z.enum(['tenant', 'scope']).default('tenant'),
  /** #4806: also answer the address the provider's webhook is pointed at ({@link connectionRelayResult}). */
  webhookAddress: z.literal(true).optional(),
});
export type ConnectionRelayRequest = z.infer<typeof connectionRelayRequest>;

/**
 * The body a hosted vertical POSTs to `/internal/connections/bind` (#2732): bind the scope's own
 * connection to that scope, through the `on-request` landing its running version declares for the
 * provider, with the scope's own options. The operation and key come from that declaration, never
 * from here; the connector's bind hook validates and normalises `options`.
 */
export const connectionBindRequest = z.object({
  tenantId,
  scopeId,
  connectionId,
  options: z.record(z.string().min(1), z.unknown()).optional(),
  /**
   * #4857: refused here, never dropped. This route binds the whole scope; a bind on one entity goes to
   * `/internal/connections/bind-entity` (`connectionEntityBindRequest`). A control plane from before the
   * entity would strip it and bind on the whole scope, so the narrowed bind has a route such a control
   * plane answers 404.
   */
  entity: z
    .never({ error: 'a bind on one entity goes to /internal/connections/bind-entity: this route binds the whole scope' })
    .optional(),
  /** The tenant principal whose permission-checked act authorized the bind. */
  boundBy: z.string().min(1).max(200),
});
export type ConnectionBindRequest = z.infer<typeof connectionBindRequest>;

/**
 * The body a hosted vertical POSTs to `/internal/connections/bind-entity` (#4857): the bind above, with
 * the landing key granted on ONE entity of the scope (the folder a connector files into, say) instead of
 * the whole scope. A rebind on another entity, or a scope-wide bind, moves the key. The entity's
 * existence is not checked: the key is held on the reference as given, and reaches what the scope's
 * entity graph puts under it, now or later.
 *
 * A control plane from before this route answers 404 and grants nothing: read that as "this platform
 * cannot bind on one entity yet", never as a scope-wide bind.
 */
export const connectionEntityBindRequest = connectionBindRequest.omit({ entity: true }).extend({ entity: entityRef });
export type ConnectionEntityBindRequest = z.infer<typeof connectionEntityBindRequest>;

/** What the bind relay answers: the binding as the connector stored it. Never a secret. */
export const connectionBindResult = z.object({
  connectionId,
  scopeId,
  options: z.record(z.string(), z.unknown()),
  boundAt: instant,
});
export type ConnectionBindResult = z.infer<typeof connectionBindResult>;

/**
 * `/internal/connections/unbind` (#2732): the binding goes and the landing key is taken back on
 * that scope; what the scope already landed stays. Idempotent.
 */
export const connectionUnbindRequest = z.object({
  tenantId,
  scopeId,
  connectionId,
  /** The tenant principal whose permission-checked act authorized the unbind. */
  unboundBy: z.string().min(1).max(200),
});
export type ConnectionUnbindRequest = z.infer<typeof connectionUnbindRequest>;

export const connectionUnbindResult = z.object({ connectionId, scopeId, unbound: z.literal(true) });
export type ConnectionUnbindResult = z.infer<typeof connectionUnbindResult>;

/**
 * The core a scope's `connection-revoke` intent runs (#4828). No route carries it: the drain hands it
 * the scope it read the intent from, and the person the kernel stamped on the row. Only the scope's
 * own connection; idempotent.
 */
export const connectionRevokeRequest = z.object({
  tenantId,
  scopeId,
  connectionId,
  /** The tenant principal whose permission-checked act authorized the revoke. */
  revokedBy: z.string().min(1).max(200),
});
export type ConnectionRevokeRequest = z.infer<typeof connectionRevokeRequest>;

/** `revoked` is true only once the directory reads the connection revoked, its credential deleted. */
export const connectionRevokeResult = z.object({ connectionId, scopeId, revoked: z.literal(true) });
export type ConnectionRevokeResult = z.infer<typeof connectionRevokeResult>;

/**
 * `/internal/connections/bindings` (#2732): the scope's own connections bound to that scope, each
 * with what its sweep record says. A tenant's connection bound here is not listed: its sweep record
 * covers every scope it lands in, so it cannot say how this one's binding fares.
 *
 * `health: true` (#3241) asks for each binding's {@link connectionBindingHealth} as its connector
 * keeps it, which IS per binding, so the tenant's connections bound to the scope are listed too,
 * marked `owner: 'tenant'`. Opt-in because a client parsing the answer strictly, as every
 * `@substrat-run/vertical-host` before it did, would refuse the fields it adds.
 *
 * `connections: true` (#4828) also answers the scope's own live connections, bound or not, as
 * {@link ownConnectionSummary}: what an app reads to find a credential an earlier disconnect left,
 * and revoke it. Opt-in for the same reason.
 */
export const connectionBindingsRequest = z.object({ tenantId, scopeId, health: z.literal(true).optional(), connections: z.literal(true).optional() });
export type ConnectionBindingsRequest = z.infer<typeof connectionBindingsRequest>;

/**
 * One record a binding's connector could not land (#3241): a product, an order. In the connector's
 * own words, never the provider's answer, the request or the credential.
 */
export const connectionBindingIssue = z
  .object({
    /** The provider's kind of record, singular: `product`, `order`. */
    record: z.string().min(1).max(40),
    /** The provider's id for it. */
    recordId: z.string().min(1).max(100),
    /** Why it did not land. */
    message: z.string().max(300),
    firstFailedAt: instant,
    failedAt: instant,
    /** How many passes failed on it. */
    attempts: z.number().int().positive(),
  })
  .strict();
export type ConnectionBindingIssue = z.infer<typeof connectionBindingIssue>;

/** The most skipped records a binding's health names; `skippedTotal` counts them all. */
export const CONNECTION_BINDING_SKIPPED_LISTED = 20;

/**
 * How one binding fares, as its connector keeps it (#3241) — what tells a stalled binding from a
 * caught-up one, which a sweep's `ok` cannot: a pass that moved past a record it could not land
 * completes. Reported only by a connector that walks a provider's records into the scope
 * (WooCommerce today); absent for every other binding.
 */
export const connectionBindingHealth = z
  .object({
    /** Whether its last pass reached the end of what changed; `null` before its first pass. */
    caughtUp: z.boolean().nullable(),
    /**
     * The records its walk waits at, tried first on the next pass. Non-empty means stalled: nothing
     * after such a record lands until it does or is skipped.
     */
    stalled: z.array(connectionBindingIssue).max(8),
    /**
     * Records the walk moved past without landing, the longest-waiting first. Each is tried again
     * now and then, and leaves the list when it lands.
     */
    skipped: z.array(connectionBindingIssue).max(CONNECTION_BINDING_SKIPPED_LISTED),
    /** How many records are skipped in all, `skipped` naming at most {@link CONNECTION_BINDING_SKIPPED_LISTED}. */
    skippedTotal: z.number().int().nonnegative(),
  })
  .strict();
export type ConnectionBindingHealth = z.infer<typeof connectionBindingHealth>;

/** One binding as a scope reads it. An allow-list: never a secret, a label or the provider's own answer. */
export const connectionBindingStatus = z
  .object({
    connectionId,
    provider: connectionProvider,
    /** The connection's own status: `expired` or `error` says the credential needs attention. */
    status: connectionStatus,
    options: z.record(z.string(), z.unknown()),
    boundAt: instant,
    /**
     * When a sweep of this binding last completed `ok`; only sweeps since `boundAt` count, so a
     * rebind starts afresh. Sweep records are kept 14 days, so `null` means none in that window,
     * not necessarily never. A binding nothing polls (its sweep is skipped or unsupported) reads
     * `null` here and in `lastError`, as one not swept yet does.
     */
    lastSyncedAt: instant.nullable(),
    /**
     * The last failed sweep, in the platform's words (the tenant-readable line, never the provider's
     * answer). It can be older than `lastSyncedAt`: compare the two to tell a past failure from a
     * current one.
     */
    lastError: z.object({ at: instant, message: z.string() }).strict().nullable(),
    /**
     * Whose connection it is (`health: true` only): the scope's own, or the tenant's. A tenant's
     * connection's sweep record covers every scope it lands in, so its `lastSyncedAt` and
     * `lastError` are `null`; read `health` instead.
     */
    owner: z.enum(['scope', 'tenant']).optional(),
    /** The binding's own health (`health: true` only), when its connector reports one (#3241). */
    health: connectionBindingHealth.optional(),
  })
  .strict();
export type ConnectionBindingStatus = z.infer<typeof connectionBindingStatus>;

/**
 * One of a scope's own live connections, as that scope reads it (#4828). An allow-list: never the
 * secret, nor anything read from it or from the provider (its account, scopes, status or errors).
 * A tenant's connection, another scope's and a revoked one are never listed.
 */
export const ownConnectionSummary = z
  .object({
    connectionId,
    provider: connectionProvider,
    /** The label it was connected under. */
    label: z.string().min(1),
    createdAt: instant,
    /** Whether it is bound to the scope now. An unbound one still holds its credential until revoked. */
    bound: z.boolean(),
  })
  .strict();
export type OwnConnectionSummary = z.infer<typeof ownConnectionSummary>;

/**
 * One of the tenant's live connections its holder shared with the scope reading it (#4823, D-99).
 * An allow-list: its label and status, never the secret, nor which other scopes it is shared with.
 */
export const sharedConnectionSummary = z
  .object({
    connectionId,
    provider: connectionProvider,
    label: z.string().min(1),
    /** `expired` or `error` says the credential needs attention, from whoever connected it. */
    status: connectionStatus,
    /** Whether it is bound to the scope now. */
    bound: z.boolean(),
  })
  .strict();
export type SharedConnectionSummary = z.infer<typeof sharedConnectionSummary>;

export const connectionBindingsResult = z
  .object({
    bindings: z.array(connectionBindingStatus),
    /** The scope's own live connections (`connections: true` only). */
    connections: z.array(ownConnectionSummary).optional(),
    /** The tenant's live connections shared with this scope (`connections: true` only, #4823). */
    shared: z.array(sharedConnectionSummary).optional(),
  })
  .strict();
export type ConnectionBindingsResult = z.infer<typeof connectionBindingsResult>;

/**
 * `/internal/connections/sync` (#2672): poll the scope's bindings of `provider` now, whatever the
 * provider's cadence: the tenant's connections bound to the scope and the scope's own. The poll is
 * the sweep's own, so it lands nothing an unchanged book would not have skipped anyway. A binding
 * polled in the last minute refuses the whole call (429); nothing is queued.
 *
 * `connectionId` (#4856) polls that one binding alone, so a scope with two bindings of one provider
 * syncs one, and only that binding's own last minute refuses it. It must be a connection of
 * `provider` bound to the scope that the scope may use; any other (unknown, revoked, unbound, another
 * scope's) is refused 404 in the same words.
 */
export const connectionSyncRequest = z.object({ tenantId, scopeId, provider: connectionProvider, connectionId: connectionId.optional() });
export type ConnectionSyncRequest = z.infer<typeof connectionSyncRequest>;

/** What one binding's poll did. An allow-list, as {@link connectionBindingStatus}. */
export const connectionSyncOutcome = z
  .object({
    connectionId,
    /**
     * `landed`: something changed and landed; `unchanged`: nothing to land; `failed`: see `error`;
     * `in-progress`: another poll of the binding (the platform's pass, or an earlier ask) was running, so
     * nothing ran and nothing was recorded.
     */
    outcome: z.enum(['landed', 'unchanged', 'failed', 'in-progress']),
    /** When the poll finished; for `in-progress`, when the call was answered. */
    at: instant,
    /** True when the pass's budget or deadline left work for a later poll; what did land stays. */
    pending: z.boolean(),
    /** On `failed`, in the platform's words with a reference; the provider's own answer is staff's. */
    error: z.string().optional(),
  })
  .strict();
export type ConnectionSyncOutcome = z.infer<typeof connectionSyncOutcome>;

/** Every binding of the scope the poll found; empty when the scope has no binding of the provider. */
export const connectionSyncResult = z.object({ bindings: z.array(connectionSyncOutcome) }).strict();
export type ConnectionSyncResult = z.infer<typeof connectionSyncResult>;

/**
 * `/internal/connections/checkout` (#3189): open a hosted checkout for the scope, through the
 * payment connection of `provider` bound to it, and answer where to send the buyer — inside the
 * request, which is why it is a relay and not a platform-request intent. The scope must be primary
 * (a preview or fork never charges anyone, #2005) and the caller proven to be it. The outcome lands
 * later through the binding's operation as a `paymentChange`.
 *
 * `reference` is the vertical's own (an order id) and comes back on every landing. Asking again
 * with the same reference and the same request while that checkout is still open answers the same
 * checkout; a different request closes the open one first, and a reference already paid is refused,
 * so one reference is never paid twice through this door.
 */
export const connectionCheckoutLine = z
  .object({
    name: z.string().trim().min(1).max(250),
    quantity: z.number().int().positive().max(10_000),
    /** The price of one, as a decimal string in the checkout's currency. Never negative. */
    unitAmount: moneyAmount.refine((v) => !v.startsWith('-') && v.length <= 32, 'a unit amount is never negative, and at most 32 characters'),
  })
  .strict();
export type ConnectionCheckoutLine = z.infer<typeof connectionCheckoutLine>;

/** At most 5000 characters: the `maxLength` Stripe's published OpenAPI spec gives `success_url` and `cancel_url` on its Checkout Session object, and its general ceiling for a string. Its create-call reference documents no lower limit for these two fields, and none is confirmed for them. */
const checkoutReturnUrl = z
  .string()
  .max(5000)
  .url()
  .refine((u) => /^https?:\/\//i.test(u), 'an http(s) URL');

export const connectionCheckoutRequest = z
  .object({
    tenantId,
    scopeId,
    provider: connectionProvider,
    reference: z.string().trim().min(1).max(200),
    currency: currencyCode,
    lines: z.array(connectionCheckoutLine).min(1).max(100),
    /** Where the provider sends the buyer after paying, and after giving up. */
    successUrl: checkoutReturnUrl,
    cancelUrl: checkoutReturnUrl,
    /** Prefills the provider's form; the buyer may change it. */
    customerEmail: z.string().email().max(254).optional(),
    /** How long the checkout stays open; 60 by default. Stripe takes 30 minutes to a day. */
    expiresInMinutes: z.number().int().min(30).max(1440).optional(),
  })
  .strict();
export type ConnectionCheckoutRequest = z.infer<typeof connectionCheckoutRequest>;

export const connectionCheckoutResult = z
  .object({
    connectionId,
    checkoutId: z.string().min(1),
    /** The provider's hosted page; send the buyer here. */
    url: z.string().url(),
    expiresAt: instant,
    /** False when the connection's credential is a test-mode one: no real money will move. */
    live: z.boolean(),
  })
  .strict();
export type ConnectionCheckoutResult = z.infer<typeof connectionCheckoutResult>;

/** What the relay answers — metadata only, the secret is never echoed. */
export const connectionRelayResult = z.object({
  connectionId,
  /** True when this call created the connection; false when it rotated a live one. */
  created: z.boolean(),
  granted: z.array(permissionKey),
  /**
   * What the provider said when the candidate credential was checked, before anything
   * was written (#605). Present when the platform has a probe for this provider.
   *
   * A stored credential the provider ACCEPTED and one it could not be asked about are
   * different outcomes, and the caller has to be able to tell them apart: this is what
   * lets a console say "Connected — verified as Nordljus AB" rather than the older,
   * emptier claim that a row exists. A refusal never reaches here — it fails the call
   * with 422 and writes nothing.
   */
  probe: connectionProbe.optional(),
  /**
   * The full address to point the provider's webhook at (#4806), when the request asked for it; null for a
   * connection that takes no webhook now. Absent from a control plane that predates it, or when it could not
   * be read: the credential is stored all the same. Ask when a person needs it rather than keep it, and
   * never log it: whoever holds it gets past the first check, and has room of their own for calls to this
   * connection that do not verify.
   */
  webhookAddress: z.string().url().nullable().optional(),
});
export type ConnectionRelayResult = z.infer<typeof connectionRelayResult>;

/**
 * The body a hosted vertical POSTs to `/internal/connections/connect-url` (connections.md
 * §3.5.3) — the OAuth half of the relay above.
 *
 * §3.5.2 covers the provider whose credential the tenant admin already HOLDS and can
 * paste. It cannot cover the provider that mints one only at the end of a browser consent
 * round, because the client credentials for that round are the platform's and the
 * `redirect_uri` is registered once, with the platform. So the vertical cannot run the
 * round — but it is the only place that knows WHICH of a bureau's client companies is
 * being connected, and its users have no dashboard account to run it from either.
 *
 * The division that follows: the vertical's operation is the authorizing act
 * (`ctx.check`, §3.5), this relay turns that act into a URL, and the platform's own
 * callback does everything that touches a credential. What crosses the seam is a link,
 * not an authority — the vertical never learns the client id, the consent code, or the
 * token, and holds nothing new when the round is over.
 *
 * Trust posture is the relay's, unchanged: PLATFORM_SECRET proves only that a platform
 * script is calling, and the VERTICAL is re-derived from this directory's record for the
 * named `(tenantId, scopeId)` — so a caller cannot mint a round that lands a credential
 * on a foreign vertical, and the callback re-derives it a second time from the scope in
 * the signed state.
 */
export const connectUrlRelayRequest = z.object({
  tenantId,
  /** The vertical's own scope — the connection's home, and what pins the vertical. */
  scopeId,
  provider: connectionProvider,
  /** The tenant principal whose permission-checked act authorized this round (§3.5.1). */
  createdBy: z.string().min(1),
  /**
   * Where the browser returns when the round settles. Must be `https:` on a hostname
   * THIS scope is bound to — the platform checks that against its own hostname map, so a
   * vertical cannot turn the platform's consent origin into an open redirect.
   */
  returnUrl: z.string().url().optional(),
  /**
   * The vertical's own reference for what is being connected — its client row's id.
   * Opaque to the platform: never parsed, never stored, echoed back on the return so a
   * bureau with many outstanding rounds can attribute the one that just landed.
   */
  subjectRef: z.string().min(1).max(256).optional(),
  /**
   * How long the round stays openable. Clamped to 15 minutes, because the person who
   * pressed Connect is the person about to click: a wider window is a replayable consent
   * URL sitting in a browser history for no benefit. (The dashboard's connect LINK is
   * days-long for the opposite case — it is mailed to someone else — and pays for that
   * with a revocable row.)
   */
  ttlSeconds: z.number().int().positive().max(900).optional(),
  /**
   * Whose connection the round ends in (#3410). `tenant`, the default, is the round as it always
   * was: the tenant's connection, landed wherever its declarations say. `scope` makes it the named
   * scope's OWN connection, and binds it to that scope alone through the `on-request` landing its
   * running version declares — the vertical never learns the connection's id, so the round does the
   * binding the upsert relay's `owner: 'scope'` leaves to `/internal/connections/bind`. Held to the
   * same proof as that relay: a proven caller, a provider whose connector opens a scope's own
   * connection, and an `on-request` landing for it.
   */
  owner: z.enum(['tenant', 'scope']).default('tenant'),
});
export type ConnectUrlRelayRequest = z.infer<typeof connectUrlRelayRequest>;

/** What the connect-url relay answers. No credential exists yet; nothing here is secret. */
export const connectUrlRelayResult = z.object({
  /** Send the browser here. Carries the signed state and nothing else. */
  url: z.string().url(),
  /** ISO 8601 — after this the URL is inert and the vertical must mint another. */
  expiresAt: instant,
  /** The vertical the platform re-derived, so a caller can assert it got what it meant. */
  vertical: z.string().min(1),
});
export type ConnectUrlRelayResult = z.infer<typeof connectUrlRelayResult>;

/** A mailed connect link's default life: a week, the same as the dashboard's own link. */
export const CONNECT_LINK_DEFAULT_TTL_SECONDS = 7 * 24 * 60 * 60;
/** …and its ceiling. A month, past which a stale link in someone's inbox is a liability. */
export const CONNECT_LINK_MAX_TTL_SECONDS = 30 * 24 * 60 * 60;

/**
 * The body a hosted vertical POSTs to `/internal/connections/connect-links`
 * (connections.md §3.5.4) — a SHAREABLE connect link, as opposed to the in-session URL above.
 *
 * Its own request, not a wider `ttlSeconds` on `connectUrlRelayRequest`, because the two are
 * different authorities. The connect URL is clicked within minutes by the person who pressed
 * the button, and is safe with no row. A link is mailed to a client company's provider
 * administrator and opened days later — so it gets a platform-held row that makes it
 * single-use and revocable, and widening the URL's clamp instead would have handed out
 * week-long replayable rounds with neither.
 */
export const connectLinkRelayRequest = z.object({
  tenantId,
  scopeId,
  provider: connectionProvider,
  /** The tenant principal whose permission-checked act authorized the link (§3.5.1). */
  createdBy: z.string().min(1),
  /** As `connectUrlRelayRequest.returnUrl`: https, on a hostname bound to this scope. */
  returnUrl: z.string().url().optional(),
  /** As `connectUrlRelayRequest.subjectRef`, and stored on the link so a list can show it. */
  subjectRef: z.string().min(1).max(256).optional(),
  /** Seconds the link stays openable. Default 7 days, at most 30; a longer value is refused. */
  ttlSeconds: z.number().int().positive().max(CONNECT_LINK_MAX_TTL_SECONDS).optional(),
});
export type ConnectLinkRelayRequest = z.infer<typeof connectLinkRelayRequest>;

/**
 * A link as its VERTICAL may see it: everything it needs to show "sent, used by Testbolaget
 * AB, or still waiting", and nothing it did not already know or should not hold — no tenant,
 * scope or return URL echoed back, and never the signed state (that is in `url`, once).
 */
export const connectLinkView = z.object({
  id: connectLinkId,
  provider: connectionProvider,
  status: connectLinkStatus,
  createdBy: z.string().min(1),
  subjectRef: z.string().nullable(),
  createdAt: instant,
  expiresAt: instant,
  usedAt: instant.nullable(),
  accountRef: z.string().nullable(),
  accountLabel: z.string().nullable(),
});
export type ConnectLinkView = z.infer<typeof connectLinkView>;

/** What the mint answers. The URL carries the signed state; mail it, do not store it. */
export const connectLinkRelayResult = z.object({
  url: z.string().url(),
  link: connectLinkView,
  /** The vertical the platform re-derived, so a caller can assert it got what it meant. */
  vertical: z.string().min(1),
});
export type ConnectLinkRelayResult = z.infer<typeof connectLinkRelayResult>;

/** How many links one `…/connect-links/list` call may name. */
export const CONNECT_LINK_LIST_MAX_IDS = 100;

/**
 * `/internal/connections/connect-links/list` — the named links, if they are this scope's.
 *
 * A capability read, not a browse: the caller names the ids its own mints answered, and gets
 * back those that exist in this tenant and scope (an unknown or foreign id is omitted, not
 * refused). Every pushed vertical holds the same shared platform-call credential, so nothing
 * here proves the caller IS the scope it names; a browse would hand any vertical another
 * tenant's client list for the price of two ids.
 */
export const connectLinkListRelayRequest = z.object({
  tenantId,
  scopeId,
  /** The links to read — the ids your mints returned. Required, 1 to 100. */
  linkIds: z.array(connectLinkId).min(1).max(CONNECT_LINK_LIST_MAX_IDS),
  provider: connectionProvider.optional(),
  /** Outstanding and unexpired only. Omitted: every named link, newest first. */
  outstanding: z.boolean().optional(),
});
export type ConnectLinkListRelayRequest = z.infer<typeof connectLinkListRelayRequest>;

export const connectLinkListRelayResult = z.object({ links: z.array(connectLinkView) });
export type ConnectLinkListRelayResult = z.infer<typeof connectLinkListRelayResult>;

/**
 * `/internal/connections/connect-links/revoke`. Idempotent: a revoked link answers revoked
 * again, and a used one answers used (a spent link has nothing left to revoke — disconnect
 * the connection instead). A link of another scope is a 404, exactly as an absent one.
 */
export const connectLinkRevokeRelayRequest = z.object({ tenantId, scopeId, linkId: connectLinkId });
export type ConnectLinkRevokeRelayRequest = z.infer<typeof connectLinkRevokeRelayRequest>;

export const connectLinkRevokeRelayResult = z.object({ link: connectLinkView });
export type ConnectLinkRevokeRelayResult = z.infer<typeof connectLinkRevokeRelayResult>;

/**
 * A whole tenant, exported (#36) — GDPR Art. 20 portability, and the escrow handover.
 *
 * Deliberately a DIFFERENT shape from `directoryDump` (#40), because they answer
 * different questions and one format cannot serve both honestly:
 *
 * - A **directory dump** is for RECOVERY. It is raw tables for one deployment's whole
 *   directory, complete and byte-faithful so it can be replayed back into a control
 *   plane. It is unreadable to a customer and useless as an answer to "give me my data".
 * - A **tenant export** is for PORTABILITY. It is one tenant's slice, in the platform's
 *   own documented vocabulary (`tenant`, `scope`, `org`, `role`, …) rather than in
 *   SQLite's, so the receiving party can read it without knowing the schema — plus each
 *   scope's data as a `scopeDump`, which is the one part that IS raw, because that is
 *   what makes it reloadable.
 *
 * It is assembled from the SANCTIONED reads (`listScopes`, `listOrgs`, `listRoles`,
 * `listEntitlements`, `listIdentityLinks`, `exportScope`, …), never from a back door
 * into the directory database — control-plane.md §7 forbids the control plane acquiring
 * one, and an export that quietly opened it would be exactly that.
 *
 * `masked` says which fidelity this file is. Masked is the default (the same posture as
 * `scope pull`), so a full-fidelity export is a deliberate, audited act — and an Art. 20
 * fulfilment is deliberate by definition.
 */
export const tenantExport = z.object({
  tenantId,
  /** ISO 8601 — when the export was assembled. */
  capturedAt: z.string().min(1),
  /** False only for a `?full=true` break-glass export; true means PII was redacted. */
  masked: z.boolean(),
  /** The tenant record itself. */
  tenant,
  /** Every scope, including archived and reaped ones — the tombstones are part of the history. */
  scopes: z.array(scope),
  orgs: z.array(org),
  /** Org membership across every org, revoked rows included (K-21 tombstones are the record). */
  members: z.array(orgMembership),
  roles: z.array(tenantRole),
  entitlements: z.array(entitlementGrant),
  /** External login links (D-16) — which identity provider subject maps to which principal. */
  identityLinks: z.array(identityLink),
  hostnames: z.array(hostnameBinding),
  /**
   * Inventory, NOT contents: the per-tenant relational and blob stores this tenant has.
   * Their bytes are not in this file, and saying so explicitly is the point — an export
   * that silently omitted them would misrepresent itself as complete.
   */
  stores: z.array(
    z.object({
      kind: z.enum(['relational', 'blob']),
      vertical: z.string(),
      binding: z.string(),
      ref: z.string(),
      createdAt: z.string(),
    }),
  ),
  /** Third-party connections as metadata only — a sealed credential is never exported. */
  connections: z.array(connection),
  /**
   * The tenant's admin-log entries — present only in a FULL export.
   *
   * Excluded from the masked default on purpose: this is the platform's record of what
   * STAFF did, not data the customer provided, so it is not Art. 20 material, and it
   * carries staff actor ids and internal action vocabulary. It is exactly what an escrow
   * or a dispute needs, so break-glass keeps it reachable — and audited.
   */
  adminLog: z.array(adminLogEntry).nullable(),
  /** Each scope's database, as the same `scopeDump` a fork or a pull produces. */
  data: z.array(scopeDump),
});
export type TenantExport = z.infer<typeof tenantExport>;

/**
 * The meters (#38; control-plane.md §5) — and the shape is as narrow as it is on
 * purpose, because only meters 1 and 2 come from one directory read.
 *
 * **Meter 1** (base fee: per tenant + per active scope) is a `COUNT` over the directory.
 * **Meter 2** (per-engine licensing) is a `GROUP BY` over the entitlement store, whose
 * flags *are* the SKUs. Both are free, both come from the directory database, and
 * neither needs a data pipeline. **Meters 3 and 4 are absent from THIS reading on
 * purpose**, not by omission: this reading is one directory read, and meter 3 comes
 * from other stores — the storage gauge, the model-usage ledger and the estimated daily
 * request rollup have their own routes, and lake bytes have no reader yet. Meter 4 needs
 * the cross-tenant order flow, which does not exist. Exact API counts are not computable
 * at all: reads emit nothing on the spine (§5). A field here would be a number this read
 * cannot stand behind. Model usage, because every call is raised as a platform intent and
 * drained into the directory, has its own reading, `modelUsageSummary` (model-usage.ts,
 * #1054).
 *
 * Two rules decide every number below, and they are the reason this is a server-side
 * aggregate rather than arithmetic over `listScopes`:
 *
 * 1. **Billable means EFFECTIVE, not stored.** Suspending a tenant does not touch its
 *    scopes' rows, but `getScope` fails closed for all of them (§4.1) — so a scope
 *    stored `active` under a non-active tenant is serving nobody and is counted
 *    suspended here, exactly as the console's `effectiveStatus` counts it. A meter that
 *    read stored status would bill a tenant-wide outage.
 * 2. **Expiry is evaluated at `readAt`.** An expired grant is gate-dead (#33), so it is
 *    not billable — but it stays visible as `expired` rather than vanishing, because a
 *    lapsed trial is a renewal, not an absence.
 */
export const meterScopeCounts = z.object({
  /** Every scope row, tombstones included — the denominator, not a billable number. */
  total: z.number().int().nonnegative(),
  /** Effective-active: the row is `active` AND its tenant is. The billable count. */
  active: z.number().int().nonnegative(),
  /** Own suspension plus tenant cascade — the two are one outage from where a meter sits. */
  suspended: z.number().int().nonnegative(),
  provisioning: z.number().int().nonnegative(),
  /** `archiving` + `archived`: reversible, not serving, not billable. */
  archived: z.number().int().nonnegative(),
  /** Terminal tombstones — storage is gone. Kept visible so `total` reconciles. */
  reaped: z.number().int().nonnegative(),
});
export type MeterScopeCounts = z.infer<typeof meterScopeCounts>;

/**
 * What a storage figure deliberately does NOT count, named on every figure so a consumer
 * cannot mistake the number for the whole bill:
 * - `attachments`: attachment bytes live in a blob store. The scope holds only their rows.
 * - `tenant-stores`: per-tenant D1 databases are separate databases.
 * - `lake`: shipped event history is volume in the lake, not in any scope.
 */
export const storageExclusion = z.enum(['attachments', 'tenant-stores', 'lake']);
export type StorageExclusion = z.infer<typeof storageExclusion>;

/** Every exclusion, in the order a surface lists them. A reading always carries all three. */
export const STORAGE_EXCLUSIONS: readonly StorageExclusion[] = ['attachments', 'tenant-stores', 'lake'];

/**
 * The STORED storage gauge (#1524), as `/meters` shows it: the sum of each scope's latest
 * sampled database size. It is read from the directory, so serving it wakes no scope.
 *
 * The scheduled pass samples a scope only when an earlier phase of the same pass already
 * reached it, at most once a day, so a figure is a set of readings taken at different
 * instants. `oldestReadAt` is the honest "as of": every scope in the sum was read at or
 * after it. `sampled < total` means some scopes have never been read (a new scope, or one
 * no pass reached), and a surface must not call `bytes` the tenant's total then.
 */
export const storageGauge = z.object({
  /** What `bytes` is a sum of. Only scope databases, for now. */
  basis: z.literal('scope-databases'),
  excluded: z.array(storageExclusion),
  /** Sum of the latest reading of every sampled scope that holds a store (not provisioning, not reaped). */
  bytes: z.number().int().nonnegative(),
  /** Non-reaped scopes with at least one reading. */
  sampled: z.number().int().nonnegative(),
  /** Every scope that holds a store, serving or not (not provisioning, not reaped): the denominator. */
  total: z.number().int().nonnegative(),
  /** The stalest reading in the sum, or null when nothing is sampled. */
  oldestReadAt: instant.nullable(),
  /** The freshest reading in the sum, or null when nothing is sampled. */
  newestReadAt: instant.nullable(),
  /**
   * Non-reaped scopes whose LATEST read attempt failed. Their last good sample (if any) is
   * still in `bytes`, so a surface must say the figure has failing scopes rather than let
   * them go silently missing.
   */
  failing: z.number().int().nonnegative(),
  /** When the most recent of those failures happened, or null when none is failing. */
  lastFailedAt: instant.nullable(),
  /**
   * Scope stores sampled beside the databases (#2212). Absent when this reading has no
   * store sample — a host that has not recorded one, or a tenant whose stores were empty.
   * `sampled` counts (scope, binding) pairs, not scopes.
   */
  stores: z
    .object({
      bytes: z.number().int().nonnegative(),
      sampled: z.number().int().nonnegative(),
    })
    .optional(),
  /**
   * Attachment bytes sampled beside the databases (#2501): the sum of each sampled scope's latest
   * reading of what its attachment rows record. Not part of `bytes`, which stays the databases
   * (`basis`), and attachments stay in `excluded` for that reason. Absent when this reading has no
   * attachment sample. `sampled` counts scopes; a scope whose deployment cannot read attachments is
   * not among them. It is what the rows record, not what the blob store holds: an orphan blob is
   * not in it, and a fork's or snapshot's copied rows count again beside its parent's.
   */
  attachments: z
    .object({
      bytes: z.number().int().nonnegative(),
      sampled: z.number().int().nonnegative(),
    })
    .optional(),
});
export type StorageGauge = z.infer<typeof storageGauge>;

/**
 * One stored storage sample (#1524): a scope's database size as last read on one UTC day.
 * A later reading on the same day replaces it; the next day starts a new row. That is what
 * makes byte-days computable later without storing every pass's reading. Kept 13 months
 * (`STORAGE_GAUGE_RETENTION_MONTHS`).
 */
export const scopeStorageSample = z.object({
  tenantId,
  scopeId,
  /** The UTC day, `YYYY-MM-DD`, taken from `readAt`. */
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  bytes: z.number().int().nonnegative(),
  readAt: instant,
});
export type ScopeStorageSample = z.infer<typeof scopeStorageSample>;

/** A UTC day that exists, `YYYY-MM-DD`: `2026-02-30` is refused, not read as another day. */
export const utcDay = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((day) => {
    const ms = Date.parse(`${day}T00:00:00Z`);
    return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === day;
  }, 'not a UTC day');

/**
 * Where the router writes each field of its per-request Analytics Engine datapoint
 * (`apps/router/src/worker.ts`, `record`). The order is a published shape: it only grows, and
 * no ordinal is ever reordered, renamed or reused, so a reader can name the column it wants.
 * Every reader of the router's dataset, and the router's own test, take the ordinals from here.
 */
export const ROUTER_REQUEST_POINT = {
  tenantId: 'index1',
  vertical: 'blob1',
  scopeId: 'blob2',
  surface: 'blob3',
  statusClass: 'blob4',
  rayId: 'blob5',
  operation: 'blob6',
  problemCode: 'blob7',
  principalKind: 'blob8',
  level: 'blob9',
  /** #2762: `joinEntityTypes`' value from the record header; `''` before it, or for none. */
  entityTypes: 'blob10',
  /** #2762: the record header's `route` — method and registered pattern; `''` before it, or for none. */
  route: 'blob11',
  /** #2762: `joinProcessStates`' value from the record header; `''` before it, or for none. */
  processStates: 'blob12',
  /**
   * #3707: how the router read the route — `off`, `compare` or `on` (`ROUTE_READ_MODEL`, and `off`
   * when the read model is not bound). `''` before it.
   */
  routeMode: 'blob13',
  /**
   * #3707: what answered the route — `memory` (this isolate), `kv` (the edge read model) or
   * `directory` (the control plane). `''` before it.
   */
  routeSource: 'blob14',
  durationMs: 'double1',
  status: 'double2',
  /**
   * #3709: the bytes of the response body the router handed back, when it knew them without
   * reading the body (`RESPONSE_SIZE.known`); 0 otherwise. Read it only where `responseSize`
   * says `known`: a 0 here also stands for a size nobody measured.
   */
  responseBytes: 'double3',
  /** #3709: how `responseBytes` was decided — one of `RESPONSE_SIZE`'s codes. */
  responseSize: 'double4',
} as const;

/**
 * #3709: the codes `ROUTER_REQUEST_POINT.responseSize` holds.
 *
 * `unrecorded` is 0 because Analytics Engine reads a double a datapoint never wrote as 0, so
 * every point from before the router measured sizes reads as `unrecorded` and none of them is
 * counted as known or unknown. `known` is a size read from the response's headers or its shape
 * (a `Content-Length`, the span of a 206's `Content-Range`, or 0 for a response that carries
 * no body). `unknown` is a body the router passed on without a length it could read — a stream
 * with no `Content-Length`, a WebSocket upgrade, or a dispatch that threw — which the router
 * does not count by reading the stream.
 */
export const RESPONSE_SIZE = { unrecorded: 0, known: 1, unknown: 2 } as const;
export type ResponseSizeCode = (typeof RESPONSE_SIZE)[keyof typeof RESPONSE_SIZE];

/**
 * One day of one scope's requests through the router (#2501), kept for billing.
 *
 * The count is an ESTIMATE, always. It is read from the router's Analytics Engine datapoints,
 * which are kept three months and sampled under load, as `sum(_sample_interval)`, never
 * `count()`. `estimated` is always true so no consumer can mistake the figure for an exact
 * count; `sampled` says whether Analytics Engine actually reweighted any of the day's
 * datapoints (false means every datapoint of the day survived).
 *
 * The split by status is kept beside the total, because it cannot be recovered once the
 * datapoints age out: which requests a price counts (the router's own rate-limit refusals, the
 * platform's 5xx) is a later decision, and this keeps it open. Every split is an estimate too.
 *
 * Kept for `BILLING_ROLLUP_RETENTION_MONTHS` in the kernel. Counts only, no request content.
 */
export const requestDay = z
  .object({
    day: utcDay,
    tenantId,
    /** The vertical the router resolved, or null when the request resolved to none. */
    vertical: verticalSlug.nullable(),
    scopeId,
    /** Every request the router routed for this key that day, whatever it was answered. */
    requests: z.number().int().nonnegative(),
    /** By status class. Their sum may fall short of `requests` by the 1xx answers (a WebSocket upgrade). */
    class2xx: z.number().int().nonnegative(),
    class3xx: z.number().int().nonnegative(),
    class4xx: z.number().int().nonnegative(),
    /** Every 5xx: the vertical's own, and the router's 502 when no deployment answers. */
    class5xx: z.number().int().nonnegative(),
    /** Answered 429, by the router's rate limit or the vertical: a part of `class4xx`. */
    rateLimited: z.number().int().nonnegative(),
    sampled: z.boolean(),
    estimated: z.literal(true),
  })
  .refine((d) => d.class2xx + d.class3xx + d.class4xx + d.class5xx <= d.requests && d.rateLimited <= d.class4xx, {
    message: 'a status split must fit inside the total, and the 429s inside the 4xx',
  });
export type RequestDay = z.infer<typeof requestDay>;

/**
 * The rollup's record of one UTC day (#2501): whether its requests were read, and when. A day
 * with no entry here, or with only a failed attempt, has not been rolled up, so its absence of
 * rows says nothing. A day rolled with zero rows had no traffic.
 */
export const requestRollupDay = z.object({
  day: utcDay,
  /** The last attempt to read the day. */
  attemptedAt: instant,
  /** When the day was last read successfully; null while no read has succeeded. */
  readAt: instant.nullable(),
  /** How many rows that successful read recorded; null while none has succeeded. */
  rows: z.number().int().nonnegative().nullable(),
  /** Why the last attempt failed; null when it succeeded. */
  error: z.string().nullable(),
  /**
   * The day held more (tenant, vertical, scope) groups than one read may answer, so no read of it
   * is complete. A standing state: the day is not read again, and the days after it are.
   */
  saturated: z.boolean(),
  /**
   * While the day's last attempt failed (not saturated): when the run of identical failures it
   * belongs to began, and how many attempts, across days, that run holds up to this one. Null
   * otherwise. A standing failure is mailed once, so this is where its length stays visible.
   */
  failingSince: instant.nullable(),
  failingCount: z.number().int().positive().nullable(),
});
export type RequestRollupDay = z.infer<typeof requestRollupDay>;

/**
 * `GET /meters/requests` (#2501): the stored daily request counts over an inclusive window of
 * UTC days, and the rollup's record of each day in it, so a surface can tell a day without
 * traffic from a day not yet rolled up. Every count is an estimate (`requestDay`).
 */
export const requestRollupReading = z.object({
  estimated: z.literal(true),
  since: utcDay,
  until: utcDay,
  rows: z.array(requestDay),
  /** True when `rows` stopped at the row limit, so the window holds more than was returned. */
  truncated: z.boolean(),
  days: z.array(requestRollupDay),
});
export type RequestRollupReading = z.infer<typeof requestRollupReading>;

/**
 * A non-negative quantity as a decimal string, at most 6 decimal places (#3316): the scale the
 * contracts decimal helpers (`addDecimal`, `mulDecimal`) compute on, so a price is a product of
 * two strings and never a float.
 */
export const costQuantity = z.string().regex(/^\d+(\.\d{1,6})?$/);

/**
 * The billed Cloudflare dimensions the cost rollup keeps (#3316, #3311), each in the unit the
 * analytics report it in. Requests through the router are the request rollup's (`requestDay`),
 * because Workers for Platforms bills one request per dispatch chain, not per script.
 *
 * - `worker_cpu_us`: Worker CPU time, µs (`workersInvocationsAdaptive`, sampled).
 * - `do_requests`: Durable Object requests, each RPC call and each alarm
 *   (`durableObjectsInvocationsAdaptiveGroups`, sampled).
 * - `do_rows_read`, `do_rows_written`, `do_storage_write_units`, `do_duration_gb_s` (duration in
 *   GB-s, the billed figure; active time is not kept beside it): `durableObjectsPeriodicGroups`, an
 *   aggregate, not a sample.
 * - `container_cpu_s` (vCPU-seconds of active CPU), `container_memory_gib_s` and
 *   `container_disk_gb_s` (provisioned, while the container runs), `container_egress_bytes`:
 *   `containersUsageAdaptiveGroups`, the figures Cloudflare bills Containers on, per instance.
 *   Memory and disk are converted from the byte-seconds Cloudflare reports to the units it prices
 *   them in (GiB-s and GB-s), so no stored figure outgrows a safe integer.
 * - `log_events`, `log_bytes`, `span_events`, `span_bytes` (#3358): Workers Logs lines and Workers
 *   traces' spans a script wrote, and their stored size in bytes (`$metadata.eventSize`, what
 *   Cloudflare's per-GB observability ingestion is measured in: the uncompressed event with the
 *   attributes Cloudflare adds). From the telemetry query, which keeps 7 days
 *   (`OBSERVABILITY_RETENTION_DAYS`); sampling-weighted, as that API's counts and sums are.
 * - `wfp_script_days`: scripts held in the Workers for Platforms dispatch namespace on the day, one
 *   per script (Cloudflare bills $0.02 a script-month over the first 1,000, as the day's average
 *   count). Not an analytics dataset: the namespace's script list, read when the day is, so a script
 *   made and removed between two reads is never counted. The list the script
 *   fee is shared over (`dispatch_scripts` is its size). Measured and attributed, NOT billed to a tenant
 *   (`COST_DIMENSION_BILLED`): it appears as cost the platform carries (`unbilled`).
 * - `wfp_catalog_script_days`: the scripts the platform's OWN catalog says are live on the day, one per
 *   script, attributed like `wfp_script_days` (by stem and kind). Compared with Cloudflare's
 *   count, never priced: a version's archive script stays in it until its version is marked pruned
 *   (`bundlePrunedAt`), so one deleted straight at Cloudflare is still counted. Needs no credential.
 */
/**
 * `dispatch_scripts`: how many Workers for Platforms scripts the dispatch namespace held when the day was
 * read, one row a day with no tenant. Cloudflare lists scripts as they are now, so a closed day carries the
 * count at the pass that read it, a few hours into the day after. Not a usage figure: it is billed per month.
 */
export const costDimension = z.enum([
  'worker_cpu_us',
  'do_requests',
  'do_rows_read',
  'do_rows_written',
  'do_storage_write_units',
  'do_duration_gb_s',
  'container_cpu_s',
  'container_memory_gib_s',
  'container_disk_gb_s',
  'container_egress_bytes',
  'log_events',
  'log_bytes',
  'span_events',
  'span_bytes',
  'dispatch_scripts',
  'wfp_script_days',
  'wfp_catalog_script_days',
  // R2 (#3316): a bucket's peak stored bytes on the day (payload and metadata), and its billed
  // operations by class (`R2_CLASS_A_ACTIONS`, `R2_CLASS_B_ACTIONS`). Standard storage: the platform
  // keeps no bucket in Infrequent Access.
  'r2_storage_bytes',
  'r2_class_a_ops',
  'r2_class_b_ops',
  // One platform row (quantity 1, script `r2-read`) on each day whose R2 was read: a day without it
  // has no R2 reading, which is never the same as a day with no R2 usage. Never priced.
  'r2_read',
]);
export type CostDimension = z.infer<typeof costDimension>;

/**
 * How a cost row was attributed (#3316). Through the directory, never by a script name's prefix:
 *
 * - `scope`: a Durable Object whose id the directory recorded for a scope. The scope's own tenant,
 *   which for a listed vertical is the tenant that installed it, not the vertical's owner.
 * - `script`: a dimension Cloudflare reports per script, not per object (CPU, DO requests), on a
 *   vertical's script: charged to the vertical's owner on that day (`_substrat_vertical_owners`).
 * - `unmapped`: an object in a vertical's script whose id names no scope the directory recorded:
 *   a ConfigDO, IdentityDO or SweeperDO, a scope reaped before its id was recorded, or one not
 *   recorded yet. Reported apart, with no tenant: whose it is is not guessed.
 * - `platform`: the platform's own scripts (the router, the control plane, store and connector
 *   scripts), and a container started with no tenant label.
 * - `unknown`: a script the directory has no vertical for (another environment's, or a deleted one),
 *   or a container whose tenant label is not a tenant id.
 * - `container`: a Cloudflare Container the platform labelled with the tenant it ran for
 *   (`CONTAINER_TENANT_LABEL`), such as a builder sandbox: charged to that tenant.
 * - `copy`: an object no scope was recorded for, in a preview script the directory's copy ledger
 *   (`scope_script_copies`) names exactly one tenant's copies in: charged to that tenant. The ledger
 *   names the scopes copied into a script, not which object is which, so the row names no scope. A
 *   preview script holds only copies, each written to the ledger before its data, so this is a fact
 *   the directory recorded even after the script is reaped. A recorded object id replaces it (`scope`).
 * - `line` (#3358): log lines on a vertical's script that named a scope the directory holds and that
 *   scope's own tenant — the stamped request line a vertical writes for each request. The
 *   installation's tenant, as `scope` is, which for a listed vertical is not its owner. Both fields
 *   are a line's own, so only the pair the directory recorded counts; any other line, and every span
 *   (a span carries none), is `script`: the vertical's owner. A row's (script, scope) therefore
 *   decides its tenant and attribution.
 * - `object`: an object in one of the platform's own scripts whose name, as Cloudflare reports it, is
 *   `tenant:<id>` for a tenant the directory holds: a tenant's directory object (`TenantDirectoryDO`,
 *   `idFromName('tenant:' + tenantId)`). Only the platform's code names objects in its own scripts,
 *   so the name is the platform's fact, never a vertical's. A platform object with any other name
 *   (`registry`, `control-plane`) stays `platform`: it serves every tenant. In the builder's script,
 *   two more of its objects serve one tenant each: a `BuilderAgent` by its name (`<id>`, or
 *   `scope:<id>:<scope id>`), and a `Sandbox` or `BuildSandbox` by the tenant label of the container
 *   that ran as it that day. Both tenants must be ones the directory holds. Any other builder object,
 *   the studio's own scope among them, stays `platform`.
 * - `installation`: an object of a class that holds no scope (a SweeperDO, SubstratDeliveryBrokerDO,
 *   ConfigDO, IdentityDO) in a vertical's script, where the directory records the scopes of exactly
 *   one tenant in that script (`scopes`, and `_substrat_scope_objects` for a reaped one): that
 *   installation's tenant. A script holding several tenants' scopes (a listed vertical installed
 *   twice) leaves the object `unmapped`, since which installation it serves is not guessed. A scope
 *   class's object stays `unmapped` until its id is recorded (`scope`).
 *
 * - `test`: a script that belongs to the other environment of this account, told by the naming rule the
 *   wrangler configs and the uploader already use: a platform worker named in `PLATFORM_SCRIPT_NAMES`
 *   with the `-test` suffix, or a script the dispatch namespace `<namespace>-test` lists and this
 *   environment's own directory and namespace do not. Never charged to a tenant. A script that fits
 *   neither rule stays `unknown`.
 * - `bucket` (#3316): an R2 bucket the platform minted as one tenant's file store (#473): the tenant
 *   its ledger (`blob_stores`) records it for, or, for a tenant whose ledger is in its own directory
 *   object, the tenant id the platform wrote into the name it minted (`blobStoreBucketName`), only for
 *   a tenant the directory holds. Any other `blob-` bucket is `unknown`; every other bucket (scope and
 *   directory backups, the lake, store releases, mail-in, review sources) is `platform`.
 *
 * `object`, `installation` and `bucket` name a tenant for the staff view only: they are in no tenant's
 * platform usage, allowance or charge (`UNBILLED_ATTRIBUTIONS`).
 */
export const costAttribution = z.enum(['scope', 'script', 'unmapped', 'platform', 'unknown', 'container', 'copy', 'line', 'object', 'installation', 'bucket', 'test']);
export type CostAttribution = z.infer<typeof costAttribution>;

/**
 * The attributions that name a tenant without charging it: the platform's per-tenant overhead and
 * the non-scope objects of an installation. A tenant's platform usage, its allowance, the gate and
 * the overage charge leave them out, so attributing them changed no tenant's bill; whether a tenant
 * is billed for them is the owner's decision, made apart from where they are attributed.
 */
export const UNBILLED_ATTRIBUTIONS: ReadonlySet<CostAttribution> = new Set<CostAttribution>(['object', 'installation', 'bucket']);

/**
 * One UTC day of one billed Cloudflare dimension at the finest grain the analytics report it
 * (#3316): a (script, scope, Durable Object class), with what the directory attributes it to.
 * COST INPUTS ONLY: no price, no rate. Price is computed at read from a markup schedule.
 *
 * `quantity` is the analytics' figure. For a sampled dimension `lower` and `upper` are its 95%
 * confidence interval (null when the dataset is an aggregate, or Cloudflare called its interval
 * invalid); a row that sums several groups sums their bounds, which is wider than the true interval.
 */
export const costDay = z.object({
  day: utcDay,
  /** The Worker script that ran it: a vertical's serving or per-version script, or the platform's. */
  script: z.string(),
  /** Null for a row that is not one scope's: a script-grain dimension, or an unmapped object. */
  scopeId: scopeId.nullable(),
  /** The Durable Object class the namespace holds, when Cloudflare still lists it; null otherwise. */
  objectClass: z.string().min(1).nullable(),
  /**
   * The Durable Object a per-object dimension was read from; null for a script-grain one. Kept so a
   * row read before its scope's id was recorded is attributed once it is.
   */
  objectId: z.string().min(1).nullable(),
  dimension: costDimension,
  attribution: costAttribution,
  /** Null when the directory names no tenant for the row (`unmapped`, `platform`, `unknown`). */
  tenantId: tenantId.nullable(),
  vertical: z.string().min(1).nullable(),
  /** `preview` for a preview fork (the scope's kind, or a per-version script that holds no live scope's data). */
  kind: z.enum(['live', 'preview']),
  /** The version a per-version script runs, or a preview scope is bound to. */
  versionId: z.string().min(1).nullable(),
  /** The tag that asked for a preview (`pr-<n>` for a pull request's), read off the scope's slug. */
  previewTag: z.string().min(1).nullable(),
  quantity: costQuantity,
  lower: costQuantity.nullable(),
  upper: costQuantity.nullable(),
});
export type CostDay = z.infer<typeof costDay>;

/**
 * `GET /meters/cloudflare-costs` (#3316): the stored daily cost inputs over an inclusive window of
 * UTC days, and the rollup's record of each day in it (`requestRollupDay`'s shape), so a day the
 * rollup has not read is told apart from a day without usage.
 */
export const costRollupReading = z.object({
  since: utcDay,
  until: utcDay,
  rows: z.array(costDay),
  truncated: z.boolean(),
  /**
   * When `truncated`, the cursor that continues the read: pass it back as `cursor` with the same
   * filters and the next page starts after the last row returned. Null when the window is whole.
   */
  nextCursor: z.string().min(1).nullable().default(null),
  days: z.array(requestRollupDay),
});
export type CostRollupReading = z.infer<typeof costRollupReading>;

/**
 * One container instance's day as `containersUsageAdaptiveGroups` reports it (#3316), with the
 * labels the platform set at start (`containerLabels`). A container instance is the Durable
 * Object it is bound to, so `instanceId` is that object's id.
 */
export const cloudflareContainerUsage = z.object({
  applicationId: z.string().min(1),
  instanceId: z.string().min(1),
  /** The `CONTAINER_TENANT_LABEL` value; null when the container was started without one. */
  tenant: z.string().min(1).nullable(),
  /** The `CONTAINER_APP_LABEL` value; null when there was none. */
  app: z.string().min(1).nullable(),
  /** vCPU-seconds of active CPU. */
  cpuTimeSec: z.number().nonnegative(),
  /** Provisioned memory, byte-seconds. */
  allocatedMemory: z.number().nonnegative(),
  /** Provisioned disk, byte-seconds. */
  allocatedDisk: z.number().nonnegative(),
  txBytes: z.number().nonnegative(),
});
export type CloudflareContainerUsage = z.infer<typeof cloudflareContainerUsage>;

/**
 * One Cloudflare usage day as the analytics report it, before attribution (#3316). What the
 * scheduled pass reads and what the backfill loader replays: the directory attributes it in the
 * transaction that records it, so both take the same path. Numbers are the analytics' own; a
 * sampled figure may carry its 95% interval.
 */
const usageInterval = { lower: z.number().nonnegative().optional(), upper: z.number().nonnegative().optional() };
export const cloudflareUsageDay = z.object({
  day: utcDay,
  /** `workersInvocationsAdaptive`, per script. */
  workers: z.array(z.object({ script: z.string().min(1), cpuTimeUs: z.number().nonnegative(), ...usageInterval })),
  /** `durableObjectsInvocationsAdaptiveGroups`, per (namespace, script). */
  doInvocations: z.array(
    z.object({ namespaceId: z.string().min(1), script: z.string().min(1), requests: z.number().nonnegative(), ...usageInterval }),
  ),
  /** `durableObjectsPeriodicGroups`, per (namespace, object). */
  doObjects: z.array(
    z.object({
      namespaceId: z.string().min(1),
      objectId: z.string().min(1),
      /**
       * The name the object was created with (`idFromName`), when it had one and the read asked for
       * it; absent for an unnamed object and for a day read before names were.
       */
      name: z.string().min(1).optional(),
      rowsRead: z.number().nonnegative(),
      rowsWritten: z.number().nonnegative(),
      storageWriteUnits: z.number().nonnegative(),
      /** GB-s. */
      duration: z.number().nonnegative(),
    }),
  ),
  /** Which script and class each namespace belongs to, from Cloudflare's namespace list. May be partial. */
  namespaces: z.array(z.object({ id: z.string().min(1), script: z.string().min(1).nullable(), class: z.string().min(1).nullable() })),
  /**
   * `containersUsageAdaptiveGroups`, per (application, instance) with the labels the platform set
   * at start. Absent for a day read before Containers were, or older than Cloudflare keeps
   * container usage (`CONTAINER_USAGE_RETENTION_DAYS`): a day without it says nothing of containers.
   */
  containers: z.array(cloudflareContainerUsage).optional(),
  /**
   * The Workers for Platforms dispatch namespace's script names on the day: one entry per script,
   * from the namespace's own list at read time (`wfp_script_days`). Absent for a day read before the
   * list was, and for a backfilled day: a day without it says nothing of script count.
   */
  scripts: z.array(z.object({ script: z.string().min(1) })).optional(),
  /**
   * The scripts the other environment's dispatch namespace (`<namespace>-test`) lists, read with `scripts`.
   * Only for attribution (`test`): a script named here and in neither this directory nor `scripts`.
   * Absent when that list was not read; those scripts then stay `unknown`.
   */
  otherEnvironmentScripts: z.array(z.object({ script: z.string().min(1) })).optional(),
  /**
   * The scripts the platform's catalog holds live on the day (`wfp_catalog_script_days`): the versions'
   * archive scripts not marked pruned by then, and, for a day read within two days, the serving,
   * environment and unfinished-copy scripts it names. Absent when the catalog was not read.
   */
  catalogScripts: z.array(z.object({ script: z.string().min(1) })).optional(),
  /**
   * #3358: Workers Logs lines (`logs`) and traces' spans (`spans`) per script, from the telemetry
   * query, with the tenant and scope a line named (null for a span, and for a line that named
   * none). Absent for a day read before they were, older than the telemetry keeps
   * (`OBSERVABILITY_RETENTION_DAYS`), or whose answer could not be read whole: a day without it
   * says nothing of observability volume, never that there was none. `bytes` is null when the
   * backend reported no size for the group.
   */
  observability: z
    .array(
      z.object({
        signal: z.enum(['logs', 'spans']),
        script: z.string().min(1),
        tenantId: z.string().min(1).nullable(),
        scopeId: z.string().min(1).nullable(),
        events: z.number().nonnegative(),
        bytes: z.number().nonnegative().nullable(),
      }),
    )
    .optional(),
  /**
   * The scripts in the dispatch namespace when the day was read (`dispatch_scripts`). Absent when
   * the reader names no namespace or the list failed: a day without it says nothing of the count.
   */
  dispatchScripts: z.number().int().nonnegative().optional(),
  /**
   * R2 (#3316): `r2StorageAdaptiveGroups` per bucket, the day's peak payload and metadata bytes, and
   * `r2OperationsAdaptiveGroups` per (bucket, action), the requests. Absent for a day read before R2
   * was, or whose R2 read failed: a day without it says nothing of R2, never that there was none.
   */
  r2: z
    .object({
      storage: z.array(z.object({ bucket: z.string().min(1), payloadBytes: z.number().nonnegative(), metadataBytes: z.number().nonnegative() })),
      operations: z.array(z.object({ bucket: z.string().min(1), actionType: z.string().min(1), requests: z.number().nonnegative() })),
    })
    .optional(),
});
export type CloudflareUsageDay = z.infer<typeof cloudflareUsageDay>;

/**
 * R2's operation classes as Cloudflare's price list names them (#3316). `DeleteObject`, `DeleteBucket`
 * and `AbortMultipartUpload` are free and in neither. An action in neither list and not free is counted
 * as class A, the dearer, so a new action Cloudflare bills is never left out.
 */
export const R2_CLASS_A_ACTIONS: ReadonlySet<string> = new Set([
  'ListBuckets', 'PutBucket', 'ListObjects', 'PutObject', 'CopyObject', 'CompleteMultipartUpload', 'CreateMultipartUpload',
  'LifecycleStorageTierTransition', 'ListMultipartUploads', 'UploadPart', 'UploadPartCopy', 'ListParts', 'PutBucketEncryption',
  'PutBucketCors', 'PutBucketLifecycleConfiguration',
]);
export const R2_CLASS_B_ACTIONS: ReadonlySet<string> = new Set([
  'HeadBucket', 'HeadObject', 'GetObject', 'UsageSummary', 'GetBucketEncryption', 'GetBucketLocation', 'GetBucketCors',
  'GetBucketLifecycleConfiguration',
]);
/**
 * How many days back R2's analytics answer, and so the window inside which the cost rollup reads a
 * day's R2, and reads it again for a read day that holds none (#3316).
 */
export const R2_ANALYTICS_DAYS = 31;
/**
 * The bucket name a row carries when Cloudflare answered an EMPTY one: a request no single bucket owns,
 * as an account-level call (`ListBuckets`, `UsageSummary`) is. It is the platform's own, never a
 * tenant's. An R2 bucket name is lowercase letters, digits and hyphens, so a name with parentheses is
 * never a real bucket and cannot take another's row.
 */
export const R2_ACCOUNT_BUCKET = '(account)';
/**
 * The label a usage row carries where Cloudflare answered an EMPTY name (a script, namespace, object,
 * container application or instance, an R2 action). Parentheses are in no script, bucket or id name, so the
 * label cannot be a real one. Attribution does not come from the label: an unnamed script, object or
 * container is the platform's, while an unnamed R2 action is counted as class A, like any unlisted action,
 * and keeps its bucket's attribution (a tenant's own bucket stays that tenant's).
 */
export const COST_UNNAMED_LABEL = '(unnamed)';
export const R2_UNNAMED_ACTION = COST_UNNAMED_LABEL;
export const R2_FREE_ACTIONS: ReadonlySet<string> = new Set(['DeleteObject', 'DeleteBucket', 'AbortMultipartUpload']);

/**
 * How many days back the Workers telemetry query answers (#3358): Workers Logs and traces keep
 * 7 days on a paid plan. A cost day is read with observability volume only while the whole day is
 * inside them.
 */
export const OBSERVABILITY_RETENTION_DAYS = 7;

/**
 * `POST /meters/cloudflare-costs/containers` (#3316): container usage for days the cost rollup read
 * before it read Containers, from a snapshot taken while Cloudflare still kept them (32 days). An
 * instance with no tenant label is matched to the team whose builder sandbox it was
 * (`builderSandboxObjects`) before it is recorded.
 */
export const costContainersBackfill = z.object({
  days: z.array(z.object({ day: utcDay, containers: z.array(cloudflareContainerUsage) })).min(1).max(40),
});
export type CostContainersBackfill = z.infer<typeof costContainersBackfill>;

/** What the backfill did per day: rows added, or why none were (`not-read`, `already-recorded`). */
export const costContainersBackfillResult = z.object({
  /** Instances matched to a team through the builder's sandbox objects. */
  matched: z.number().int().nonnegative(),
  days: z.array(
    z.object({
      day: utcDay,
      recorded: z.number().int().nonnegative(),
      refused: z.enum(['not-read', 'already-recorded']).nullable(),
    }),
  ),
});
export type CostContainersBackfillResult = z.infer<typeof costContainersBackfillResult>;

/**
 * The builder's `GET /internal/sandbox-objects` (#3316): the Sandbox Durable Objects one team's
 * containers run as, each project's and each kept build's, with the project's slug.
 */
export const builderSandboxObjects = z.object({
  objects: z.array(z.object({ objectId: z.string().regex(/^[0-9a-f]{64}$/), app: z.string().min(1).nullable() })),
});
export type BuilderSandboxObjects = z.infer<typeof builderSandboxObjects>;

/** The most binding names a fleet walk's hold keeps; any more are counted (`walkHold.more`). */
export const WALK_HOLD_BINDINGS_MAX = 64;

/**
 * The families of up-call a deployed bundle can make to a platform worker with the shared credential
 * (RFC wire-signing §7 and §9, step 6; the inventory on #3374). Names only: the route paths that tell
 * one are `WIRE_UP_CALLS`, in the subpath `@substrat-run/contracts/wire-up-calls`. The list is
 * written out, not derived from that table: the uploader reads a bundle's text for those paths, this
 * root is in every vertical's bundle, and deriving it would keep the table in all of them.
 */
export const WIRE_UP_CALL_FAMILIES = [
  'drain-prompt',
  'email-relay',
  'consent',
  'connection-relay',
  'synchronous-read',
  'mail-in',
  'social-relay-self',
] as const;
export type WireUpCall = (typeof WIRE_UP_CALL_FAMILIES)[number];

/**
 * The capability record (RFC wire-signing §7, Q8): what the uploader gave one deployment, written
 * from what it built and injected, never declared by the vertical. The readiness report (follow-on
 * 4) reads it to tell a deployment that can verify from one that cannot. A record that contradicts
 * itself (an envelope beside a reason the entry was left off, lists beside a reason none were given)
 * is refused, so the report never has to choose which half to believe.
 */
export const wireAuthRecord = z
  .object({
    /**
     * The newest envelope version the uploaded entry verifies (`WIRE_ENVELOPE_VERSION`), or null when
     * the bundle was uploaded without the platform's entry, which carries the verifier. `2` verifies
     * version 2 (K-66); `1` is an entry uploaded before version 2 existed, which refuses a version 2
     * envelope as malformed, so the signers switch only once no live script records `1` (#3373). A
     * wrapped bundle whose default export has no `fetch` verifies nothing either; no upload can see
     * that, so the report reads it from the counts.
     */
    envelope: z.union([z.literal(1), z.literal(2)]).nullable(),
    /**
     * `1` when the uploaded entry verifies a streamed call's stream marker (RFC wire-signing §3.6, Q5:
     * `WIRE_STREAM_MARKER_TAG`, `substrat-wire-stream/1`), which an upload of the current entry does and
     * the fleet walk reads from the entry's own text. Absent on an entry built before it, which refuses
     * the signed streamed upload as malformed, and on a record written before it was read: the readiness
     * report names each such script as blocking `signed-only`. Only beside an envelope version.
     */
    streamMarker: z.literal(1).optional(),
    /**
     * `1` when the uploaded bundle carries the scope's nonce store (RFC wire-signing §4): its own
     * scope host has `claimWireNonceLocal` and builds the nonce tables, which an upload and the fleet
     * walk read from the vertical's own modules, never the platform's entry. A version without it
     * answers every signed call that changes state with the `no-nonce-store` fault, which `dual`
     * counts and serves through the legacy credential and `signed-only` cannot, so the flip gives
     * `signed-only` only to a script that records it (follow-on 7). Absent on a bundle without it and
     * on a record written before it was read. Only beside an envelope version.
     */
    nonceStore: z.literal(1).optional(),
    /**
     * `1` when the uploaded entry admits the caller row a route delivered on the internal MCP line
     * carries (K-66 as amended by #4149): the master app, its scope and the person, at the fleet MCP
     * endpoint. An upload of the current entry does, and the fleet walk reads it from the entry's own
     * text (the endpoint's path is in it only since the amendment). Absent on an entry built before
     * it, which verifies version 2 but refuses that row as `caller`, and on a record written before it
     * was read: the readiness report names each such script as blocking the MCP line's caller row,
     * which a router built since W9 names on every delivery (#4159). Only beside an entry that verifies
     * version 2.
     */
    mcpLineCaller: z.literal(1).optional(),
    /** Why the platform's entry was left off, when it was. */
    entrySkipped: z.string().nullable(),
    /** The state the upload gave (one of `WIRE_STATES`; `legacy-only` when it gave no lists). */
    state: z.enum(['legacy-only', 'dual', 'signed-only']),
    /** The name its envelopes must name, when lists were given. */
    audience: z.string().min(1).nullable(),
    /** The key ids each list named, the standby keys included. Empty when no lists were given. */
    routerKids: z.array(z.string().min(1)),
    platformKids: z.array(z.string().min(1)),
    /**
     * Why no lists were given: the control plane holds no list (`unconfigured`), or the lists were
     * refused before injecting (`lists-refused`). `not-in-rollout` and `rollout-refused` are read in
     * records written while the rollout setting existed, and no upload writes them now. Or the fleet
     * walk could not confirm what a script it found with no record carries, and so claims no lists for
     * it (`unverified`, always beside `walkHold`). Null when lists were given.
     */
    withheld: z.enum(['unconfigured', 'not-in-rollout', 'rollout-refused', 'lists-refused', 'unverified']).nullable(),
    /**
     * The up-call families whose route path the uploaded modules write as text (`WIRE_UP_CALLS`), in
     * that table's order. Empty when no module writes one. It is a reading of path text, so a path a
     * script assembled from pieces at run time is not seen; every caller the platform ships writes
     * its path whole, and the readiness report states the list as what the text names. Absent on a
     * record written before uploads read them, and on a script the walk found with no record and no
     * modules to read: what it can call is then unknown, which the readiness report never reads as
     * none. A fact about the bundle, so a walk, which changes no code, carries it forward.
     */
    upCalls: z.array(z.enum(WIRE_UP_CALL_FAMILIES)).optional(),
    /**
     * Q10 (RFC wire-signing, #3374 decision (c)): this upload gave the script values of its own in
     * place of the two shared legacy credentials, and these are their SHA-256 digests, lowercase hex
     * (`deploymentCredentialDigest`). Never the values. With them the entry satisfies the version's
     * own legacy checks on every request an envelope proves, and the control plane accepts the
     * platform one on this script's up-calls only, for the tenants and scopes the script serves.
     * Absent on every other upload: the next ordinary upload of the script gives the shared
     * credentials again and writes a record without it. A walk, which changes no secret, carries it
     * forward. Only beside lists given and an entry that verifies, since a script holding them
     * refuses every request no envelope proves.
     */
    perDeployment: z
      .object({
        routerDigest: z.string().regex(/^[0-9a-f]{64}$/),
        platformDigest: z.string().regex(/^[0-9a-f]{64}$/),
      })
      .strict()
      .optional(),
    /**
     * K-64 (#4187): the uploaded release runs on the platform's prebuilt host (`platformHostDecision`:
     * the host is the release's entry and the script carries no code of its own beside it), and this is
     * the sha256 of the host module's bytes, lowercase hex. Read off the bundle the uploader sent, never
     * declared by the app. A fact, not a verdict: whether the build is trusted is judged by each reader
     * against its own `PLATFORM_HOST_BUILDS`, at every use, so a build revoked later stops being
     * believed without a new upload. The router reads it to decide whether a store proof's confirmation
     * came from platform code (`STORE_PROOF_ATTESTED`). Absent on every other upload, and on a record
     * written before uploads read it. A walk, which changes no code, carries it forward.
     */
    platformHost: z
      .object({ digest: z.string().regex(/^[0-9a-f]{64}$/) })
      .strict()
      .optional(),
    /**
     * The fleet walk (follow-on 4) stopped touching this script until a person looks: what it read
     * after its update differed (`verify`), or the serve moved under the update (`serve-in-flight`).
     * Names the bindings that differed, never a value. Absent unless the walk held it; the next upload
     * of the script writes a record without it, and a person releases it by naming the script to the
     * walk. A held record states what was last known, not what the script now runs.
     */
    walkHold: z
      .object({
        reason: z.enum(['verify', 'serve-in-flight']),
        /** The first `WALK_HOLD_BINDINGS_MAX` binding names that differed. */
        bindings: z.array(z.string().min(1).max(256)).max(WALK_HOLD_BINDINGS_MAX),
        /** How many more differed than `bindings` names, when more did. */
        more: z.number().int().positive().optional(),
        at: instant,
      })
      .strict()
      .optional(),
  })
  .superRefine((r, ctx) => {
    if ((r.envelope === null) === (r.entrySkipped === null)) {
      ctx.addIssue({ code: 'custom', path: ['entrySkipped'], message: 'an envelope version, or the reason the entry was left off: exactly one' });
    }
    const given = r.audience !== null && r.routerKids.length > 0 && r.platformKids.length > 0 && r.state !== 'legacy-only';
    const none = r.audience === null && r.routerKids.length === 0 && r.platformKids.length === 0 && r.state === 'legacy-only';
    if (r.withheld === null ? !given : !none) {
      ctx.addIssue({ code: 'custom', path: ['withheld'], message: 'lists given (an audience, both lists, a state) or withheld with a reason: exactly one' });
    }
    if (r.perDeployment && (r.withheld !== null || r.envelope === null)) {
      ctx.addIssue({ code: 'custom', path: ['perDeployment'], message: 'per-deployment values only beside lists given and an entry that verifies' });
    }
    if (r.streamMarker !== undefined && r.envelope === null) {
      ctx.addIssue({ code: 'custom', path: ['streamMarker'], message: 'the stream marker is verified only by an entry that verifies an envelope' });
    }
    if (r.nonceStore !== undefined && r.envelope === null) {
      ctx.addIssue({ code: 'custom', path: ['nonceStore'], message: 'the nonce store is spent only by an entry that verifies an envelope' });
    }
    if (r.mcpLineCaller !== undefined && r.envelope !== 2) {
      ctx.addIssue({ code: 'custom', path: ['mcpLineCaller'], message: 'the MCP line’s caller row is admitted only by an entry that verifies version 2' });
    }
    if (r.withheld === 'unverified' && r.walkHold === undefined) {
      ctx.addIssue({ code: 'custom', path: ['withheld'], message: '`unverified` is the fleet walk’s, and only beside its hold' });
    }
  });
export type WireAuthRecord = z.infer<typeof wireAuthRecord>;

/** One deployment's capability record: the last upload of that script's. */
export const deploymentWireAuth = z.object({
  /** The script uploaded: a version's archive script or a vertical's serving script. */
  deploymentRef: z.string().min(1),
  verticalSlug: z.string().min(1),
  /** The version the upload carried; null for an upload that named none. */
  versionId: z.string().nullable(),
  record: wireAuthRecord,
  recordedAt: instant,
});
export type DeploymentWireAuth = z.infer<typeof deploymentWireAuth>;
// `z.input`, not `z.infer`: the uploader hands in a plain ISO string; the adapters parse (and brand).
export type DeploymentWireAuthInput = z.input<typeof deploymentWireAuth>;

/** Meter 1, per tenant: the scopes under it, and how many SKUs it holds. */
export const tenantMeterRow = z.object({
  tenantId,
  slug,
  status: tenantStatus,
  /** `status === 'active'` — a suspended or deleting tenant serves nobody, so it bills for nothing. */
  billable: z.boolean(),
  scopes: meterScopeCounts,
  /** Grants live at `readAt`, and grants that have lapsed — see the expiry rule above. */
  entitlements: z.object({
    live: z.number().int().nonnegative(),
    expired: z.number().int().nonnegative(),
  }),
  /** The stored storage gauge (#1524). Absent when the host keeps no gauge. */
  storage: storageGauge.optional(),
});
export type TenantMeterRow = z.infer<typeof tenantMeterRow>;

/**
 * Meter 2, one row per (SKU, tier): entitlement flags are the SKUs (§9), and `plan` is
 * what makes a tier data instead of operator convention (#33). Grouped rather than
 * summed so "how many tenants are on `pro` of this engine" is a read, not a re-derivation.
 *
 * Counts BILLABLE holders only — an active tenant with a live grant. A grant held by a
 * suspended tenant is not revenue, and counting it here would make the meter disagree
 * with the base fee beside it.
 */
export const entitlementMeterRow = z.object({
  entitlementKey: z.string().min(1),
  /** Null = an ungrouped key (today's plain on/off flag). */
  plan: z.string().min(1).nullable(),
  /** Active tenants holding this key live at `readAt`. */
  tenants: z.number().int().nonnegative(),
  /** Active tenants whose grant for this key has lapsed — renewals, not revenue. */
  expired: z.number().int().nonnegative(),
});
export type EntitlementMeterRow = z.infer<typeof entitlementMeterRow>;

/**
 * One reading of meters 1 and 2 — fleet-wide, or narrowed to a single tenant.
 *
 * A reading is a fact about an INSTANT, not a running total: nothing is stored, nothing
 * accumulates, and re-reading recomputes. That is deliberate — a stored meter is a
 * billing system's ledger, and D-30 says meter, do not bill. `readAt` is what makes the
 * number quotable ("42 active scopes at 09:00") without pretending it is invoiced.
 */
export const meterReading = z.object({
  /** When the directory was read; every expiry comparison above is against this. */
  readAt: instant,
  /** Meter 1's tenant half, over the tenants in scope of this reading. */
  tenants: z.object({
    total: z.number().int().nonnegative(),
    /** The billable count — the per-tenant base fee's multiplier. */
    active: z.number().int().nonnegative(),
    suspended: z.number().int().nonnegative(),
    deleting: z.number().int().nonnegative(),
    reaped: z.number().int().nonnegative(),
  }),
  /** Meter 1's scope half, summed over those tenants. */
  scopes: meterScopeCounts,
  /** Meter 2, ordered by key then plan. Empty when nothing is entitled. */
  entitlements: z.array(entitlementMeterRow),
  /**
   * The per-tenant breakdown the totals are summed from — one row per tenant in scope
   * of the reading (exactly one when narrowed by `tenantId`). Ordered by tenant id.
   */
  perTenant: z.array(tenantMeterRow),
  /** The stored storage gauge summed over `perTenant` (#1524). Absent when the host keeps none. */
  storage: storageGauge.optional(),
});
export type MeterReading = z.infer<typeof meterReading>;

/**
 * One tenant's scopes under one vertical, on a meter day (#2501): `meterScopeCounts` narrowed to
 * the scopes that vertical runs, by the same effective-status rule. `vertical` is the directory's
 * own value, null for a scope bound to none.
 */
export const meterDayVertical = meterScopeCounts.extend({
  vertical: z.string().min(1).nullable(),
});
export type MeterDayVertical = z.infer<typeof meterDayVertical>;

/**
 * One grant a tenant held on a meter day (#2501): the SKU and tier as meter 2 groups them, the
 * expiry the grant carried, and whether it was live at the snapshot's `readAt`. A lapsed grant is
 * kept with `live: false`, as the reading reports it `expired`, because a lapsed trial is a renewal.
 */
export const meterDayGrant = z.object({
  entitlementKey: z.string().min(1),
  plan: z.string().min(1).nullable(),
  expiresAt: instant.nullable(),
  live: z.boolean(),
});
export type MeterDayGrant = z.infer<typeof meterDayGrant>;

/**
 * Meters 1 and 2 for one tenant on one UTC day (#2501): the reading `/meters` gives for that
 * tenant, kept. The first scheduled pass of the day takes it, so it is the state at `readAt`, one
 * instant early in the day, not an account of the whole day: a scope created and archived between
 * two snapshots is in neither. Every number is a directory count, exact at that instant.
 *
 * A reaped tenant has no row: it is a tombstone, holding no scope and billing nothing.
 */
export const meterDay = z.object({
  day: utcDay,
  tenantId,
  /** When the directory was read. Its UTC day is `day`, and every grant's `live` is decided against it. */
  readAt: instant,
  status: tenantStatus,
  /** `status === 'active'`, as on `/meters`. */
  billable: z.boolean(),
  /** The tenant's scopes by effective status, as `tenantMeterRow.scopes` counts them. */
  scopes: meterScopeCounts,
  /** The same counts split by the vertical each scope runs, ordered by vertical (null first). Sums to `scopes`. */
  verticals: z.array(meterDayVertical),
  /** Every grant the tenant held, ordered by key then plan. */
  entitlements: z.array(meterDayGrant),
});
export type MeterDay = z.infer<typeof meterDay>;

/**
 * The record of one UTC day's meter snapshot (#2501): whether it was taken, and when. A day with
 * no record had no pass that tried, so its absence of rows says nothing; a day taken with no
 * rows had no tenant to meter.
 */
export const meterDayTake = z.object({
  day: utcDay,
  /** The last attempt to take the day's snapshot. */
  attemptedAt: instant,
  /** When the snapshot was taken; null while no attempt has succeeded. */
  takenAt: instant.nullable(),
  /** How many tenant rows it wrote; null while none has succeeded. */
  tenants: z.number().int().nonnegative().nullable(),
  /** Why the last attempt failed; null when it succeeded. */
  error: z.string().nullable(),
  /**
   * While the day's last attempt failed: when the run of identical failures it belongs to began,
   * and how many attempts, across days, that run holds up to this one. Null otherwise. A standing
   * failure is mailed once, so this is where its length stays visible.
   */
  failingSince: instant.nullable(),
  failingCount: z.number().int().positive().nullable(),
});
export type MeterDayTake = z.infer<typeof meterDayTake>;

/**
 * `GET /meters/days` (#2501): the stored daily meter snapshots over an inclusive window of UTC
 * days, and the record of each day in it, so a surface can tell a day no pass took from a day
 * whose snapshot met no tenant.
 */
export const meterDaysReading = z.object({
  since: utcDay,
  until: utcDay,
  rows: z.array(meterDay),
  /** True when `rows` stopped at the row limit, so the window holds more than was returned. */
  truncated: z.boolean(),
  days: z.array(meterDayTake),
});
export type MeterDaysReading = z.infer<typeof meterDaysReading>;

/**
 * What the daily stale-scopes report can say about a scope (#3313). Each is decided from the
 * directory alone, without waking the scope, except `idle`, which also reads the daily request
 * rollup (#2501). The report never moves a scope: a person archives, and the retention reap deletes.
 *
 * - `tenant-not-active`: a live scope whose tenant is suspended, being deleted, reaped, or gone.
 * - `vertical-gone`: a live scope naming a vertical the registry no longer holds.
 * - `unreachable`: an active primary scope with no hostname and no peer binding pointing at it.
 * - `stuck-provisioning`: a scope still `provisioning` a day after it was created.
 * - `no-expiry`: a fork or preview, not archived, with no `expiresAt`, so the GC never reaps it.
 * - `expired-not-reaped`: a fork or preview a day past its `expiresAt` that the GC has not reaped.
 * - `archived-undated`: an archived scope with no `archivedAt`, which the retention reap skips.
 * - `idle`: an active primary scope with no routed request in the idle window. Advisory only.
 */
export const staleScopeFindingKind = z.enum([
  'tenant-not-active',
  'vertical-gone',
  'unreachable',
  'stuck-provisioning',
  'no-expiry',
  'expired-not-reaped',
  'archived-undated',
  'idle',
]);
export type StaleScopeFindingKind = z.infer<typeof staleScopeFindingKind>;

/**
 * One finding of the stale-scopes report (#3313), keyed `(scopeId, finding)`. `firstSeen` is the
 * first daily report that found it and `lastSeen` the latest, so its age is how long it has been
 * true. A finding the latest report no longer makes is gone from the list.
 *
 * "Last used" (`lastRequestDay`) is the newest UTC day the daily request rollup counted a routed
 * request for the scope: the router's own count, from the requests it dispatched. A scope reached
 * only by peer calls or schedules has none, and one used rarely looks like one that is dead, which
 * is why `idle` is advisory. Null when the rollup holds no request for it.
 */
export const staleScope = z.object({
  tenantId,
  /** The tenant's slug, or null when the directory holds no tenant row for it. */
  tenantSlug: z.string().nullable(),
  scopeId,
  finding: staleScopeFindingKind,
  vertical: z.string().nullable(),
  kind: z.string().nullable(),
  status: scopeStatus,
  forkedFrom: scopeId.nullable(),
  createdAt: instant,
  lastRequestDay: utcDay.nullable(),
  /** One sentence saying why, for a person reading the list. */
  detail: z.string().min(1),
  firstSeen: instant,
  lastSeen: instant,
});
export type StaleScope = z.infer<typeof staleScope>;

/** The record of one UTC day's stale-scopes report (#3313), with `meterDayTake`'s rules. */
export const staleScopeTake = z.object({
  day: utcDay,
  attemptedAt: instant,
  takenAt: instant.nullable(),
  /** How many findings the report holds; null while no attempt has succeeded. */
  findings: z.number().int().nonnegative().nullable(),
  /**
   * Whether the report judged `idle`: only when the request rollup has read every day back to the
   * start of the idle window. When it did not, the `idle` findings already listed are kept as they
   * were, neither added to nor resolved. Null while no attempt has succeeded.
   */
  idleJudged: z.boolean().nullable(),
  error: z.string().nullable(),
  failingSince: instant.nullable(),
  failingCount: z.number().int().positive().nullable(),
});
export type StaleScopeTake = z.infer<typeof staleScopeTake>;

/** `GET /stale-scopes` (#3313): the current findings, and the latest daily report's record. */
export const staleScopesReading = z.object({
  findings: z.array(staleScope),
  /** True when `findings` stopped at the row limit. */
  truncated: z.boolean(),
  /** The newest report attempt, or null when no report has run. */
  latest: staleScopeTake.nullable(),
});
export type StaleScopesReading = z.infer<typeof staleScopesReading>;

/**
 * Storage, read on demand (#1524): the size of each of one tenant's scope DATABASES, and
 * their sum, read live when a person asks. Reading a scope's size wakes that scope's Durable
 * Object, so this reading is paged and has no fleet-wide form. The stored daily figure that
 * `/meters` serves without a wake is `storageGauge`.
 *
 * What it counts: `SqlStorage.databaseSize` on Cloudflare, `page_count × page_size` on
 * SQLite. That is rows, indexes, the spine, and free pages the database has not given back.
 * What it does not count is named in `excluded` (`storageExclusion`).
 */
/** One scope's database size, or why it could not be read. Exactly one of the two is set. */
export const scopeStorageReading = z.union([
  z.object({ scopeId, status: scopeStatus, bytes: z.number().int().nonnegative() }),
  z.object({ scopeId, status: scopeStatus, bytes: z.null(), error: z.string().min(1) }),
]);
export type ScopeStorageReading = z.infer<typeof scopeStorageReading>;

/**
 * One PAGE of a tenant's storage reading. It is paged because each scope read wakes
 * a DO, and one card opened on a tenant with thousands of scopes must not fan out to
 * all of them. A caller that wants more asks for the next page. `nextCursor` is the
 * scope id to resume after.
 *
 * `complete` is the only field that may be read as "this is the tenant's total". It is
 * true when this one page covered every readable scope (no cursor was given and none is
 * returned) and no read failed. A partial sum is `bytes` with `complete: false`, and a
 * surface must say so rather than label it a total.
 */
export const storageMeterReading = z.object({
  tenantId,
  readAt: instant,
  /** What `bytes` is a sum of. Only scope databases, for now. */
  basis: z.literal('scope-databases'),
  excluded: z.array(storageExclusion),
  /** Sum of the successful reads on THIS page. Never includes a failed one. */
  bytes: z.number().int().nonnegative(),
  /** This page's scopes, in scope-id order. */
  scopes: z.array(scopeStorageReading),
  /** Reads on this page that succeeded, and that failed. */
  read: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  /** Every readable (non-reaped) scope the tenant has, across all pages: the denominator. */
  total: z.number().int().nonnegative(),
  /** Reaped scopes are not read: their storage is gone. Counted so `total` reconciles with meter 1. */
  reaped: z.number().int().nonnegative(),
  nextCursor: scopeId.nullable(),
  complete: z.boolean(),
});
export type StorageMeterReading = z.infer<typeof storageMeterReading>;
