import { WorkerEntrypoint } from 'cloudflare:workers';
import { platformConnectionCall, type Env } from './worker.js';

/**
 * #4315 (`docs/rfc/source-item-presign.md` §17): the egress worker's end of the control plane's
 * `SOURCE_EGRESS` binding, through which the platform sends the calls it makes to a connection's storage
 * when it signs an upload itself. Bound by the control plane alone, and in no environment yet: until it
 * is, the control plane serves no upload. Everything it decides is `platformConnectionCall`, which the
 * node suites reach without the workers runtime.
 */
export class PlatformConnectionCalls extends WorkerEntrypoint<Env> {
  /** Send one signed request for the connection `caller` names, to its typed host only. */
  send(caller: unknown, request: Request): Promise<Response> {
    return platformConnectionCall(request, caller, this.env);
  }
}
