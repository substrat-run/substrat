/**
 * The facet's clock, set by the suite with each call (`facet.ts`). Imported before anything else there, so no
 * module of the bundle keeps the runtime's `Date`.
 */
const RealDate = Date;
let now: number | null = null;

export const setNow = (at: number): void => {
  now = at;
};

globalThis.Date = class extends RealDate {
  constructor(...args: unknown[]) {
    super(...((args.length > 0 ? args : [now ?? RealDate.now()]) as [number]));
  }
  static override now(): number {
    return now ?? RealDate.now();
  }
} as DateConstructor;
