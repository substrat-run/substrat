import type { IssuerPointReason } from '@substrat-run/contracts';

/**
 * What must outlive a rewind of an issuer (`rewind.ts`), kept in a second object beside it that no
 * rewind touches: an `AuthPartitionDO` addressed by {@link keeperName}, which holds nobody's rows.
 * All of it is in the object's key-value storage; no table is made for it.
 *
 *  - **Every point ever armed**, for as long as the issuer lives. A start that finds a note asks
 *    whether its point is one. Asking for the LAST one would be wrong: the storage a second rewind
 *    is undone to carries the note of the first.
 *  - **The points that undo a rewind.** The issuer's own list goes back with it.
 *  - **Who was shut out, who administered, everybody's sign-in methods and address, which clients were on, and
 *    which one-time client proofs were used**, as they were
 *    just before the rewind. Dropped when the rewind is ended, or turns out never to have happened.
 */
export const keeperName = (issuer: string): string => `${issuer}/keeper`;

/** A point with the provider's bookmark for it. The bookmark never leaves the issuer and its keeper. */
export interface StoredPoint {
  id: string;
  takenAt: string;
  reason: IssuerPointReason;
  bookmark: string;
}

export interface Lists {
  /** Id, when it ends (ms) or null, and whether SCIM set it: SCIM lifts only its own. */
  shutOut: [id: string, expires: number | null, scim: boolean][];
  administrators: string[];
  /**
   * Every client: whether it was off, and what the platform's pause of it saved, null where it was not
   * paused. The platform's resume puts the saved value back, so 1 is a client that was off by hand before.
   */
  clients: [id: string, off: boolean, saved: number | null][];
  /** Whether anybody could sign in and administer. */
  administered: boolean;
  /** Everybody, with a digest of their address under {@link key}: enough to see that it is another, not what it is. */
  people: [id: string, address: string][];
  /** Every sign-in method's row, with when its password was set last; null where it is not a password. */
  methods: [id: string, passwordSetAt: number | null][];
  /** Used and not expired: id and expiry (ms). */
  proofs: [id: string, expires: number][];
  /** Made with these lists and dropped with them, so lists kept for a second rewind are read by the same one. */
  key: string;
}
type Rows = Exclude<keyof Lists, 'key' | 'administered'>;
const KINDS: Rows[] = ['shutOut', 'administrators', 'clients', 'people', 'methods', 'proofs'];

export interface Armed {
  rewindId: string;
  pointId: string;
  /** Epoch ms. */
  at: number;
  state: 'armed' | 'ended' | 'not-rewound';
}

/** One call; every method answers at once, so an object runs each to its end. */
export interface KeeperOps {
  /** Stored BEFORE the restore is armed. Without `lists` the ones it holds stay, and it must hold some. Once for each rewind. */
  arm(entry: Omit<Armed, 'state'>, lists: Lists | null): void;
  /** Whether the point was EVER armed, and when any was armed last. */
  armedEver(pointId: string): { armed: boolean; lastAt: number };
  /** What became of a rewind. One it never heard of is written down as not rewound in the same step, so one still on its way here is refused by `arm`. */
  answer(rewindId: string): Armed;
  putUndo(point: StoredPoint, dropBefore: string): void;
  undoPoints(): StoredPoint[];
  /** For the end: the lists, and the rewinds it ends. */
  forEnd(): { lists: Lists | null; rewindIds: string[] };
  ended(rewindIds: string[]): void;
  /** Only from where that is proven: before the restore was called, or by the storage that was left behind. */
  notRewound(rewindId: string): void;
}
export type KeeperOp = keyof KeeperOps;

const ARMED = 'keeper:armed';
const UNDO = 'keeper:undo';
const LISTS = 'keeper:lists:';
/** Rows in one stored value, so none comes near the 2 MB one may hold. */
const PER_VALUE = 5_000;

/** An object's synchronous key-value storage (`ctx.storage.kv`), as far as a rewind uses it. */
export interface Kv {
  get<T>(key: string): T | undefined;
  put<T>(key: string, value: T): void;
  delete(key: string): boolean;
  list<T = unknown>(options: { prefix: string }): Iterable<[string, T]>;
}

