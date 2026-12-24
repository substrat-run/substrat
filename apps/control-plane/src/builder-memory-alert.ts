import type { PlatformActorId } from '@substrat-run/contracts';
import type { HostAdmin } from '@substrat-run/kernel';

/**
 * The daily check on the builder's memory resets (#2931, step 3). Cloudflare counts every Durable Object invocation by how
 * it ended; `exceededMemory` is an object the runtime stopped for holding more than it may, and a build running in it is
 * interrupted. The issue found a steady run of them by reading the analytics by hand. Now the pass that reads a closed day into
 * the cost rollup asks for yesterday's statuses of the builder's script, and files one `builder.memory` ops-failure row for a day
 * that holds any, which the staff failure digest mails (`failure-alerts.ts`) the way a cost jump is (`cost-alerts.ts`).
 *
 * One GraphQL read a day, so a month is about 30 reads of Cloudflare's analytics, which is not billed, and about 30 reads of
 * the platform's own failure ledger. The script is named by `BUILDER_SCRIPT`, stated in each environment and defaulted nowhere
 * (a TEST plane would otherwise read production's builder): unset, nothing is asked. Counts only.
 */
export const BUILDER_MEMORY_OPERATION = 'builder.memory';

const GRAPHQL_URL = 'https://api.cloudflare.com/client/v4/graphql';

export type BuilderStatuses = Record<string, number>;

type SendFn = (url: string, init: { method: 'POST'; headers: Record<string, string>; body: string }) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

/** The day's invocations of `script`'s Durable Objects, summed per status Cloudflare ended them with. Throws on any answer that is not the dataset. */
export async function readBuilderStatuses(opts: { accountId: string; apiToken: string; script: string; day: string; fetch?: SendFn }): Promise<BuilderStatuses> {
  const send: SendFn = opts.fetch ?? ((url, init) => fetch(url, init));
  const query = `query BuilderStatuses($account: String!, $day: Date!, $script: String!) {
    viewer { accounts(filter: { accountTag: $account }) {
      rows: durableObjectsInvocationsAdaptiveGroups(limit: 100, filter: { date: $day, scriptName: $script }) { sum { requests } dimensions { status } }
    } }
  }`;
  const res = await send(GRAPHQL_URL, {
    method: 'POST',
    headers: { authorization: `Bearer ${opts.apiToken}`, 'content-type': 'application/json' },
    body: JSON.stringify({ query, variables: { account: opts.accountId, day: opts.day, script: opts.script } }),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Cloudflare GraphQL Analytics failed: HTTP ${res.status} ${text.slice(0, 200)}`);
  const body = JSON.parse(text) as {
    data?: { viewer?: { accounts?: Array<{ rows?: Array<{ sum?: { requests?: unknown }; dimensions?: { status?: unknown } }> }> } } | null;
    errors?: Array<{ message?: string }> | null;
  };
  if (body.errors && body.errors.length > 0) throw new Error(`Cloudflare GraphQL Analytics refused the read: ${String(body.errors[0]?.message ?? 'unknown error').slice(0, 200)}`);
  const rows = body.data?.viewer?.accounts?.[0]?.rows;
  if (!Array.isArray(rows)) throw new Error('Cloudflare GraphQL Analytics answered without the dataset');
  const out: BuilderStatuses = {};
  for (const r of rows) {
    const status = typeof r.dimensions?.status === 'string' ? r.dimensions.status : 'unknown';
    out[status] = (out[status] ?? 0) + (Number(r.sum?.requests) || 0);
  }
  return out;
}

/** The alert's text for `day`. */
export function builderMemoryMessageOf(statuses: BuilderStatuses, day: string): string {
  const total = Object.values(statuses).reduce((a, b) => a + b, 0);
  const threw = statuses['scriptThrewException'] ?? 0;
  return (
    `${day}: the builder's Durable Objects were stopped for memory ${statuses['exceededMemory'] ?? 0} times of ${total} invocations` +
    `${threw > 0 ? `; ${threw} more threw before answering` : ''}. A build that held one was interrupted. See Operations → Failures for the builds that stopped.`
  );
}

export interface BuilderMemoryAlertOptions {
  admin: Pick<HostAdmin, 'listOpsFailures' | 'recordOpsFailure'>;
  actor: PlatformActorId;
  /** The closed day to judge: yesterday, UTC. */
  day: string;
  /** Yesterday's statuses, or null when no builder script or Cloudflare credential is configured. */
  read: (() => Promise<BuilderStatuses>) | null;
}

export type BuilderMemoryAlertOutcome =
  | { status: 'skipped'; reason: 'not-configured' | 'already-filed' | 'none' }
  | { status: 'filed'; message: string };

/** Files one `builder.memory` row for `day` when the builder's objects were stopped for memory in it. Throws only what its read throws. */
export async function fileBuilderMemoryAlert(opts: BuilderMemoryAlertOptions): Promise<BuilderMemoryAlertOutcome> {
  if (!opts.read) return { status: 'skipped', reason: 'not-configured' };
  const filed = await opts.admin.listOpsFailures(opts.actor, { operation: BUILDER_MEMORY_OPERATION, since: `${opts.day}T00:00:00.000Z`, limit: 100 });
  if (filed.some((f) => f.message.startsWith(`${opts.day}:`))) return { status: 'skipped', reason: 'already-filed' };
  const statuses = await opts.read();
  if ((statuses['exceededMemory'] ?? 0) === 0) return { status: 'skipped', reason: 'none' };
  const message = builderMemoryMessageOf(statuses, opts.day).slice(0, 1500);
  await opts.admin.recordOpsFailure({ actor: opts.actor, operation: BUILDER_MEMORY_OPERATION, code: null, message });
  return { status: 'filed', message };
}
