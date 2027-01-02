/** How the suites of a broker's move drive one (`mover.test.ts`, `door.test.ts`). */
import { env, runInDurableObject } from 'cloudflare:test';
import { afterAll, beforeAll, beforeEach, expect, vi } from 'vitest';
import type { BrokerMoveCall } from '@substrat-run/contracts';
import { brokerName, ulid, type BrokerCountDay, type BrokerErasureTarget, type BrokerMessage, type HandoffMarks } from '@substrat-run/kernel';
import type { BrokerReopening, BrokerScopeRef, BrokerShutReport } from '../../src/broker-door.js';
import { BROKER_FACET } from '../../src/broker-facet-seam.js';
import type { BrokerMoveAsked, BrokerSource, BrokerTarget } from '../../src/broker-move.js';
import type { BrokerForm, BrokerLastMove, BrokerMoveState } from '../../src/broker-mover.js';
import { openBrokerFacet } from '../../src/delivery-broker-supervisor-do.js';
import { FIXTURE_APP, FIXTURE_CONTROL_PLANE_URL } from './constants.js';
import { beforeStepA, fixtureSupervisorOptions, type FixtureEnv } from './worker.js';

export const e = env as unknown as FixtureEnv;
export const ASKED: BrokerMoveAsked = { peerCalls: false, limit: { rows: 1_000, bytes: 1_000_000 } };

export interface BrokerStub {
  handOff(messages: BrokerMessage[], options?: { mode?: 'live' }): Promise<{ acked: string[] }>;
  marks(tenantId: string, scopeId: string): Promise<HandoffMarks>;
  counts(): Promise<BrokerCountDay[]>;
  eraseSubject(target: BrokerErasureTarget): Promise<unknown>;
  askMove(to: BrokerForm, asked: BrokerMoveAsked, lastMoment?: number): Promise<BrokerMoveState>;
  moveState(): Promise<BrokerMoveState>;
  scopesHeld(): Promise<BrokerScopeRef[]>;
  shut(): Promise<BrokerShutReport>;
  putBack(since: number): Promise<void>;
  undoPutBack(undo: string): Promise<void>;
  cancelShut(erasures?: BrokerErasureTarget[]): Promise<void>;
  moveCall(call: BrokerMoveCall): Promise<unknown>;
  openAgain(given: BrokerReopening): Promise<void>;
}
export interface FakeScope {
  drained(): Promise<void>;
  commit(id: string): Promise<void>;
  /** How often a receiver has asked it. */
  reads(): Promise<number>;
}

export const nameOf = (t: string) => brokerName(t, FIXTURE_APP);
/** A new stub each time, as a scope, its supervisor and the platform's entry each make. */
export const stubOf = (t: string) => e.MOVING_BROKER.get(e.MOVING_BROKER.idFromName(nameOf(t)));
export const brokerOf = (t: string) => stubOf(t) as unknown as BrokerStub;
export const scopeOf = (s: string) => e.FAKE_SCOPE.get(e.FAKE_SCOPE.idFromName(s)) as unknown as FakeScope;
export const inside = <T>(t: string, run: (state: DurableObjectState) => T | Promise<T>) => runInDurableObject(stubOf(t), (_i, state) => run(state));
export const restart = (t: string) => inside(t, (state) => state.abort('mover test: restart')).catch(() => undefined);
export const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Asked until it answers, on a new stub each time, as every caller of a broker does. */
export async function asking<T>(run: () => Promise<T>, ms = 8_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    try {
      return await run();
    } catch (err) {
      if (Date.now() > deadline) throw err;
      await pause(20);
    }
  }
}
export async function until<T>(read: () => Promise<T>, done: (v: T) => boolean): Promise<T> {
  const deadline = Date.now() + 8_000;
  for (;;) {
    const v = await asking(read);
    if (done(v) || Date.now() > deadline) return v;
    await pause(20);
  }
}
export const ended = async (t: string) => (await until(() => brokerOf(t).moveState(), (s) => s.moving === null && s.last !== null))!;
export async function moved(t: string, to: BrokerForm): Promise<BrokerLastMove> {
  await brokerOf(t).askMove(to, ASKED);
  const state = await until(() => brokerOf(t).moveState(), (s) => s.form === to && s.moving === null);
  expect(state).toMatchObject({ form: to, moving: null, last: { to, result: 'moved', why: null } });
  return state.last!;
}

