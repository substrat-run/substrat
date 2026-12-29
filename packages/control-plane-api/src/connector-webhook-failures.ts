import {
  CONNECTOR_WEBHOOK_FILED_MAX,
  VERTICAL_CONNECTOR_WEBHOOK_SEEN_KEY,
  connectorWebhookSeen,
  errorCode,
  instant,
  scopeId as scopeIdSchema,
  type Connection,
  type ConnectorWebhookFiled,
  type ConnectorWebhookSeen,
} from '@substrat-run/contracts';
import { ulid, withheldOpsFailure, withheldStaffFailure } from '@substrat-run/kernel';
import { failureFacts, type FailureFacts } from './failure-facts.js';
import type { VerticalConnectorDeps, WebhookNoted } from './vertical-connectors.js';

/** A failure that goes on unbroken is filed again after this long. */
export const DELIVERY_FAILURE_REFILE_MS = 7 * 24 * 60 * 60_000;
/** The least time between two filings of one failure, also when a delivery that worked came between them. */
export const DELIVERY_FAILURE_MIN_MS = 60 * 60_000;

type Kind = FailureFacts & { scopeId: string };
const sameKind = (a: Kind, b: Kind) => a.scopeId === b.scopeId && a.status === b.status && a.type === b.type && a.code === b.code;

/**
 * What one delivery's outcome does to the failures already filed: the list to keep and the failures to
 * file now, or null when nothing changes. A delivery that worked in a scope clears that scope's, which
 * from then on hold a repeat for {@link DELIVERY_FAILURE_MIN_MS} and not {@link DELIVERY_FAILURE_REFILE_MS}.
 *
 * The list is bounded, so a provider with ever new codes cannot grow it: once full, the oldest makes
 * room, and a kind it does not hold (new, or pushed out earlier) is filed only when nothing was filed
 * for the connection within {@link DELIVERY_FAILURE_MIN_MS}.
 */
export function judgeDelivery(filed: readonly ConnectorWebhookFiled[], noted: WebhookNoted, now: number): { filed: ConnectorWebhookFiled[]; due: Kind[] } | null {
  const age = (f: ConnectorWebhookFiled) => now - Date.parse(f.at);
  let kept = filed.filter((f) => age(f) < (f.cleared ? DELIVERY_FAILURE_MIN_MS : DELIVERY_FAILURE_REFILE_MS));
  const failing = new Set(noted.failures.map((f) => f.scopeId));
  const worked = new Set(noted.worked.filter((s) => !failing.has(s)));
  let changed = false;
  kept = kept.map((f) => {
    if (f.cleared || !worked.has(f.scopeId)) return f;
    changed = true;
    return { ...f, cleared: true as const };
  });
  const due: Kind[] = [];
  for (const kind of noted.failures) {
    if (kept.some((f) => sameKind(f, kind))) continue;
    if (kept.length >= CONNECTOR_WEBHOOK_FILED_MAX) {
      if (kept.some((f) => age(f) < DELIVERY_FAILURE_MIN_MS)) continue;
      kept = kept.slice(1);
    }
    // Appended, so the list stays oldest first.
    kept = [...kept, { ...kind, at: instant.parse(new Date(now).toISOString()) }];
    due.push(kind);
  }
  return changed || due.length > 0 ? { filed: kept, due } : null;
}

/** Change the connection's one webhook value by compare-and-set, from `stored` when the caller holds it; what `change` answered once written, or null when it changed nothing. */
async function changeSeen<T extends { filed: ConnectorWebhookFiled[] }>(
  deps: Pick<VerticalConnectorDeps, 'host'>,
  connection: Connection,
  stored: ConnectorWebhookSeen | null,
  change: (filed: readonly ConnectorWebhookFiled[]) => T | null,
): Promise<T | null> {
  const of = { tenantId: connection.tenantId };
  for (let attempt = 0; attempt < 5; attempt++) {
    const held: unknown = attempt === 0 && stored ? stored : await deps.host.admin.getConnectorState(connection.id, VERTICAL_CONNECTOR_WEBHOOK_SEEN_KEY, of);
    const seen = connectorWebhookSeen.safeParse(held).data ?? { ids: [] };
    const changed = change(seen.filed ?? []);
    if (!changed) return null;
    if (await deps.host.admin.swapConnectorState(connection.id, VERTICAL_CONNECTOR_WEBHOOK_SEEN_KEY, held, { ...seen, filed: changed.filed }, of)) return changed;
  }
  return null; // other deliveries kept winning the value: the next one judges again
}

/**
 * File a delivery's failures for staff as a connector sweep's are (platform-sweep.ts): one in a scope is
 * a pair, the tenant's row with the platform's sentence and staff's under the same reference; one of the
 * whole call is staff's alone. The rows say status, type and code, never the app's or the provider's words.
 *
 * `stored` is the value the delivery was remembered in, so a delivery with nothing to file and nothing
 * to clear reads and writes nothing here. A delivery that worked and was remembered before another's
 * failure was filed does not clear it; the next one does. Never throws: the delivery is not sunk by its reporter.
 */
export async function fileDeliveryOutcome(deps: Pick<VerticalConnectorDeps, 'host' | 'actor' | 'now'>, connection: Connection, stored: ConnectorWebhookSeen, noted: WebhookNoted): Promise<void> {
  try {
    const now = Date.parse(deps.now());
    const judged = await changeSeen(deps, connection, stored, (filed) => judgeDelivery(filed, noted, now));
    for (const kind of judged?.due ?? []) {
      try {
        await fileOne(deps, connection, kind);
      } catch (err) {
        console.error('webhook-failure record failed', { connectionId: connection.id, ...failureFacts(err) });
        // Not filed, so not remembered as filed: the next delivery that fails so files it.
        await changeSeen(deps, connection, null, (filed) => ({ filed: filed.filter((f) => !sameKind(f, kind)) }));
      }
    }
  } catch (err) {
    console.error('webhook-failure record failed', { connectionId: connection.id, ...failureFacts(err) });
  }
}

async function fileOne(deps: Pick<VerticalConnectorDeps, 'host' | 'actor'>, connection: Connection, kind: Kind): Promise<void> {
  const { tenantId, vertical, provider } = connection;
  const entry = { actor: deps.actor, operation: `webhook.connector:${provider}`, stage: 'webhook', vertical, status: kind.status, code: errorCode.safeParse(kind.code).data ?? null };
  const said = `status ${kind.status ?? 'none'}, type ${kind.type}, code ${kind.code ?? 'none'}`;
  const opening = `connection ${connection.id} of tenant ${tenantId}: `;
  const scope = scopeIdSchema.safeParse(kind.scopeId);
  await deps.host.admin.recordOpsFailure(
    scope.success
      ? withheldOpsFailure(
          { ...entry, tenantId, scopeId: scope.data },
          said,
          (reference) => `a delivery from ${provider} did not land in this app (reference ${reference})`,
          undefined,
          `${opening}scope ${scope.data}: `,
        )
      : withheldStaffFailure(entry, said, ulid(), opening),
  );
}
