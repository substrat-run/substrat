import { SIGN_IN_SETUP_REMEDY } from '@substrat-run/contracts';
import type { AppHealthRow, AppMetricsView, BusinessVolumesView, AppOverlays, BoundScopesView, AppHostnamesView, AppEnvironmentRow, AppModelView, AppPermissionsView, AppRow, CatalogEntry, DeployFailureRow, DeploymentVersion, FailureGroupRow, ReleasesView, ReleaseComparison, TrafficSeries, TeamTrafficSeries, AppMigrationsView, AppDeployments, GitReposResult, Me, Member, ObservabilityLogEvent, TenantMetricsRow, SnapshotRow, VerticalPreview , AppSchedulesView } from './api';

/**
 * Dev-preview mode — the Dashboard's analogue of the console's `VITE_DEV_ACTOR`
 * seam (apps/console/src/App.tsx). When `VITE_DEV_MOCK` is set at build/dev time,
 * the app skips the OIDC-gated `/api/*` calls and renders against the demo "Acme"
 * tenant, so the whole UI can be built and reviewed without running an issuer.
 * It is NOT authentication and never ships enabled: the real deploy has no
 * `VITE_DEV_MOCK`, so the app always runs the real session + API path there.
 */
export const DEV_MOCK = import.meta.env.VITE_DEV_MOCK === '1' || import.meta.env.VITE_DEV_MOCK === 'true';

export const MOCK_ME: Me = {
  principal: '01J2Q8Z3V9K4W7X2M5N6P7OWNR' as Me['principal'],
  tenant: '01J2Q8Z3V9K4W7X2M5N6P7TNT0' as Me['tenant'],
  dashboardScope: '01J2Q8Z3V9K4W7X2M5N6P7DASH' as Me['dashboardScope'],
  email: 'dana@acme.com',
  name: 'Dana',
  // Two teams so the switcher is exercised in dev-preview (one login, several teams).
  currentTeamId: '01J2Q8Z3V9K4W7X2M5N6P7TNT0' as Me['currentTeamId'],
  roleKey: 'owner',
  teams: [
    { id: '01J2Q8Z3V9K4W7X2M5N6P7TNT0' as Me['tenant'], name: 'Acme', slug: 'acme' },
    { id: '01J2Q8Z3V9K4W7X2M5N6P7TNT1' as Me['tenant'], name: 'Northwind', slug: 'northwind' },
  ],
};

// Mirror the worker's CATALOG map (apps/dashboard/src/worker.ts) — the first-party
// templates a tenant can instantiate, which the live Create App marketplace lists.
export const MOCK_CATALOG: CatalogEntry[] = [
  { slug: 'protocol', name: 'Documents', owned: false, listed: true, source: 'builtin', installable: true },
  // The dev-preview's own pushed verticals (mirrors MOCK_DEPLOYMENTS): one with a prod
  // version (installable), one still pending — so the New-app groups render both states.
  // OIDC-only, like the demo verticals (#3462): it declares the vertical-auth sign-in settings and
  // keeps no accounts of its own, so the install form warns until an issuer is picked.
  {
    slug: 'acme/helpdesk', name: 'Helpdesk', owned: true, listed: false, source: 'cli', installable: true,
    envSpec: [
      { key: 'AUTH_PROVIDER', label: 'Auth provider', description: 'OIDC-only: the app runs no built-in credential store.', placeholder: 'oidc', default: 'oidc', required: false, secret: false, group: 'Auth' },
      { key: 'OIDC_ISSUER', label: 'OIDC issuer', description: 'The issuer URL bearer tokens are verified against.', placeholder: 'https://auth.example.com', required: false, secret: false, group: 'Auth' },
    ],
  },
  { slug: 'acme/reports', name: 'Reports', owned: true, listed: false, source: 'cli', installable: false },
];

// A connected GitHub account so the dev-preview shows the live Git-import card shape
// (the real flow redirects to GitHub, which a mock can't do).
export const MOCK_GIT_REPOS: GitReposResult = {
  configured: true,
  connected: true,
  account: 'acme-inc',
  accounts: ['acme-inc', 'acme-labs'],
  repos: [
    { fullName: 'acme-inc/hr-portal', defaultBranch: 'main', private: true, updatedAt: '2026-07-20T10:00:00Z' },
    { fullName: 'acme-inc/legal-docs', defaultBranch: 'main', private: true, updatedAt: '2026-07-16T09:00:00Z' },
    { fullName: 'acme-inc/field-ops', defaultBranch: 'main', private: false, updatedAt: '2026-07-09T14:00:00Z' },
  ],
};

export const MOCK_MEMBERS: Member[] = [
  { id: 'm1', principal: MOCK_ME.principal, email: 'dana@acme.com', role_key: 'owner', status: 'active', invitation_id: null, invited_by: 'system', invited_at: '2026-03-02T10:00:00Z', joined_at: '2026-03-02T10:00:00Z' },
  { id: 'm2', principal: '01J2Q8Z3V9K4W7X2M5N6P7ADMN', email: 'jonas@acme.com', role_key: 'admin', status: 'active', invitation_id: null, invited_by: 'dana@acme.com', invited_at: '2026-04-11T10:00:00Z', joined_at: '2026-04-12T09:00:00Z' },
  { id: 'm3', principal: null, email: 'priya@acme.com', role_key: 'member', status: 'invited', invitation_id: 'inv-priya', invited_by: 'dana@acme.com', invited_at: '2026-07-20T10:00:00Z', joined_at: null },
];

/** The fields a sample leaves out: a private, owned vertical, unpinned, with versions that carry no schema change, origin or retirement date. */
const ver = (v: Omit<DeploymentVersion, 'schemaChange' | 'origin' | 'retiresAt'> & Partial<DeploymentVersion>): DeploymentVersion => ({ schemaChange: false, origin: null, retiresAt: null, ...v });
const dep = (d: Omit<AppDeployments, 'listed' | 'owned' | 'boundVersionId' | 'nextCursor' | 'versions'> & Partial<AppDeployments> & { versions: DeploymentVersion[] }): AppDeployments => ({ listed: false, owned: true, boundVersionId: null, nextCursor: null, ...d });

