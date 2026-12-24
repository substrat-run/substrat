import {
  connectorCallLandings,
  connectorCallState,
  connectorCallStateHolds,
  connectorCallStateSwaps,
  connectorCallStateWrites,
  type ConnectorCallResponse,
  type ConnectorCallState,
  z,
} from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import type { FirstPartyConnectionState } from './first-party-connections.js';

/**
 * A first-party connector's state carried IN the call rather than handed beside it (#3377, D-73): the
 * half of the call contract that lets a connector with state be placed across a hop.
 *
 * In process, a connector with a ledger (Scrive) is handed the connection's state live and reads and
 * writes it as the call runs. A hop carries state as a snapshot in (`state`) and writes out (the
 * answer's `state`), so the platform does what the live door did for it:
 *
 * - **It carries only what the call needs.** The connector names the rows (`CarriedStateSelection`),
 *   read by the platform before the call and parsed against the contract's bounds, so a selection
 *   that does not fit one call fails before the connector runs.
 * - **It serializes the calls that write.** Two calls on the same rows each holding a snapshot would
 *   write over each other, which the live door avoided by re-reading after it wrote (a Scrive
 *   withdrawal delivered while its document was being sent). A writing call names a lease, and the
 *   platform takes it by compare-and-set on the connection's state before reading; a call that finds
 *   it held is refused before anything is read or sent, and is retried by its caller (a delivery
 *   defers, a sweep steps over the record, a callback answers a 5xx).
 * - **It applies the writes, and only those the call may make.** A writing call may write the keys
 *   it carried and keys under them (`<key>:…`); anything else refuses the whole answer. The writes
 *   land in one transaction fenced on the lease (`putFenced`), so none of them lands once another
 *   call has taken it. A read (no lease) that answers a write is refused.
 * - **A call that holds no lease may still write by compare and swap** (the answer's `swaps`, #3377):
 *   each lands only while its row still holds what the call was carried, and one that lost is dropped,
 *   as a swap that lost in process is (Stripe's reconcile: whoever moved the row read at least what
 *   this call did). Over carried rows and rows under them only, and never over a projected read, whose
 *   rows are not what the store holds. A call under a lease writes by put, fenced on it, and answers no
 *   swap.
 * - **A failed answer writes nothing**, as the contract says: the writes a call made before it failed
 *   are not applied, where a live door had already written them.
 * - **A call handed no door into its scope lands what it answers** (the answer's `land`, #3377, Stripe's
 *   reconcile first): after the whole answer is judged, each row it holds (`holds`) is read live, before
 *   the scope is opened and again just before each landing, and one that moved stops it; each landing is invoked in order, as the connection, in the call's one
 *   scope (`landing`), and only then are its writes applied. A landing that fails stops the rest and
 *   writes nothing, as a throw from the door did in process. An answer that lands, handed no `landing`,
 *   is refused whole: a landing dropped is an outcome lost.
 *
 * Which rows a call carries is the connector's own knowledge, run here in the platform's process: a
 * first-party connector's selection is its code, as its `bindings(state)` reader is for a
 * `sweep-connection` call.
 */

/** What one call carries of its connection's state, as the connector names it. */
export interface CarriedStateSelection {
  /** Rows by exact key, absent ones left out. A writing call may write these keys and keys under them (`<key>:…`). */
  readonly keys?: readonly string[];
  /** Every row under a prefix. A read's alone: a call that names a lease carries keys only. */
  readonly prefix?: string;
  /**
   * Present on a call that writes: the name the platform serializes writing calls on (Scrive: the
   * signing instance). Two calls naming the same lease never run at once.
   */
  readonly lease?: string;
  /**
   * What of a row a read carries, the row whole without it: a read's own redaction (Scrive leaves out
   * the callback token a row holds, which no read needs). A read's alone, since a row written back
   * from a projection would lose what was left out.
   */
  project?(key: string, value: unknown): unknown;
}

/** Where the platform keeps a carried call's lease, outside every connector's own keys. */
export const CARRIED_STATE_LEASE_PREFIX = 'substrat:call-lease:';

/**
 * How long a lease is held before another call may take it: a holder that died blocks the rows it
 * named for at most this long. Longer than any one call runs, since an answer that outlived it is
 * written only if nobody took the lease meanwhile.
 */
export const CARRIED_STATE_LEASE_MS = 15 * 60_000;

