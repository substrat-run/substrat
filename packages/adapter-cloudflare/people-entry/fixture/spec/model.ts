/** The fixture's declared surface: one read, which answers a person's name as the platform's copy holds it (K-63). */
import { defineEntities, defineOperations, personProfile, z } from '@substrat-run/contracts';

export const fixtureEntities = defineEntities({});

export const FIXTURE_PERMISSIONS = ['people:read'] as const;

export const fixtureOperations = defineOperations(fixtureEntities, FIXTURE_PERMISSIONS)({
  'people-fixture/who': {
    summary: "Read a person's name and address",
    permission: 'people:read',
    input: z.object({ principal: z.string() }),
    output: z.object({ profile: personProfile.nullable() }),
  },
});
