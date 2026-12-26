import { expect, it } from 'vitest';
import { regionUnsupportedOf } from '../src/region-support.js';

const registry = (key: string, rows: unknown) => JSON.stringify({ registry: { [key]: rows } });
const row = { type: 'order.placed', schemaVersion: 1, readPermission: 'orders:read', declaredBy: ['orders'] };

it.each([
  ['declares nothing', '{}', []],
  ['an empty list of schedules', '{"schedules":[]}', []],
  ['a schedule, a derived purge among them', '{"schedules":[{"id":"todo/purge-trash"}]}', [expect.stringContaining('schedules')]],
  ['schedules that are not a list', '{"schedules":{}}', [expect.stringContaining('schedules cannot be read')]],
  ['a required capability', '{"requires":["scrive"]}', [expect.stringContaining('requires a capability')]],
  ['required capabilities that are not a list', '{"requires":"scrive"}', [expect.stringContaining('capabilities cannot be read')]],
  ['an imported event', registry('imports', [{ from: 'other', type: row.type, schemaVersion: 1, declaredBy: ['orders'] }]), [expect.stringContaining('consumes events')]],
  ['imports that are malformed', registry('imports', [{ nonsense: 1 }]), [expect.stringContaining('imports cannot be read')]],
  ['an exported event', registry('exports', [row]), [expect.stringContaining('sends events')]],
  ['a landed connection', registry('connections', [{ provider: 'scrive', operation: 'orders/sign', permission: 'orders:read', declaredBy: ['orders'] }]), [expect.stringMatching(/connections/)]],
  ['no manifest', null, ['the release’s manifest cannot be read']],
  ['an empty manifest string', '', ['the release’s manifest cannot be read']],
  ['a manifest that is not JSON', '{', ['the release’s manifest cannot be read']],
  ['a manifest that is not an object', '[]', ['the release’s manifest cannot be read']],
])('%s', (_name, manifest, expected) => {
  expect(regionUnsupportedOf(manifest)).toEqual(expected);
});
