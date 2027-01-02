/** The app gate.test.ts pushes: an operation that tries the network from a scope's facet, and what its connector lands. */
import { defineEntities, defineOperations, z } from '@substrat-run/contracts';

export const gateEntities = defineEntities({
  note: { table: 'gate_notes', fields: z.object({ id: z.string(), line: z.string() }) },
});

export const GATE_PERMISSIONS = ['gate:try', 'gate:land'] as const;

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
  'gate/land': {
    summary: 'Keep what the connector of this app got',
    permission: 'gate:land',
    input: z.object({ line: z.string() }),
    output: z.object({ id: z.string(), line: z.string() }),
    emits: { entity: 'note', entityIdFrom: 'id', type: 'gate.landed', schemaVersion: 1, piiClass: 'none', payload: ['id', 'line'] },
  },
  'gate/landed': {
    summary: 'What the connector landed in this scope, oldest first',
    permission: 'gate:try',
    input: z.object({}),
    output: z.object({ lines: z.array(z.string()) }),
    http: { method: 'GET', path: '/landed' },
    readOnly: true,
  },
});
