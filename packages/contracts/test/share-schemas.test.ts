import { describe, expect, it } from 'vitest';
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

  it('leaves what names something else, is built in a function, or is a declaration of its own', () => {
    const source = [
      `import { z } from 'zod';`,
      `export const a = z.string().min(1);`,
      // The same text again: two exported schemas must stay two, and a brand answers the schema it is called on.
      `export const b = z.string().min(1);`,
      `export const c = z.string().min(1).brand();`,
      `export const d = z.object({ p: limit.optional(), q: z.lazy(() => z.string().min(1)) });`,
      `export const e = z.object({ p: limit.optional(), q: z.lazy(() => z.string().min(1)) });`,
    ].join('\n');
    const out = share(files({ 'a.js': source }));
    expect(out).toMatchObject({ replaced: 0, shared: 0 });
    expect(out.files.get('a.js')).toBe(source);
  });

  it('keeps every line where it was, and changes nothing when run again', () => {
    const source = `import { z } from 'zod';\nexport const a = z.object({\n  x: z\n    .string() // a note\n    .min(1),\n  y: z\n    .string()\n    .min(1),\n});\nexport const last = 1;\n`;
    const once = share(files({ 'a.js': source }));
    expect(once).toMatchObject({ replaced: 2, shared: 1 });
    expect(once.files.get(SHARED_MODULE)).not.toContain('a note');
    expect(once.files.get('a.js')!.split('\n').indexOf('export const last = 1;')).toBe(source.split('\n').indexOf('export const last = 1;'));
    expect(share(once.files).files).toEqual(once.files);
  });
});