const lease = z.object({ holder: z.string(), until: z.string() }).strict();

/** Refused because another call holds the rows' lease: nothing was read, sent or written, and it is worth retrying. */
export class CarriedStateBusy extends Error {
  override readonly name = 'CarriedStateBusy';
}

/** Whether a writing call that carried `keys` may write `key`. */
const admitted = (keys: readonly string[], key: string): boolean => keys.some((k) => key === k || key.startsWith(`${k}:`));

/**
 * Make one call with the state `selection` names carried in it, and apply what it answers: the
 * response, with its writes applied and taken off it (so a caller that refuses state writes from a
 * first-party connector served in process still does), or the failed response as it came. What `call`
 * throws is thrown again, with nothing written and the lease given back.
 */
export async function withCarriedState(
  state: FirstPartyConnectionState,
  selection: CarriedStateSelection,
  call: (carried: ConnectorCallState) => Promise<ConnectorCallResponse>,
  io: {
    now?: () => number;
    leaseMs?: number;
    /** The call's one scope, as the connection, which the answer's landings are invoked in. Absent, an answer that lands is refused. */
    landing?: { scope(): Promise<{ invoke(operation: string, input?: unknown): Promise<unknown> }> };
  } = {},
): Promise<ConnectorCallResponse> {
  if (selection.lease !== undefined && (selection.prefix !== undefined || selection.project)) {
    throw new Error('a carried call that writes names its rows by key, and carries them whole');
  }
  // The platform keeps its own rows in the same state (a call's lease, a send's nonce, §5.2) under `substrat:`.
  // A connector names none of them, so none is carried, written or swapped from an answer.
  const reserved = [...(selection.keys ?? []), ...(selection.prefix !== undefined ? [selection.prefix] : [])].find((k) => k.startsWith('substrat:') || 'substrat:'.startsWith(k));
  if (reserved !== undefined) throw new Error(`a carried call names '${reserved}', which reaches the platform's own rows; nothing was read or sent`);
  const now = io.now ?? Date.now;
  const leaseKey = selection.lease === undefined ? undefined : `${CARRIED_STATE_LEASE_PREFIX}${selection.lease}`;
  let mine: z.infer<typeof lease> | undefined;
  if (leaseKey !== undefined) {
    const held = await state.get(leaseKey);
    const current = lease.safeParse(held);
    if (current.success && Date.parse(current.data.until) > now()) {
      throw new CarriedStateBusy(`another call holds the state of '${selection.lease}'; nothing was sent, and the call is retried`);
    }
    const next = { holder: ulid(), until: new Date(now() + (io.leaseMs ?? CARRIED_STATE_LEASE_MS)).toISOString() };
    // A compare-and-set on what was read: of two calls that both found it free, one wins.
    if (!(await state.swap(leaseKey, held, next))) {
      throw new CarriedStateBusy(`another call took the state of '${selection.lease}' first; nothing was sent, and the call is retried`);
    }
    mine = next;
  }
  try {
    const carried = await read(state, selection);
    const response = await call(carried);
    if (!response.ok) return response;
    const writes = connectorCallStateWrites.parse(response.state);
    const swaps = connectorCallStateSwaps.parse(response.swaps ?? []);
    const land = connectorCallLandings.parse(response.land ?? []);
    const holds = connectorCallStateHolds.parse(response.holds ?? []);
    const { swaps: _answered, land: _land, holds: _holds, ...answer } = response;
    const keys = selection.keys ?? [];
    const carriedKeys = [...keys, ...carried.map((r) => r.key)];
    // The whole answer is judged before anything lands, so one refused for its writes has landed nothing.
    if ((land.length > 0 || holds.length > 0) && !io.landing) {
      const what = land.length > 0 ? `a landing through '${land[0]!.operation}'` : `a hold on '${holds[0]!.key}'`;
      throw new Error(`the connector answered ${what}, and this call lands nothing; nothing was landed or written`);
    }
    if ((land.length > 0 || holds.length > 0) && selection.project) throw new Error('a projected read lands nothing; nothing was landed or written');
    const unheld = holds.find((h) => !carriedKeys.includes(h.key));
    if (unheld) throw new Error(`the connector answered a hold on '${unheld.key}', which this call did not carry; nothing was landed or written`);
    let apply: () => Promise<void> = async () => {};
    if (swaps.length > 0) {
      if (leaseKey !== undefined) throw new Error(`a call under a lease writes by put, fenced on it, and this one answered a swap of '${swaps[0]!.key}'; nothing was written`);
      if (writes.length > 0) throw new Error(`a call that holds no lease writes by compare and swap alone, and this one answered a write to '${writes[0]!.key}'; nothing was written`);
      if (selection.project) throw new Error(`a projected read writes nothing, and this one answered a swap of '${swaps[0]!.key}'; nothing was written`);
      const strayed = swaps.find((w) => !admitted(carriedKeys, w.key));
      if (strayed) throw new Error(`the connector answered a swap of '${strayed.key}', which this call did not carry; nothing was written`);
      apply = async () => {
        for (const w of swaps) await swapOne(state, w.key, w.expected, w.value === undefined ? null : w.value);
      };
    } else if (writes.length > 0) {
      if (leaseKey === undefined || mine === undefined) {
        throw new Error(`the connector answered state writes to a read, which writes nothing: ${writes[0]!.key}`);
      }
      const stray = writes.find((w) => !admitted(keys, w.key));
      if (stray) throw new Error(`the connector answered a write to '${stray.key}', which this call did not carry; nothing was written`);
      const fence = { key: leaseKey, expected: mine };
      apply = async () => {
        const landed = await state.putFenced(
          fence,
          writes.map((w) => ({ key: w.key, value: w.value === undefined ? null : w.value })),
        );
        if (!landed) throw new Error(`the lease on '${selection.lease}' passed to another call before the answer was written; nothing was written`);
      };
    }
    // Checked before the scope is opened, and again just before each landing, as the in-process
    // reconcile re-reads its binding just before it invokes. Not atomic with the landing: it narrows the
    // window to the check itself, as it is in process.
    const stillHeld = async (): Promise<void> => {
      for (const h of holds) {
        if (!(await holdsStill(state, h.key, h.expected))) {
          throw new Error(`'${h.key}' moved while the call ran, and what it lands was decided against it; nothing more was landed or written, and the record is read again`);
        }
      }
    };
    await stillHeld();
    if (land.length > 0) {
      const scope = await io.landing!.scope();
      for (const l of land) {
        await stillHeld();
        await scope.invoke(l.operation, l.input);
      }
    }
    await apply();
    return { ...answer, state: [] };
  } finally {
    // Given back only while it is still this call's; a failed release just runs out.
    if (leaseKey !== undefined && mine !== undefined) await state.swap(leaseKey, mine, null).catch(() => false);
  }
}