interface KeeperStorage {
  kv: Kv;
  transactionSync<T>(fn: () => T): T;
}

export function keeperOps(storage: KeeperStorage): KeeperOps {
  const { kv } = storage;
  const armed = () => kv.get<Armed[]>(ARMED) ?? [];
  const lists = (): Lists | null => {
    const head = kv.get<Pick<Lists, 'key' | 'administered'> & { parts: Record<Rows, number> }>(`${LISTS}head`);
    if (!head) return null;
    const read = (kind: Rows): unknown[] =>
      Array.from({ length: head.parts[kind] }, (_, i) => {
        const part = kv.get<unknown[]>(`${LISTS}${kind}:${i}`);
        // Never a shorter list: whoever is missing from it would be let in.
        if (!part) throw new Error(`the keeper's ${kind} list is not whole`);
        return part;
      }).flat();
    return { key: head.key, administered: head.administered, ...Object.fromEntries(KINDS.map((kind) => [kind, read(kind)])) } as Lists;
  };
  const dropLists = () => {
    for (const key of Array.from(kv.list({ prefix: LISTS }), ([k]) => k)) kv.delete(key);
  };
  const putLists = (all: Lists) => {
    dropLists();
    const put = (kind: Rows): number => {
      const rows: unknown[] = all[kind];
      const parts = Math.ceil(rows.length / PER_VALUE);
      for (let i = 0; i < parts; i++) kv.put(`${LISTS}${kind}:${i}`, rows.slice(i * PER_VALUE, (i + 1) * PER_VALUE));
      return parts;
    };
    kv.put(`${LISTS}head`, { key: all.key, administered: all.administered, parts: Object.fromEntries(KINDS.map((kind) => [kind, put(kind)])) });
  };
  /** Settle `ids`; with no rewind left open the lists have done their work. */
  const settle = (ids: string[], state: Armed['state']) => {
    const next = armed().map((a) => (a.state === 'armed' && ids.includes(a.rewindId) ? { ...a, state } : a));
    kv.put(ARMED, next);
    if (!next.some((a) => a.state === 'armed')) dropLists();
  };
  const whole = <A extends unknown[], R>(fn: (...args: A) => R) => (...args: A): R => storage.transactionSync(() => fn(...args));

  return {
    arm: whole((entry, given) => {
      if (armed().some((a) => a.rewindId === entry.rewindId)) throw new Error('what became of this rewind was already said');
      if (given) putLists(given);
      else if (!lists()) throw new Error('the keeper holds no list of who was shut out');
      kv.put(ARMED, [...armed(), { ...entry, state: 'armed' }]);
    }),
    armedEver: (pointId) => {
      const all = armed();
      return { armed: all.some((a) => a.pointId === pointId), lastAt: Math.max(0, ...all.map((a) => a.at)) };
    },
    answer: whole((rewindId) => {
      const known = armed().find((a) => a.rewindId === rewindId);
      if (known) return known;
      const never: Armed = { rewindId, pointId: '', at: 0, state: 'not-rewound' };
      kv.put(ARMED, [...armed(), never]);
      return never;
    }),
    putUndo: whole((point, dropBefore) => {
      kv.put(UNDO, [point, ...(kv.get<StoredPoint[]>(UNDO) ?? []).filter((p) => p.takenAt >= dropBefore)]);
    }),
    undoPoints: () => kv.get<StoredPoint[]>(UNDO) ?? [],
    forEnd: () => ({ lists: lists(), rewindIds: armed().filter((a) => a.state === 'armed').map((a) => a.rewindId) }),
    ended: whole((ids) => settle(ids, 'ended')),
    notRewound: whole((id) => settle([id], 'not-rewound')),
  };
}

export const KEEPER_OPS: ReadonlySet<KeeperOp> = new Set<KeeperOp>([
  'arm', 'armedEver', 'answer', 'putUndo', 'undoPoints', 'forEnd', 'ended', 'notRewound',
]);
