import { describe, expect, it } from 'vitest';
import { SETTINGS_FIXTURE_NAMESPACE, settingsFixtureRunner } from '@substrat-run/contract-tests';
import { StoreError, type StoreRequest } from '@substrat-run/contracts';
import { canaryStoreRelease, ControlPlaneError, type CanaryCall } from '@substrat-run/control-plane-api';
import { callReservedStoreOperation, type ScopeStoreRunner } from '@substrat-run/kernel';

/**
 * D-100, end to end: the rollout's canary over the settings fixture driver the runner suite holds
 * to the whole settings contract, each call through the kernel's platform caller, and a store's
 * refusal handed on as the control plane hands it on (the store's error as the cause). The canary
 * passes the driver as it is, and refuses one whose commit ignores the settings table or keeps
 * documents its stage does not hold.
 */
type Commit = 'as-written' | 'ignores-settings' | 'keeps-absent';

const FIXTURE = new TextEncoder().encode(JSON.stringify({
  tables: [{ name: 'item', ddl: 'CREATE TABLE item (key TEXT PRIMARY KEY, n INTEGER NOT NULL)', columns: ['key', 'n'], rows: [['a', 1], ['b', 2], ['c', 3]] }],
  settings: { [SETTINGS_FIXTURE_NAMESPACE]: '{"ok":true,"start":1}' },
}));

/**
 * The fixture driver behind the canary's calls. A broken commit is made from the driver's own
 * operations: the documents read before the commit are written back after it, always
 * (`ignores-settings`) or when the commit left none (`keeps-absent`).
 */
function canaryOver(commit: Commit): { call: CanaryCall; calls: () => number } {
  const runner: ScopeStoreRunner = settingsFixtureRunner();
  let calls = 0;
  const call: CanaryCall = async (target, operation, input) => {
    calls++;
    const address = { tenantId: 'canary', vertical: 'canary', scopeId: target.objectName, binding: 'CANARY' };
    const send = (request: StoreRequest) => runner.invoke(address, request);
    type Held = { document: string | null; revision: string | null };
    const held = async () =>
      ((await send({ operation: 'substrat.read-settings', input: { namespace: SETTINGS_FIXTURE_NAMESPACE } })) as { result: Held }).result;
    const write = (document: string | null, ifRevision: string | null) =>
      send({ operation: 'substrat.write-settings', input: { namespace: SETTINGS_FIXTURE_NAMESPACE, document, ifRevision } });
    try {
      if (operation !== 'substrat.commit-stage' || commit === 'as-written') return await callReservedStoreOperation(send, operation, input);
      const before = await held();
      const answer = await callReservedStoreOperation(send, operation, input);
      const after = await held();
      if (before.document !== after.document && (commit === 'ignores-settings' || after.document === null)) {
        await write(before.document, after.revision);
      }
      return answer;
    } catch (e) {
      if (e instanceof StoreError) throw new ControlPlaneError(e.storeStatus, e.message, undefined, { cause: e });
      throw e;
    }
  };
  return { call, calls: () => calls };
}

const canary = (call: CanaryCall) =>
  canaryStoreRelease({ call, scriptName: 'substrat-store-settings--canary', fixture: FIXTURE, operations: ['bump', 'put', 'read'], settings: [SETTINGS_FIXTURE_NAMESPACE] });

describe('the canary over the settings fixture driver, through the platform caller (D-100)', () => {
  it('passes the driver as it is, in a few calls a namespace beyond the fixture', async () => {
    const store = canaryOver('as-written');
    await canary(store.call);
    expect(store.calls()).toBeLessThan(60);
  });

  it.each(['ignores-settings', 'keeps-absent'] as const)('refuses a driver whose commit %s', async (commit) => {
    const refused = await canary(canaryOver(commit).call).then(() => undefined, (e: ControlPlaneError) => e);
    expect(refused).toBeInstanceOf(ControlPlaneError);
    expect({ status: refused!.status, message: refused!.message }).toEqual({
      status: 502,
      message: `canary refused: substrat.read-settings answered a document for '${SETTINGS_FIXTURE_NAMESPACE}' after a commit of a stage that held no _substrat_settings rows`,
    });
  });
});