export const MOCK_DEPLOYMENTS: AppDeployments[] = [
  dep({
    slug: 'acme/helpdesk',
    displaySlug: 'helpdesk',
    name: 'Helpdesk',
    source: 'cli',
    // The project's own checks in the platform build (#2956): passed, skipped with a reason,
    // asked for with none declared, and (0.1.0, 0.0.5) never run, so the preview shows each.
    versions: [
      // A prerelease carrying a schema change — the widest a version cell ever gets, so the
      // dev preview shows the case the column has to survive rather than only the short one.
      ver({ id: '01J2Q8Z3V9K4W7X2M5N6P7V400', version: '0.4.0-beta.7', admission: 'pending', admissionNote: null, deploymentRef: 'acme-helpdesk-01j2q8z3v9k4w7x2m5n6p7v400', schemaChange: true, origin: { source: 'git', gitRepo: 'acme/helpdesk', gitCommit: '3e7b91c0d5a4f6289173645aabbccdd001122ff', gitRef: 'main', gate: 'passed', checks: { status: 'passed', ran: ['typecheck', 'test', 'lint:boundaries'] } }, createdAt: '2026-07-23T09:30:00Z' }),
      ver({ id: '01J2Q8Z3V9K4W7X2M5N6P7V300', version: '0.3.0', admission: 'admitted', admissionNote: null, deploymentRef: 'acme-helpdesk-01j2q8z3v9k4w7x2m5n6p7v300', origin: { source: 'git', gitRepo: 'acme/helpdesk', gitCommit: '9f2c1d4b8a7e6f5091827364aabbccdd00112233', gitRef: 'main', gate: 'passed', checks: { status: 'skipped', reason: 'the tests need a database; the deploy workflow runs them' } }, createdAt: '2026-07-22T12:00:00Z' }),
      ver({ id: '01J2Q8Z3V9K4W7X2M5N6P7V200', version: '0.2.0', admission: 'admitted', admissionNote: null, deploymentRef: 'acme-helpdesk-01j2q8z3v9k4w7x2m5n6p7v200', origin: { source: 'cli', gate: 'skipped', checks: { status: 'none' } }, createdAt: '2026-07-20T12:00:00Z' }),
      ver({ id: '01J2Q8Z3V9K4W7X2M5N6P7V100', version: '0.1.0', admission: 'pending', admissionNote: null, deploymentRef: 'acme-helpdesk-01j2q8z3v9k4w7x2m5n6p7v100', createdAt: '2026-07-18T12:00:00Z' }),
      // A 5th version so the dev preview exercises the collapsed list's "All N versions" link.
      ver({ id: '01J2Q8Z3V9K4W7X2M5N6P7V050', version: '0.0.5', admission: 'admitted', admissionNote: null, deploymentRef: 'acme-helpdesk-01j2q8z3v9k4w7x2m5n6p7v050', createdAt: '2026-07-16T12:00:00Z' }),
    ],
    channels: [
      { channel: 'prod', versionId: '01J2Q8Z3V9K4W7X2M5N6P7V300' },
    ],
    // This scope still runs 0.2.0 while prod moved to 0.3.0 — the "update available" state.
    boundVersionId: '01J2Q8Z3V9K4W7X2M5N6P7V200',
  }),
  dep({
    slug: 'acme/reports',
    displaySlug: 'reports',
    name: 'Reports',
    source: 'cli',
    versions: [
      ver({ id: '01J2Q8Z3V9K4W7X2M5N6P7R100', version: '1.0.0', admission: 'pending', admissionNote: null, deploymentRef: 'acme-reports-01j2q8z3v9k4w7x2m5n6p7r100', createdAt: '2026-07-21T12:00:00Z' }),
    ],
    channels: [],
  }),
  // The vertical the helpdesk's installs would move to after a package rename: pushed to
  // most recently, with a version in prod — what the "Bound scopes" Move dialog offers.
  dep({
    slug: 'acme/support-desk',
    displaySlug: 'support-desk',
    name: 'Support desk',
    source: 'cli',
    versions: [
      ver({ id: '01J2Q8Z3V9K4W7X2M5N6P7D100', version: '1.0.0', admission: 'admitted', admissionNote: null, deploymentRef: 'acme-support-desk-01j2q8z3v9k4w7x2m5n6p7d100', createdAt: '2026-07-25T12:00:00Z' }),
    ],
    channels: [{ channel: 'prod', versionId: '01J2Q8Z3V9K4W7X2M5N6P7D100' }],
  }),
];

/**
 * Dev-preview sample for a vertical's "Bound scopes" section (#1592), keyed by vertical.
 * Only `acme/helpdesk` backs anything — `acme/reports` has none, so the preview also
 * shows the case where the section is not rendered at all.
 */
export const MOCK_BOUND_SCOPES: Record<string, BoundScopesView> = {
  'acme/helpdesk': {
    live: 2,
    archived: 1,
    scopes: [
      { id: '01J2Q8Z3V9K4W7X2M5N6P7SC01', slug: 'hr', name: 'HR desk', status: 'active', fork: false, movable: true, verticalVersionId: '01J2Q8Z3V9K4W7X2M5N6P7V200', createdAt: '2026-07-01T09:00:00Z', hostnames: ['hr-acme.global.substrat.run'] },
      { id: '01J2Q8Z3V9K4W7X2M5N6P7SC02', slug: 'support', name: 'Support desk', status: 'active', fork: false, movable: true, verticalVersionId: null, createdAt: '2026-07-05T09:00:00Z', hostnames: ['support.acme.se', 'support-acme.global.substrat.run'] },
      { id: '01J2Q8Z3V9K4W7X2M5N6P7SC03', slug: 'old-desk', name: 'Old desk', status: 'archived', fork: false, movable: false, verticalVersionId: '01J2Q8Z3V9K4W7X2M5N6P7V100', createdAt: '2026-06-01T09:00:00Z', hostnames: [] },
    ],
  },
};

