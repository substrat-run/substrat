import type { Scope, ScopeBackup, ScopeId } from '@substrat-run/contracts';
import type { PlatformRetention, RestoredScope, ScopeCopying } from '@substrat-run/control-plane-api/browser';
import { ApiError } from './api';
import type { Api } from './api';
import { restorableUntil, sayUntil } from './scope-list';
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

const isCopying = (a: ScopeBackup | RestoredScope | ScopeCopying): a is ScopeCopying => 'status' in a && a.status === 'copying';
const sayCopying = (a: ScopeCopying) => `Copying the app's stores: ${a.storesMoved} of ${a.stores} done, ${a.pages} pages so far.`;
export const sayBackup = (b: ScopeBackup) => `${formatBytes(b.size)}, ${b.tables} tables`;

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
  let answer = await api.backupScope(scope.tenantId, scope.id);
  let unanswered = 0;
  while (isCopying(answer)) {
    const { capturedAt } = answer;
    say(sayCopying(answer));
    await timing.sleep(timing.askMs);
    try {
      answer = await api.backupScope(scope.tenantId, scope.id, capturedAt);
      unanswered = 0;
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 0) || ++unanswered >= ASKS_UNANSWERED) throw e;
    }
  }
  return answer;
}

export const backupStep =
  (api: Pick<Api, 'backupScope'>, timing?: StepTiming): ScopeStep =>
  async (scope, say) => {
    say('Copying. A large app can take many minutes.');
    return `Backed up: ${sayBackup(await takeBackup(api, scope, say, timing))}.`;
  };

export const deleteStep =
  (api: Pick<Api, 'archiveScope'>, retention: PlatformRetention | null): ScopeStep =>
  async (scope) => {
    const archived = await api.archiveScope(scope.tenantId, scope.id);
    return `Deleted. It can be restored ${sayUntil(restorableUntil(archived, retention))}.`;
  };

export const restoreStep =
  (api: Pick<Api, 'unarchiveScope'>): ScopeStep =>
  async (scope) => {
    await api.unarchiveScope(scope.tenantId, scope.id);
    return 'Restored. It is active again.';
  };

/**
 * Erase one archived scope. The names go first, because the server refuses to erase a scope that still
 * answers one, and they stay released if it then refuses for another reason. The reap takes the backup
 * itself, before it wipes.
 */
export const eraseStep =
  (api: Pick<Api, 'unbindHostname' | 'reapScope'>, hostnames: readonly string[]): ScopeStep =>
  async (scope, say) => {
    for (const h of hostnames) {
      say(`Releasing ${h}.`);
      await api.unbindHostname(h);
    }
    say('Taking the last backup, then erasing.');
    const released = hostnames.length > 0 ? ` ${hostnames.length === 1 ? 'Its address was' : 'Its addresses were'} released.` : '';
    try {
      const { backup, storageStranded } = await api.reapScope(scope.tenantId, scope.id);
      return `Erased.${released}${backup ? ` A backup was kept: ${sayBackup(backup)}.` : ' No backup was taken.'}${
        storageStranded ? ' Some storage could not be reached and is recorded under Failures.' : ''
      }`;
    } catch (e) {
      throw new Error(`${sayFailure(e)}${released}`);
    }
  };

/**
 * Put a backup's contents into `scope`, after a backup of what is there now when asked for one. Unlike
 * a backup's, an unanswered call here is never sent again: the first call after a restore has finished
 * would start another.
 */
export const loadStep =
  (
    api: Pick<Api, 'backupScope' | 'restoreScopeBackup'>,
    backup: { scopeId: ScopeId; capturedAt: string },
    opts: { backupFirst: boolean; timing?: StepTiming },
  ): ScopeStep =>
  async (scope, say) => {
    const timing = opts.timing ?? STEP_TIMING;
    let kept = '';
    if (opts.backupFirst) {
      say('Backing up what is there now.');
      kept = ` What was there before is kept as a backup: ${sayBackup(await takeBackup(api, scope, say, timing))}.`;
    }
    say('Replacing the contents.');
    const call = () =>
      api.restoreScopeBackup(scope.tenantId, scope.id, backup.capturedAt, backup.scopeId === scope.id ? {} : { sourceScopeId: backup.scopeId });
    try {
      let answer = await call();
      while (isCopying(answer)) {
        say(sayCopying(answer));
        await timing.sleep(timing.askMs);
        answer = await call();
      }
      return `Contents replaced: ${answer.tables} tables.${kept}`;
    } catch (e) {
      throw new Error(`${sayFailure(e)}${kept}`);
    }
  };
