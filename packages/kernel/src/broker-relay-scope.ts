/**
 * The relay's scope ends, over a host's own doors (K-74, #3492, following #3469).
 *
 * `BrokerRelay` takes three seams, and this is each of them over the real scopes of the app whose
 * broker it is. Every one is a door the host already keeps, so what a pushed message may do in a
 * scope is decided by the same code that decides it for a pulled one:
 *
 * - **Export** (`RelayExports`): the producer scope's own export read (#1705, `readExportedEvents`),
 *   for the one row, through `exportOneVia`. The same `exports`, `readPermission`, classification,
 *   version and cascade rules decide a pushed event as decide a pulled batch.
 * - **Import** (`RelayLocal`): the receiving scope's pushed import door (`deliverPushedToPeer`).
 *   It admits the producer as a peer and runs its handlers as the pull path's door does, journals
 *   by event id in `_substrat_imports` and `_substrat_deliveries`, and leaves the producer's
 *   watermark where it is. Pushed ahead of an earlier event, it would otherwise make the pull path
 *   skip that one. The pull path then finds a pushed event journaled and counts it a duplicate.
 *   The producer is the caller the router verified (K-66's lines), never a field of the message.
 * - **Resume** (`RelayResume`): a K-62 attempt's record operation, invoked as the system of the
 *   module the target names, in the waiting scope, with the reply or the expiry
 *   (`relayResumeInput`). One idempotency key per request, so a hand-over repeated after a lost
 *   acknowledgement replays the recorded answer instead of recording twice.
 *
 * A refusal that can change is a throw, which the relay retries: a paused export, a producer the
 * receiving scope does not admit yet. A handler that fails is the scope's own dead letter, as on
 * the pull path, and the relay's delivery is done.
 */
import {
  relayEventBody,
  type ExportedBatch,
  type ExportReadInput,
  type ImportResult,
  type PushedImport,
  type RelayEnvelope,
  type RelayResumeInput,
} from '@substrat-run/contracts';
import { exportOneVia, type BrokerRelayOptions } from './broker-relay.js';

/** The doors of one app's host the relay's ends go through. Each adapter's host provides them. */
export interface RelayScopeDoors {
  /** The producer scope's export read (#1705), as the pull path reads it. */
  readExports(tenantId: string, scopeId: string, input: ExportReadInput): Promise<ExportedBatch>;
  /** The receiving scope's pushed import: journals by event id and moves no watermark. */
  importPushed(tenantId: string, scopeId: string, pushed: PushedImport): Promise<ImportResult>;
  /** Invoke `operation` as `system:<module>` in the scope, under `idempotencyKey`. */
  invokeAsSystem(input: {
    module: string;
    tenantId: string;
    scopeId: string;
    operation: string;
    input: RelayResumeInput;
    idempotencyKey: string;
  }): Promise<unknown>;
  /**
   * What the app's host code does with a request another app sent it. Absent, a request is not
   * taken: its delivery fails and is retried, and the requester's deadline ends the wait.
   */
  requests?: (envelope: RelayEnvelope) => Promise<void>;
}

/** The idempotency key a request's outcome is handed over under: one per request. */
export const relayResumeKey = (requestId: string): string => `substrat-relay-resume:${requestId}`;

/** `exports`, `local` and `resume` for a `BrokerRelay`, over one app's host. */
export function relayScopeEnds(doors: RelayScopeDoors): Pick<BrokerRelayOptions, 'exports' | 'local' | 'resume'> {
  return {
    exports: {
      // One row: the first of the type after the id just below it is the row itself.
      exportOne: exportOneVia((input) => doors.readExports(input.tenantId, input.scopeId, { ...input, limit: 1 } as ExportReadInput)),
    },
    local: {
      deliver: async (envelope) => {
        const { caller, message, target } = envelope;
        if (message.kind === 'request') {
          if (!doors.requests) throw new Error(`relay: '${target.app}' takes no requests`);
          await doors.requests(envelope);
          return;
        }
        // A reply is paired by the broker on arrival and never reaches a scope.
        if (message.kind !== 'event') throw new Error(`relay: a ${message.kind} is not delivered to a scope`);
        const body = relayEventBody.parse(message.body);
        const named = 'event' in body ? body.event.id : body.withheld.id;
        if (named !== message.id) throw new Error(`relay: message ${message.id} carries event ${named}`);
        const result = await doors.importPushed(envelope.tenantId, target.scopeId, {
          source: { vertical: caller.app, scopeId: caller.scopeId },
          events: 'event' in body ? [body.event] : [],
          withheld: 'withheld' in body ? [body.withheld] : [],
        });
        // Nothing ran and the producer may be admitted later: retried, never dropped.
        if (result.paused) throw new Error(`relay: paused: ${result.paused.reason}`);
      },
    },
    resume: {
      resume: async ({ tenantId, scopeId, requestId, target, result }) => {
        await doors.invokeAsSystem({
          module: target.module,
          tenantId,
          scopeId,
          operation: target.operation,
          input: { attemptId: target.attemptId, requestId, result } as RelayResumeInput,
          idempotencyKey: relayResumeKey(requestId),
        });
      },
    },
  };
}
