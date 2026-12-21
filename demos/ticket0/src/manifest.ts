/**
 * ticket0's declarative surface — assembled, not written.
 *
 * Both halves come from `spec/model.ts`: `manifestOperations` reads the permission
 * keys and emitted events off the operations, `manifestEntities` reads the parent
 * edges off the entities. What is left here is what is genuinely a fact about this
 * deployment rather than about the app.
 *
 * Permission descriptions are prose, so they are supplied rather than derived — and
 * they are the text a human reads at the permission checkpoint, so they say what the
 * key lets someone DO, not what it is called.
 */
import {
  listsDeclaredBy,
  manifestEntities,
  manifestOperations,
  moduleManifest,
  permissionKey,
  purgeSchedulesOf,
  type EnvVarSpec,
} from '@substrat-run/contracts';
import { ticket0Entities, ticket0Operations } from '../spec/model.js';

export const T0_PERM = {
  conversationRead: permissionKey.parse('conversation:read'),
  conversationWidget: permissionKey.parse('conversation:widget'),
  conversationReadOwn: permissionKey.parse('conversation:read-own'),
  conversationDraft: permissionKey.parse('conversation:draft'),
  conversationReplyPublic: permissionKey.parse('conversation:reply-public'),
  conversationForward: permissionKey.parse('conversation:forward'),
  conversationAssign: permissionKey.parse('conversation:assign'),
  conversationResolve: permissionKey.parse('conversation:resolve'),
  conversationMerge: permissionKey.parse('conversation:merge'),
  conversationDiscard: permissionKey.parse('conversation:discard'),
  conversationRelay: permissionKey.parse('conversation:relay'),
  conversationEscalate: permissionKey.parse('conversation:escalate'),
  savedReplyManage: permissionKey.parse('saved-reply:manage'),
  savedReplyPurge: permissionKey.parse('saved-reply:purge'),
  contactRead: permissionKey.parse('contact:read'),
  contactInvite: permissionKey.parse('contact:invite'),
  kbRead: permissionKey.parse('kb:read'),
  kbManage: permissionKey.parse('kb:manage'),
  kbRefresh: permissionKey.parse('kb:refresh'),
  deskConfigure: permissionKey.parse('desk:configure'),
  usageRead: permissionKey.parse('usage:read'),
  usageReport: permissionKey.parse('usage:report'),
  notificationReadOwn: permissionKey.parse('notification:read-own'),
  signupSubmit: permissionKey.parse('signup:submit'),
  signupRead: permissionKey.parse('signup:read'),
} as const;

/**
 * What a hosted install can be configured with — the dashboard's Env tab, and the
 * ONLY way the worker reads any of these. A bare `env.CF_AI_TOKEN` would read the
 * deployment-wide binding shared by every install of one serving script, so every
 * tenant would be billed against whoever set it last (#374).
 *
 * The single declaration (#1206): `src/provision.ts` re-exports this as `envSpec`, which
 * is what `substrat push` uploads — package.json carries no copy.
 */
