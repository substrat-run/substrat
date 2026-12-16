import type { Deployment } from './api';
import type { DashboardClient } from './api.generated';
import { MOCK_DEPLOYMENTS, MOCK_FAILURES, MOCK_FAILURE_GROUPS, MOCK_INSTALLED_APP_SCOPE, MOCK_PREVIEWS, MOCK_RELEASES, MOCK_TRAFFIC } from './mock';
import { MOCK_APP_DEPLOYMENTS, MOCK_APP_RELEASES, MOCK_INSTALLED_APP_DEPLOYMENTS, MOCK_PROD_HISTORY } from './mock-deployments';

/** The dev preview's answers to the reads `useLive` makes, and the two writes that change one of them. */
let deployments: Deployment[] = MOCK_DEPLOYMENTS;
const helpdesk = MOCK_DEPLOYMENTS[0]!.slug;

export const mockTeam: Partial<DashboardClient> = {
  listDeployments: async () => deployments.map((d) => ({
    ...d, repository: { state: 'none', kind: 'none' }, versionsTotal: d.versions.length, gitRepo: d.versions.find((v) => v.origin?.gitRepo)?.origin?.gitRepo ?? null,
  })),
  getAppDeployments: async ({ scopeId }) => (scopeId === MOCK_INSTALLED_APP_SCOPE ? MOCK_INSTALLED_APP_DEPLOYMENTS : MOCK_APP_DEPLOYMENTS),
  getAppReleaseNotice: async () => ({ running: null, update: null, newerMajor: null, retirement: null }),
  getDeploymentReleases: async ({ slug }) => (slug === helpdesk ? MOCK_APP_RELEASES : MOCK_RELEASES),
  getDeploymentTraffic: async () => MOCK_TRAFFIC,
  listChannelHistory: async ({ slug }) => (slug === helpdesk ? MOCK_PROD_HISTORY : []),
  listPreviews: async () => MOCK_PREVIEWS,
  listDeploymentIssues: async () => MOCK_FAILURE_GROUPS,
  listDeploymentFailures: async () => MOCK_FAILURES,
};

export const mockPromote = (slug: string, versionId: string, channel: 'prod'): void => {
  deployments = deployments.map((d) => (d.slug === slug ? { ...d, channels: [...d.channels.filter((c) => c.channel !== channel), { channel, versionId }] } : d));
};
export const mockRemove = (slug: string): void => {
  deployments = deployments.filter((d) => d.slug !== slug);
};