/**
 * Dev-preview sample for the Permissions tab (#336). Mirrors MOCK_DEPLOYMENTS[0]: the app
 * runs 0.2.0 while prod moved to 0.3.0, so `update` is populated and the tab shows the
 * version-to-version diff — 0.3.0 adds `helpdesk.ticket.reassign`, retires
 * `helpdesk.ticket.escalate`, and widens the `agent` role.
 */
export const MOCK_APP_PERMISSIONS: AppPermissionsView = {
  running: {
    versionId: '01J2Q8Z3V9K4W7X2M5N6P7V200',
    version: '0.2.0',
    registry: {
      permissions: [
        { key: 'helpdesk:ticket-create', description: 'Open a new support ticket', declaredBy: ['helpdesk'] },
        { key: 'helpdesk:ticket-comment', description: 'Add a reply to a ticket', declaredBy: ['helpdesk'] },
        { key: 'helpdesk:ticket-close', description: 'Resolve and close a ticket', declaredBy: ['helpdesk'] },
        { key: 'helpdesk:ticket-escalate', description: 'Escalate a ticket to a supervisor', declaredBy: ['helpdesk'] },
        { key: 'workorder:job-read', description: 'View a linked field job', declaredBy: ['engine-workorder'] },
      ],
      roles: [
        { key: 'agent', permissions: ['helpdesk:ticket-create', 'helpdesk:ticket-comment', 'helpdesk:ticket-close'], source: 'vertical' },
        { key: 'supervisor', permissions: ['helpdesk:ticket-create', 'helpdesk:ticket-comment', 'helpdesk:ticket-close', 'helpdesk:ticket-escalate', 'workorder:job-read'], source: 'vertical' },
      ],
      entityGrants: [
        { entityType: 'ticket', permissions: ['helpdesk:ticket-comment', 'helpdesk:ticket-close'] },
      ],
    },
  },
  update: {
    versionId: '01J2Q8Z3V9K4W7X2M5N6P7V300',
    version: '0.3.0',
    registry: {
      permissions: [
        { key: 'helpdesk:ticket-create', description: 'Open a new support ticket', declaredBy: ['helpdesk'] },
        { key: 'helpdesk:ticket-comment', description: 'Add a public or internal reply to a ticket', declaredBy: ['helpdesk'] },
        { key: 'helpdesk:ticket-close', description: 'Resolve and close a ticket', declaredBy: ['helpdesk'] },
        { key: 'helpdesk:ticket-reassign', description: 'Move a ticket to another agent or queue', declaredBy: ['helpdesk'] },
        { key: 'workorder:job-read', description: 'View a linked field job', declaredBy: ['engine-workorder'] },
      ],
      roles: [
        { key: 'agent', permissions: ['helpdesk:ticket-create', 'helpdesk:ticket-comment', 'helpdesk:ticket-close', 'helpdesk:ticket-reassign'], source: 'vertical' },
        { key: 'supervisor', permissions: ['helpdesk:ticket-create', 'helpdesk:ticket-comment', 'helpdesk:ticket-close', 'helpdesk:ticket-reassign', 'workorder:job-read'], source: 'vertical' },
      ],
      entityGrants: [
        { entityType: 'ticket', permissions: ['helpdesk:ticket-comment', 'helpdesk:ticket-close', 'helpdesk:ticket-reassign'] },
      ],
    },
  },
};

/**
 * Dev-preview sample for the Model tab (#1214). Mirrors MOCK_APP_PERMISSIONS' helpdesk:
 * the running 0.2.0 declares two entities and a ticket lifecycle; no update model, so the
 * tab's running view renders alone.
 */
/** #1232: one healthy, one overdue, one never-run — the preview shows what the panel is FOR. */
export const MOCK_APP_SCHEDULES: AppSchedulesView = {
  running: { versionId: '01J2Q8Z3V9K4W7X2M5N6P7V300', version: '0.3.0' },
  lastSweepAt: new Date(Date.now() - 4 * 60e3).toISOString(),
  // #1272: one fresh, one stale — the stale one is the receipt-bridge alert this
  // whole view exists for, so the preview must show it.
  freshness: [
    {
      eventType: 'ticket.opened',
      moduleId: '@substrat-run/demo-helpdesk',
      withinHours: 24,
      observedAt: new Date(Date.now() - 3 * 3600e3).toISOString(),
      health: 'fresh',
      runs: [
        { id: '01MOCKFRESHA00000000000001', outcome: 'ok', at: new Date(Date.now() - 40 * 60e3).toISOString(), error: null, elapsedMs: null, observedAt: new Date(Date.now() - 3 * 3600e3).toISOString() },
        { id: '01MOCKFRESHA00000000000000', outcome: 'ok', at: new Date(Date.now() - 100 * 60e3).toISOString(), error: null, elapsedMs: null, observedAt: new Date(Date.now() - 4 * 3600e3).toISOString() },
      ],
    },
    {
      eventType: 'receipt.landed',
      moduleId: '@substrat-run/demo-helpdesk',
      withinHours: 24,
      observedAt: new Date(Date.now() - 26 * 3600e3).toISOString(),
      health: 'stale',
      runs: [
        { id: '01MOCKFRESHB00000000000001', outcome: 'failed', at: new Date(Date.now() - 90 * 60e3).toISOString(), error: null, elapsedMs: null, observedAt: new Date(Date.now() - 26 * 3600e3).toISOString() },
        { id: '01MOCKFRESHB00000000000000', outcome: 'ok', at: new Date(Date.now() - 27 * 3600e3).toISOString(), error: null, elapsedMs: null, observedAt: new Date(Date.now() - 27 * 3600e3).toISOString() },
      ],
    },
  ],
  schedules: [
    {
      operation: 'helpdesk/escalate-stale',
      moduleId: '@substrat-run/demo-helpdesk',
      everyMinutes: 60,
      permissions: ['helpdesk:ticket-write'],
      // lastRun IS runs[0] — the panel renders both, and two different "latest"
      // states in the preview would demo a bug, not the feature.
      ...(() => {
        const runs = Array.from({ length: 10 }, (_, i) => ({
          id: `01MOCKSCHEDA${String(9 - i).padStart(14, '0')}`,
          outcome: (i === 6 ? 'failed' : 'ok') as 'ok' | 'failed' | 'skipped',
          at: new Date(Date.now() - (22 + i * 60) * 60e3).toISOString(),
          error: i === 6 ? 'engine refused: period already closed' : null,
          elapsedMs: 300 + i * 5,
        observedAt: null,
        }));
        return { lastRun: runs[0]!, runs };
      })(),
      nextDueAt: new Date(Date.now() + 38 * 60e3).toISOString(),
      health: 'healthy',
    },
    {
      operation: 'helpdesk/daily-digest',
      moduleId: '@substrat-run/demo-helpdesk',
      everyMinutes: 1440,
      permissions: ['helpdesk:digest-send'],
      ...(() => {
        const runs = [
          { id: '01MOCKSCHEDB00000000000001', outcome: 'ok' as const, at: new Date(Date.now() - 27 * 3600e3).toISOString(), error: null, elapsedMs: 1800, observedAt: null },
          { id: '01MOCKSCHEDB00000000000000', outcome: 'ok' as const, at: new Date(Date.now() - 51 * 3600e3).toISOString(), error: null, elapsedMs: 1750, observedAt: null },
        ];
        return { lastRun: runs[0]!, runs };
      })(),
      nextDueAt: new Date(Date.now() - 3 * 3600e3).toISOString(),
      health: 'overdue',
    },
    {
      operation: 'helpdesk/rebuild-index',
      moduleId: '@substrat-run/demo-helpdesk',
      everyMinutes: 10080,
      permissions: [],
      lastRun: null,
      nextDueAt: null,
      health: 'never-run',
      runs: [],
    },
  ],
};

