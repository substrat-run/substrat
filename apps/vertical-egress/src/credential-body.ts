/**
 * A credential placed in a request's JSON body (D-91, #3476), for a provider whose sign-in takes the
 * password there and nowhere else. The app writes `credentialBodyMarker(encoding)` as the value of the
 * one member its connector declares; the fence puts the credential in the marker's place.
 *
 * The body is not written anew: only the marker's own characters are replaced, so every other byte is
 * the app's. The marker stands in the body once, or the request is refused: a second one could sit under a
 * name written twice, which parsing drops and the provider may read. What comes of it is parsed again and
 * compared with what was meant, so the one that was filled is the declared member's.
 *
 * A sign-in's answer could repeat what it was sent, and the app would then read the credential. So the
 * answer is read here first, and withheld when it holds the credential.
 */
import { CREDENTIAL_BODY_MAX_BYTES, credentialBodyMarker, type CredentialBodyEncoding, type CredentialJsonScheme } from '@substrat-run/contracts';

/** The most of an answer that is read to look for the credential. A sign-in's is a few kilobytes; a longer one is withheld. */
export const CREDENTIAL_ANSWER_MAX_BYTES = 1024 * 1024;
/** A shorter credential would be found by chance inside other text ({@link answerWithoutCredential}). */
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

const WORD_BEFORE = /[\p{L}\p{N}]$/u;
const WORD_AFTER = /^[\p{L}\p{N}]/u;
/** Whether `part` stands in `text` with no letter or digit on either side. */
function standsAlone(text: string, part: string): boolean {
  for (let at = text.indexOf(part); at !== -1; at = text.indexOf(part, at + 1)) {
    if (!WORD_BEFORE.test(text.slice(Math.max(0, at - 2), at)) && !WORD_AFTER.test(text.slice(at + part.length, at + part.length + 2))) return true;
  }
  return false;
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
  // No JSON and no form can carry it whole, and the provider would be sent something else.
  if (/\p{Surrogate}/u.test(value)) return refuse('the stored value is not valid text; type the credential in again');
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
  const parts = text.split(marker);
  const body = parts.join(JSON.stringify(written(value, encoding)));
  holder[last] = written(value, encoding);
  if (parts.length !== 2 || JSON.stringify(JSON.parse(body)) !== JSON.stringify(meant)) return refuse(`the marker stands somewhere else than in '${where}', or is not written as it is given`);
  return { ok: true, body };
}

/** Every string in a JSON value, names included. */
function stringsIn(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) for (const v of value) stringsIn(v, out);
  else if (isObject(value)) for (const [k, v] of Object.entries(value)) (out.push(k), stringsIn(v, out));
  return out;
}

const utf8 = new TextDecoder();
const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const withoutEntities = (text: string): string =>
  text.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|(amp|lt|gt|quot|apos));/gi, (whole, dec, hex, name) => {
    if (name) return ENTITIES[name.toLowerCase()]!;
    const code = dec ? Number(dec) : parseInt(hex, 16);
    return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
const withoutPercents = (text: string): string =>
  text.replace(/(?:%[0-9a-f]{2})+/gi, (run) => utf8.decode(Uint8Array.from(run.slice(1).split('%'), (h) => parseInt(h, 16))));
const SHORT_ESCAPES: Record<string, string> = { b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' };
const withoutJsonEscapes = (text: string): string =>
  text.replace(/\\(?:u([0-9a-f]{4})|(["\\/bfnrt]))/gi, (_, hex, c) => (hex ? String.fromCharCode(parseInt(hex, 16)) : (SHORT_ESCAPES[c] ?? c)));

/** A text as it stands, and with each way an answer may have escaped it undone once. */
const readings = (text: string): string[] => {
  const html = withoutEntities(text);
  return [text, html, withoutPercents(text), withoutPercents(html), withoutJsonEscapes(text)];
};

/**
 * The answer, read whole, or null when it must be withheld: it holds the credential, or is too long to
 * be looked through. The credential is looked for as it is and in base64, in the body, the headers and a
 * JSON answer's decoded strings, each also with its HTML, percent and JSON escapes undone.
 *
 * A short credential is looked for in the body only where no letter or digit touches it, and in a header
 * only as the whole value: a PIN is found by chance inside a token, a date or an age.
 */
export async function answerWithoutCredential(response: Response, value: string): Promise<Response | null> {
  const bytes = response.body === null ? null : await readAtMost(response.body, CREDENTIAL_ANSWER_MAX_BYTES);
  if (response.body !== null && bytes === null) return null;
  const text = bytes === null ? '' : utf8.decode(bytes);
  let strings: string[];
  try {
    strings = stringsIn(JSON.parse(text));
  } catch {
    strings = [text];
  }
  const inHeaders = [...response.headers.values()];
  const base64 = base64Of(value);
  const bare = base64.replace(/=+$/, '');
  const spellings = [value, value.replace(/ /g, '+'), base64, bare, bare.replace(/\+/g, '-').replace(/\//g, '_')];
  const holds =
    value.length < CONTAINED_MIN_LENGTH
      ? strings.flatMap(readings).some((t) => spellings.some((s) => standsAlone(t, s))) || inHeaders.flatMap(readings).some((t) => spellings.includes(t))
      : [text, ...strings, ...inHeaders].flatMap(readings).some((t) => spellings.some((s) => t.includes(s)));
  if (holds) return null;
  // The runtime has decoded the body and counts it again.
  const headers = new Headers(response.headers);
  headers.delete('content-encoding');
  headers.delete('content-length');
  return new Response(bytes, { status: response.status, statusText: response.statusText, headers });
}