export const TICKET0_ENV: EnvVarSpec[] = [
  {
    key: 'AUTH_PROVIDER',
    label: 'Auth provider',
    description:
      "OIDC-only: the desk runs no credential store. When no per-scope `substrat:auth` choice is delivered, 'oidc' verifies bearer tokens against OIDC_ISSUER (standalone deploys); anything else leaves the instance without a configured issuer.",
    placeholder: 'oidc',
    default: 'oidc',
    required: false,
    secret: false,
    group: 'Auth',
  },
  {
    key: 'OIDC_ISSUER',
    label: 'OIDC issuer',
    description:
      "The issuer URL bearer tokens are verified against when the provider is 'oidc'. Covers Supabase, Auth0, Keycloak, …",
    placeholder: 'https://auth.example.com',
    required: false,
    secret: false,
    group: 'Auth',
  },
  {
    key: 'OIDC_AUDIENCE',
    label: 'OIDC audience',
    description: 'Expected `aud` claim of verified bearer tokens (optional; issuer-dependent).',
    placeholder: 'https://api.example.com',
    required: false,
    secret: false,
    group: 'Auth',
  },
  /**
   * The assistant's model (#1054): a `provider:model` from the platform's catalog, run
   * on the PLATFORM's credential and billed to this desk at the platform's rate. Absent,
   * the platform default answers; when the platform holds no credential for the chosen
   * provider, `modelFor` falls back to the extractive model, which retrieves the
   * best-matching section and quotes it, labelled `offline/extractive` so a turn record
   * can never be mistaken for a generated answer. A desk with no runnable model is a
   * supported configuration, not a broken install — which is why this is not `required`.
   *
   * What is deliberately NOT here any more: a per-install Workers AI token. The credential
   * is the platform's and never the desk's, so nothing here is secret.
   */
  {
    key: 'TICKET0_MODEL',
    kind: 'model',
    label: 'Model',
    description:
      "Which listed model answers this desk. The platform serves and meters it; Settings → Assistant shows where inference runs.",
    placeholder: 'cloudflare:@cf/meta/llama-3.1-8b-instruct-fp8',
    default: 'cloudflare:@cf/meta/llama-3.1-8b-instruct-fp8',
    required: false,
    secret: false,
    group: 'Assistant',
  },
  /**
   * The desk's own mail provider (#935) — what the relay sends business mail THROUGH.
   *
   * Not `packages/adapter-email`, and the distinction is the whole reason this key
   * exists: the adapter sends PLATFORM mail from `substrat.run` (invites, signup
   * confirmations) on the platform's onboarded sender, and a desk's reply to a
   * customer is the tenant's own mail from the tenant's own domain. One credential
   * cannot be both — the platform's would let any desk send as anyone.
   *
   * Absent is a supported configuration, not a broken install: a desk that answers in
   * the widget needs no mail provider at all. What it is NOT is silently fine — the
   * relay refuses each send loudly rather than stamping a delivery nobody made, so an
   * email desk with no key says so on every reply instead of looking answered.
   */
  {
    key: 'RESEND_API_KEY',
    label: 'Resend API key',
    description:
      'Sends this desk’s replies as email, from the desk’s own From address. Without it the desk still answers in the widget, and email replies stay unsent rather than being marked delivered.',
    placeholder: 're_…',
    required: false,
    secret: true,
    group: 'Email',
  },
  /**
   * The inbound half (#934): the signing secret of the Resend webhook that posts
   * received mail to `/api/email/inbound`. Together with `RESEND_API_KEY` — which is
   * what re-reads the received email — it opens that door; either one absent and the
   * route answers 404, so a desk that only uses the widget has no mail door at all.
   */
  {
    key: 'RESEND_WEBHOOK_SECRET',
    label: 'Resend inbound webhook secret',
    description:
      'The signing secret (`whsec_…`) of the Resend webhook that delivers mail sent to this desk’s support address. With the API key set too, mail arriving there becomes conversations; without it, nothing is received.',
    placeholder: 'whsec_…',
    required: false,
    secret: true,
    group: 'Email',
  },
];

