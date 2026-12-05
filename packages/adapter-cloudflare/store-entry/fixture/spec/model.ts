/**
 * The fixture's declared surface: one operation, the mint a store call needs (K-64, #3378).
 *
 * It has no `http`, so no route of the entry's reaches it from a request: the routes module calls
 * it, through the door, with the binding and the store operation it chose. The keys follow the
 * store-proof fixture in contract-tests (`sp:call`, and `sp:other` for the operation nobody
 * holds), which this file cannot import: the push reads the permission module outside any test
 * runner, and contract-tests loads vitest.
 */
import { defineEntities, defineOperations, z } from '@substrat-run/contracts';

export const fixtureEntities = defineEntities({});

export const FIXTURE_PERMISSIONS = ['sp:call', 'sp:other'] as const;

export const fixtureOperations = defineOperations(fixtureEntities, FIXTURE_PERMISSIONS)({
  'fixture/mint': {
    summary: 'Mint a one-use proof for one call on a scope store',
    permission: 'sp:call',
    // `note` is never needed by the mint. It is there to be looked for: no answer or log line may carry it.
    input: z.object({ binding: z.string(), operation: z.string(), note: z.string() }),
    output: z.object({ proof: z.string(), binding: z.string(), operation: z.string(), expiresAt: z.string() }),
  },
});
