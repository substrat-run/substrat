import { tenantId as tenantIdSchema, verticalSlug } from '@substrat-run/contracts';

/**
 * D-69 (#2854): which snapshots may START in a store job, from the control plane's
 * `SNAPSHOT_STORE_JOBS` setting. Only exact `<tenant id>:<vertical slug>` pairs, comma separated, the
 * pairs the delivery-broker settings take: no `all` and no bare tenant, so the setting can name one
 * tenant's one app and nothing wider. Unset, blank or `off` is off.
 *
 * Anything else refuses the whole value, and the caller reads it as off: a typo never starts a job.
 * The setting decides starts alone. A job already started is continued, finished and read through
 * the job store whatever the setting says later, so removing a pair stops new hand-offs and strands
 * no snapshot a pair started.
 */
export const SNAPSHOT_STORE_JOBS_SETTING = 'SNAPSHOT_STORE_JOBS';

export type SnapshotStoreJobAdmission =
  | { state: 'off' }
  | { state: 'selected'; pairs: ReadonlySet<string> }
  | { state: 'refused'; reason: string };

export function snapshotStoreJobAdmission(setting: unknown): SnapshotStoreJobAdmission {
  if (setting === undefined || setting === null) return { state: 'off' };
  if (typeof setting !== 'string') return { state: 'refused', reason: 'expected a comma-separated list of <tenant id>:<vertical slug>' };
  const text = setting.trim();
  if (text === '' || text === 'off') return { state: 'off' };
  const entries = [...new Set(text.split(',').map((entry) => entry.trim()))];
  for (const entry of entries) {
    const [tenant, app, extra] = entry.split(':');
    if (extra !== undefined || app === undefined || !tenantIdSchema.safeParse(tenant).success || !verticalSlug.safeParse(app).success) {
      return { state: 'refused', reason: `expected exact <tenant id>:<vertical slug> pairs, not ${JSON.stringify(entry)}` };
    }
  }
  return { state: 'selected', pairs: new Set(entries) };
}

/** Whether a snapshot of this tenant's scope of this app may start in a job. Off and refused admit nothing. */
export const snapshotStoreJobAdmits = (admission: SnapshotStoreJobAdmission, tenantId: string, app: string): boolean =>
  admission.state === 'selected' && admission.pairs.has(`${tenantId}:${app}`);

const warned = new Set<string>();

/**
 * The `snapshotStoreJobs` option a control plane passes, read from the setting. A refused value admits
 * nothing and is warned about once per value, however often the app is built.
 */
export function snapshotStoreJobStarts(
  setting: unknown,
  warn: (message: string) => void = console.warn,
): (tenantId: string, app: string) => boolean {
  const admission = snapshotStoreJobAdmission(setting);
  if (admission.state === 'refused' && !warned.has(String(setting))) {
    warned.add(String(setting));
    warn(`${SNAPSHOT_STORE_JOBS_SETTING}: ${admission.reason}; no snapshot starts in a store job`);
  }
  return (tenantId, app) => snapshotStoreJobAdmits(admission, tenantId, app);
}