export const MOCK_APP_MODEL: AppModelView = {
  running: {
    versionId: '01J2Q8Z3V9K4W7X2M5N6P7V200',
    version: '0.2.0',
    model: {
      entities: {
        ticket: {
          table: 'helpdesk_tickets',
          fields: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              queue_id: { type: 'string' },
              subject: { type: 'string' },
              requester_email: { type: 'string' },
              status: { enum: ['open', 'pending', 'closed'] },
            },
            required: ['id', 'queue_id', 'subject', 'requester_email', 'status'],
          },
          parents: ['queue'],
          erasable: ['requester_email'],
        },
        queue: {
          table: 'helpdesk_queues',
          fields: {
            type: 'object',
            properties: { id: { type: 'string' }, name: { type: 'string' } },
            required: ['id', 'name'],
          },
        },
      },
      lifecycles: {
        ticket: {
          field: 'status',
          initial: 'open',
          states: {
            open: { on: { 'helpdesk/close': 'closed', 'helpdesk/await-reply': 'pending' } },
            pending: { on: { 'helpdesk/close': 'closed' } },
            closed: {},
          },
        },
      },
    },
  },
  update: null,
};

const now = Date.parse('2026-07-22T18:00:00Z');
const ago = (ms: number) => new Date(now - ms).toISOString();

/** Snapshots of the first mock app: one expiring soon, one pinned. */
export const MOCK_SNAPSHOTS: SnapshotRow[] = [
  {
    id: '01J2Q8Z3V9K4W7X2M5N6P7SN01',
    kind: 'archive',
    forkedFrom: '01J2Q8Z3V9K4W7X2M5N6P789AB',
    forkedAt: ago(26 * 3600e3),
    expiresAt: new Date(now + 5 * 86400e3).toISOString(),
    verticalVersionId: '01J2Q8Z3V9K4W7X2M5N6P7V200',
    createdAt: ago(26 * 3600e3),
    url: 'acme-hr--ssn01.global.substrat.run',
  },
  {
    id: '01J2Q8Z3V9K4W7X2M5N6P7SN02',
    kind: 'archive',
    forkedFrom: '01J2Q8Z3V9K4W7X2M5N6P789AB',
    forkedAt: ago(9 * 86400e3),
    expiresAt: null,
    verticalVersionId: '01J2Q8Z3V9K4W7X2M5N6P7V100',
    createdAt: ago(9 * 86400e3),
  },
];

/** Previews/Environments sample for a mock vertical: a pinned test env on a custom domain + a live PR preview. */
export const MOCK_PREVIEWS: VerticalPreview[] = [
  {
    scopeId: '01J2Q8Z3V9K4W7X2M5N6P7PV01',
    tag: 'test',
    versionId: '01J2Q8Z3V9K4W7X2M5N6P7V200',
    forkedFrom: '01J2Q8Z3V9K4W7X2M5N6P789AB',
    expiresAt: null, // pinned — a long-lived test environment
    hostname: 'crm-test.acme.example',
    url: 'https://crm-test.acme.example',
  },
  {
    scopeId: '01J2Q8Z3V9K4W7X2M5N6P7PV02',
    tag: 'pr-42',
    versionId: '01J2Q8Z3V9K4W7X2M5N6P7V210',
    forkedFrom: '01J2Q8Z3V9K4W7X2M5N6P789AB',
    expiresAt: new Date(now + 2 * 86400e3).toISOString(),
    hostname: 'acme-hr--pr-42.global.substrat.run',
    url: 'https://acme-hr--pr-42.global.substrat.run',
  },
];

/** Schema history (#1236): two module migrations, newest first. */
export const MOCK_APP_MIGRATIONS: AppMigrationsView = { available: true, migrations: [
  { moduleId: 'crm', version: '0003-add-owner-index', appliedAt: ago(2 * 86400e3), durationMs: 14, rowsChanged: 0 },
  { moduleId: 'crm', version: '0002-contacts', appliedAt: ago(9 * 86400e3), durationMs: 37, rowsChanged: 128 },
  { moduleId: 'crm', version: '0001-init', appliedAt: null, durationMs: null, rowsChanged: null },
] };