export const ticket0Manifest = moduleManifest.parse({
  id: '@substrat-run/demo-ticket0',
  version: '0.1.0',
  kernelContract: '^0.0.1',
  // The package root, which is where `journal.json` actually is and where
  // `tools/emit-migrations.mts` writes it. Naming a directory that does not exist
  // is the kind of thing that reads as configured until somebody goes looking.
  migrations: { journalDir: './', compatibleFrom: '0.1.0' },
  ...manifestOperations(ticket0Operations, {
    permissions: {
      'conversation:read': 'See every conversation in this desk, internal notes included',
      'conversation:widget': 'Serve the embedded chat widget — held by the desk’s widget service alone; a visitor is confined by their session token, not by this key',
      'conversation:read-own': 'See a conversation that is yours, public messages only',
      'conversation:draft': 'Write an internal note or record a drafted answer — never leaves the building',
      'conversation:reply-public': 'Send a reply the customer will receive',
      'conversation:forward': 'Put another address on a conversation — copy someone in on the customer’s thread, take them off, or forward a question to a third party',
      'conversation:assign': 'Assign, snooze, wake and tag a conversation, and move a new one in or out of the suspended queue',
      'conversation:resolve': 'Resolve and close a conversation',
      'conversation:merge': 'Fold one conversation into another',
      'conversation:discard': 'Discard a suspended conversation — deletes what the customer wrote, for good',
      'conversation:relay': 'Bring messages in from email and read the ones going out — the relay only, no human role',
      'conversation:escalate': 'Record that a conversation missed a response or resolution target and tell the desk — the desk’s own timer only, no human role',
      'saved-reply:manage': 'Add, change and remove the desk’s shared saved replies and their folders, and share a personal reply with the desk',
      'saved-reply:purge': 'Delete a saved reply for good once it has been in the trash for 30 days — held by no role: the desk’s purge sweep alone uses it',
      'contact:read': 'See the people who have asked something',
      'contact:invite': 'Invite a contact to their portal with a link that binds whoever claims it to that contact, or unbind them — the portal itself is the contact shape, not this key',
      'kb:read': 'Read and search the knowledge base',
      'kb:manage': 'Add a documentation source, and mint or revoke its refresh hook',
      'kb:refresh': 'Re-read a source and record what it found — held by desk-admins, who press Re-read, and by the desk’s ingest service, which holds this and nothing else; a request carrying a hook token is narrowed to the source that token names, a signed-in admin is not',
      'desk:configure': 'Change the desk’s settings and rotate its verification secret',
      'usage:read': 'See token usage, prices and what the desk has spent',
      'usage:report': 'Report to the platform what an assistant answer cost to run — the desk’s assistants only, no human role',
      'notification:read-own': 'See and dismiss your own notifications',
      'signup:submit': 'Take a signup from a public form, and spend a confirm or unsubscribe token — held by the desk’s signup service alone; which row is decided by the token, not by this key',
      'signup:read': 'See the waiting list and the newsletter list — real addresses, so it sits with the money rather than with the inbox',
    },
  }),
  /**
   * The knowledge base is the one thing here that is searched rather than listed,
   * and it is the assistant's whole input. `title` and `body` — not `url`, which is
   * an identifier a person never types, and not `heading_path`, which is already a
   * prefix of the title in every source we ingest.
   *
   * Nothing on `message` is indexed. Message bodies are `erasable`, and
   * searching conversations uses LIKE rather than creating an FTS copy.
   *
   * The live reads (#938) are what the inbox and the conversation view hear instead of
   * waiting for their next poll. The scope checks each frame's key against the
   * SUBSCRIBER on the event's own entity, so a push reaches exactly who the
   * equivalent read would have answered. There is one key per entity type, so the
   * question is which key, and for all three it is `conversation:read`:
   *
   * - `message` has to be here, because a customer writing in is a `message` event.
   *   Declaring `conversation` alone would miss the thing the inbox most wants to hear.
   *   `aiTurn` is the assistant's draft or failure landing on the conversation view.
   *   Both are linked to their conversation, so a narrowed grant reaches them by
   *   walking up to it. (For the camelCase `aiTurn` that walk threw until #1856, so a
   *   follower heard a turn only at the next poll.) Staff need no walk: their grant is
   *   scope-wide.
   * - `message` can NOT be `conversation:read-own`. Internal notes are `message`
   *   rows too, and read-own reaches a contact's messages through the parent walk, so a
   *   customer would be sent `ticket0.note-posted` for a note on their own thread,
   *   which `my-messages` never shows them. The frame carries no body, but it would
   *   still say that a note was written, when, and what its id is.
   * - So staff (scope-wide) hear everything, a follower (narrowed onto one
   *   conversation, #1086) hears that thread and its messages, and a portal customer
   *   and the widget's service principal hear nothing on `/api/live`.
   *   A widget VISITOR has its own feed (#1853), vouched and rooted at its session: see
   *   `harness/widget-surface.ts`. A portal CUSTOMER has one per conversation (#938),
   *   rooted at its public thread and checked on `conversation:read-own`: see
   *   `harness/portal-live.ts`. Neither is gated by the keys below, though only the
   *   entity types declared here are announced on either.
   */
  ...manifestEntities(ticket0Entities, {
    searchables: [{ entityType: 'kbArticle', fields: ['title', 'body'] }],
    liveTargets: [
      { entityType: 'conversation', readPermission: 'conversation:read' },
      { entityType: 'message', readPermission: 'conversation:read' },
      { entityType: 'aiTurn', readPermission: 'conversation:read' },
    ],
  }),
  lists: listsDeclaredBy(ticket0Operations, ticket0Entities),
  /**
   * The desk's time-driven rules. Everything else here happens because a person
   * clicked, and should.
   *
   * The declared permissions are what the scope's system principal is granted at
   * provisioning, so they are also the whole of what these schedules may do.
   * Revoking a tuple on one scope turns that timer off for that desk with no "off"
   * code path — which is also why adding a schedule that names a key no existing
   * schedule named means an existing scope must be re-provisioned before it fires.
   *
   * Every one of them is DUE BY AN EVENT (`due: 'event'`, #3540): the desk's own writes say
   * when each is next due (`armSchedules` in `src/module.ts`), and a desk with nothing to wake,
   * snooze or close sets no alarm. Every operation that writes ends by making each schedule due
   * for what the desk then holds, read from that schedule's own scan, and each run makes itself
   * due for what it left. The cadence below stays, and still means two things: it is how often
   * the schedule runs on a host that does not run due work from the scope's alarm, which is
   * every host until the platform's switch is on (so what each comment below says of a cadence
   * is exactly what happens there), and it is how long work a run could not act on waits.
   */
  schedules: [
    /**
     * A snooze that has elapsed brings the conversation back on its own (#1082).
     *
     * Five minutes is the cadence a person perceives as "it came back when I said",
     * and it is a floor rather than a promise — a schedule can never fire more often
     * than whatever sweeps the desk runs. On a hosted desk that is the deployment's own
     * sweeper (`SweeperDO` in `src/worker.generated.ts`, #1646): a pass two minutes after the last
     * one ended, so a five-minute schedule fires on the third pass, about every six.
     */
    {
      operation: 'ticket0/wake-snoozed',
      cadence: { everyMinutes: 5 },
      permissions: ['conversation:assign'],
      due: 'event',
    },
    /**
     * The reaper (#1088): conversations nobody ever picked up leave the inbox after
     * `ABANDONED_AFTER_DAYS` of silence.
     *
     * Hourly, and the cadence is load-bearing rather than taste. The scheduler fires a
     * due schedule ONCE per sweep and records the run — a full batch does not invoke it
     * again — so cadence multiplied by `REAP_BATCH` is the desk's actual drain rate. At
     * a day it was 200 conversations a day, which would have made the batch a cap on
     * the feature rather than a bound on one transaction, exactly what its comment
     * denies. At an hour it is 4800 a day.
     *
     * Not five-minutely, though, which is what the snooze timer needs: the thing this
     * measures is a month long by default and a day at its shortest — the floor
     * `ticket0/configure-desk` puts under `abandoned_after_days` is what keeps that
     * true — so a conversation reaped an hour after the window
     * elapses is indistinguishable from one reaped on the stroke of it, and there is no
     * reason to pay for the scan 288 times a day. A desk abandoning conversations
     * faster than 4800 a day is under a flood, and a flood is what the rate limiter
     * (#937) is for — a reaper is not, and running it oftener would not make it one.
     */
    {
      operation: 'ticket0/reap-abandoned',
      cadence: { everyMinutes: 60 },
      permissions: ['conversation:resolve'],
      due: 'event',
    },
    /**
     * Round-robin (#1083) — off unless the desk has switched it on, and then every
     * conversation nobody has picked up gets the next person's name on it.
     *
     * It runs on every desk and does nothing on most of them. A desk that has not
     * switched it on costs one read of the desk row per tick. The switch is data, and
     * whether the timer may act at all is the grant; neither needs code to be off.
     *
     * Five minutes for `wake-snoozed`'s reason: it is the cadence a person reads as
     * "it arrived and somebody had it". It is a floor rather than a promise, as every
     * cadence here is — a hosted desk is swept when its deployment's sweeper passes.
     *
     * The key is `conversation:assign`, the one `wake-snoozed` already names, so a desk
     * provisioned before this schedule existed already holds the tuple it needs and no
     * re-provision stands between the deploy and the first tick.
     */
    {
      operation: 'ticket0/assign-round-robin',
      cadence: { everyMinutes: 5 },
      permissions: ['conversation:assign'],
      due: 'event',
    },
    /**
     * Service levels (#1082): a conversation whose first-response or resolution target
     * has passed is marked breached, once, and the desk is told.
     *
     * Off on every desk that has set no targets. Such a desk costs one read of the desk
     * row per tick, and the scan behind it is never run.
     *
     * Five minutes, because this cadence is the smallest part of how late a breach can
     * be noticed. The declared cadence is a FLOOR: the schedule runs when whatever
     * sweeps this desk's schedules runs, and a breach is recorded on the first run after
     * its due instant. So the lag between a target passing and the desk hearing of it is
     * one sweep interval at worst, never less than this.
     *
     * On a HOSTED desk what sweeps is the deployment's own `SweeperDO` (`src/worker.generated.ts`,
     * #1646) — not the control plane, whose host registers no modules and so fires none
     * of the schedules here. The sweeper passes every two minutes over the desks it
     * has been told about, and a desk is told about at provision, or at a reconcile for
     * one provisioned before the sweeper existed. A desk that is on no roster runs none of
     * these, and records a breach only when somebody acts on the late conversation.
     *
     * Its own key, `conversation:escalate`, rather than the `conversation:assign` the two
     * sweeps above share: the trail records the key a check passed, and an escalation
     * recorded as an assignment would be a false record. A desk provisioned before this
     * schedule existed receives the new tuple from the platform's provision reconcile
     * (#1172): the first platform sweep after a push re-runs provisioning once on every
     * scope bound to an older version, and that projects every schedule's grants.
     */
    {
      operation: 'ticket0/escalate-sla-breaches',
      cadence: { everyMinutes: 5 },
      permissions: ['conversation:escalate'],
      due: 'event',
    },
    /**
     * Auto-tag (#1083) — off unless the desk has written rules, and then each
     * conversation still to be looked at is read once against them.
     *
     * Five minutes for round-robin's reason: a tag is what a person filters the inbox by,
     * and "it arrived and it was already labelled" is the cadence they read as instant.
     * Its key is `conversation:assign`, the one `ticket0/tag-conversation` checks and the
     * two sweeps above already hold, so no desk needs re-provisioning for it.
     */
    {
      operation: 'ticket0/auto-tag',
      cadence: { everyMinutes: 5 },
      permissions: ['conversation:assign'],
      due: 'event',
    },
    /**
     * Auto-close (#1083) — off unless the desk set a window, and then a resolved
     * conversation left alone that long is closed.
     *
     * Hourly for the reaper's reason, and the arithmetic is the same: cadence times the
     * batch is the drain rate, and what it measures is a whole number of days at its
     * shortest, so closing an hour after the window elapses is indistinguishable from
     * closing on the stroke of it. Its key is `conversation:resolve`, the one
     * `ticket0/close` checks and the reaper already holds.
     */
    {
      operation: 'ticket0/auto-close',
      cadence: { everyMinutes: 60 },
      permissions: ['conversation:resolve'],
      due: 'event',
    },
    /**
     * No-reply notify (#1083) — off unless the desk set a window, and then a customer
     * who has waited that long is announced to the desk once.
     *
     * Fifteen minutes: the window is counted in hours, so a quarter of an hour of lag is
     * inside the noise, and it runs a live-conversation scan that does not need to run
     * every five. Its key is `conversation:escalate`, the service-level sweep's, for the
     * reason that sweep gives: the trail should record a notice as a notice, and a
     * desk provisioned before this existed already holds the tuple.
     */
    {
      operation: 'ticket0/notify-no-reply',
      cadence: { everyMinutes: 15 },
      permissions: ['conversation:escalate'],
      due: 'event',
    },
    /**
     * The saved-reply bin's 30-day horizon (#2161), derived from `savedReply.trash`: it runs
     * `ticket0/purge-saved-reply` on each reply binned that long, one per transaction.
     *
     * Its key, `saved-reply:purge`, is one no other schedule names, so a desk provisioned
     * before it existed holds no tuple for it until the provision reconcile (#1172) seats
     * one — see `escalate-sla-breaches` above. That reconcile runs on the first platform
     * sweep after the push, and the first reply this could purge is one binned 30 days
     * after that push, so the order never bites. Every row older than the bin is active
     * (its `_substrat_trashed_at` is NULL), so on an existing desk this has nothing to do.
     */
    ...purgeSchedulesOf(ticket0Operations, ticket0Entities),
  ],
  entitlementKey: 'ticket0',
  envSpec: TICKET0_ENV,
  // The desk DELEGATES sign-in (manifest `requires`, #427): at install the dashboard
  // offers the tenant's `oidc-issuer` providers to bind — issuer from the provider's
  // hostname, client minted by dynamic registration, delivered as `substrat:auth`.
  // ticket0 runs no credential store at all, so this is how a hosted desk gets a
  // login; the OIDC_* envSpec above is the hand-configured fallback for an
  // externally-hosted issuer. Mirrored in `package.json` `substrat.uses` as
  // `@substrat/oidc-issuer@1`, which `substrat push` folds into `requires` (D-89).
  requires: ['oidc-issuer'],
});
