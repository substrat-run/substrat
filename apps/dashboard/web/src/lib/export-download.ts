import { teamApi } from './api';

/** Fetch an installed app's export and hand it to the browser as a `.dump.json`; the dump says whether it is masked. */
export async function downloadAppExport(teamId: string, appScopeId: string) {
  const dump = await teamApi(teamId).exportInstalledApp({ scopeId: appScopeId });
  const blob = new Blob([JSON.stringify(dump, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${dump.tenantId}__${dump.scopeId}.dump.json`;
  a.click();
  URL.revokeObjectURL(a.href);
  return dump;
}
