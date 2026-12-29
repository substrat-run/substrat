import {
  SOURCE_READ_REASON,
  fileSourceRoot,
  isVerticalConnectorProvider,
  resolvedInsideRoot,
  sourceItemIdRefusal,
  sourceItemProcessRequest,
  sourceReadPresignReason,
  substratError,
  type Connection,
  type PlatformActorId,
  type ScopeId,
  type SourceItemProcessResult,
} from '@substrat-run/contracts';
import { connectionUsableBy, type ScopeHost } from '@substrat-run/kernel';
import { sourceConnectionLive } from './source-connection-live.js';
import { redeemedSourceRead, type SourceReadRelayOptions } from './source-item-presign.js';
import type { SourceProcessPrepared } from './vertical-connectors.js';

/**
 * `/internal/connections/process` (#4315, `docs/rfc/source-item-presign.md` §4.11): one task the
 * connection's connector declares, on one item at the customer's own storage, for the app's own rows
 * (text for search, a thumbnail, a preview). No link is issued: the connector reads the item inside a
 * call made for the connection, as its sweep does, and the platform lands what it answered.
 *
 * 1. **The caller, the install's cap and the proof**, as for a read link (`redeemedSourceRead`); the
 *    proof must have been minted with `audience: 'process'`.
 * 2. **The connection** is live, usable by the scope, and bound to it; its connector declares `process`
 *    with the task asked for.
 * 3. **The item id** is in the grammar before the connector is asked.
 * 4. **The connector** reads the item and answers what it read (`resolved`) and what to land.
 * 5. **The resolved item** lies under the stored binding's root (§4.5). If not, the call is refused as
 *    gone and **nothing is landed**: the connector lands nothing itself.
 * 6. **The landing** goes through the binding's own operation, in the scope's deployment, as the
 *    connection, one input at a time, as the whole-connection sweep lands. A landing that fails leaves
 *    what landed before it and settles the row `source_unreachable`.
 *
 * The read's audit row is settled once, `issued` with the resolved size, or with the reason. No
 * refusal names the item, a path or the connector's own text.
 */
export interface SourceItemProcessRelayOptions extends SourceReadRelayOptions {
  /** The binding, the declared tasks and the call of a vertical-defined connection (`verticalConnectorProcessor`). */
  processor(connection: Connection, scopeId: ScopeId): Promise<SourceProcessPrepared>;
}

export async function relaySourceItemProcess(
  host: ScopeHost,
  actor: PlatformActorId,
  body: unknown,
  options: SourceItemProcessRelayOptions,
): Promise<SourceItemProcessResult> {
  const parsed = sourceItemProcessRequest.safeParse(body);
  if (!parsed.success) throw substratError('validation_failed', `invalid process request: ${parsed.error.issues[0]?.path.join('.') || '(root)'}`);
  const input = parsed.data;
  const { scope, connection, redeemed, settle, refuse } = await redeemedSourceRead(host, actor, input, options);
  if (redeemed.audience !== 'process') return refuse(SOURCE_READ_REASON.readRefused);

  if (!sourceConnectionLive(connection) || !connectionUsableBy(scope.reach, scope.id, connection)) return refuse(SOURCE_READ_REASON.disconnected);
  if (!isVerticalConnectorProvider(connection.provider)) return refuse(SOURCE_READ_REASON.presignUnsupported);
  const prepared = await options.processor(connection, scope.id);
  if (!prepared.ok) return refuse(prepared.why === 'disconnected' ? SOURCE_READ_REASON.disconnected : SOURCE_READ_REASON.presignUnsupported);
  if (!prepared.process.tasks.includes(input.task)) return refuse(SOURCE_READ_REASON.presignUnsupported);
  if (sourceItemIdRefusal(input.itemId) !== null) return refuse(SOURCE_READ_REASON.itemGone);
  // The root is the stored binding's, never the request's.
  const root = fileSourceRoot.safeParse(prepared.binding.options.fileSourceRoot);
  if (!root.success) return refuse(SOURCE_READ_REASON.presignUnsupported);

  const ran = await prepared.run({ itemId: input.itemId, task: input.task });
  if (!ran.ok) return refuse(SOURCE_READ_REASON.unreachable);
  const answer = ran.answer;
  if (!answer.ok) return refuse(sourceReadPresignReason(answer.refused));
  if (!resolvedInsideRoot(root.data, answer.resolved, input.itemId)) return refuse(SOURCE_READ_REASON.itemGone);

  let landed = 0;
  if (answer.land.length > 0) {
    try {
      const at = await host.getConnectorScope(connection.id, scope.id, { tenantId: connection.tenantId });
      for (const landing of answer.land) {
        await at.invoke(prepared.binding.operation, landing);
        landed += 1;
      }
    } catch {
      // The operation's own refusal text may name the item; the row and the answer say only this.
      return refuse(SOURCE_READ_REASON.unreachable);
    }
  }
  await settle('issued', answer.resolved.size !== null ? { size: answer.resolved.size } : {});
  return { landed };
}
