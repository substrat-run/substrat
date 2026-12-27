/**
 * A run of a schedule due by an event that finds nothing due writes one row in `_substrat_schedule_state`,
 * its clock: the date it clears is already `none` and is not written again (K-69, `consumeScheduleDue`).
 */
import { env, runInDurableObject } from 'cloudflare:test';
import { expect, it } from 'vitest';
import { permissionKey, principalId, scopeId, tenantId } from '@substrat-run/contracts';
import { DUE_MODULE_ID } from '@substrat-run/contract-tests';
import { ulid } from '@substrat-run/kernel';
import { cadenceDueHost } from './worker.js';
import { countRowsWritten, useStorage } from './rows-written.js';

const host = cadenceDueHost(env.CADENCE_DUE_SCOPE);

it('an idle run of a due-by-event schedule writes its clock row and nothing else in the schedule state', async () => {
  const t = tenantId.parse(ulid());
  const s = scopeId.parse(ulid());
  await host.provisionScopeLocal({
    tenantId: t,
    scopeId: s,
    owner: principalId.parse(ulid()),
    roles: [{ key: 'boss', permissions: ['due:write', 'due:read', 'due:fire'].map((k) => permissionKey.parse(k)), source: 'vertical' }],
    ownerRoleKey: 'boss',
  });
  const stub = env.CADENCE_DUE_SCOPE.get(env.CADENCE_DUE_SCOPE.idFromName(s));
  await runInDurableObject(stub, (_i, state) => void useStorage(state.storage));
  const rows = countRowsWritten();
  const due = () => runInDurableObject(stub, (_i, state) => void state.storage.sql.exec(`UPDATE _substrat_schedule_state SET last_run_at = '2020-01-01T00:00:00.000Z'`));
  // The first run moves the schedule onto the form (its date goes from nothing to `none`); the next ones find it there.
  await host.runDueSchedules(DUE_MODULE_ID as never, t, s);
  await due();
  rows.take();
  await host.runDueSchedules(DUE_MODULE_ID as never, t, s);
  expect(rows.take()['scope _substrat_schedule_state']).toBe(1);
});
