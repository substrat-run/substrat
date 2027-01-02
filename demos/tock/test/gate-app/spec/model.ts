/** The app gate.test.ts pushes: the one operation that tries the network from a scope's facet. */
import { defineEntities, defineOperations, z } from '@substrat-run/contracts';

export const gateEntities = defineEntities({
  note: { table: 'gate_notes', fields: z.object({ id: z.string() }) },
});

export const GATE_PERMISSIONS = ['gate:try'] as const;

export const gateOperations = defineOperations(gateEntities, GATE_PERMISSIONS)({
  'gate/try': {
    summary: "Make each call from the scope's own facet, and say what it got",
    permission: 'gate:try',
    input: z.object({
      tries: z.array(
        z.object({
          url: z.string(),
          init: z.object({ method: z.string().optional(), headers: z.record(z.string(), z.string()).optional(), body: z.string().optional() }).optional(),
        }),
      ),
    }),
    output: z.object({ got: z.array(z.string()) }),
    http: { method: 'POST', path: '/scope-tries' },
    readOnly: true,
  },
});
