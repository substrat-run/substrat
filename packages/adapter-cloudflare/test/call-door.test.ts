/**
 * Track B, decision (a) (`src/call-door.ts`, scope-facets.md §6): work that does not come through the door (the
 * scope's alarm) runs only while no hold stands, and one already running when a hold begins is a call inside: the
 * hold waits for it, or answers `held: false` once it outlasts the bound. Never both running at once.
 */
import { expect, it } from 'vitest';
import { CallDoor } from '../src/call-door.js';

const opened = () => {
  let open!: () => void;
  const gate = new Promise<void>((resolve) => (open = resolve));
  return { gate, open };
};

it('lets a hold begin only once the alarm running inside has finished', async () => {
  const door = new CallDoor();
  const { gate, open } = opened();
  const alarm = door.unlessHeld(() => gate);
  let held: { held: boolean } | undefined;
  const hold = door.hold('h', 1_000).then((h) => (held = h));
  await Promise.resolve();
  expect(held).toBeUndefined();
  // Meanwhile a second alarm does not run: it is told when the hold ends at the latest.
  expect(await door.unlessHeld(async () => 'ran')).toEqual({ heldUntil: door.heldUntil() });
  open();
  await alarm;
  await hold;
  expect(held).toEqual({ held: true });
  door.release('h');
  expect(await door.unlessHeld(async () => 'ran')).toEqual({ ran: true, value: 'ran' });
});

it('answers held: false when the alarm inside outlasts the hold bound', async () => {
  const door = new CallDoor();
  const { gate, open } = opened();
  const alarm = door.unlessHeld(() => gate);
  expect(await door.hold('h', 20)).toEqual({ held: false });
  open();
  await alarm;
});