/** Traffic with deploys drawn on it (#1236): the push at hour 18 spikes the errors. */
export const MOCK_TRAFFIC: TrafficSeries = (() => {
  const now = Date.now();
  const buckets = Array.from({ length: 24 }, (_, i) => {
    const t = now - (23 - i) * 3600e3;
    const busy = i > 6 && i < 21;
    return {
      start: new Date(Math.floor(t / 3600e3) * 3600e3).toISOString(),
      requests: busy ? 60 + ((i * 37) % 45) : 8 + ((i * 11) % 9),
      errors: i >= 18 && i <= 20 ? 14 + ((i * 5) % 7) : i % 7 === 0 ? 1 : 0,
      durationP95: 80 + ((i * 17) % 130),
    };
  });
  return {
    buckets,
    markers: [
      { at: buckets[18]!.start, kind: 'pushed' as const, version: '0.0.12', versionId: '01J2Q8Z3V9K4W7X2M5N6P7VR03' },
      { at: buckets[6]!.start, kind: 'went-live' as const, version: '0.0.11', versionId: '01J2Q8Z3V9K4W7X2M5N6P7VR02' },
    ].sort((a, b) => (a.at < b.at ? -1 : 1)),
    bucketMinutes: 60,
    available: true,
  };
})();

/** Running vs update (#1236): the update fixes the error rate but costs some p99. */
export const MOCK_RELEASE_COMPARISON: ReleaseComparison = {
  running: {
    versionId: '01J2Q8Z3V9K4W7X2M5N6P7VR01',
    version: '0.0.10',
    requests: 122,
    errors: 61,
    cpuTimeP50: 4.1,
    cpuTimeP99: 18.2,
  },
  update: {
    versionId: '01J2Q8Z3V9K4W7X2M5N6P7VR02',
    version: '0.0.11',
    requests: 1810,
    errors: 2,
    cpuTimeP50: 4.4,
    cpuTimeP99: 24.9,
  },
  metricsAvailable: true,
  owned: true,
};

/** The release ledger (#1236): prod trails the newest push; one scope still pinned back. */
export const MOCK_RELEASES: ReleasesView = {
  releases: [
    {
      versionId: '01J2Q8Z3V9K4W7X2M5N6P7VR03',
      version: '0.0.12',
      pushedAt: ago(2 * 3600e3),
      origin: 'git',
      schemaChange: true,
      wentLiveAt: null,
      isProd: false,
      isServing: false,
      scopesPinned: 0,
      failures: 1,
      requests: 40,
      errors: 3,
    },
    {
      versionId: '01J2Q8Z3V9K4W7X2M5N6P7VR02',
      version: '0.0.11',
      pushedAt: ago(3 * 86400e3),
      origin: 'git',
      schemaChange: false,
      wentLiveAt: ago(2 * 86400e3),
      isProd: true,
      isServing: true,
      scopesPinned: 2,
      failures: 0,
      requests: 1810,
      errors: 2,
    },
    {
      versionId: '01J2Q8Z3V9K4W7X2M5N6P7VR01',
      version: '0.0.10',
      pushedAt: ago(9 * 86400e3),
      origin: 'cli',
      schemaChange: false,
      wentLiveAt: ago(8 * 86400e3),
      isProd: false,
      isServing: false,
      scopesPinned: 1,
      failures: 4,
      requests: 122,
      errors: 61,
    },
  ],
  scopesTrackingProd: 3,
  metricsAvailable: true,
};

/** Failure groups (#1233): the same shapes counted — the preview restore recurs. */
export const MOCK_FAILURE_GROUPS: FailureGroupRow[] = [
  {
    fingerprint: 'preview.create\u001frestore\u001funavailable',
    operation: 'preview.create',
    stage: 'restore',
    code: 'unavailable',
    origin: 'platform',
    count: 4,
    firstSeen: ago(6 * 86400e3),
    lastSeen: ago(3 * 3600e3),
    lastMessage: 'internal error; reference = 242sg7l0st8ldln5uqu8ei58',
    lastStatus: 502,
  },
  {
    fingerprint: 'deploy.upload\u001fwfp-upload\u001f',
    operation: 'deploy.upload',
    stage: 'wfp-upload',
    code: null,
    origin: 'provider',
    count: 1,
    firstSeen: ago(2 * 86400e3),
    lastSeen: ago(2 * 86400e3),
    lastMessage: 'deploy rejected: Uncaught Error at module top level (CF 10021)',
    lastStatus: 422,
  },
];

/** Deploy-failures sample (#559): a platform fault during a preview restore + a rejected bundle. */
export const MOCK_FAILURES: DeployFailureRow[] = [
  {
    id: '01J2Q8Z3V9K4W7X2M5N6P7FL01',
    operation: 'preview.create',
    stage: 'restore',
    scopeId: '01J2Q8Z3V9K4W7X2M5N6P7PV02',
    status: 502,
    message: 'internal error; reference = 242sg7l0st8ldln5uqu8ei58',
    reference: '242sg7l0st8ldln5uqu8ei58',
    at: ago(3 * 3600e3),
  },
  {
    id: '01J2Q8Z3V9K4W7X2M5N6P7FL02',
    operation: 'deploy.upload',
    stage: 'wfp-upload',
    scopeId: null,
    status: 422,
    message: 'deploy rejected: Uncaught Error at module top level (CF 10021)',
    reference: null,
    at: ago(2 * 86400e3),
  },
];

