/**
 * D-89: the install's `contracts` step reports a host use the install form promised and the write left
 * unbound, so an install that only offers does not complete green while the host's use waits.
 */
import { describe, expect, it } from 'vitest';
import { bindContractsStep, type RunInstallStep } from '../src/app-install.js';
import { scopeId } from '@substrat-run/contracts';

const app = scopeId.parse('01JZZZZZZZZZZZZZZZZZZZZZZZ');

const recorded = async (answer: unknown) => {
  const steps: { name: string; error: string | null }[] = [];
  const step: RunInstallStep = async (name, fn) => {
    try {
      const v = await fn();
      steps.push({ name, error: null });
      return v;
    } catch (e) {
      steps.push({ name, error: (e as Error).message });
      throw e;
    }
  };
  await bindContractsStep({ bindContracts: async () => answer } as never, app, step);
  return steps;
};

describe("the install's contracts step (D-89)", () => {
  it('fails by name for a host use left or refused, on an install with no uses of its own and on one whose own are bound', async () => {
    const hostUses = [
      { scopeId: 'host-a', contract: '@acme/people@1', outcome: 'bound' },
      { scopeId: 'host-b', contract: '@acme/people@1', outcome: 'left', reason: 'not_the_one_candidate' },
      { scopeId: 'host-c', contract: '@acme/lists@1', outcome: 'failed', reason: 'directory refused' },
    ];
    for (const outcome of ['no-uses', 'bound']) {
      const [only, ...rest] = await recorded({ outcome, bindings: [], hostUses });
      expect(rest).toEqual([]);
      expect(only?.name).toBe('contracts');
      expect(only?.error).toBe(
        "not bound, choose on each app's peers panel: @acme/people@1 for host-b (left: not_the_one_candidate); @acme/lists@1 for host-c (failed: directory refused)",
      );
    }
  });

  it('records nothing for an install with no uses whose host uses all bound, and a passed step for one with its own bound', async () => {
    const hostUses = [{ scopeId: 'host-a', contract: '@acme/people@1', outcome: 'bound' }];
    expect(await recorded({ outcome: 'no-uses', bindings: [], hostUses })).toEqual([]);
    expect(await recorded({ outcome: 'bound', bindings: [], hostUses })).toEqual([{ name: 'contracts', error: null }]);
  });
});
