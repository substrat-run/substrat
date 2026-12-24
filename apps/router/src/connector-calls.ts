import { WorkerEntrypoint } from 'cloudflare:workers';
import type { ConnectorCallByteStream, ConnectorCallTransportResult, ConnectorLandingAnswer } from '@substrat-run/contracts';
import { handleConnectorLanding } from './connector-landing-door.js';
import { handleConnectorCall, handleConnectorScriptCall, handleConnectorScriptDescribe, type Env } from './worker.js';

/**
 * The connector-call entrypoint (vertical-connectors.md §6.3). Only the control plane binds it
 * (`CONNECTOR_CALLS`), so the target and its outbound hosts are the platform's. Everything it
 * decides is `handleConnectorCall`, which the router's node tests reach without the workers runtime.
 */
export class ConnectorCalls extends WorkerEntrypoint<Env> {
  /** #3368: `context` carries the call's `traceparent`; a control plane that predates it sends none. */
  call(target: unknown, request: unknown, context?: unknown): Promise<ConnectorCallTransportResult> {
    return handleConnectorCall(this.env, target, request, context);
  }

  /**
   * A first-party connector deployed as its own script (docs/rfc/connector-scripts.md). `attachments`:
   * the bytes a dispatch declares, each a byte stream, since RPC carries no other kind.
   */
  callScript(target: unknown, request: unknown, context?: unknown, attachments?: readonly ConnectorCallByteStream[]): Promise<ConnectorCallTransportResult> {
    return handleConnectorScriptCall(this.env, target, request, context, attachments);
  }

  /** B16: what a first-party connector script's version declares, asked before a credential is sent to it. */
  describeScript(target: unknown, context?: unknown): Promise<ConnectorCallTransportResult> {
    return handleConnectorScriptDescribe(this.env, target, context);
  }
}

/**
 * §5.1 (docs/rfc/connector-scripts.md): the door a connector script's reconcile lands through. Only the
 * egress worker binds it (`CONNECTOR_LANDINGS`), and hands it the dispatch's policy as `caller`; the token
 * is the envelope this router signed when it dispatched the reconcile, verified here against that caller.
 */
export class ConnectorLandings extends WorkerEntrypoint<Env> {
  land(caller: unknown, token: { envelope?: string | null; signature?: string | null }, landing: unknown, bytes?: Uint8Array): Promise<ConnectorLandingAnswer> {
    return handleConnectorLanding(this.env, caller, token, landing, bytes);
  }
}
