/**
 * An app's own outbound `fetch` in a local run, held to the hosts it declares (D-93 Q1): the egress
 * worker's decision (`apps/vertical-egress`, D-46), with its matcher and its refusal, so a call the
 * platform would refuse is refused here too. `substrat dev` wraps the app process's `fetch` with it
 * (`dev-egress-preload.ts`); `substrat serve` asks it in the hook every fetch of the served worker
 * passes (`serve-peers.ts`).
 *
 * What is sent without asking the declaration, because hosted it is not the declaration's to ask:
 * - the platform's own hosts (`*.substrat.run`), which egress hands to the router;
 * - this machine (`localhost`, `127.*`, `::1`), where the dev issuer, the model relay and an app
 *   beside this one answer in the platform's place;
 * - the sign-in issuer the run was pointed at, which stands in for the platform's.
 *
 * A version that declares `substrat.publicRead` may also read any public host (D-86), judged by the
 * rule the platform judges it by and sent without credentials. The platform's own limits on it (the
 * size cap, the budget) are not run here, nor is the switch the platform holds it behind.
 */
import {
  DEFAULT_PLATFORM_BASE_DOMAIN,
  PUBLIC_READ_DROPPED_REQUEST_HEADERS,
  PUBLIC_READ_MAX_REDIRECTS,
  PUBLIC_READ_URL_HEADER,
  isPlatformHost,
  isPublicReadLineHost,
  matchesOutboundHost,
  publicReadLineTarget,
  publicReadRedirect,
  publicReadRefusal,
  undeclaredOutboundRefusal,
} from '@substrat-run/contracts';

/** What an app declares of its outbound surface, as a push would send it. */
export interface LocalOutbound {
  /** The slug a refusal names, `null` when the project declares none. */
  slug: string | null;
  /** `substrat.outbound`; empty refuses every third-party host, which is what a push of none does. */
  hosts: readonly string[];
  /** Whether it declares `substrat.publicRead`. */
  publicRead: boolean;
}

export type LocalEgressVerdict = { send: true; dropHeaders: readonly string[] } | { send: false; refusal: Response };

const SEND: LocalEgressVerdict = { send: true, dropHeaders: [] };

const isThisMachine = (host: string): boolean =>
  host === 'localhost' || host.endsWith('.localhost') || host === '[::1]' || host === '0.0.0.0' || /^127(\.\d+){3}$/.test(host);

/** The host of an issuer address, or none when it is unset or is not one. */
function hostOf(address: string | undefined): string | undefined {
  try {
    return address === undefined ? undefined : new URL(address).hostname.toLowerCase();
  } catch {
    return undefined;
  }
}

export function judgeLocalEgress(
  request: { method: string; url: string; hasBody: boolean },
  outbound: LocalOutbound,
  issuer: string | undefined,
): LocalEgressVerdict {
  const url = new URL(request.url);
  // `data:` and the like never leave the process.
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return SEND;
  const host = url.hostname.toLowerCase();
  if (isThisMachine(host) || isPlatformHost(host, [DEFAULT_PLATFORM_BASE_DOMAIN]) || host === hostOf(issuer)) return SEND;
  if (matchesOutboundHost(host, outbound.hosts)) return SEND;
  if (outbound.publicRead && publicReadRefusal(request, [DEFAULT_PLATFORM_BASE_DOMAIN]) === null) {
    return { send: true, dropHeaders: PUBLIC_READ_DROPPED_REQUEST_HEADERS };
  }
  return { send: false, refusal: undeclaredOutboundRefusal(host, outbound.slug) };
}

/**
 * A read on the public-read line (contracts' `public-read-line.ts`), answered as the egress worker
 * answers it: the address in the header, judged and sent without credentials, each redirect judged
 * before it is followed.
 */
