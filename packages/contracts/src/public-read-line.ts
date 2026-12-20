import { publicReadRefusal } from './public-read.js';

/**
 * The public-read line (D-86, #4880): how an app's worker asks for an address to be read AS a public
 * read, whoever's host it is. The app fetches one reserved address and names the address to read in a
 * header; the egress worker reads it under the public-read rule, over https on every hop.
 *
 * Why a plain `fetch(url)` is not enough for an address a person supplied:
 *
 * - **A host the app declares is a declared request.** It may be http, carries the app's headers, has
 *   no cap and no budget, and its redirects go back to the app. A storage provider's download link on a
 *   declared host would take that path without anyone noticing. The line applies the rule to every host.
 * - **A Durable Object's request never passes the egress worker.** `*.substrat.internal` is in no DNS
 *   zone, so this one fails there instead of leaving unjudged, as a peer call does. A job run is driven
 *   from the sweeper, which is a Durable Object: a read a job needs is made from the app's worker.
 * - **A runtime trace records the address a worker fetches, its query included.** A signed link is a
 *   credential. In a header it is not part of that address.
 */

/** The one reserved host the line is addressed to. In no DNS zone, deliberately. */
export const PUBLIC_READ_LINE_HOST = 'public-read.substrat.internal';

/** The full address the line is reached at. */
export const PUBLIC_READ_LINE_URL = `https://${PUBLIC_READ_LINE_HOST}/read`;

/** Is this destination the public-read line? An exact host match, never a suffix test. */
export const isPublicReadLineHost = (hostname: string): boolean => hostname.toLowerCase() === PUBLIC_READ_LINE_HOST;

/** The header naming the address to read. The exit drops it, so no destination ever sees it. */
export const PUBLIC_READ_URL_HEADER = 'substrat-public-read-url';

/** Why `url` may not be read where only https may, or null. Names the scheme, never the address. */
export const publicReadHttpsRefusal = (url: string): string | null => {
  const { protocol } = new URL(url);
  return protocol === 'https:' ? null : `this public read is https on every hop, not ${protocol.replace(/:$/, '')}`;
};

/**
 * The address a request to the line asks to read, or why it is not one the line reads: the public-read
 * rule (`publicReadRefusal`), and https. No refusal repeats the address.
 */
export function publicReadLineTarget(
  request: { readonly method: string; readonly hasBody: boolean; readonly target: string | null },
  platformDomains: readonly string[],
): { readonly url: string } | { readonly refusal: string } {
  if (request.target === null) return { refusal: `the address to read goes in the ${PUBLIC_READ_URL_HEADER} header` };
  const refusal = publicReadRefusal({ method: request.method, url: request.target, hasBody: request.hasBody }, platformDomains) ?? publicReadHttpsRefusal(request.target);
  return refusal === null ? { url: new URL(request.target).href } : { refusal };
}

/**
 * What to `fetch` to read `url` on the line: `fetch(...publicReadLine(url, { headers: { range } }))`,
 * from the app's worker. Throws on an address that does not parse, without repeating it.
 */
export function publicReadLine(
  url: string,
  init: { readonly method?: 'GET' | 'HEAD'; readonly headers?: Readonly<Record<string, string>> } = {},
): [string, { method: 'GET' | 'HEAD'; headers: Record<string, string> }] {
  let target: string;
  try {
    target = new URL(url).href;
  } catch {
    throw new Error('a public read names an absolute https address, and this is not one');
  }
  return [PUBLIC_READ_LINE_URL, { method: init.method ?? 'GET', headers: { ...init.headers, [PUBLIC_READ_URL_HEADER]: target } }];
}
