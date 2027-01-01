import { assertAllowed } from '@substrat-run/kernel';
import { expect, it } from 'vitest';
import { entryPerSourceLine } from '../../../tools/vitest/own-source-maps.mjs';
import checker from '../../../packages/kernel/src/permission-checker.ts?raw';
import alert from '../src/builder-memory-alert.ts?raw';
import { readBuilderStatuses } from '../src/builder-memory-alert.js';

/** The source line a stack's frame in `file` names. */
const lineAt = (error: unknown, file: string, source: string): string | undefined => {
  const line = new RegExp(`/${file.replaceAll('.', '\\.')}:(\\d+):`).exec((error as Error).stack ?? '')?.[1];
  return line === undefined ? undefined : source.split('\n')[Number(line) - 1];
};

// tools/vitest/own-source-maps.mjs sends the worker a smaller map for built files.
it('a stack names the line that threw, in this app and in a built package', async () => {
  const own = await readBuilderStatuses({
    accountId: 'a', apiToken: 't', script: 's', day: '2027-01-01',
    fetch: async () => new Response('no', { status: 500 }),
  }).catch((e: unknown) => e);
  expect(lineAt(own, 'src/builder-memory-alert.ts', alert)).toContain('throw new Error(`Cloudflare GraphQL Analytics failed');

  let built: unknown;
  try {
    assertAllowed({ allowed: false, checked: 'a:b' } as unknown as Parameters<typeof assertAllowed>[0]);
  } catch (e) {
    built = e;
  }
  expect(lineAt(built, 'kernel/src/permission-checker.ts', checker)).toContain('throw new PermissionDenied(');
});

it('a built line joined from several source lines keeps an entry for each', () => {
  // Columns 0, 4 and 6 of one built line come from source lines 0, 1 and 1; the next line from line 2.
  expect(entryPerSourceLine('AAAA,IACI,EAAE;AACA')).toBe('AAAA,IACI;AACE');
});