/** How many rows the object's own broker tables hold. */
export const objectRows = (state: DurableObjectState) =>
  (state.storage.sql.exec(`SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'broker\\_%' ESCAPE '\\' AND name <> 'broker_schema'`).toArray() as { name: string }[])
    .reduce((n, { name }) => n + (state.storage.sql.exec(`SELECT COUNT(*) AS n FROM "${name}"`).one() as { n: number }).n, 0);
/** The facet as an end of a move, for an attempt made by hand. */
export const endOf = (state: DurableObjectState, t: string, attempt: string) => {
  state.facets.abort(BROKER_FACET, new Error('mover test: opened as an end'));
  return openBrokerFacet(state, { env: e, options: fixtureSupervisorOptions(), name: nameOf(t), carried: [], imports: null, attempt }) as BrokerSource & BrokerTarget;
};
/** Every row the facet keeps, as text. */
export const facetText = async (state: DurableObjectState, t: string) => {
  const end = endOf(state, t, ulid());
  const pages = [await end.page(null, 100_000)];
  for (let next = pages[0]!.next; next; next = pages.at(-1)!.next) pages.push(await end.page(next, 100_000));
  state.facets.abort(BROKER_FACET, new Error('mover test: read'));
  return JSON.stringify(pages);
};
export const facetRows = async (state: DurableObjectState, t: string) => {
  const { tables } = await endOf(state, t, ulid()).facts();
  state.facets.abort(BROKER_FACET, new Error('mover test: read'));
  return tables.reduce((n, x) => n + x.rows, 0);
};

export async function intent(t: string, s: string): Promise<BrokerMessage> {
  const id = ulid();
  await scopeOf(s).commit(id);
  return { id, kind: 'intent', tenantId: t, scopeId: s, type: 'notify', body: '{}', committedAt: new Date().toISOString() };
}
export async function live(t: string): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const c of await brokerOf(t).counts()) if (c.receiver === 'live') out[c.outcome] = (out[c.outcome] ?? 0) + c.n;
  return out;
}

export const drains: string[] = [];
/** The scopes whose drain the control plane does not run for now. */
export const busy = new Set<string>();

/** A broker that serves as an object, holding one delivered intent and one that keeps failing. */
export async function objectBroker(): Promise<{ t: string; done: BrokerMessage; waiting: BrokerMessage }> {
  const t = ulid();
  beforeStepA().add(nameOf(t));
  const [done, waiting] = [await intent(t, ulid()), await intent(t, ulid())];
  busy.add(waiting.scopeId);
  await brokerOf(t).handOff([done], { mode: 'live' });
  await brokerOf(t).handOff([waiting], { mode: 'live' });
  await until(() => live(t), (c) => c.delivered === 1 && (c.retried ?? 0) >= 1);
  beforeStepA().delete(nameOf(t));
  await restart(t);
  return { t, done, waiting };
}

/** For a suite: the control plane that runs each scope's drain, once per intent. */
export function servesDrains(): void {
  beforeAll(() => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (url.origin !== FIXTURE_CONTROL_PLANE_URL) throw new Error(`this suite calls ${FIXTURE_CONTROL_PLANE_URL} alone, not ${url.origin}`);
      const body = JSON.parse(String(init?.body)) as { scopeId: string };
      if (busy.has(body.scopeId)) return Response.json({ code: 'unavailable' }, { status: 503, headers: { 'content-type': 'application/problem+json' } });
      drains.push(body.scopeId);
      await scopeOf(body.scopeId).drained();
      return Response.json({ broker: 'driven' });
    });
  });
  afterAll(() => {
    vi.restoreAllMocks();
  });
  beforeEach(() => {
    drains.length = 0;
    busy.clear();
  });
}
