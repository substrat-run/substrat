import { expect, it } from 'vitest';
import { CloudflareScopeHost } from './test-host.js';

/**
 * A scope in a facet is reached through its supervisor, and an older supervisor whose method list lacks the
 * name answers "scope supervisor: no method '<name>' to serve" where an older object answers "does not implement".
 * The three calls that read the second as "predates this" read the first the same way.
 */
const SUPERVISOR = (m: string) => new Error(`scope supervisor: no method '${m}' to serve`);
type Calls = {
  scheduleClaimMs: number;
  claimExecutorAttempt(stub: unknown, e: string, d: string): Promise<unknown>;
  claimScheduleRun(stub: unknown, op: string): Promise<unknown>;
  scopeStub(id: string): unknown;
  readSubjectLocal(id: string, subject: string): Promise<unknown>;
};
const host = (): Calls => Object.assign(Object.create(CloudflareScopeHost.prototype) as Calls, { scheduleClaimMs: 1000 });

it('an older supervisor lacking the claim answers as an older object does: unclaimed, run as before', async () => {
  const h = host();
  expect(await h.claimExecutorAttempt({ claimExecutorAttempt: () => Promise.reject(SUPERVISOR('claimExecutorAttempt')) }, 'e', 'd')).toBe('unclaimed');
  expect(await h.claimScheduleRun({ claimScheduleRun: () => Promise.reject(SUPERVISOR('claimScheduleRun')) }, 'op')).toBe('unclaimed');
});

it('an older supervisor lacking the subject read is refused as "from before subject access", not a bare supervisor error', async () => {
  const h = host();
  h.scopeStub = () => ({ readSubject: () => Promise.reject(SUPERVISOR('readSubject')) });
  await expect(h.readSubjectLocal('s', 'x')).rejects.toThrow(/before subject access/);
});

it('a failure from inside a method the supervisor does have is still thrown', async () => {
  await expect(host().claimScheduleRun({ claimScheduleRun: () => Promise.reject(new Error('x.y is not a function')) }, 'op')).rejects.toThrow('x.y is not a function');
});