/**
 * One answered swap, against the store: `expected` is what the call was carried, and a call carries no
 * tombstone, so `null` (or nothing) matches a row that does not exist and a tombstone alike. Whether it
 * landed is not reported: one that lost is dropped, as the contract says.
 */
async function swapOne(state: FirstPartyConnectionState, key: string, expected: unknown, value: unknown): Promise<boolean> {
  if (expected !== null && expected !== undefined) return state.swap(key, expected, value);
  return (await state.swap(key, undefined, value)) || state.swap(key, null, value);
}

/**
 * Whether a row still holds what the call was carried: `null` (or nothing) for a row that does not exist
 * or is a tombstone, which a call carries alike; anything else by its serialised value.
 */
async function holdsStill(state: FirstPartyConnectionState, key: string, expected: unknown): Promise<boolean> {
  const live = await state.get(key);
  return JSON.stringify(live ?? null) === JSON.stringify(expected ?? null);
}

/** The rows a selection names, as the call carries them: tombstones left out, parsed against the contract's bounds. */
async function read(state: FirstPartyConnectionState, selection: CarriedStateSelection): Promise<ConnectorCallState> {
  const rows = new Map<string, unknown>();
  if (selection.prefix !== undefined) for (const row of await state.list(selection.prefix)) rows.set(row.key, row.value);
  for (const key of selection.keys ?? []) rows.set(key, await state.get(key));
  const entries = [...rows]
    .filter(([, value]) => value !== null && value !== undefined)
    .map(([key, value]) => ({ key, value: selection.project ? selection.project(key, value) : value }));
  const parsed = connectorCallState.safeParse(entries);
  if (!parsed.success) {
    throw new Error(`the connector state this call needs does not fit one call: ${parsed.error.issues[0]?.message ?? 'invalid'}`);
  }
  return parsed.data;
}
