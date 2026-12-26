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

  it("answers unavailable only for the facet's own refusal of a held method: not for one that is not held, nor for a longer message that contains it", async () => {
    const supervisor = e.OLDER_FACET_SCOPE.get(e.OLDER_FACET_SCOPE.idFromName(scopeId.parse(ulid()))) as unknown as {
      serveSigned(method: string, args: unknown[], routedUnder: number | null, proof: unknown): Promise<unknown>;
    };
    const failure = (method: string) => supervisor.serveSigned(method, [null], null, null).then(() => undefined, (err: unknown) => err as Error);
    // Missing and not held: the facet's own message comes through, as it always did.
    const plain = await failure('attachmentBytes');
    expect(errorCodeOf(plain)).not.toBe('unavailable');
    expect(plain?.message).toBe("scope facet: no forwarded method 'attachmentBytes'");
    // Held and present, failing with a message that only contains the refusal: not read as the code being older.
    const longer = await failure('takeAttachmentTextPlatform');
    expect(errorCodeOf(longer)).not.toBe('unavailable');
    expect(longer?.message).toContain("no forwarded method 'takeAttachmentTextPlatform'");
  });
});
