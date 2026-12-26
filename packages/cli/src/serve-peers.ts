/**
 * The local peer transport of `substrat serve` (#3378): a peer call made by a served entry, carried
 * to another served entry the way the platform carries it hosted (#1706).
 *
 * Hosted, a vertical's harness fetches `PEER_CALL_URL` and names only the TARGET. The egress worker,
 * which every dispatched `fetch` passes through, recognises the address and hands the call to the
 * router with WHO is calling: the dispatch parameters the router set (the calling vertical, its
 * scope, its declared `calls`, the chain depth). The router refuses a chain too deep or a target the
 * caller did not declare, resolves the target in the caller's tenant, and dispatches the target's
 * `/internal/vertical-invoke` behind the platform secret, where the target's own door admits the
 * peer (`peers`, the switch) or verifies the person a delegated token names (#3161).
 *
 * Locally `substrat serve` runs each entry in workerd with an outbound hook (wrangler's
 * `dev.outboundService`), the local egress: every fetch the worker makes passes through
 * {@link LocalPeerRouter.outboundFor}, bound to the one vertical that worker serves. So the caller is
 * this process's word, as it is the dispatch's hosted, and nothing in the request names it: the
 * body is the same strict `peerCallRequest`. The worker's code is the code a push uploads, on the
 * path it takes hosted; only the transport behind the reserved address is local.
 *
 * What is the same as hosted: the strict body; the depth cap and the undeclared-call refusal, in the
 * router's words and codes; a target that is not served answers as one not installed; the target's
 * `/internal/vertical-invoke`, so its peer admission, its operation allowlist, its switch and its
 * person contract's door decide what runs; the refusal relayed to the caller as egress relays it.
 * The router's two marks, too: a call made as the app is held to queries (D-90) when the run holds
 * it so, never one carrying a person's token; and an app serving a call made for a person by
 * another asks that app's install who the person is as a person question (D-96, #3436).
 *
 * What is local, and said so: there is one tenant and every entry sits on its own dev node (the same
 * ids, in its own storage), so the instance is the served one, with no binding, no ambiguity and no
 * preview to refuse; the depth is the trace's (below) rather than a dispatch parameter; and a fetch
 * from inside a Durable Object passes the hook too, where hosted it fails at the socket.
 *
 * Any other outbound fetch is held to the app's declared `substrat.outbound`, refused in the egress
 * worker's words (D-93 Q1, `local-egress.ts`), unless the run says `--any-outbound`. A redirect is
 * handed back for the worker to follow, as egress hands it back, so every hop passes here and is
 * judged. A fetch from inside a Durable Object is judged too, where hosted egress never sees one.
 */
import {
  PARENT_REQUEST_ID_HEADER,
  PEER_CALL_DEPTH_MAX,
  PEER_CLIENT_OPERATION,
  contractBindingFor,
  PEER_CALL_HOLD_HEADER,
  PEER_CALL_HOLD_QUERY,
  PLATFORM_SECRET_HEADER,
  PROBLEM_CATALOG,
  PROBLEM_CONTENT_TYPE,
  TRACEPARENT_HEADER,
  callDepthMessage,
  callsDeclares,
  errorCode,
  isPeerCallHost,
  isPublicReadLineHost,
  nextTraceparent,
  parentRequestIdOf,
  peerCallRequest,
  peerCallResponse,
  problemForStatus,
  substratError,
  toProblem,
  traceIdOf,
  namedScopeRefusedMessage,
  undeclaredCallMessage,
  type EmittedAppContracts,
  type ErrorCode,
  type Problem,
  type ScopeId,
  type TenantId,
} from '@substrat-run/contracts';
import type { AnsweredPeerCall } from './peer-recorder.js';
import { judgeLocalEgress, localPublicRead, refusalNotice, type LocalOutbound } from './local-egress.js';

