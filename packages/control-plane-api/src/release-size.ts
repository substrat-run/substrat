import { RELEASE_BYTES_MAX, RELEASE_BYTES_WARN, type PlatformActorId } from '@substrat-run/contracts';
import type { HostAdmin } from '@substrat-run/kernel';

/**
 * A hosted build's release, measured (#2931). The builder sums the bytes of the release it collects and sends the number
 * with the build's result (`sourceBuildResult.releaseBytes`); the control plane files one `builder.release-size` ops-failure
 * row, which the staff failure digest mails (`failure-alerts.ts`), when a release is over {@link RELEASE_BYTES_WARN}: half of
 * what the builder accepts. The builder decodes a release in memory several times over, so a growing one is seen here before
 * it is refused, or before a memory reset takes the build.
 *
 * Reads nothing from outside: the number rides a build that was built anyway. At most one row a day, whichever app and
 * however many builds. Bytes and a share only, never a name: an app's name is its owner's.
 */
export const RELEASE_SIZE_OPERATION = 'builder.release-size';

const mib = (bytes: number): string => (bytes / (1024 * 1024)).toFixed(1);

/** The finding's text for `day`. */
export function releaseSizeMessageOf(bytes: number, day: string): string {
  return (
    `${day}: a release built at ${mib(bytes)} MiB, ${Math.round((bytes / RELEASE_BYTES_MAX) * 100)}% of the ${mib(RELEASE_BYTES_MAX).replace(/\.0$/, '')} MiB the builder accepts. ` +
    'The builder holds each release in memory several times over, so one near the limit is the one a memory reset takes.'
  );
}

export interface ReleaseSizeFindingOptions {
  admin: Pick<HostAdmin, 'listOpsFailures'>;
  /** Files the row. Fire-and-forget at the caller: a failed write never fails the build. */
  record: (entry: { actor: PlatformActorId; operation: string; code: null; message: string }) => void;
  actor: PlatformActorId;
  /** The release's bytes, when the builder measured it. */
  bytes: number | undefined;
  now: () => number;
}

/** Files one `builder.release-size` row for today when the release is over the warning size and none is filed yet. */
export async function fileReleaseSizeFinding(opts: ReleaseSizeFindingOptions): Promise<'filed' | 'within' | 'already-filed'> {
  if (opts.bytes === undefined || opts.bytes <= RELEASE_BYTES_WARN) return 'within';
  const day = new Date(opts.now()).toISOString().slice(0, 10);
  const filed = await opts.admin.listOpsFailures(opts.actor, { operation: RELEASE_SIZE_OPERATION, since: `${day}T00:00:00.000Z`, limit: 100 });
  if (filed.some((f) => f.message.startsWith(`${day}:`))) return 'already-filed';
  opts.record({ actor: opts.actor, operation: RELEASE_SIZE_OPERATION, code: null, message: releaseSizeMessageOf(opts.bytes, day).slice(0, 1500) });
  return 'filed';
}
