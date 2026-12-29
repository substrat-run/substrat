import { operationInputsOf, z } from '@substrat-run/contracts';
import { describe, expect, it } from 'vitest';
import { scheduleInputOffences } from '../src/schedule-input.js';

/** What a schedule hands its operation, held to the input the operation declares. */
describe('scheduleInputOffences', () => {
  // The map a bound module carries, made by the function that makes it.
  const inputs = operationInputsOf({
    'tick/empty': { input: z.object({}) },
    'tick/optional': { input: z.object({}), inputOptional: true },
    'tick/paged': { input: z.object({}), paged: {} },
    'tick/undeclared': {},
    'tick/needs': { input: z.object({ days: z.number() }) },
  });
  const offences = (schedule: { operation: string; input?: unknown; purge?: unknown }) =>
    scheduleInputOffences([{ manifest: { id: '@acme/tick', schedules: [schedule] }, operations: { inputs } }]);

  it.each([
    ['tick/empty', undefined, /^@acme\/tick's schedule of 'tick\/empty' hands it no input .*undefined.*; add `input: \{\}` to it$/],
    ['tick/needs', undefined, /'tick\/needs' hands it no input .*; give it an `input` the operation accepts$/],
    ['tick/needs', { days: 'two' }, /'tick\/needs' hands it an input the operation refuses \(days: .*; give it an `input` the operation accepts$/],
  ])('refuses %s handed %j', (operation, input, said) => {
    expect(offences({ operation, input })).toEqual([expect.stringMatching(said)]);
  });

  it.each([
    ['tick/empty', {}],
    ['tick/optional', undefined],
    ['tick/paged', undefined],
    ['tick/undeclared', undefined],
    ['tick/needs', { days: 2 }],
  ])('accepts %s handed %j', (operation, input) => {
    expect(offences({ operation, input })).toEqual([]);
  });

  it('leaves out a purge schedule, whose operation is handed each due row by the scope', () => {
    expect(offences({ operation: 'tick/needs', purge: { entityType: 'tick' } })).toEqual([]);
  });
});