/** One entry `substrat serve` runs, as the router knows a dispatched deployment. */
export interface LocalVertical {
  /** Its registry slug, `substrat.slug`. */
  slug: string;
  /** Its declared `substrat.calls`, as a push sends them: none declared is `[]`, so every call is refused. */
  calls: readonly string[];
  /** The served project's declared people master, bound to its sole install in this run. */
  peopleMaster?: string;
  /** Where its entry answers, without a trailing slash: the inner workerd origin, not the public port. */
  origin: string;
  /** The `PLATFORM_SECRET` it was started with. */
  secret: string;
  /** What its fetches are held to: its declared outbound hosts. Absent, they leave unheld (`--any-outbound`). */
  outbound?: LocalOutbound;
  /** D-89: the contracts its model offers, what a call naming one maps its member through. */
  offers?: EmittedAppContracts['offers'];
}

export interface LocalPeerRouterDeps {
  /** The dev node every served entry answers from: the caller's tenant and scope, and the target's. */
  node: { tenantId: TenantId; scopeId: ScopeId };
  /**
   * D-89: the run's contract bindings by offering app (`localContractBindings(...).to`), which a call
   * naming a contract is resolved through, as the directory resolves it through the caller's binding.
   */
  bindings?: ReadonlyMap<string, readonly { readonly vertical: string; readonly contracts: readonly string[] }[]>;
  /** The issuer the run signs in at: it stands in for the platform's, so a call to it is always sent. */
  issuer?: string;
  /** The transport to the targets and to the outside. Defaults to the runtime's `fetch`. */
  fetch?: typeof fetch;
  /**
   * D-90: mark a call made as the calling app, as the router does behind `PEER_CALLS_QUERY_ONLY`, so
   * the target's door answers only a declared query. Never a call carrying a person's token.
   */
  holdToQueries?: boolean;
  /**
   * D-83 (#3530): `--record-peers`, handed every call a target answered that was neither made for a
   * person nor a person question (D-96), so the run leaves the recording an environment with no pair is answered from
   * (`peer-recorder.ts`). Absent, nothing is recorded.
   */
  record?: (answered: AnsweredPeerCall) => void;
  log?: (line: string) => void;
}

export interface LocalPeerRouter {
  /** The outbound hook for the worker serving `slug`: every fetch it makes is handed here. */
  outboundFor(slug: string): (request: Request) => Promise<Response>;
}

/** A refusal as egress answers it: a problem document whose `error` the peer client reads. */
function problemResponse(problem: Problem): Response {
  return new Response(JSON.stringify(problem), { status: problem.status, headers: { 'content-type': PROBLEM_CONTENT_TYPE } });
}

const byCode = (code: ErrorCode, detail: string): Response => problemResponse(toProblem(substratError(code, detail)));

/** A target's refusal relayed: by its code when the catalog answers it at that status, else by the status (egress's `relayedProblem`). */
function relayed(status: number, code: string, detail: string): Response {
  const known = errorCode.safeParse(code);
  return problemResponse(
    known.success && PROBLEM_CATALOG[known.data].status === status
      ? toProblem(substratError(known.data, detail))
      : problemForStatus(status, detail),
  );
}

/** A dispatch in flight: which trace it belongs to, which vertical it reached, and how deep. */
interface InFlight {
  trace: string;
  target: string;
  depth: number;
  /** D-96 (#3436): the app whose call made for a person this dispatch carries, as the router's `serving` names it. */
  serving?: string;
}

