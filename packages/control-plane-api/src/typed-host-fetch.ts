import { typedHostRefusal } from '@substrat-run/contracts';

/**
 * The one way the platform's own code reaches a connection's typed host (D-98, #4315): the header check
 * (`source-read-headers.ts`) and the calls an upload the platform signs makes (`source-upload-s3.ts`).
 * Neither is a hosted vertical's request, so D-46's egress seam is not theirs: they leave through the
 * control plane's own `fetch`, held here to D-98's rule at the moment each request is sent.
 *
 * - The URL's host is exactly the host the caller names (the typed host, or `<bucket>.<typed host>`),
 *   on `https` port 443, a public DNS name that is not the platform's (`typedHostRefusal`, the rule the
 *   egress worker holds a typed-host request to). The platform's network refuses a private address.
 * - No redirect is followed (`redirect: 'manual'`): a redirect is a new request under D-98.
 * - One deadline covers the send AND the body read, raced here rather than trusted to the runtime's
 *   signal: a `fetch` that ignores the signal still answers `unreachable` on time.
 * - At most `maxAnswerBytes` of answer is read; `0` reads none and cancels the body.
 *
 * A failure is a class, never the runtime's error text, which can carry the URL.
 */

/** What the platform's `fetch` is handed: never a redirect followed, always a signal. */
export type TypedHostFetch = (
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string; redirect: 'manual'; signal: AbortSignal },
) => Promise<Pick<Response, 'status' | 'type' | 'headers' | 'body'>>;

export interface TypedHostSender {
  /** The platform's own fetch. */
  fetch: TypedHostFetch;
  /** The platform's own domains; none named refuses every host. */
  platformDomains: readonly string[];
}

export type TypedHostAnswer =
  | { ok: true; status: number; headers: Headers; text: string }
  /** `refused`: the URL was not sent. `redirected`: a 3xx. `too-large`: more than the cap. `unreachable`: no answer in time. */
  | { ok: false; failure: 'refused' | 'redirected' | 'too-large' | 'unreachable' };

const TIMED_OUT = Symbol('timed out');

/** Send one request to `host` under D-98's rule, bounded in time and size. */
export async function sendToTypedHost(
  sender: TypedHostSender,
  url: URL,
  init: { method: string; headers: Record<string, string>; body?: string },
  limits: { host: string; timeoutMs: number; maxAnswerBytes: number },
): Promise<TypedHostAnswer> {
  if (url.hostname.toLowerCase() !== limits.host.toLowerCase() || typedHostRefusal(url, sender.platformDomains) !== null) return { ok: false, failure: 'refused' };
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<typeof TIMED_OUT>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve(TIMED_OUT);
    }, limits.timeoutMs);
  });
  let body: ReadableStream<Uint8Array> | null = null;
  try {
    const sent = sender.fetch(url.href, { ...init, redirect: 'manual', signal: controller.signal });
    // A late answer to a request already given up on is cancelled, never read.
    sent.then((r) => (controller.signal.aborted ? r.body?.cancel().catch(() => {}) : undefined)).catch(() => {});
    const response = await Promise.race([sent, deadline]);
    if (response === TIMED_OUT) return { ok: false, failure: 'unreachable' };
    body = response.body;
    if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)) {
      await body?.cancel().catch(() => {});
      return { ok: false, failure: 'redirected' };
    }
    if (limits.maxAnswerBytes === 0) {
      await body?.cancel().catch(() => {});
      return { ok: true, status: response.status, headers: response.headers, text: '' };
    }
    const text = await Promise.race([bounded(body, limits.maxAnswerBytes, controller.signal), deadline]);
    if (text === TIMED_OUT) return { ok: false, failure: 'unreachable' };
    if (text === null) return { ok: false, failure: 'too-large' };
    return { ok: true, status: response.status, headers: response.headers, text };
  } catch {
    if (body && !body.locked) await body.cancel().catch(() => {});
    return { ok: false, failure: 'unreachable' };
  } finally {
    clearTimeout(timer);
  }
}

/** Read at most `max` bytes of `body` as UTF-8, or null when it holds more. */
async function bounded(body: ReadableStream<Uint8Array> | null, max: number, signal: AbortSignal): Promise<string | null> {
  if (!body) return '';
  const reader = body.getReader();
  // The deadline cancels the read it no longer waits for.
  signal.addEventListener('abort', () => void reader.cancel().catch(() => {}), { once: true });
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.byteLength;
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(all);
}
