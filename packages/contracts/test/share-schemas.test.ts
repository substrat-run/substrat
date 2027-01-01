import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
// @ts-expect-error a build script, without types
import { SHARED_MODULE, shareSchemas } from '../scripts/share-schemas.mjs';

const share = shareSchemas as (files: Map<string, string>) => { files: Map<string, string>; replaced: number; shared: number };
const files = (sources: Record<string, string>) => new Map(Object.entries(sources));

describe('the build makes a repeated schema expression one instance', () => {
  it('shares it across files, and leaves one that is written once', () => {
    const out = share(files({
      'a.js': `import { z } from 'zod';\nexport const a = z.object({ x: z.string().min(1), y: z.number() });\n`,
      'b.js': `import { z } from 'zod';\nexport const b = z.array(z.object({ x: z.string().min(1) })).refine((v) => v.length);\n`,
    }));
    expect(out).toMatchObject({ replaced: 2, shared: 1 });
    const name = /export const (\w+) = .*z\.string\(\)\.min\(1\)/.exec(out.files.get(SHARED_MODULE)!)![1]!;
    expect(out.files.get('a.js')).toContain(`z.object({ x: ${name}, y: z.number() })`);
    expect(out.files.get('b.js')).toContain(`z.object({ x: ${name} })`);
  });

  // Each line is written twice, so anything that could be shared would be.
  it.each([
    ['another root than z', `other.string().min(1)`],
    ['a name', `z.lazy(() => 1).and(limit)`],
    ['a name as an argument', `z.array(limit)`],
    ['a name inside an object', `z.object({ p: limit })`],
    ['a computed key', `z.object({ [limit]: 1 })`],
    ['a spread', `z.object({ ...limit })`],
    ['a computed call', `z['string']()`],
    ['a function', `z.custom((v) => v)`],
    ['a schema a function builds', `z.lazy(() => z.string().min(1))`],
    ['a caught value a reader could change', `z.catch([])`],
    ['a default with more than one level', `z.default([[]])`],
  ])('leaves %s where it is', (_what, text) => {
    const source = `import { z } from 'zod';\nexport const a = [${text}];\nexport const b = [${text}];\n`;
    expect(share(files({ 'a.js': source })).files).toEqual(files({ 'a.js': source }));
  });

  it.each([
    // The same text again: two exported schemas must stay two, and a brand answers the schema it is called on.
    ['whole declarations', `import { z } from 'zod';\nexport const a = z.string().min(1);\nexport const b = z.string().min(1);\nexport const c = z.string().min(1).brand();\n`],
    ['a declaration that is not const', `import { z } from 'zod';\nlet a = [z.string(), z.string()];\nvar b = [z.string(), z.string()];\n`],
    ['a z that is not zod’s', `import { z } from './other.js';\nexport const a = [z.string(), z.string()];\n`],
  ])('leaves %s as they are', (_what, source) => {
    expect(share(files({ 'a.js': source })).files).toEqual(files({ 'a.js': source }));
  });

  it.each(['z.registry()', 'z.object({}).parse({})'])('refuses a call it does not know: %s', (text) => {
    expect(() => share(files({ 'a.js': `import { z } from 'zod';\nexport const a = [${text}];\n` }))).toThrow(/\.(registry|parse)\(\)` is not among/);
  });

  it('refuses a nested register, whatever it registers into, and leaves a declaration that ends in one', () => {
    for (const registry of ['z.globalRegistry', 'registry', '{}']) {
      const nested = `import { z } from 'zod';\nexport const a = z.object({ x: z.string().register(${registry}, { id: 'A' }) });\n`;
      expect(() => share(files({ 'a.js': nested }))).toThrow(/`\.register\(\)` inside another expression/);
    }
    const own = `import { z } from 'zod';\nexport const a = z.object({ x: z.string() }).register(z.globalRegistry, { id: 'A' });\n`;
    expect(share(files({ 'a.js': own })).files).toEqual(files({ 'a.js': own }));
  });

  it('answers as a clean build does, whatever an earlier one left behind', () => {
    const line = (name: string, text: string) => `import { z } from 'zod';\nexport const ${name} = [${text}];\n`;
    const earlier = share(files({ 'a.js': line('a', 'z.string(), z.number()'), 'b.js': line('b', 'z.string(), z.number()') }));
    // Every file written again, one expression now only once, over the module the earlier build left.
    const fresh = { 'a.js': line('a', 'z.string(), z.number()'), 'b.js': line('b', 'z.string()') };
    const clean = share(files(fresh));
    expect(clean.shared).toBe(1);
    expect(share(files({ ...fresh, [SHARED_MODULE]: earlier.files.get(SHARED_MODULE)! })).files).toEqual(clean.files);
    // One file written again beside one that was not.
    expect(share(new Map([...clean.files, ['b.js', fresh['b.js']]])).files).toEqual(clean.files);
  });

  it('keeps every line where it was, and changes nothing when run again', () => {
    const source = `import { z } from 'zod';\nexport const a = z.object({\n  x: z\n    .string() // a note\n    .min(1),\n  y: z\n    .string()\n    .min(1),\n});\nexport const last = 1;\n`;
    const once = share(files({ 'a.js': source }));
    expect(once).toMatchObject({ replaced: 2, shared: 1 });
    expect(once.files.get(SHARED_MODULE)).toMatch(/\(\) => z \.string\(\) \.min\(1\)\)\(\)/);
    expect(once.files.get('a.js')!.split('\n').indexOf('export const last = 1;')).toBe(source.split('\n').indexOf('export const last = 1;'));
    expect(share(once.files).files).toEqual(once.files);
  });
});

const BUILT = new URL(`../dist/${SHARED_MODULE}`, import.meta.url);
it.skipIf(!existsSync(BUILT))('the built package shares schemas and nothing else', async () => {
  const shared = Object.values(await import(BUILT.href));
  expect(shared.length).toBeGreaterThan(0);
  expect(shared.filter((it) => !(it instanceof z.ZodType))).toEqual([]);
});
