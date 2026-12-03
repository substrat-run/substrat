/**
 * #3612 (plugin-listing.md §4): a listed release is admitted on the bytes the control plane
 * stores, never on a digest the push reported.
 *
 * At publish the control plane takes `bundleDigestOf` the module bytes it received and stores it on
 * the version (`bundleDigest`). A staff admission vouches for that digest, and every later upload
 * of the version (a serve in place, a new or an earlier major's own script, a rollback, an
 * environment's script) re-hashes the bytes it read back from the version's archive script and
 * compares (`bundleAdmissionOutcome`). The pushed `manifestDigest` stays what the push said.
 */
import type { VerticalBundle } from './deploy.js';
import { PLATFORM_MODULES } from './platform-entry.js';

/** The version of the encoding below. A change to it is a new prefix, never an edit. */
const BUNDLE_DIGEST_PREFIX = 'substrat-bundle/1';

const u32 = (n: number): Uint8Array => {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, n);
  return out;
};

/**
 * The sha256 (lowercase hex) of a vertical's OWN modules: every module but the ones the uploader
 * adds (`PLATFORM_MODULES`), which an archive script read back carries too and the push never sent.
 *
 * Each module is its name and its bytes, length-prefixed so no two bundles encode alike, in name
 * order. Name order rather than the order the push sent them: the runtime's read-back is its own
 * multipart, whose order is not a promise, and a module's name is unique within a script. A name
 * given twice counts once, its last bytes, as the upload's form keeps it. Content types are left
 * out on purpose: the read-back reports the runtime's own types for the same bytes.
 */
export async function bundleDigestOf(modules: VerticalBundle['modules']): Promise<string> {
  const own = new Map<string, Uint8Array>();
  for (const m of modules) if (!PLATFORM_MODULES.has(m.name)) own.set(m.name, m.content);
  const names = [...own.keys()].sort();
  const encoder = new TextEncoder();
  const parts: Uint8Array[] = [encoder.encode(BUNDLE_DIGEST_PREFIX), u32(names.length)];
  for (const name of names) {
    const nameBytes = encoder.encode(name);
    const content = own.get(name)!;
    parts.push(u32(nameBytes.byteLength), nameBytes, u32(content.byteLength), content);
  }
  const total = parts.reduce((n, p) => n + p.byteLength, 0);
  const joined = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    joined.set(p, at);
    at += p.byteLength;
  }
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', joined));
  return [...hash].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * How an upload's bytes stand against the version's admitted digest:
 * - `matched`: the bytes read back are the ones the control plane stored and staff admitted.
 * - `mismatched`: they are not. Never right, for any app.
 * - `undigested`: the version was pushed before the control plane took a digest. A listed app's
 *   such version is admitted on no bytes, and is refused listing and upload until re-pushed once
 *   the switch is on; a private app's is admitted by its owner (D-36), and goes on.
 */
export type BundleAdmissionOutcome =
  | { kind: 'matched'; digest: string }
  | { kind: 'mismatched'; digest: string; admitted: string }
  | { kind: 'undigested'; digest: string };

export async function bundleAdmissionOutcome(
  admitted: string | null | undefined,
  modules: VerticalBundle['modules'],
): Promise<BundleAdmissionOutcome> {
  const digest = await bundleDigestOf(modules);
  if (!admitted) return { kind: 'undigested', digest };
  return digest === admitted ? { kind: 'matched', digest } : { kind: 'mismatched', digest, admitted };
}

/** The `reason` on a refusal for bytes that are not the admitted ones. */
export const BUNDLE_NOT_ADMITTED_REASON = 'bundle_not_admitted';