/** The switcher's sample (#3648): production, and a named environment with connections of its own. */
export const MOCK_APP_ENVIRONMENTS = (prodScope: string, prodHostname: string | null): AppEnvironmentRow[] => [
  { name: 'prod', production: true, scopeId: prodScope, versionId: null, hostname: prodHostname, url: prodHostname ? `https://${prodHostname}` : null, effects: null, ownScript: false, settings: {}, createdAt: null },
  ...(prodScope === MOCK_INSTALLED_APP_SCOPE ? [] : [{
    name: 'staging', production: false, scopeId: '01J2Q8Z3V9K4W7X2M5N6P7STGE', versionId: '01J2Q8Z3V9K4W7X2M5N6P7V2V2',
    hostname: 'acme-hr--staging.substrat.run', url: 'https://acme-hr--staging.substrat.run', effects: 'own-connections', ownScript: true, settings: { PUBLIC_ORIGIN: 'https://staging.acme.com' }, createdAt: ago(4 * 86400e3),
  }]),
];

/** Domains-tab sample for the first mock app: default + a second surface + a pending custom domain. */
export const MOCK_APP_HOSTNAMES: AppHostnamesView = {
  bindings: [
    { hostname: 'acme-hr.substrat.run', surface: 'app', status: 'active', statusNote: null, canonical: true, createdAt: ago(30 * 86400e3), validationRecords: [] },
    { hostname: 'acme-hr-eka.substrat.run', surface: 'eka', status: 'active', statusNote: null, canonical: true, createdAt: ago(2 * 86400e3), validationRecords: [] },
    {
      hostname: 'hr.acme.com', surface: 'app', status: 'verifying', statusNote: null, canonical: false, createdAt: ago(3600e3),
      validationRecords: [{ type: 'hostname', name: 'hr.acme.com', value: 'edge.substrat.run', status: 'pending' }],
    },
    {
      hostname: 'legal.acme.com', surface: 'app', status: 'failed',
      statusNote: 'DNS validation timed out — the CNAME does not resolve yet.', canonical: false, createdAt: ago(7200e3),
      validationRecords: [{ type: 'hostname', name: 'legal.acme.com', value: 'edge.substrat.run', status: 'pending' }],
    },
  ],
  surfaces: [
    { name: 'app', label: 'Acme HR' },
    { name: 'eka', label: 'Economy admin' },
  ],
  defaultHostname: 'acme-hr.substrat.run',
};

/**
 * The one mock app running a vertical ANOTHER team publishes — `MOCK_APPS[1]`, Acme Legal.
 *
 * The Observability tab has two shapes, and which one renders is decided by a live
 * `appDeployments` read the dev preview never makes. Answering "owned" for every app —
 * which is what the preview did — left the installed-app view and `MOCK_TENANT_METRICS`
 * with no way to be opened at all, so half the tab could not be looked at before it
 * shipped. Naming one scope here is what gives the preview both views: every other mock
 * app stays the builder's own.
 */
export const MOCK_INSTALLED_APP_SCOPE = '01J2Q8Z3V9K4W7X2M5N6P7LEGA';

export const MOCK_APPS: AppRow[] = [
  { id: '1', app_scope_id: '01J2Q8Z3V9K4W7X2M5N6P789AB', vertical_slug: 'protocol', name: 'Acme HR', status: 'active', hostname: 'acme-hr.substrat.run', created_by: 'dana@acme.com', created_at: ago(2 * 3600e3) },
  { id: '2', app_scope_id: '01J2Q8Z3V9K4W7X2M5N6P7LEGA', vertical_slug: 'protocol', name: 'Acme Legal', status: 'active', hostname: 'acme-legal.substrat.run', created_by: 'dana@acme.com', created_at: ago(30 * 3600e3) },
  { id: '3', app_scope_id: '01J2Q8Z3V9K4W7X2M5N6P7FIEL', vertical_slug: 'workorder', name: 'Acme Field Ops', status: 'provisioning', hostname: null, created_by: 'dana@acme.com', created_at: ago(20e3) },
  { id: '4', app_scope_id: '01J2Q8Z3V9K4W7X2M5N6P7FINA', vertical_slug: 'invoicing', name: 'Acme Finance', status: 'failed', hostname: null, created_by: 'dana@acme.com', created_at: ago(3 * 86400e3) },
  { id: '5', app_scope_id: '01J2Q8Z3V9K4W7X2M5N6P7SUPP', vertical_slug: 'ticket0', name: 'Acme Support', status: 'active', hostname: 'acme-support.substrat.run', created_by: 'dana@acme.com', created_at: ago(9 * 86400e3) },
  // The one install of an app this team pushes (`MOCK_DEPLOYMENTS[0]`), so the merged Apps
  // list (#3530) has an owned app with an install beside the two it has none of.
  { id: '6', app_scope_id: '01J2Q8Z3V9K4W7X2M5N6P7HELP', vertical_slug: 'acme/helpdesk', name: 'Helpdesk', status: 'active', hostname: 'helpdesk-acme.substrat.run', created_by: 'dana@acme.com', created_at: ago(6 * 86400e3) },
];

/**
 * Dev-preview sample for the tenant grain — one installed app's own traffic, split by
 * the surface that answered rather than by version: a version is a fact about code, and
 * for an app whose vertical another team publishes the code is not the viewing team's.
 */
export const MOCK_TENANT_METRICS: TenantMetricsRow[] = [
  { scopeId: MOCK_INSTALLED_APP_SCOPE, vertical: 'protocol', surface: 'app', requests: 4210, errors: 6, durationP50: 84, durationP95: 689, responseBytes: 61_400_000, sizedRequests: 3980, unsizedRequests: 230 },
  { scopeId: MOCK_INSTALLED_APP_SCOPE, vertical: 'protocol', surface: 'api', requests: 912, errors: 0, durationP50: 31, durationP95: 210, responseBytes: 1_870_000, sizedRequests: 912, unsizedRequests: 0 },
];

/**
 * ONE app's own day of traffic — the Overview sparkline (#1447). `MOCK_TRAFFIC` above is
 * a vertical's, across every team that installed it, so the app page needs its own.
 *
 * Anchored to the clock rather than `ago`'s fixed date, like `MOCK_APP_OVERLAYS`: the
 * series IS the last 24 hours, and a fixture dated last July would draw a day that ended
 * months ago. Its totals deliberately land near `MOCK_TENANT_METRICS`' — the status band
 * and the caption under the sparkline are the same app's 24 hours, and a preview where
 * they disagreed would look like a bug in whichever one the reader trusted less.
 */
