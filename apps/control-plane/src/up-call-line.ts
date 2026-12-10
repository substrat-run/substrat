/**
 * The up-call line (K-58 step 7, W3): one `{ substrat: 'up-call' }` line in the control plane's Workers
 * Logs for every call a credential-gated route let in, saying which family it was (`WIRE_UP_CALLS`),
 * how it was let in, and which script serves the scope it names.
 *
 * The capability record's `upCalls` is a reading of route text, so a bundle that still carries a
 * deprecated export counts as calling it whether it does or not, and a Durable Object that calls up
 * counts the same as one that never runs. The withdrawal of the shared credential needs what
 * arrives: per family and per serving script, how many calls came in on the credential. These lines
 * are that, and the wire readiness report reads them (`readWireUpCallCounts` in control-plane-api's
 * `wire-readiness.ts`, through `wireUpCallCounts` in `cf-observability.ts`).
 *
 * - `admitted`: `credential` (the shared value), `per-deployment` (Q10's own value, with the script
 *   holding it), or `proof` (the egress gateway's caller, no credential: #3374 (d)(2)).
 * - `origin`: `binding` for a request whose URL names no public host (a service binding's
 *   placeholder, as the router's drain kick sends), else `public`. The router's kick is the
 *   platform's own call, not an app's, so a reader leaves `binding` out of an app's count.
 * - `vertical` and `deploymentRef`: the script that serves the named scope, read from the directory
 *   after the answer (`waitUntil`), at most once a minute per scope per isolate, and `null` when the
 *   scope names none. A `per-deployment` call names its holder, which needs no read; a credential
 *   call over a `binding` is the platform's, and is not attributed. A `proof` call is an app's
 *   whatever its origin (the egress gateway is an entrypoint too).
 *
 * Counting only: it never decides a call, and a lookup that fails writes the line unattributed.
 */
import { WIRE_UP_CALLS, type WireUpCall } from '@substrat-run/contracts';
import type { DeploymentScript, DeploymentValues, PlatformCallAdmission } from './relay-caller.js';

/** The family a route path belongs to, from the table the uploader reads route text with. */
const FAMILY_OF: ReadonlyMap<string, WireUpCall> = new Map(
  (Object.entries(WIRE_UP_CALLS) as [WireUpCall, readonly string[]][]).flatMap(([family, paths]) => paths.map((p) => [p, family] as const)),
);

/** The family of a route path, or `null` for a path the table does not list (still written, so it shows). */
export function upCallFamilyOf(pathname: string): WireUpCall | null {
  return FAMILY_OF.get(pathname) ?? null;
}

/** One line, as written. */
export interface UpCallLine {
  readonly substrat: 'up-call';
  readonly family: WireUpCall | null;
  readonly path: string;
  readonly admitted: 'credential' | 'per-deployment' | 'proof';
  readonly origin: 'public' | 'binding';
  readonly vertical: string | null;
  readonly deploymentRef: string | null;
}

/** How long one isolate keeps a scope's serving script, and how many it keeps. */
const SERVING_FOR_MS = 60_000;
const SERVING_MAX = 1_000;
const serving = new Map<string, { readonly until: number; readonly script: Promise<DeploymentScript | undefined> }>();

function servingScriptOf(values: DeploymentValues, named: { tenantId: string; scopeId: string }, nowMs: number): Promise<DeploymentScript | undefined> {
  const key = `${named.tenantId}/${named.scopeId}`;
  const kept = serving.get(key);
  if (kept && kept.until > nowMs) return kept.script;
  if (serving.size >= SERVING_MAX) serving.clear();
  const script = values.servingScript(named).catch(() => undefined);
  serving.set(key, { until: nowMs + SERVING_FOR_MS, script });
  return script;
}

/**
 * The line for one admitted call, or `undefined` for a refusal (the refusal is the route's to answer,
 * and the wire lines count those). Async only for the serving script's read: run it after the answer.
 */
export async function upCallLineOf(
  request: Request,
  admission: PlatformCallAdmission,
  named: { tenantId: string; scopeId: string },
  values: DeploymentValues,
  nowMs: number = Date.now(),
): Promise<UpCallLine | undefined> {
  if ('refusal' in admission) return undefined;
  const url = new URL(request.url);
  // A public origin is a hostname with a dot in it; a service binding's placeholder (`control-plane`)
  // has none. Only for counting: it authorizes nothing.
  const origin = url.hostname.includes('.') ? 'public' : 'binding';
  const script =
    admission.admitted === 'per-deployment'
      ? admission.holder
      : admission.admitted === 'credential' && origin === 'binding'
        ? undefined
        : await servingScriptOf(values, named, nowMs);
  return {
    substrat: 'up-call',
    family: upCallFamilyOf(url.pathname),
    path: url.pathname,
    admitted: admission.admitted,
    origin,
    vertical: script?.vertical ?? (admission.admitted === 'proof' ? admission.caller.vertical : null),
    deploymentRef: script?.deploymentRef ?? null,
  };
}

/** Write the line for an admitted call, never throwing: counting must not fail what it counts. */
export async function writeUpCallLine(
  request: Request,
  admission: PlatformCallAdmission,
  named: { tenantId: string; scopeId: string },
  values: DeploymentValues,
  log: (line: string) => void = console.log,
): Promise<void> {
  try {
    const line = await upCallLineOf(request, admission, named, values);
    if (line) log(JSON.stringify(line));
  } catch {
    // An unreadable URL cannot reach a route; nothing to count.
  }
}
