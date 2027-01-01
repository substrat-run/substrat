/**
 * A credential placed in a request's JSON body (D-91, #3476), for a provider whose sign-in takes the
 * password there and nowhere else. The app writes `credentialBodyMarker(encoding)` as the value of the
 * one member its connector declares; the fence puts the credential in the marker's place.
 *
 * The body is not written anew: only the marker's own characters are replaced, so every other byte is
 * the app's. What comes of it is parsed again and compared with what was meant, so a marker spelled
 * somewhere else in the body is refused, never filled.
 *
 * A sign-in's answer could repeat what it was sent, and the app would then read the credential. So the
 * answer is read here first, and withheld when it holds the credential.
 */
import { CREDENTIAL_BODY_MAX_BYTES, credentialBodyMarker, type CredentialBodyEncoding, type CredentialJsonScheme } from '@substrat-run/contracts';

/** The most of an answer that is read to look for the credential. A sign-in's is a few kilobytes; a longer one is withheld. */
export const CREDENTIAL_ANSWER_MAX_BYTES = 1024 * 1024;
/** A shorter credential is looked for only as a whole value: inside other text it would be found by chance. */
const CONTAINED_MIN_LENGTH = 8;

const base64Of = (value: string): string => {
  let bytes = '';
  for (const b of new TextEncoder().encode(value)) bytes += String.fromCharCode(b);
  return btoa(bytes);
};
const written = (value: string, encoding: CredentialBodyEncoding): string => (encoding === 'base64' ? base64Of(value) : value);

/** A body's bytes, or null once it passes `max`. */
async function readAtMost(body: ReadableStream<Uint8Array>, max: number): Promise<Uint8Array | null> {
  const reader = body.getReader();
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
  const out = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.byteLength;
  }
  return out;
}

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The object holding the last name of `member`, or null where the body has no such member. */
function holderOf(body: unknown, member: readonly string[]): Json | null {
  let at: unknown = body;
  for (const name of member.slice(0, -1)) at = isObject(at) && Object.hasOwn(at, name) ? at[name] : null;
  return isObject(at) && Object.hasOwn(at, member.at(-1)!) ? at : null;
}

export type FilledBody = { ok: true; body: string } | { ok: false; detail: string };

/** The request's body with the credential where the marker stood, or why not, naming no value. */
export async function fillCredentialBody(request: Request, scheme: CredentialJsonScheme, value: string): Promise<FilledBody> {
  const refuse = (detail: string): FilledBody => ({ ok: false, detail });
  const type = (request.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
  if (type !== 'application/json' || request.headers.has('content-encoding')) return refuse('it goes into an application/json body that is not compressed');
  const bytes = request.body === null ? new Uint8Array() : await readAtMost(request.body, CREDENTIAL_BODY_MAX_BYTES);
  if (bytes === null) return refuse(`it goes into a body of at most ${CREDENTIAL_BODY_MAX_BYTES} bytes`);
  let text: string;
  let meant: unknown;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    meant = JSON.parse(text);
  } catch {
    return refuse('the body is not JSON');
  }
  const where = scheme.member.join('.');
  const holder = holderOf(meant, scheme.member);
  const last = scheme.member.at(-1)!;
  const encoding = scheme.encodings.find((e) => holder?.[last] === credentialBodyMarker(e));
  if (!holder || encoding === undefined) return refuse(`the body's member '${where}' does not hold the marker of an encoding the field declares (${scheme.encodings.join(', ')})`);
  const marker = JSON.stringify(credentialBodyMarker(encoding));
  const body = text.split(marker).join(JSON.stringify(written(value, encoding)));
  holder[last] = written(value, encoding);
  if (JSON.stringify(JSON.parse(body)) !== JSON.stringify(meant)) return refuse(`the marker stands somewhere else than in '${where}', or is not written as it is given`);
  return { ok: true, body };
}

/** Every string in a JSON value, names included. */
function stringsIn(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) for (const v of value) stringsIn(v, out);
  else if (isObject(value)) for (const [k, v] of Object.entries(value)) (out.push(k), stringsIn(v, out));
  return out;
}

/**
 * The answer, read whole, or null when it must be withheld: it holds the credential, or is too long to
 * be looked through. As text in any spelling an answer commonly uses, in its headers too; a JSON answer
 * also by its decoded strings, so an escape does not hide it.
 */
export async function answerWithoutCredential(response: Response, value: string): Promise<Response | null> {
  const bytes = response.body === null ? null : await readAtMost(response.body, CREDENTIAL_ANSWER_MAX_BYTES);
  if (response.body !== null && bytes === null) return null;
  const text = bytes === null ? '' : new TextDecoder().decode(bytes);
  const values = [...response.headers.values()];
  try {
    stringsIn(JSON.parse(text), values);
  } catch {
    values.push(text.trim());
  }
  const uri = encodeURIComponent(value);
  const base64 = base64Of(value);
  const spellings = [value, uri, uri.replace(/%20/g, '+'), JSON.stringify(value).slice(1, -1), base64.replace(/=+$/, ''), base64, base64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')];
  const holds = value.length < CONTAINED_MIN_LENGTH ? values.some((v) => spellings.includes(v)) : [text, ...values].some((v) => spellings.some((s) => v.includes(s)));
  if (holds) return null;
  // The runtime has decoded the body and counts it again.
  const headers = new Headers(response.headers);
  headers.delete('content-encoding');
  headers.delete('content-length');
  return new Response(bytes, { status: response.status, statusText: response.statusText, headers });
}
