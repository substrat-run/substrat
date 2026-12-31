import type { SecretBoxCanaryPreflightReport } from '@substrat-run/kernel';

/**
 * Whether the dashboard holds the key its directory's secrets were sealed under (K-74), in one word. `yes` is
 * also a directory that holds no secret yet, which takes any key. `cannot-say` is every read that did not end
 * in a verdict, so a failure is never told as `no`.
 */
export type DirectoryKeyAnswer = 'yes' | 'no' | 'cannot-say';

/**
 * Ask `preflight` (`HostAdmin.secretBoxCanaryPreflight`) and keep the word alone: no reason, no key id and
 * nothing about what was opened. Under `DASHBOARD_DIRECTORY=shared` two directories answer the host, so it is
 * not asked.
 */
export async function directoryKeyAnswer(
  env: { DASHBOARD_DIRECTORY?: string },
  preflight: () => Promise<SecretBoxCanaryPreflightReport>,
): Promise<DirectoryKeyAnswer> {
  if (env.DASHBOARD_DIRECTORY?.trim() === 'shared') return 'cannot-say';
  try {
    const report = await preflight();
    return report.keyConfigured && report.wouldSeal['adopt-oldest'] === true ? 'yes' : 'no';
  } catch (e) {
    console.error(JSON.stringify({ event: 'dashboard.directory-key.unread', detail: e instanceof Error ? e.name : 'error' }));
    return 'cannot-say';
  }
}
