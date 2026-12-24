/**
 * The sha256 that names a store driver release (D-63, D-65), in a module of its own with no imports, so
 * the store supervisor (D-70) can hash the bytes it is about to load without bundling the deploy schemas.
 * `deploy.ts` re-exports it.
 */

/** The domain tag a release digest starts with. Another framing is another tag, and every release uploaded and approved again. */
export const STORE_RELEASE_DIGEST_TAG = 'substrat.store-release/v1';

/** A name inside a release digest: printable ASCII, no space, so no NUL and no encoding choice. */
const RELEASE_DIGEST_NAME = /^[\x21-\x7e]+$/;

/**
 * The sha256 that names a store driver's release (D-63, D-65), as lowercase hex. It covers everything
 * that decides what runs, apart from the class its approval names: the module the platform's
 * entry imports, and every module's name and bytes, a vendored `python_modules/` file included.
 * Framed as {@link STORE_RELEASE_DIGEST_TAG}
 * and one zero byte, the entry's name and one zero byte, then each module in name order: its
 * name, one zero byte, its length as an unsigned 64-bit big-endian integer, then its exact bytes.
 * A vendored `python_modules/` module is a module, so its name and bytes are covered the same way.
 *
 * The framing is what makes the digest name one release, so its preconditions are held here,
 * not left to a caller: every name (the entry's included) is non-empty printable ASCII without
 * a space. A NUL would let one name absorb the next module's frame, and a lone surrogate encodes
 * to the same bytes as U+FFFD, so either would let two releases share a digest. ASCII also makes
 * the sort below (UTF-16 code units) the byte order, so a digest computed outside JavaScript agrees.
 * A module named twice is refused, and so is an entry that is not one of the modules.
 */
export async function storeDriverReleaseDigest(release: {
  readonly entry: string;
  readonly modules: readonly { readonly name: string; readonly content: Uint8Array }[];
}, makeDigest?: () => { update(chunk: Uint8Array): void | Promise<void>; hex(): Promise<string> }): Promise<string> {
  const encode = (name: string) => {
    if (!RELEASE_DIGEST_NAME.test(name)) {
      throw new Error(`a release name must be printable ASCII without spaces: ${JSON.stringify(name)}`);
    }
    return new TextEncoder().encode(name);
  };
  const zero = new Uint8Array([0]);
  const parts: Uint8Array[] = [encode(STORE_RELEASE_DIGEST_TAG), zero, encode(release.entry), zero];
  if (!release.modules.some((module) => module.name === release.entry)) {
    throw new Error(`a release's entry '${release.entry}' is not one of its modules`);
  }
  const sorted = [...release.modules].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const [i, module] of sorted.entries()) {
    if (i > 0 && sorted[i - 1]!.name === module.name) throw new Error(`a release ships '${module.name}' twice`);
    const name = encode(module.name);
    const length = new Uint8Array(8);
    new DataView(length.buffer).setBigUint64(0, BigInt(module.content.byteLength));
    parts.push(name, zero, length, module.content);
  }
  if (makeDigest) {
    const digest = makeDigest();
    for (const part of parts) await digest.update(part);
    return digest.hex();
  }
  const framed = new Uint8Array(parts.reduce((n, part) => n + part.byteLength, 0));
  let offset = 0;
  for (const part of parts) {
    framed.set(part, offset);
    offset += part.byteLength;
  }
  const hash = await crypto.subtle.digest('SHA-256', framed);
  return [...new Uint8Array(hash)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}
