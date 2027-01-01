import type { Deployment, DomainRow } from './api';
import type { DashboardClient } from './api.generated';
import { previewFindings } from './mock-findings';
import { MOCK_APP_METRICS, MOCK_APP_OVERLAYS, MOCK_BUSINESS_VOLUMES, MOCK_FLEET_HEALTH, MOCK_TEAM_TRAFFIC, MOCK_CATALOG, MOCK_DEPLOYMENTS, MOCK_FAILURES, MOCK_FAILURE_GROUPS, MOCK_INSTALLED_APP_SCOPE, MOCK_PREVIEWS, MOCK_RELEASES, MOCK_TRAFFIC } from './mock';
import { MOCK_PULSE_LIVE_AT_START, MOCK_PULSE_MARKERS } from './mock-pulse';
import { MOCK_APP_DEPLOYMENTS, MOCK_APP_RELEASES, MOCK_INSTALLED_APP_DEPLOYMENTS, MOCK_PROD_HISTORY } from './mock-deployments';

/** DEV_MOCK preview data — the real shape `GET /api/teams/:teamId/domains` returns, no backend. */
const MOCK_DOMAINS: DomainRow[] = [
  {
    hostname: 'hr.acme.com', appScopeId: '01J1', app: 'Acme HR', surface: 'app',
    status: 'active', statusNote: null, primary: true, createdAt: '2026-07-21T10:00:00Z',
    validationRecords: [],
  },
  {
    hostname: 'legal.acme.com', appScopeId: '01J2', app: 'Acme Legal', surface: 'app',
    status: 'verifying', statusNote: null, primary: false, createdAt: new Date().toISOString(),
    validationRecords: [
      { type: 'hostname', name: 'legal.acme.com', value: 'cname.substrat.run', status: 'pending' },
    ],
  },
  {
    hostname: 'app.acme.io', appScopeId: '01J3', app: 'Acme Field Ops', surface: 'app',
    status: 'failed', statusNote: 'DNS validation timed out — the CNAME does not resolve yet.',
    primary: false, createdAt: '2026-07-18T09:00:00Z',
    validationRecords: [{ type: 'hostname', name: 'app.acme.io', value: 'cname.substrat.run', status: 'pending' }],
  },
];

/** The dev preview's answers to the reads `useLive` makes, and the two writes that change one of them. */
let deployments: Deployment[] = MOCK_DEPLOYMENTS;
const helpdesk = MOCK_DEPLOYMENTS[0]!.slug;

export const mockTeam: Partial<DashboardClient> = {
  listFindings: (input) => previewFindings.listFindings(input),
  listFindingRules: (input) => previewFindings.listFindingRules(input),
  listDeployments: async () => deployments.map((d) => ({
    ...d, repository: { state: 'none', kind: 'none' }, versionsTotal: d.versions.length, gitRepo: d.versions.find((v) => v.origin?.gitRepo)?.origin?.gitRepo ?? null,
  })),
  getAppDeployments: async ({ scopeId }) => (scopeId === MOCK_INSTALLED_APP_SCOPE ? MOCK_INSTALLED_APP_DEPLOYMENTS : MOCK_APP_DEPLOYMENTS),
  getAppMoveReview: async () => ({ review: null }),
  getAppReleaseNotice: async () => ({ running: null, update: null, newerMajor: null, retirement: null }),
  getDeploymentReleases: async ({ slug }) => (slug === helpdesk ? MOCK_APP_RELEASES : MOCK_RELEASES),
  getDeploymentTraffic: async () => MOCK_TRAFFIC,
  listChannelHistory: async ({ slug }) => (slug === helpdesk ? MOCK_PROD_HISTORY : []),
  listPreviews: async () => MOCK_PREVIEWS,
  listDeploymentIssues: async () => MOCK_FAILURE_GROUPS,
  listDeploymentFailures: async () => MOCK_FAILURES,
  teamTraffic: async () => MOCK_TEAM_TRAFFIC,
  getAppTraffic: async ({ scopeId }) => {
    const mine = MOCK_TEAM_TRAFFIC.series.find((s) => s.scopeId === scopeId);
    return {
      window: MOCK_TEAM_TRAFFIC.window, buckets: mine?.buckets ?? [], bucketMinutes: MOCK_TEAM_TRAFFIC.bucketMinutes, available: MOCK_TEAM_TRAFFIC.available,
      markers: MOCK_PULSE_MARKERS, liveAtStart: MOCK_PULSE_LIVE_AT_START, runsProdHead: true,
    } as Awaited<ReturnType<DashboardClient['getAppTraffic']>>;
  },
  getAppOverlays: async () => MOCK_APP_OVERLAYS,
  connectorCalls: async () => ({
    available: true,
    buckets: (MOCK_TEAM_TRAFFIC.series[0]?.buckets ?? []).map((b) => ({
      provider: 'mail', start: b.start, bucketMinutes: 60, calls: Math.round(b.requests / 4), errors: b.errors, ok: Math.round(b.requests / 4) - b.errors,
      class4xx: 0, class5xx: b.errors, timeouts: 0, failed: 0, durationP50: 50, durationP95: b.durationP95 ?? 0,
    })),
  }),
  businessVolumes: async ({ scopeId }) => (scopeId?.length ? { ...MOCK_BUSINESS_VOLUMES, rows: MOCK_BUSINESS_VOLUMES.rows.filter((r) => scopeId.includes(r.scopeId)) } : MOCK_BUSINESS_VOLUMES),
  listCatalog: async () => MOCK_CATALOG,
  listDomains: async () => ({ entries: MOCK_DOMAINS, nextCursor: null }),
  listKeptDomains: async () => ({ entries: [], nextCursor: null }),
  getKeptAddressLimit: async () => ({ kept: 0, limit: 20, releases: [] }),
  fleetHealth: async () => ({ rows: MOCK_FLEET_HEALTH }),
  appMetrics: async () => MOCK_APP_METRICS,
};

export const mockPromote = (slug: string, versionId: string, channel: 'prod'): void => {
  deployments = deployments.map((d) => (d.slug === slug ? { ...d, channels: [...d.channels.filter((c) => c.channel !== channel), { channel, versionId }] } : d));
};
export const mockRemove = (slug: string): void => {
  deployments = deployments.filter((d) => d.slug !== slug);
};
