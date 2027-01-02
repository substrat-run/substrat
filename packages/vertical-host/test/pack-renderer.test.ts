/**
 * The packed docs renderer is the same bytes on every machine (`scripts/pack-renderer.mjs`): the platform's
 * host carries it, and is trusted by the digest of its bytes. The digest below was taken on one machine and is
 * asserted on each that runs this suite; `node:zlib` in its place gives another, by processor and system.
 * It changes only with `fflate` or the level, never with the renderer's version.
 */
import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';

const { packRenderer } = (await import(new URL('../scripts/pack-renderer.mjs', import.meta.url).href)) as { packRenderer: (bytes: Uint8Array) => Uint8Array };

/** 200 kB of words in a fixed order that does not repeat: matches near and far, as in a script. */
const input = (() => {
  const words = ['function', 'return', 'const', 'this.', '=>', '(e,t)', '{', '}', ';', 'document', 'null', '0'];
  let text = '';
  for (let seed = 1; text.length < 200_000; ) {
    seed = (seed * 48_271) % 2_147_483_647;
    text += words[seed % words.length]! + (seed % 97);
  }
  return new TextEncoder().encode(text);
})();

it('packs one input to one digest, whatever the machine', () => {
  expect(createHash('sha256').update(packRenderer(input)).digest('hex')).toBe('d587222eaccfbfbee57122a73a5b4034276dc378b646f1559e1be99b01125870');
});
