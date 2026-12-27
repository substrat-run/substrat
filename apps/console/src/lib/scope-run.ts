import { scopeBackup, type Scope, type ScopeBackup } from '@substrat-run/contracts';
import type { ScopeCopying } from '@substrat-run/control-plane-api/browser';
import { ApiError } from './api';
import type { Api } from './api';
import { formatBytes } from './storage';

/**
 * One act over one or many scopes, run one at a time. Each scope is its own audited call, a failure is
 * that row's result and never the run's, and nothing is tried twice: a person reads the row and
 * decides.
 */

export type RunState = 'waiting' | 'running' | 'done' | 'failed' | 'skipped';

export interface RunItem {
  scope: Scope;
  state: RunState;
  /** Where a running row has got to, then what came of it: the result, or the server's own refusal. */
  detail?: string;
  startedAt?: number;
}

export interface ScopeRun {
  id: number;
  /** `Backing up` while it runs, `Backed up` after. */
  verb: { doing: string; done: string };
  items: RunItem[];
  running: boolean;
  stopping: boolean;
}

/** One scope's work. Resolves with the sentence to show for it; a throw is that row's failure. */
export type ScopeStep = (scope: Scope, say: (detail: string) => void) => Promise<string>;

export async function runOneByOne(
  scopes: readonly Scope[],
  step: ScopeStep,
  on: { update: (index: number, next: Partial<RunItem>) => void; stopped: () => boolean },
): Promise<void> {
  for (const [index, scope] of scopes.entries()) {
    if (on.stopped()) {
      on.update(index, { state: 'skipped', detail: 'Not started: the run was stopped.' });
      continue;
    }
    on.update(index, { state: 'running', startedAt: Date.now() });
    try {
      on.update(index, { state: 'done', detail: await step(scope, (detail) => on.update(index, { detail })) });
    } catch (e) {
      on.update(index, { state: 'failed', detail: sayFailure(e) });
    }
  }
}

/** A refusal in the server's words. An answer that never came is said as exactly that. */
export function sayFailure(e: unknown): string {
  if (e instanceof ApiError && e.status === 0) {
    return 'No answer came back, so it may or may not have happened. Look at the scope before trying again.';
  }
  return e instanceof Error ? e.message : String(e);
}

// -- the steps --------------------------------------------------------------------

export interface StepTiming {
  sleep: (ms: number) => Promise<void>;
  /** How long to wait before asking a copying job again. */
  askMs: number;
}
export const STEP_TIMING: StepTiming = { sleep: (ms) => new Promise((r) => setTimeout(r, ms)), askMs: 5_000 };
/** Asks in a row that may go unanswered before a copy still under way is given up on as unknown. */
const ASKS_UNANSWERED = 5;

const isCopying = (a: ScopeBackup | ScopeCopying): a is ScopeCopying => 'status' in a && a.status === 'copying';
const sayCopying = (a: ScopeCopying) => `Copying the app's stores: ${a.storesMoved} of ${a.stores} done, ${a.pages} pages so far.`;
const sayBackup = (b: ScopeBackup) =>
  `Captured ${b.capturedAt} · ${formatBytes(b.size)} · ${b.tables} tables` +
  (b.unreadableIndexes?.length ? ` · leaves out ${b.unreadableIndexes.length === 1 ? 'a text index' : 'text indexes'} whose table is gone: ${b.unreadableIndexes.join(', ')}` : '');

/**
 * Take a backup and wait until it is one. The first call may take minutes, and may answer that a job
 * goes on with the app's stores; that job is then asked about by its `capturedAt`, which never starts
 * another, so an ask that goes unanswered is asked again.
 */
export async function takeBackup(
  api: Pick<Api, 'backupScope'>,
  scope: Pick<Scope, 'tenantId' | 'id'>,
  say: (detail: string) => void,
  timing: StepTiming = STEP_TIMING,
): Promise<ScopeBackup> {
  // The transport can reject while decoding a successful response body.
  const unconfirmed = (error: unknown) => error instanceof ApiError ? error : new ApiError(0, 'Backup response incomplete');
  let answer = await api.backupScope(scope.tenantId, scope.id).catch(error => { throw unconfirmed(error); });
  const capture = answer.capturedAt;
  let unanswered = 0;
  while (isCopying(answer)) {
    if (!capture || answer.capturedAt !== capture) throw new Error('The backup job changed. Check backup history.');
    say(`Capture ${capture}. ${sayCopying(answer)}`);
    await timing.sleep(timing.askMs);
    try {
      answer = await api.backupScope(scope.tenantId, scope.id, capture);
      unanswered = 0;
    } catch (e) {
      const error = unconfirmed(e);
      // A server error reading the job does not establish whether the copy finished.
      if (error.status !== 0 && (error.status < 500 || error.status >= 600)) throw error;
      if (++unanswered >= ASKS_UNANSWERED) {
        throw new Error(`Capture ${capture} may still be running. Check backup history before trying again.`);
      }
    }
  }
  const result = scopeBackup.safeParse(answer);
  if (!result.success || result.data.tenantId !== scope.tenantId || result.data.scopeId !== scope.id || result.data.capturedAt !== capture) {
    throw new Error('Could not confirm the requested backup. Check backup history.');
  }
  if (!result.data.tables) throw new Error(`${sayBackup(result.data)}. This copy cannot be restored.`);
  return result.data;
}

export const backupStep =
  (api: Pick<Api, 'backupScope'>, timing?: StepTiming): ScopeStep =>
  async (scope, say) => {
    say('Requesting a backup. A large app can take many minutes.');
    return sayBackup(await takeBackup(api, scope, say, timing));
  };
