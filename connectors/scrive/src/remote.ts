import {
  CONNECTOR_CALL_PATH,
  CONNECTOR_DESCRIBE_PATH,
  connectorLandingDoor,
  connectorLandingDoorClient,
  mintConnectorCallNonce,
  type ConnectorCallResponse,
} from '@substrat-run/contracts';
import { credentialBoundFetch, type CredentialBoundFetchOptions, type FetchLike } from '@substrat-run/kernel';
import type { ScriveAttachmentDoor } from './connection.js';
import { runScriveCall } from './call.js';

/**
 * Scrive's reconcile as its own Worker script, `substrat-connector-scrive` (docs/rfc/connector-scripts.md
 * §5.1, owner decision 2026-12-08): the TEST pilot of a connector that lands through a door over the hop.
 *
 * The script serves ONE role, `reconcile`, and the platform places it here only where Scrive's
 * registration declares {@link SCRIVE_SCRIPT_ROLES}, `REMOTE_CONNECTORS` names `scrive`, the call carries
 * its ledger row (`CONNECTOR_STATE_IN_CALL`) and the router signs. Every other Scrive call (the probes,
 * the dispatch, an activity read) is served in the control plane's process, as before.
 *
 * What a reconcile is handed in process (the ledger, a door into its one scope, the attachment store)
 * arrives here in the call instead:
 *
 * - **the ledger** is the call's own `state`, the row `scriveCallState` names, and the writes are answered
 *   for the platform to apply (`runScriveCall` handed no live ledger);
 * - **the doors** are the router's signed token (`door`), through which {@link connectorLandingDoorClient}
 *   invokes `protocol/record-signature` and uploads the sealed PDF, each with a nonce of its own. A scope's
 *   refusal comes back in the words the in-process door throws, so the reconcile branches as it does there;
 * - **the credential** is held to the binding the call carries (`credentialBinding`, D-81, B16), enforced on
 *   every request. A reconcile carrying none is refused before anything is sent.
 *
 * Its door also answers what this version declares (B16), with no credential and calling nothing.
 */

// The runtime's own: this package compiles against no platform's globals.
declare const console: { warn(line: string): void };

/** The roles Scrive's own script serves: the reconcile alone. The registration declares exactly these. */
export const SCRIVE_SCRIPT_ROLES = ['reconcile'] as const;

/** What this version declares (contracts' `connectorScriptDescription`): it enforces a binding the call carries. */
const DESCRIPTION = { provider: 'scrive', credentialBinding: true } as const;

/** What the script answers: the contract's response, what it declares, or a refusal of the call itself. */
export type ScriveScriptAnswer =
  | { status: 200; body: ConnectorCallResponse }
  | { status: 200; body: typeof DESCRIPTION }
  | { status: 400 | 404 | 405; body: { error: string } };

export interface ScriveScriptDeps {
  /**
   * The script's outbound fetch: the provider's API and the platform's door
   * (`connector.substrat.internal`) both leave through it, and the dispatch's outbound policy decides
   * where it reaches. The provider half is held to the call's credential binding; the door half carries
   * no credential.
   */
  fetch: FetchLike;
  /** A landing's nonce. Contracts' `mintConnectorCallNonce` unless a caller supplies one. */
  mint?: () => string;
}

const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * The script's door: a `POST` of one reconcile to `CONNECTOR_CALL_PATH`, or a `GET` of what this version
 * declares on `CONNECTOR_DESCRIBE_PATH`. Another path is a 404 and another method a 405. A body that is
 * not a reconcile carrying the router's door and the credential's binding is a 400, with nothing sent.
 */
export async function serveScriveScriptCall(path: string, method: string, body: unknown, deps: ScriveScriptDeps): Promise<ScriveScriptAnswer> {
  if (path === CONNECTOR_DESCRIBE_PATH) {
    return method === 'GET' ? { status: 200, body: DESCRIPTION } : { status: 405, body: { error: 'what a connector script declares is a GET' } };
  }
  if (path !== CONNECTOR_CALL_PATH) return { status: 404, body: { error: `this connector script serves ${CONNECTOR_CALL_PATH} only` } };
  if (method !== 'POST') return { status: 405, body: { error: 'a connector call is a POST' } };
  if (!record(body) || body['role'] !== 'reconcile') {
    return { status: 400, body: { error: `this connector script serves ${SCRIVE_SCRIPT_ROLES.join(', ')} only` } };
  }
  const door = connectorLandingDoor.safeParse(body['door']);
  if (!door.success) return { status: 400, body: { error: 'a reconcile to this script carries the door the router signed for it (door)' } };
  // Read structurally: the contract parses it in `runScriveCall`, and the kernel's guard takes it as it is.
  const binding = body['credentialBinding'] as CredentialBoundFetchOptions['bindings'] | undefined;
  if (!record(binding)) return { status: 400, body: { error: 'a reconcile to this script carries its credential binding (credentialBinding), and this one carries none; nothing was sent (D-81)' } };
  const connection = record(body['connection']) ? body['connection'] : {};
  const secret = record(connection['secret']) ? (connection['secret'] as Record<string, string>) : {};
  const connectionId = typeof connection['id'] === 'string' ? connection['id'] : null;
  const recordId = typeof body['record'] === 'string' ? body['record'] : '';

  const landing = connectorLandingDoorClient(
    // The platform's door: no credential goes there, so it is not held to the binding, and it is no use of the provider.
    (input, init) => deps.fetch(input, init as never) as never,
    { door: door.data, record: recordId },
    deps.mint ?? mintConnectorCallNonce,
  );
  return runScriveCall(body, {
    fetch: heldToBinding(deps.fetch, secret, binding, connectionId),
    landing: {
      scope: landing.scope,
      attachments: async (): Promise<ScriveAttachmentDoor> => {
        const uploads = await landing.attachments();
        return {
          upload: async ({ body: bytes, ...file }) => {
            // A sealed PDF over the buffered bound is handed as a stream (`connectorUploadBody`), and a door takes
            // no streamed upload (§5.1). Refused here, the reconcile reports it skipped and a later pass retries.
            if (!(bytes instanceof Uint8Array)) throw new Error('the landing door takes an upload up to the buffered limit, and this one is streamed; nothing was uploaded');
            return uploads.upload({ ...file, body: bytes });
          },
        };
      },
    },
  });
}

/**
 * D-81 on the script's door: the provider's fetch, held to the binding the call carries, ENFORCING on every
 * request. A request carrying a bound value somewhere the binding does not admit is refused before it is
 * sent, and a redirect is judged hop by hop. One `credential-binding` line per refusal, in the shape the
 * control plane writes (provider, connection, field, host, method, hop; never the value or the path).
 */
function heldToBinding(fetch: FetchLike, secret: Record<string, string>, bindings: CredentialBoundFetchOptions['bindings'], connectionId: string | null): FetchLike {
  return credentialBoundFetch(fetch, {
    provider: 'scrive',
    secret,
    bindings,
    enforce: true,
    onViolation: (v) =>
      console.warn(
        JSON.stringify({ connector: 'credential-binding', provider: v.provider, connectionId, field: v.field, host: v.host, method: v.method, hop: v.hop, outcome: 'refused', admits: v.binding.hosts }),
      ),
  });
}
