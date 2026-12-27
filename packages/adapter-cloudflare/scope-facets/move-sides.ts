/**
 * The two sides of a move as a test drives them (`move.test.ts`, `busy-move.test.ts`): bound so one
 * method can be replaced and the rest kept, or wrapped so the run dies right after one step.
 */
import type { FacetMoveCopyProgress, FacetMoveSide } from '../src/scope-facet-move.js';

/** A side's methods bound to it, so a test can replace one and keep the rest. */
export const SIDE_METHODS: (keyof FacetMoveSide)[] = [
  'exportDumpPage', 'exportDumpChanges', 'endDumpCapture', 'stageDumpPage', 'stageDumpChanges',
  'loadStagedStep', 'applyLoadedChanges', 'discardStagedDump', 'wipeCarried', 'keptCopy', 'releaseKeptCopy',
  'loadMarker', 'moveCheck', 'exportAttachmentTextPage', 'takeAttachmentTextPage', 'takeLoadedAttachmentText', 'scopeWorkState', 'takeScopeWorkState', 'fixScopeTypeReply', 'fixScopeParentReply',
  'noteFacetCopy', 'noteObjectCopy', 'holdCalls', 'releaseCalls',
];

export function bound(stub: FacetMoveSide): FacetMoveSide {
  return Object.fromEntries(
    SIDE_METHODS.map((n) => [n, (...args: unknown[]) => (stub[n] as (...a: unknown[]) => unknown)(...args)]),
  ) as unknown as FacetMoveSide;
}

/** One call a move made, and what it answered. */
export interface MoveCall {
  side: 'from' | 'to';
  method: keyof FacetMoveSide;
  out: unknown;
  /** The other side's last answer: for a stage call, the export it stages. */
  before?: unknown;
}

/**
 * A move's two sides as a run evicted right after one step sees them: the step reaches its object and
 * completes there, then the isolate is gone, so nothing after it runs, the run's own clean-up included.
 * `recorded`: the run lives on until it has recorded the boundary after the step, and is evicted there.
 */
export function evictedAfter(from: FacetMoveSide, to: FacetMoveSide, step: (call: MoveCall) => boolean, recorded: boolean) {
  const state = { dead: false, armed: false, reached: false };
  const evicted = () => {
    state.dead = true;
    state.reached = true;
    return new Error('evicted');
  };
  const last: Partial<Record<'from' | 'to', unknown>> = {};
  const wrap = (real: FacetMoveSide, side: 'from' | 'to') =>
    Object.fromEntries(
      SIDE_METHODS.map((method) => [
        method,
        async (...args: unknown[]) => {
          if (state.dead) throw new Error('evicted');
          const out = await (real[method] as (...a: unknown[]) => unknown)(...args);
          const before = last[side === 'to' ? 'from' : 'to'];
          last[side] = out;
          if (!state.armed && step({ side, method, out, before })) {
            state.armed = true;
            if (!recorded) throw evicted();
          }
          return out;
        },
      ]),
    ) as unknown as FacetMoveSide;
  return {
    state,
    from: wrap(from, 'from'),
    to: wrap(to, 'to'),
    /** The wake's record of the copy, kept until the eviction. */
    record(save: (p: FacetMoveCopyProgress) => unknown) {
      return async (p: FacetMoveCopyProgress) => {
        if (state.dead) throw new Error('evicted');
        await save(p);
        if (state.armed && recorded) throw evicted();
      };
    },
  };
}

/** Every step of a move's last stage a run can be evicted right after (`evictedAfter`), named. */
export const lastPageStaged = (c: MoveCall) =>
  c.method === 'stageDumpPage' && (c.before as { value?: { next: string | null } } | undefined)?.value?.next === null;
/** A round of changes applied to the load: `drained`, the one that left the capture's log empty. */
export const roundApplied = (drained: boolean) => (c: MoveCall) =>
  c.method === 'applyLoadedChanges' && (c.before as { value?: { final: boolean } } | undefined)?.value?.final === drained;
/** The `n`th step of the load in pieces, not its last. */
export const loadStep = (n: number) => {
  let seen = 0;
  return (c: MoveCall) => c.method === 'loadStagedStep' && !(c.out as { done?: true }).done && ++seen === n;
};
export const crashPoints: [string, (c: MoveCall) => boolean, boolean][] = [
  ['after the last page is staged, before it is recorded', lastPageStaged, false],
  ['after the last page is staged and recorded', lastPageStaged, true],
  ['after the load begins, before it is recorded', loadStep(1), false],
  ['after the load begins, recorded', loadStep(1), true],
  ['after a piece of rows, before it is recorded', loadStep(2), false],
  ['after a piece of rows, recorded', loadStep(2), true],
  ['after a round of changes that leaves some behind, before it is recorded', roundApplied(false), false],
  ['after a round of changes that leaves some behind, recorded', roundApplied(false), true],
  ['after a round of changes that catches up, before it is recorded', roundApplied(true), false],
  ['after a round of changes that catches up, recorded', roundApplied(true), true],
  ['after the load commits, before it is recorded', (c) => c.method === 'loadStagedStep' && (c.out as { done?: true }).done === true, false],
  ['after the load commits, recorded', (c) => c.method === 'loadStagedStep' && (c.out as { done?: true }).done === true, true],
  ["after the target takes the scope's unfinished work", (c) => c.method === 'takeScopeWorkState', false],
  ['after the seal, before the route', (c) => c.method === 'wipeCarried' && c.out === true, false],
];
