import { describe, expect, it } from 'vitest';
import { scopeId, tenantId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { resolveVerticalForScopeFor } from '../src/worker.js';

/**
 * Where a scope with no script on record runs: its app's serving script, or the `prod` version's own where the app has
 * none. Over a directory that answers each read as the case says.
 */
describe('the script an app resolves to by its slug', () => {
  const VERSION = ulid();
  const row = { slug: 'acme', serving_ref: 'acme-stable', serving_version_id: VERSION, serving_migration_tag: 'v1', serving_do_classes: '[]', earlier_majors: null };
  const reached = async (readVertical: () => Promise<unknown>) => {
    const asked: string[] = [];
    const directory = new Proxy({}, {
      get: (_, name) => async () => {
        if (typeof name !== 'string' || name === 'then') return undefined;
        asked.push(name);
        return name === 'readVertical' ? readVertical() : [];
      },
    });
    const env = {
      PLATFORM_SECRET: 'platform-value',
      DISPATCH: { get: () => ({ fetch: async () => Response.json({}) }) },
      CONTROL_PLANE: { idFromName: (n: string) => n, get: () => directory },
    };
    const scope = { tenantId: tenantId.parse(ulid()), id: scopeId.parse(ulid()), vertical: 'acme', verticalVersionId: null, servingRef: null };
    const client = await resolveVerticalForScopeFor(env as never)(scope);
    return { ref: client?.scriptRef, asked };
  };

  it('is the serving script where one is named', async () => {
    expect((await reached(async () => row)).ref).toBe('acme-stable');
  });

  it.each([
    ['an app that is served from none', { ...row, serving_ref: null }],
    ['a slug no app is registered under', null],
  ])('is looked for among the channels for %s', async (_, answer) => {
    const { ref, asked } = await reached(async () => answer);
    expect(ref).toBeUndefined();
    expect(asked.some((name) => /channel/i.test(name))).toBe(true);
  });

  it('is not guessed when the directory could not say, though its next read answers', async () => {
    let reads = 0;
    await expect(reached(async () => {
      if (reads++ === 0) throw new Error('directory unavailable');
      return row;
    })).rejects.toThrow(/directory unavailable/);
  });
});
