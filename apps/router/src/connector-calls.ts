import { WorkerEntrypoint } from 'cloudflare:workers';
import type { ConnectorCallByteStream, ConnectorCallTransportResult } from '@substrat-run/contracts';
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
