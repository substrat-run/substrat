import { expect, it } from 'vitest';
import { ulid } from '@substrat-run/kernel';
import { scopeId, tenantId } from '@substrat-run/contracts';
import { VerticalClient } from '../src/index.js';

/**
 * A seat reserved for the installer's address (#3202) says so with `addressReserved`, and the
 * dashboard reads it to tell an app whose installer's own sign-in claims the seat from an older app
 * that needs a claim link (#3723). The vertical has sent it since #3202; the platform's parse of the
 * seat must not drop it on the way.
 */
it("keeps a reserved seat's addressReserved through the platform's parse (#3723)", async () => {
  const seat = {
    state: 'unclaimed',
    owner: ulid(),
    firstSignIn: { open: false, until: '2026-12-01T10:15:00.000Z' },
    claimLink: null,
    addressReserved: true,
  };
  const client = new VerticalClient({
    fetch: (async () => Response.json(seat)) as typeof fetch,
    platformSecret: 'secret',
  });
  expect(await client.ownerSeat(tenantId.parse(ulid()), scopeId.parse(ulid()))).toEqual(seat);
});
