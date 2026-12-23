import { test } from 'node:test';
import assert from 'node:assert/strict';
import { judge, hourOf, report } from './switch-watch.mjs';

const at = '2026-12-22T09:20:00.000Z'; // the switch; the hour before it is 08:00
const hr = (h) => `2026-12-22T${String(h).padStart(2, '0')}:00:00.000Z`;
const rows = (namespace, byHour) => Object.entries(byHour).map(([h, rowsRead]) => ({ namespace, hour: hr(Number(h)), rowsRead }));

test('the baseline is the hour before the hour the switch was turned on in', () => {
  const v = judge({ rows: rows('ControlPlaneDO', { 8: 1_000_000, 9: 1_200_000 }), switchedAt: at, now: '2026-12-22T09:50:00.000Z' });
  assert.equal(v.baselineHour, hr(8));
  assert.equal(v.namespaces.ControlPlaneDO.baseline, 1_000_000);
  assert.deepEqual(v.namespaces.ControlPlaneDO.hours.map((h) => h.hour), [hr(9)]);
  assert.equal(v.stop, false);
});

test('the December leak: 2.5 billion rows an hour against a few million is a STOP, on both counts', () => {
  const v = judge({ rows: rows('ControlPlaneDO', { 8: 3_000_000, 9: 2_500_000_000 }), switchedAt: at, now: '2026-12-22T09:59:00.000Z' });
  assert.equal(v.stop, true);
  assert.equal(v.namespaces.ControlPlaneDO.hours[0].reasons.length, 2);
});

test('more than ten times the hour before is a STOP although it is under the ceiling', () => {
  const v = judge({ rows: rows('ControlPlaneDO', { 8: 20_000_000, 9: 10_000_000, 10: 205_000_000 }), switchedAt: at, now: '2026-12-22T10:30:00.000Z', rule: { ceiling: 1e12 } });
  assert.deepEqual(v.namespaces.ControlPlaneDO.hours.map((h) => h.verdict), ['ok', 'stop']);
});

test('over the ceiling is a STOP although it is under ten times the baseline', () => {
  const v = judge({ rows: rows('TenantDirectoryDO', { 8: 40_000_000, 9: 55_000_000 }), switchedAt: at, now: '2026-12-22T09:59:00.000Z' });
  assert.equal(v.stop, true);
  assert.match(v.namespaces.TenantDirectoryDO.hours[0].reasons.join(), /over 50,000,000 rows an hour/);
  assert.equal(v.namespaces.TenantDirectoryDO.hours[0].reasons.length, 1);
});

test('a namespace the switch brings to life is held to the ceiling, not to ten times nothing — unless the floor is 0', () => {
  const quiet = rows('TenantDirectoryDO', { 9: 3_000_000 });
  assert.equal(judge({ rows: quiet, switchedAt: at, now: '2026-12-22T09:59:00.000Z' }).stop, false);
  assert.equal(judge({ rows: quiet, switchedAt: at, now: '2026-12-22T09:59:00.000Z', rule: { floor: 0 } }).stop, true);
});

test('rows of one hour from several objects are summed, and an hour with no row read nothing', () => {
  const many = [...rows('AppInstallIndexDO', { 8: 1_000, 9: 30_000_000 }), ...rows('AppInstallIndexDO', { 9: 30_000_000 })];
  const v = judge({ rows: many, switchedAt: at, now: '2026-12-22T11:10:00.000Z' });
  assert.equal(v.stop, true);
  assert.deepEqual(v.namespaces.AppInstallIndexDO.hours.map((h) => h.rowsRead), [60_000_000, 0, 0]);
});

test('every hour from the switch to now is judged, the last one marked as not over', () => {
  const v = judge({ rows: rows('ControlPlaneDO', { 8: 1_000_000, 9: 1, 10: 1, 11: 1 }), switchedAt: at, now: '2026-12-22T11:05:00.000Z' });
  assert.deepEqual(v.namespaces.ControlPlaneDO.hours.map((h) => [h.hour, h.partial]), [[hr(9), false], [hr(10), false], [hr(11), true]]);
});

test('a switch dated in the future is refused, and the report names the verdict', () => {
  assert.throws(() => judge({ rows: [], switchedAt: '2026-12-23T00:00:00.000Z', now: '2026-12-22T00:00:00.000Z' }), /after now/);
  const lines = report(judge({ rows: rows('ControlPlaneDO', { 8: 1, 9: 99_000_000 }), switchedAt: at, now: '2026-12-22T09:59:00.000Z' }));
  assert.match(lines.join('\n'), /STOP: turn off the switch you just turned on/);
  assert.equal(hourOf('2026-12-22T09:59:59.999Z'), hr(9));
});

test('the directory is held to the ceiling above its own hour before, the objects of the split to the ceiling itself', () => {
  const v = judge({ rows: [...rows('ControlPlaneDO', { 8: 62_000_000, 9: 87_000_000, 10: 113_000_000 }), ...rows('TenantDirectoryDO', { 9: 51_000_000 })], switchedAt: at, now: '2026-12-22T10:30:00.000Z' });
  assert.deepEqual(v.namespaces.ControlPlaneDO.hours.map((h) => h.verdict), ['ok', 'stop']);
  assert.match(v.namespaces.ControlPlaneDO.hours[1].reasons.join(), /over 112,000,000 rows an hour \(the hour before plus the ceiling\)/);
  assert.equal(v.namespaces.TenantDirectoryDO.hours[0].verdict, 'stop');
  assert.equal(judge({ rows: rows('ControlPlaneDO', { 8: 62_000_000, 9: 87_000_000 }), switchedAt: at, now: '2026-12-22T09:59:00.000Z', rule: { aboveBaseline: [] } }).stop, true);
});