export const MOCK_APP_TRAFFIC: TrafficSeries = (() => {
  const now = Date.now();
  const buckets = Array.from({ length: 24 }, (_, i) => {
    const busy = i > 6 && i < 21;
    return {
      start: new Date(Math.floor((now - (23 - i) * 3600e3) / 3600e3) * 3600e3).toISOString(),
      requests: busy ? 280 + ((i * 29) % 45) : 85 + ((i * 11) % 15),
      errors: i === 18 ? 4 : i === 19 ? 2 : 0,
      durationP95: 110 + ((i * 31) % 180),
    };
  });
  return {
    buckets,
    markers: [
      { at: buckets[6]!.start, kind: 'went-live' as const, version: '0.0.12', versionId: '01J2Q8Z3V9K4W7X2M5N6P7VR03' },
      { at: buckets[21]!.start, kind: 'pushed' as const, version: '0.0.13', versionId: '01J2Q8Z3V9K4W7X2M5N6P7VR04' },
    ],
    bucketMinutes: 60,
    available: true,
  };
})();

/**
 * The overlays drawn over a one-app chart (#1447 step 3b) — one of each kind inside the
 * mock day, so the glyph row, the stacking and the shaded span can all be reviewed
 * without a control plane. The two failures share an hour deliberately: a burst that
 * collapsed into one dot is the misdrawing the stacking exists to prevent.
 */
export const MOCK_APP_OVERLAYS: AppOverlays = (() => {
  // Anchored to the clock, NOT to `ago`'s fixed date: these instants are drawn on
  // `MOCK_TEAM_TRAFFIC`'s axis, which is the last 24 hours, and a fixture dated last
  // July would pile every glyph on the chart's left edge.
  const back = (h: number) => new Date(Date.now() - h * 3600e3).toISOString();
  return {
    markers: [
      { at: back(20), kind: 'migration', label: 'crm 0002-contacts', detail: null },
      { at: back(6), kind: 'migration', label: 'crm 0003-add-owner-index', detail: null },
      { at: back(5), kind: 'run-failed', label: '01J2Q8…89AB:crm/syncContacts', detail: 'upstream answered 502' },
      { at: back(3.4), kind: 'failure', label: 'POST /api/orders · commit', detail: 'operation.failed' },
      { at: back(3.2), kind: 'failure', label: 'POST /api/orders · commit', detail: 'operation.failed' },
    ],
    spans: [{ from: back(9), to: back(3), kind: 'stale', label: 'receipt.landed' }],
    truncated: false,
  };
})();

/**
 * The team Observability chart (#1447): a day of hourly buckets for the two mock apps
 * that have traffic. Deliberately two different shapes — one app busy in office hours
 * with a burst of errors, one steady and quiet — because the whole point of the all-apps
 * mode is telling two installations apart on one axis.
 *
 * `MOCK_APPS` has five rows and this covers two, which is the honest fixture: an app
 * still provisioning and a failed one have no traffic, and the page must draw them as
 * flat zero lines rather than leaving them out.
 */
export const MOCK_TEAM_TRAFFIC: TeamTrafficSeries = (() => {
  const start = Date.now();
  const line = (shape: (i: number) => { requests: number; errors: number; durationP95: number | null }) =>
    Array.from({ length: 24 }, (_, i) => ({
      start: new Date(Math.floor((start - (23 - i) * 3600e3) / 3600e3) * 3600e3).toISOString(),
      ...shape(i),
    }));
  return {
    series: [
      {
        scopeId: '01J2Q8Z3V9K4W7X2M5N6P789AB',
        buckets: line((i) => ({
          requests: i > 6 && i < 21 ? 180 + ((i * 53) % 90) : 20 + ((i * 7) % 12),
          errors: i >= 18 && i <= 20 ? 9 + ((i * 3) % 5) : 0,
          durationP95: 90 + ((i * 37) % 160) + (i >= 18 && i <= 20 ? 240 : 0),
        })),
      },
      {
        scopeId: MOCK_INSTALLED_APP_SCOPE,
        buckets: line((i) => ({ requests: 40 + ((i * 13) % 18), errors: i % 9 === 0 ? 1 : 0, durationP95: 55 + ((i * 11) % 70) })),
      },
    ],
    bucketMinutes: 60,
    available: true,
  };
})();

/**
 * Pulse's business rows (#1750) for the busier mock app: one move that opens an order and
 * two that end one, on `MOCK_TEAM_TRAFFIC`'s hourly axis — with a quiet day, a busier one,
 * and a move that happened only yesterday, so every reading of the change column shows.
 */
export const MOCK_BUSINESS_VOLUMES: BusinessVolumesView = (() => {
  const scopeId = '01J2Q8Z3V9K4W7X2M5N6P789AB';
  const axis = MOCK_TEAM_TRAFFIC.series[0]!.buckets.map((b) => b.start);
  const row = (state: string, terminal: boolean, fromInitial: boolean, yesterday: number, shape: (i: number) => number) => {
    const buckets = axis.map((start, i) => ({ start, count: shape(i) }));
    return { scopeId, entityType: 'order', state, terminal, fromInitial, operations: [`shop/${state}`], today: buckets.reduce((n, b) => n + b.count, 0), yesterday, buckets };
  };
  return {
    window: { since: new Date(Date.now() - 24 * 3600e3).toISOString(), until: new Date().toISOString() },
    bucketMinutes: 60,
    rows: [
      row('shipped', false, true, 31, (i) => (i > 7 && i < 19 ? 2 + ((i * 5) % 4) : 0)),
      row('closed', true, false, 12, (i) => (i > 9 && i < 20 && i % 2 === 0 ? 3 : 0)),
      row('cancelled', true, false, 2, () => 0),
    ],
    apps: [{ scopeId, unavailable: null }, { scopeId: MOCK_INSTALLED_APP_SCOPE, unavailable: 'no-moves' }],
  };
})();