export function localPeerRouter(verticals: readonly LocalVertical[], deps: LocalPeerRouterDeps): LocalPeerRouter {
  const doFetch = deps.fetch ?? fetch;
  const log = deps.log ?? ((line: string) => process.stdout.write(`${line}\n`));
  const served = new Map(verticals.map((v) => [v.slug, v]));
  const inFlight = new Set<InFlight>();

  /**
   * How deep in a chain of peer calls the calling request sits. Hosted, the router sets it on the
   * target's dispatch (`depth + 1`); one local worker serves every depth with one hook, so it is
   * read from the trace instead: a call carries its request's trace, the dispatch continues it, and
   * a request the router dispatched to `slug` in that trace sits one deeper than that dispatch. A
   * call with no trace is a request a person made, depth 0. Two requests of one trace in the same
   * vertical at once are counted at the deeper one, so the cap errs towards refusing.
   */
  const dispatchOf = (slug: string, trace: string | undefined): InFlight | undefined => {
    if (trace === undefined) return undefined;
    let found: InFlight | undefined;
    for (const f of inFlight) if (f.trace === trace && f.target === slug && (found === undefined || f.depth > found.depth)) found = f;
    return found;
  };

  const peerCall = async (caller: LocalVertical, request: Request): Promise<Response> => {
    const parsed = peerCallRequest.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return byCode('validation_failed', 'peer call refused: the body names a target app and an operation (#1706)');
    }
    const call = parsed.data;
    // D-89: a contract stands for the served app this caller's use of it is bound to, and its member for
    // the operation that app offers it through. A call by name is the router's `calls` gate's.
    const contract = call.contract;
    // The rule the directory applies (`contractBindingFor`), over this caller's rows of the run's bindings.
    const pick = contract === undefined
      ? null
      : contractBindingFor(
          [...(deps.bindings ?? [])].flatMap(([app, list]) =>
            list.filter((b) => b.vertical === caller.slug).map((b) => ({ vertical: app, targetScopeId: deps.node.scopeId, contracts: b.contracts }))),
          contract,
        );
    if (pick?.outcome === 'ambiguous') {
      return byCode('conflict', `this install's use of ${contract} is bound to ${pick.bound.map((b) => `'${b.vertical}'`).join(' and ')} — a call cannot pick one; serve one app offering it`);
    }
    const named = pick === null ? call.vertical! : pick.outcome === 'bound' ? pick.vertical : undefined;
    const incoming = request.headers.get(TRACEPARENT_HEADER);
    // The dispatch the calling request sits in, one hop below it, or none for a request a person made.
    const within = dispatchOf(caller.slug, traceIdOf(incoming));
    const depth = within === undefined ? 0 : within.depth + 1;
    // The router's gates, in its order and its words (`createPeerCallResolver`).
    if (depth >= PEER_CALL_DEPTH_MAX) return byCode('forbidden', callDepthMessage(depth));
    if (named === undefined) {
      return byCode(
        'not_found',
        `this install's use of ${contract} is bound to no install in this tenant — locally, serve an app offering it ` +
          `beside this one: substrat serve --peer <its directory>`,
      );
    }
    if (contract === undefined && !callsDeclares(caller.calls, named)) return byCode('forbidden', undeclaredCallMessage(caller.slug, named));
    if (named === caller.slug) return byCode('forbidden', `'${caller.slug}' cannot peer-call itself`);
    const target = served.get(named);
    if (!target) {
      return byCode(
        'not_found',
        `app '${named}' is not installed in this tenant — locally, serve it beside this one: ` +
          `substrat serve --peer <its directory>`,
      );
    }
    let operation = call.operation;
    if (contract !== undefined && operation !== PEER_CLIENT_OPERATION) {
      const offered = target.offers?.[contract]?.operations;
      const mapped = offered !== undefined && Object.hasOwn(offered, operation) ? offered[operation]?.operation : undefined;
      if (mapped === undefined) return byCode('not_found', `'${target.slug}' offers no member '${operation}' of ${contract}`);
      operation = mapped;
    }
    // D-96: each app served here has the one scope of this run, so a call may name that one alone.
    if (call.scopeId !== undefined && call.scopeId !== deps.node.scopeId) {
      return byCode('not_found', namedScopeRefusedMessage(named));
    }
    // D-96 (#3436): naming the install whose call it serves, of the app that made it, is a person question.
    // A call that itself carries a person's token is not resolved as serving, as the router has it.
    const asks = call.onBehalf === undefined && within?.serving === named && call.scopeId === deps.node.scopeId;
    // D-90: a synchronous call made as the app reads, when the run holds it so.
    const held = deps.holdToQueries === true && call.onBehalf === undefined;
    const boundHost = call.onBehalf !== undefined && target.peopleMaster === caller.slug;
    const trace = nextTraceparent(incoming);
    const parent = parentRequestIdOf(request.headers.get(PARENT_REQUEST_ID_HEADER));
    const flight: InFlight = {
      trace: trace.traceId, target: target.slug, depth,
      // D-96: only a call made for a person makes the target an app serving the caller's install.
      ...(call.onBehalf === undefined ? {} : { serving: caller.slug }),
    };
    inFlight.add(flight);
    let response: Response;
    try {
      response = await doFetch(`${target.origin}/internal/vertical-invoke`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          [PLATFORM_SECRET_HEADER]: target.secret,
          'x-substrat-vertical': target.slug,
          ...(parent ? { [PARENT_REQUEST_ID_HEADER]: parent } : {}),
          ...(held ? { [PEER_CALL_HOLD_HEADER]: PEER_CALL_HOLD_QUERY } : {}),
          [TRACEPARENT_HEADER]: trace.traceparent,
        },
        body: JSON.stringify({
          caller: {
            vertical: caller.slug,
            scope: deps.node.scopeId,
            ...(boundHost ? { personWrite: { boundHost: true } } : {}),
          },
          ...(asks ? { asks: 'person' } : {}),
          tenantId: deps.node.tenantId,
          scopeId: deps.node.scopeId,
          operation,
          ...(call.input === undefined ? {} : { input: call.input }),
          ...(call.idempotencyKey === undefined ? {} : { idempotencyKey: call.idempotencyKey }),
          // The person a call is made for, as a token only the target verifies; passed on unread.
          ...(call.onBehalf === undefined ? {} : { onBehalf: call.onBehalf }),
        }),
      });
    } catch (e) {
      log(`peer call ${caller.slug} → ${target.slug}: the entry did not answer: ${e instanceof Error ? e.message : String(e)}`);
      return byCode('unavailable', `app '${target.slug}' is installed in this tenant but its deployment did not answer. Nothing ran; retry.`);
    } finally {
      inFlight.delete(flight);
    }
    const body = (await response.json().catch(() => null)) as { result?: unknown; detail?: unknown } | null;
    if (!response.ok) {
      const detail =
        typeof body?.detail === 'string'
          ? body.detail
          : response.status === 500
            ? 'internal error'
            : `the call was refused (${response.status})`;
      log(`peer call ${caller.slug} → ${target.slug} ${operation}: ${response.status} ${detail}`);
      return relayed(response.status, 'refused', detail);
    }
    const answer = peerCallResponse.safeParse(body);
    if (!answer.success) return relayed(502, 'unavailable', 'peer target returned an invalid operation response; redeploy the target');
    const result = answer.data.result ?? null;
    // D-83: a call made for a person is never answered from a recording, so it is never recorded; nor is
    // a person question (D-96), whose answer is what that person may read, though it carries no token.
    if (deps.record && call.onBehalf === undefined && !asks) {
      deps.record({ caller: caller.slug, target: target.slug, operation, ...(call.input === undefined ? {} : { input: call.input }), result });
    }
    return Response.json({ result });
  };

  return {
    outboundFor(slug) {
      const caller = served.get(slug);
      if (!caller) throw new Error(`substrat serve: no served app '${slug}' to route outbound calls for`);
      const refused = refusalNotice((line) => log(`${slug}: ${line}`));
      return async (request) => {
        if (isPeerCallHost(new URL(request.url).hostname)) return peerCall(caller, request);
        const { method, url, body } = request;
        const headers = new Headers(request.headers);
        // `--any-outbound` lifts the declaration here as it does for any other host.
        if (isPublicReadLineHost(new URL(url).hostname)) return localPublicRead(doFetch, { method, headers, hasBody: body !== null }, caller.outbound ?? { publicRead: true });
        if (caller.outbound) {
          const verdict = judgeLocalEgress({ method, url, hasBody: body !== null }, caller.outbound, deps.issuer);
          if (!verdict.send) {
            refused(url);
            return verdict.refusal;
          }
          for (const name of verdict.dropHeaders) headers.delete(name);
        }
        return doFetch(url, { method, headers, redirect: 'manual', ...(body === null ? {} : { body, duplex: 'half' }) });
      };
    },
  };
}