export async function localPublicRead(
  send: typeof fetch,
  request: { method: string; headers: Headers; hasBody: boolean },
  outbound: Pick<LocalOutbound, 'publicRead'>,
): Promise<Response> {
  const refuse = (detail: string) =>
    new Response(JSON.stringify({ type: 'about:blank', title: 'Forbidden', status: 403, detail }), {
      status: 403,
      headers: { 'content-type': 'application/problem+json', 'x-substrat-egress': 'refused' },
    });
  if (!outbound.publicRead) return refuse('this app declares no public read: add package.json substrat.publicRead (D-86)');
  const headers = new Headers(request.headers);
  for (const name of [...PUBLIC_READ_DROPPED_REQUEST_HEADERS, PUBLIC_READ_URL_HEADER]) headers.delete(name);
  let target = request.headers.get(PUBLIC_READ_URL_HEADER);
  for (let redirects = 0; ; redirects++) {
    const judged = publicReadLineTarget({ method: request.method, hasBody: request.hasBody, target }, [DEFAULT_PLATFORM_BASE_DOMAIN]);
    if ('refusal' in judged) return refuse(`this is not a public read: ${judged.refusal} (D-86)`);
    const answer = await send(judged.url, { method: request.method, headers, redirect: 'manual' });
    const next = publicReadRedirect({ status: answer.status, location: answer.headers.get('location') }, judged.url);
    if (next === null) return answer;
    await answer.body?.cancel();
    if ('refusal' in next) return refuse(next.refusal);
    if (redirects === PUBLIC_READ_MAX_REDIRECTS) return refuse(`a public read follows at most ${PUBLIC_READ_MAX_REDIRECTS} redirects`);
    target = next.url;
  }
}

/** The line a refusal prints, once per host: an app that swallows a 403 would otherwise say nothing. */
export function refusalNotice(log: (line: string) => void): (url: string) => void {
  const told = new Set<string>();
  return (url) => {
    const host = new URL(url).hostname.toLowerCase();
    if (told.has(host)) return;
    told.add(host);
    log(
      `outbound refused: '${host}' is not in package.json substrat.outbound, and the platform would refuse it too. ` +
        `Add "${host}" there, or run with --any-outbound to send it in this session.`,
    );
  };
}

/**
 * `send`, held to `outbound`. A redirect is followed by the runtime, so the address an answer came
 * from is judged as well: one that ended at an undeclared host is refused, as the platform refuses
 * that hop. The hop itself has been sent by then, and a host passed on the way is not seen.
 */
export function heldFetch(
  send: typeof fetch,
  outbound: LocalOutbound,
  issuer: () => string | undefined,
  refused: (url: string) => void,
): typeof fetch {
  return async (input, init) => {
    const from = typeof input === 'object' && 'url' in input ? input : undefined;
    const address = from?.url ?? String(input);
    // An address that does not parse is the runtime's to refuse, in its own words.
    if (!URL.canParse(address)) return send(input, init);
    const method = init?.method ?? from?.method ?? 'GET';
    const hasBody = (init?.body ?? from?.body ?? null) !== null;
    if (isPublicReadLineHost(new URL(address).hostname)) {
      return localPublicRead(send, { method, headers: new Headers(init?.headers ?? from?.headers), hasBody }, outbound);
    }
    const verdict = judgeLocalEgress({ method, url: address, hasBody }, outbound, issuer());
    if (!verdict.send) {
      refused(address);
      return verdict.refusal;
    }
    let options = init;
    if (verdict.dropHeaders.length > 0) {
      const headers = new Headers(init?.headers ?? from?.headers);
      for (const name of verdict.dropHeaders) headers.delete(name);
      options = { ...init, headers };
    }
    const answer = await send(input, options);
    if (!answer.redirected) return answer;
    const landed = judgeLocalEgress({ method: 'GET', url: answer.url, hasBody: false }, outbound, issuer());
    if (landed.send) return answer;
    await answer.body?.cancel();
    refused(answer.url);
    return landed.refusal;
  };
}