const svc = 'acme-helpdesk-01j2q8z3v9k4w7x2m5n6p7v300';
/** The older version still serving — so the dev preview of "all versions" merges two. */
const svcPrev = 'acme-helpdesk-01j2q8z3v9k4w7x2m5n6p7v200';
export const MOCK_OBSERVABILITY_LOGS: ObservabilityLogEvent[] = [
  { timestamp: now - 4 * 60e3, level: 'error', message: 'TypeError: cannot read properties of undefined (reading "status") at /operations/close-ticket', service: svc, outcome: 'exception', trigger: 'default.closeTicket', invocation: 'rpc', entrypoint: 'ScopeDO', requestId: 'YAU1U795U1IUWWRM', cpuTimeMs: 3.2, wallTimeMs: 5, raw: { $metadata: { trigger: 'default.closeTicket', level: 'error' }, $workers: { eventType: 'rpc', entrypoint: 'ScopeDO', outcome: 'exception', cpuTimeMs: 3.2 } } },
  { timestamp: now - 11 * 60e3, level: 'log', message: '{"op":"createTicket","durationMs":34}', service: svc, outcome: 'ok', trigger: 'default.createTicket', invocation: 'rpc', entrypoint: 'ScopeDO', requestId: 'ZBV2V806V2JVXXSN', cpuTimeMs: 0.4, wallTimeMs: 34, raw: { $metadata: { trigger: 'default.createTicket', level: 'log' }, $workers: { eventType: 'rpc', entrypoint: 'ScopeDO', outcome: 'ok', cpuTimeMs: 0.4 } } },
  { timestamp: now - 19 * 60e3, level: 'log', message: '{"op":"listTickets","durationMs":11}', service: svcPrev, outcome: 'ok', trigger: 'default.listTickets', invocation: 'rpc', entrypoint: 'ScopeDO', requestId: 'QPD9D3939D9QDDPL', cpuTimeMs: 0.3, wallTimeMs: 11, raw: { $metadata: { trigger: 'default.listTickets', level: 'log' }, $workers: { eventType: 'rpc', entrypoint: 'ScopeDO', outcome: 'ok', cpuTimeMs: 0.3 } } },
  { timestamp: now - 26 * 60e3, level: 'warn', message: 'retrying webhook delivery (attempt 2)', service: svc, outcome: 'ok', trigger: 'POST /internal/webhook', invocation: 'fetch', entrypoint: null, requestId: 'ACW3W917W3KWYYTO', cpuTimeMs: 1.1, wallTimeMs: 12, raw: { $metadata: { trigger: 'POST /internal/webhook', level: 'warn' }, $workers: { eventType: 'fetch', outcome: 'ok', cpuTimeMs: 1.1 } } },
];

/** Fleet verdicts for the Apps table (#1767): one of each state the table sorts on. */
export const MOCK_FLEET_HEALTH: AppHealthRow[] = [
  { scopeId: '01J2Q8Z3V9K4W7X2M5N6P789AB', name: 'Acme HR', vertical: 'protocol', state: 'failing', reason: '3 operation failures and 1 failed schedule run recorded.', failures: 3, sweepFailures: 1, stale: 0, lastSweepAt: ago(4 * 60e3), setup: null },
  { scopeId: '01J2Q8Z3V9K4W7X2M5N6P7LEGA', name: 'Acme Legal', vertical: 'protocol', state: 'stale', reason: '1 freshness expectation overdue — an event that should have arrived has not.', failures: 0, sweepFailures: 0, stale: 1, lastSweepAt: ago(9 * 60e3),
    // #3462: installed with no issuer, so nobody can sign in — shown before what its sweeps say.
    setup: { setting: 'sign-in', reason: 'Sign-in is not configured: no issuer is chosen, and this app has no sign-in of its own, so every sign-in fails.', remedy: SIGN_IN_SETUP_REMEDY } },
  // Field Ops is still installing and Finance's install failed: neither runs any code, so
  // no sweep has reached either, and `silent` is what the worker answers for both. The
  // web side judges them by install state instead (`appVerdict`), which is the point.
  { scopeId: '01J2Q8Z3V9K4W7X2M5N6P7FIEL', name: 'Acme Field Ops', vertical: 'workorder', state: 'silent', reason: 'No sweep has reached this app in the window — nothing is checking it.', failures: 0, sweepFailures: 0, stale: 0, lastSweepAt: null, setup: null },
  { scopeId: '01J2Q8Z3V9K4W7X2M5N6P7FINA', name: 'Acme Finance', vertical: 'invoicing', state: 'silent', reason: 'No sweep has reached this app in the window — nothing is checking it.', failures: 0, sweepFailures: 0, stale: 0, lastSweepAt: null, setup: null },
  { scopeId: '01J2Q8Z3V9K4W7X2M5N6P7SUPP', name: 'Acme Support', vertical: 'ticket0', state: 'ok', reason: 'Swept, with nothing failing or overdue.', failures: 0, sweepFailures: 0, stale: 0, lastSweepAt: ago(2 * 60e3), setup: null },
];

export const MOCK_APP_METRICS: AppMetricsView = {
  available: true,
  cap: null,
  rows: [
    { scopeId: '01J2Q8Z3V9K4W7X2M5N6P789AB', requests: 3344, errors: 33, p95: 310 },
    { scopeId: '01J2Q8Z3V9K4W7X2M5N6P7LEGA', requests: 1164, errors: 3, p95: 140 },
    { scopeId: '01J2Q8Z3V9K4W7X2M5N6P7FIEL', requests: 0, errors: 0, p95: null },
    { scopeId: '01J2Q8Z3V9K4W7X2M5N6P7FINA', requests: 0, errors: 0, p95: null },
    { scopeId: '01J2Q8Z3V9K4W7X2M5N6P7SUPP', requests: 412, errors: 0, p95: 95 },
  ],
};
