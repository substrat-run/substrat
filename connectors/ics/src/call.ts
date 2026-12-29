import { connectorCallFailureOf, connectorScriptCallRequest, type ConnectorCallResponse, type ConnectorScriptCallRequest } from '@substrat-run/contracts';
import { ConnectorRefusal, isConnectorRefusal, type ConnectionContext, type FetchLike, type ScopedConnectionContext } from '@substrat-run/kernel';
import { withoutAddress } from './feed-url.js';
import { ICS_LANDINGS_PER_PASS, ICS_PROVIDER, probeIcsConnection, probeIcsSecret, sweepIcsScope, type IcsCallOptions } from './index.js';

/**
 * The iCal connector over the one call contract (D-73: `connectorScriptCallRequest` →
 * `connectorCallResponse`, #3377), shaped as Shopify's `runShopifyCall`.
 *
 * {@link runIcsCall} is the connector's whole surface to the platform, one opened connection per
 * call, with nothing else of the platform handed in. The roles served:
 *
 * - `probe-candidate` and `probe`: the connect-time check and the stored connection's.
 * - `sweep`: one bound scope's poll. Its `result` is a `connectorSweepResult` (`landed`, `more`) with
 *   the scope's outcome beside it.
 *
 * Read-only, so no `dispatch`. A sweep needs two doors the caller hands in, which the contract does
 * not carry over a hop yet: the scope it lands in (`scope`) and the connection's state for that
 * scope (`state`). `sweep-connection` (#3376) would fetch a feed once for every scope bound to it,
 * and is the natural next shape; it is not served yet.
 *
 * No answer carries the address: a failure's message is cleaned of it before it is returned, and a
 * malformed call is reported by where it failed, never by its values.
 */

/** A door into the one scope a scoped call is for, opened as the connection. */
export type IcsScopeDoor = (connectionId: string, scopeId: string) => Promise<{ invoke(operation: string, input?: unknown): Promise<unknown> }>;

export interface IcsCallDeps {
  /** The fetch the feed is read through; the platform records each call made through it. */
  fetch: FetchLike;
  options?: IcsCallOptions;
  /** The scope a sweep lands in. Absent, a sweep is refused. */
  scope?: IcsScopeDoor;
  /** The connection's state for the scope a `sweep` is for. Absent, a sweep is refused. */
  state?: ConnectionContext['state'];
}

const ERROR_MAX = 600;

/**
 * The options a call's configuration names: `landingsPerPass`, how many changes one pass may land, which a
 * platform that repeats a pass in chunks sets. The address is the credential's, so it is never configuration.
 */
export function icsCallOptionsOf(config: Record<string, string> | undefined): IcsCallOptions {
  const { landingsPerPass, landingBytesPerPass, passId, ...rest } = config ?? {};
  const unknown = Object.keys(rest);
  if (unknown.length > 0) throw new Error(`unknown iCal configuration: ${unknown.join(', ')}`);
  const out: IcsCallOptions = {};
  if (landingsPerPass !== undefined) {
    const n = Number(landingsPerPass);
    if (!/^[1-9][0-9]*$/.test(landingsPerPass) || n > ICS_LANDINGS_PER_PASS) throw new Error(`iCal landingsPerPass is a whole number from 1 to ${ICS_LANDINGS_PER_PASS}`);
    out.landingsPerPass = n;
  }
  if (landingBytesPerPass !== undefined) {
    const n = Number(landingBytesPerPass);
    if (!/^[1-9][0-9]*$/.test(landingBytesPerPass) || n > 8 * 1024 * 1024) throw new Error('iCal landingBytesPerPass is a whole number from 1 to 8388608');
    out.landingBytesPerPass = n;
  }
  if (passId !== undefined) {
    if (!/^[A-Za-z0-9_-]{16,64}$/.test(passId)) throw new Error('iCal passId is 16 to 64 letters, digits, - or _');
    out.passId = passId;
  }
  return out;
}

function secretUrlOf(body: unknown): string | undefined {
  const b = body as { secret?: { url?: unknown }; connection?: { secret?: { url?: unknown } } } | null;
  const url = b?.secret?.url ?? b?.connection?.secret?.url;
  return typeof url === 'string' ? url : undefined;
}

/**
 * Serve one call. A call the contract does not admit (malformed, another provider, a role this
 * connector does not serve here) throws, and the caller reports it as its own failure. A call that
 * ran answers the contract's response: a probe's verdict and a sweep's outcome are its `result`.
 */
export async function runIcsCall(body: unknown, deps: IcsCallDeps): Promise<ConnectorCallResponse> {
  const parsed = connectorScriptCallRequest.safeParse(body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    // Where, never the values: a call carries a credential.
    throw new Error(`not a connector call: ${issue?.path.join('.') || '(root)'} ${issue?.code ?? ''}`.trim());
  }
  const req = parsed.data;
  if (req.provider !== ICS_PROVIDER) throw new Error(`this connector serves ${ICS_PROVIDER}, not ${req.provider}`);
  const served = ['probe-candidate', 'probe', ...(deps.scope && deps.state ? ['sweep'] : [])];
  if (!served.includes(req.role)) throw new Error(`${req.role} is not served by this connector here; it serves ${served.join(', ')}`);
  const options = 'config' in req && req.config !== undefined ? { ...deps.options, ...icsCallOptionsOf(req.config) } : (deps.options ?? {});

  try {
    const result = await runRole(req, options, deps);
    // State is written through the door the platform handed in, as the call runs: none in the answer.
    return { ok: true, result, state: [], uses: [] };
  } catch (e) {
    const error = withoutAddress(e instanceof Error ? e.message : String(e), secretUrlOf(body)).slice(0, ERROR_MAX) || 'the connector call failed';
    return { ok: false, refused: isConnectorRefusal(e), error, uses: [], ...connectorCallFailureOf(e) };
  }
}

async function runRole(req: ConnectorScriptCallRequest, options: IcsCallOptions, deps: IcsCallDeps): Promise<unknown> {
  if (req.role === 'probe-candidate') return probeIcsSecret(req.secret, { ...options, fetch: deps.fetch });
  if (req.role === 'probe') return probeIcsConnection({ secret: req.connection.secret, fetch: deps.fetch }, options);
  if (req.role !== 'sweep') throw new ConnectorRefusal(`${req.role} is not served by the iCal connector`);
  const outcome = await sweepIcsScope(scopedContext(req, deps), options);
  const landed = outcome.ok ? outcome.upserts + outcome.removed : 0;
  return { landed, more: outcome.ok ? !outcome.caughtUp : false, outcome };
}

function scopedContext(req: Extract<ConnectorScriptCallRequest, { role: 'sweep' }>, deps: IcsCallDeps): ScopedConnectionContext {
  const door = deps.scope!;
  const { secret, ...connection } = req.connection;
  const { scopeId, operation } = req.binding;
  const invoke = async <O>(op: string, input?: unknown): Promise<O> => (await (await door(connection.id, scopeId)).invoke(op, input)) as O;
  return {
    connection,
    secret,
    fetch: deps.fetch,
    state: deps.state!,
    scope: { tenantId: connection.tenantId, scopeId, operation, options: req.binding.options },
    land: async <O>(input: unknown) => invoke<O>(operation, input),
    invoke,
    attachments: {
      upload: async () => {
        throw new ConnectorRefusal('ics uploads no attachment');
      },
      open: async () => {
        throw new ConnectorRefusal('ics reads no attachment');
      },
    },
  };
}
