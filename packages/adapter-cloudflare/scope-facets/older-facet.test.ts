/**
 * A supervisor over scope code that predates a held method: the call is refused, as unavailable (the
 * caller makes it again once the app is redeployed). Nothing in the supervisor sends the plain method
 * of that name instead.
 */
import { env } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { errorCodeOf, scopeId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import type { FixtureEnv } from './fixture/worker.js';

const e = env as unknown as FixtureEnv;

describe('scope code that predates a held method', () => {
  it('refuses the call as unavailable, to be made again once the app is redeployed', async () => {
    const s = scopeId.parse(ulid());
    const supervisor = e.OLDER_FACET_SCOPE.get(e.OLDER_FACET_SCOPE.idFromName(s)) as unknown as {
      serveSigned(method: string, args: unknown[], routedUnder: number | null, proof: unknown): Promise<unknown>;
      serveCall(method: string, args: unknown[], routedUnder: number): Promise<unknown>;
    };
    const thrown = await supervisor.serveSigned('exportAttachmentTextPlatform', [null], null, null).then(
      () => undefined,
      (err: unknown) => err,
    );
    expect(errorCodeOf(thrown)).toBe('unavailable');
    expect((thrown as Error).message).toMatch(/not served by this scope's code yet/);
    // A method every release has still runs: only a held one is refused this way.
    await expect(supervisor.serveSigned('loadMarker', [], null, null)).resolves.toBeDefined();
  });
});
