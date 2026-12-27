import { regionUnsupportedOf } from '@substrat-run/contracts';
import { expect, it } from 'vitest';

const registry = (key: string, rows: unknown) => JSON.stringify({ declaredEvents: [], registry: { [key]: rows } });
const row = { type: 'order.placed', schemaVersion: 1, readPermission: 'orders:read', declaredBy: ['orders'] };
// A manifest a current push writes: declaredEvents is always there, schedules and requires only when there are some.
const current = (more: object = {}) => JSON.stringify({ declaredEvents: [], ...more });

it.each([
  ['declares nothing', current(), []],
  ['an empty list of schedules', current({ schedules: [] }), []],
  ['a schedule, a derived purge among them', current({ schedules: [{ id: 'todo/purge-trash' }] }), [expect.stringContaining('schedules')]],
  ['schedules that are not a list', current({ schedules: {} }), [expect.stringContaining('schedules cannot be read')]],
  ['a required capability', current({ requires: ['scrive'] }), [expect.stringContaining('requires a capability')]],
  ['required capabilities that are not a list', current({ requires: 'scrive' }), [expect.stringContaining('capabilities cannot be read')]],
  ['an imported event', registry('imports', [{ from: 'other', type: row.type, schemaVersion: 1, declaredBy: ['orders'] }]), [expect.stringContaining('consumes events')]],
  ['imports that are malformed', registry('imports', [{ nonsense: 1 }]), [expect.stringContaining('imports cannot be read')]],
  ['an exported event', registry('exports', [row]), [expect.stringContaining('sends events')]],
  ['a landed connection', registry('connections', [{ provider: 'scrive', operation: 'orders/sign', permission: 'orders:read', declaredBy: ['orders'] }]), [expect.stringMatching(/connections/)]],
  // Neither field a push of the last weeks of the platform's first schedules wrote: too old to say "none".
  ['a push older than the recording of schedules', '{"registry":{}}', ['the release was pushed before the platform recorded its schedules: push it again']],
  ['an old push that does name schedules', JSON.stringify({ schedules: [{ id: 'x' }] }), [expect.stringContaining('declares schedules')]],
  ['no manifest', null, ['the release’s manifest cannot be read']],
  ['an empty manifest string', '', ['the release’s manifest cannot be read']],
  ['a manifest that is not JSON', '{', ['the release’s manifest cannot be read']],
  ['a manifest that is not an object', '[]', ['the release’s manifest cannot be read']],
])('%s', (_name, manifest, expected) => {
  expect(regionUnsupportedOf(manifest)).toEqual(expected);
});
