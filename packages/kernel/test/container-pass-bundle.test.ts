/**
 * What a container pass carries of the kernel (#3824). `substrat push` bundles each pass with everything
 * it imports, under a 5 MB cap per pass, and every byte rides the script upload. The SDK once reached
 * the contracts root for one constant, which brought every schema and zod with it: a pass that did
 * nothing bundled to about 1.1 MB. This holds a pass that does nothing to a stated budget, bundled the
 * way the CLI bundles one, so an import that drags a package root back in fails here, in its own PR.
 */
import { build } from 'esbuild';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/** The most a pass that does nothing may bundle to. About 10 KB today; a package root is about 1 MB. */
const MINIMAL_PASS_BUDGET_BYTES = 32 * 1024;

describe('a container pass bundle (#3824)', () => {
  it('a pass that does nothing stays within its budget', async () => {
    const result = await build({
      stdin: {
        contents: "import { containerPass } from './src/container-pass-sdk.ts';\nexport default containerPass(async () => ({ done: true }));\n",
        resolveDir: join(import.meta.dirname, '..'),
        loader: 'ts',
      },
      // As the CLI bundles a pass (packages/cli/src/container-passes.ts).
      bundle: true,
      platform: 'node',
      format: 'esm',
      target: 'node24',
      write: false,
      legalComments: 'none',
      logLevel: 'silent',
      metafile: true,
    });
    const bytes = result.outputFiles[0]!.text.length;
    // On a failure, name what the bundle carries, largest first, so the import that grew it is in the message.
    const inputs = Object.entries(Object.values(result.metafile.outputs)[0]!.inputs)
      .sort(([, a], [, b]) => b.bytesInOutput - a.bytesInOutput)
      .map(([path, input]) => `${input.bytesInOutput} ${path}`);
    expect(bytes, `the pass bundles to ${bytes} bytes:\n${inputs.join('\n')}`).toBeLessThanOrEqual(MINIMAL_PASS_BUDGET_BYTES);
  });
});
