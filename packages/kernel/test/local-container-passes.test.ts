/**
 * Per-job egress in the local launcher (#3824). Hosted, a job's container reaches the public hosts its
 * placement declares (D-86) and nothing else, job by job. Locally, `localContainerPasses` took one
 * `fetch` for every job, so a job with a public read beside one without could not be run as each runs
 * hosted. A job may now name its own `fetch`, which wins over the launcher's for that job alone.
 *
 * Only the routing of a pass's non-door `fetch` is under test, so each entry calls that and nothing
 * else; the door, which the contract suite drives through both adapters, is never reached.
 */
import { describe, expect, it } from 'vitest';
import type { ScopeId, TenantId } from '@substrat-run/contracts';
import { localContainerPasses, type ConnectorResponse, type ContainerPassDoorDeps, type FetchLike, type LocalContainerPassJob } from '../src/index.js';

const placement = { runtime: 'node24', instance: 'lite', passDeadlineMs: 60_000 };

/** A `fetch` that answers with its own name, so the pass can say which one it reached. */
const named = (name: string): FetchLike => async () => ({ status: 200, text: async () => name }) as unknown as ConnectorResponse;

/** Run one pass of `job` and return what its outside `fetch` answered, or the refusal it got. */
async function reach(jobs: Record<string, LocalContainerPassJob>, shared: FetchLike | undefined, job: string): Promise<string> {
  let got = '';
  const withEntries = Object.fromEntries(
    Object.entries(jobs).map(([name, j]) => [
      name,
      {
        ...j,
        entry: async (env: { fetch: FetchLike }) => {
          got = await env.fetch('https://feed.example/rss').then(
            (r) => (r as unknown as { text(): Promise<string> }).text(),
            (err: Error) => `refused: ${err.message}`,
          );
        },
      },
    ]),
  );
  const launcher = localContainerPasses({ jobs: withEntries, ...(shared ? { fetch: shared } : {}) });
  const ticket = { job } as unknown as ContainerPassDoorDeps['ticket'];
  await launcher.launch({
    tenantId: 't' as TenantId,
    scopeId: 's' as ScopeId,
    placement,
    ticket,
    // The entry never reaches the door; the launcher's own bookkeeping after it is not under test.
    door: async () => ({ store: {} as ContainerPassDoorDeps['store'], ticket, now: () => '' }),
  });
  await launcher.settled();
  return got;
}

const unused = async () => undefined;

describe('a local container pass reaches outside its door by its own job (#3824)', () => {
  const jobs: Record<string, LocalContainerPassJob> = {
    import: { placement: { ...placement, publicRead: { maxBytes: 1024 } }, entry: unused, fetch: named('import') },
    encode: { placement, entry: unused },
  };

  it("a job's own fetch wins over the launcher's, and a job without one falls back to it", async () => {
    expect(await reach(jobs, named('shared'), 'import')).toBe('import');
    expect(await reach(jobs, named('shared'), 'encode')).toBe('shared');
  });

  it('with no fetch of its own and none shared, a pass reaches only its door, and the refusal names its job', async () => {
    expect(await reach(jobs, undefined, 'import')).toBe('import');
    expect(await reach(jobs, undefined, 'encode')).toBe("refused: a local pass of 'encode' reaches only its door, not feed.example");
  });
});
