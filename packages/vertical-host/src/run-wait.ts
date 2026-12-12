/**
 * D-90 (K-77): the wait of an operation declared to wait for the process it starts, shared by the
 * route table (`operations-routes.ts`) and the MCP endpoint (`mcp.ts`), so a tool call and a request
 * wait the same way. Host code: the wait is wall-clock, not module time.
 */
import type { ProcessRunStatus } from '@substrat-run/contracts';
import type { ScopeStub } from '@substrat-run/kernel';

/** How often a call declared to wait reads its process's status by default (`waitPollMs`). */
export const WAIT_POLL_MS = 250;

/** A run the call started whose status this stub cannot read: answered as one still going. */
export const UNREAD = Symbol('unread');

/**
 * Poll the run until it ends or the wait runs out. {@link UNREAD} when the stub reads no status
 * (a caller with no `runStatus`), answers none, or the read throws — a scope object still running an
 * older class during a rollout refuses the RPC — so the call, which has committed, keeps its answer.
 */
export async function waitForRun(
  stub: ScopeStub,
  runId: string,
  waitMs: number,
  pollMs: number,
): Promise<ProcessRunStatus | typeof UNREAD> {
  const read = stub.runStatus;
  if (!read) return UNREAD;
  const deadline = Date.now() + waitMs;
  // Each read is raced against the time left, so a read queued behind other work in the scope
  // cannot hold the answer past the wait: one that runs out answers UNREAD, and so 202.
  const readWithin = (remaining: number): Promise<ProcessRunStatus | typeof UNREAD> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const expired = new Promise<typeof UNREAD>((resolve) => {
      timer = setTimeout(() => resolve(UNREAD), Math.max(0, remaining));
    });
    const settled = Promise.resolve()
      .then(() => read.call(stub, runId))
      .then((run) => run ?? UNREAD);
    return Promise.race([settled, expired]).finally(() => clearTimeout(timer));
  };
  try {
    let run = await readWithin(deadline - Date.now());
    while (run !== UNREAD && run.status === 'running' && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, Math.max(1, Math.min(pollMs, deadline - Date.now()))));
      run = await readWithin(deadline - Date.now());
    }
    return run;
  } catch (error) {
    console.warn(JSON.stringify({ host: 'run-status-unread', error: error instanceof Error ? error.name : typeof error }));
    return UNREAD;
  }
}
