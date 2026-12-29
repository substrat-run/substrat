import type { IssuerPoint, IssuerRewindEnded, IssuerRewindKeep, IssuerRewindSettled, IssuerRewindStarted, IssuerRewindState } from '@substrat-run/contracts';
import { ISSUER_CLOSED } from './do-contract.js';
import { log } from './log.js';
import { partitionCount } from './partition-switch.js';
import {
  ASKED, CLOSED_AT, CLOSED_AT_LEAST_MS, DAILY_POINT_MS, ENDED, NOTE,
  RewindRefused, endEverything, keepPoint, lock, noteSchema, ownPoints, publicPoint, readLists, refusalOf, returned, schemaMoved, takeBookmark, undoHorizon, unlock,
  type Note, type PointInTime, type RewindStorage,
} from './rewind.js';
import type { KeeperOp, KeeperOps, StoredPoint } from './rewind-keeper.js';

/** The keeper as its object answers it over RPC (`AuthPartitionDO.keeperCall`). */
export interface KeeperRpc {
  keeperCall(op: KeeperOp, args: readonly unknown[]): Promise<unknown>;
  destroyStorage(): Promise<void>;
}

const NO_POINTS = 'this issuer records no points: its people are in partitions, or its entry binds no keeper';
/** A closed issuer that could not ask its keeper looks again this soon, with nobody calling it. */
export const ASK_AGAIN_MS = 5 * 60_000;

interface Deps {
  storage: RewindStorage;
  pit(): PointInTime;
  keeper(): KeeperRpc | undefined;
  /** An instance the platform provisioned; only its staff can ask for any of this. */
  hosted(): boolean;
  /** Whether a password signs in only with a verified address, as this storage says it now. */
  verifiedOnly(): boolean;
  /** Restart this object once the answer under way is out. */
  restart(): void;
  now(): number;
}

/** One issuer object's half of a rewind: whether it is open, its points, and the calls of the staff doors. */
export class RewindDoor {
  /** Found at the start. The note this object writes itself while it takes a point is not one. */
  #note: Note | undefined;
  #confirmed = false;
  /** Set while a rewind is being armed, and until the restart. */
  #shut = false;
  #armed: string | undefined;
  #taking: Promise<unknown> = Promise.resolve();
  #nextDaily: number | undefined;

  constructor(private readonly deps: Deps) {}

  /** First thing at a start, before its DDL; the answer is called after it. Never fails the start. */
  async starting(): Promise<() => void> {
    const { storage } = this.deps;
    this.#note = storage.kv.get<Note>(NOTE);
    unlock(storage.sql);
    const moved = await schemaMoved(storage);
    // A point here is what the storage was before this release changed it. While a note stands none is taken.
    if (moved?.holdsData && !this.#note && this.deps.hosted()) await this.#record('schema').catch(() => undefined);
    return () => { if (moved) noteSchema(storage.kv, moved.to); };
  }

  #keeper(): KeeperRpc {
    const rpc = this.deps.keeper();
    if (!rpc) throw new RewindRefused(409, NO_POINTS);
    return rpc;
  }

  async #ask<K extends KeeperOp>(op: K, ...args: Parameters<KeeperOps[K]>): Promise<ReturnType<KeeperOps[K]>> {
    return (await this.#keeper().keeperCall(op, args)) as ReturnType<KeeperOps[K]>;
  }

  /** Costs nothing where no start found a note, which is every issuer that was not rewound. */
  async gate(): Promise<IssuerRewindState['state']> {
    if (this.#shut) return 'rewinding';
    if (!this.#note) return 'open';
    if (this.#confirmed) return 'rewound';
    const { kv } = this.deps.storage;
    const note = this.#note;
    let answer: ReturnType<KeeperOps['armedEver']>;
    try {
      answer = await this.#ask('armedEver', note.pointId);
    } catch (error) {
      log.error('closed: a note says this issuer may have been rewound, and its keeper did not answer', { error });
      return 'unknown';
    }
    // Another request asked too, and was answered first.
    if (this.#note !== note) return this.gate();
    if (!answer.armed) {
      log.warn('a point was being recorded when this issuer stopped; nothing was rewound', { point: note.pointId });
      kv.delete(NOTE);
      this.#note = undefined;
      return 'open';
    }
    // The time in the storage is another rewind's when it is from before the last one was armed.
    const at = kv.get<number>(CLOSED_AT);
    if (at === undefined || at <= answer.lastAt) kv.put(CLOSED_AT, this.deps.now());
    this.#confirmed = true;
    log.warn('this issuer was taken back to an earlier point, and is closed until its sign-ins are ended', { point: note.pointId });
    return 'rewound';
  }

  async refuseWhileClosed(): Promise<void> {
    if ((await this.gate()) !== 'open') throw new Error(ISSUER_CLOSED);
  }

  // -- points -------------------------------------------------------------------

  #canRecord(): boolean {
    return this.deps.keeper() !== undefined && partitionCount(this.deps.storage.sql) === undefined;
  }

  /** One at a time, so one's note is never in another's bookmark. */
  #take(reason: StoredPoint['reason']): Promise<StoredPoint> {
    const run = async () => {
      if (!this.#canRecord()) throw new RewindRefused(409, NO_POINTS);
      // Rewound storage holds a note already, and must keep it.
      return takeBookmark(this.deps.storage, this.deps.pit(), reason, !this.#note, this.deps.now);
    };
    const taken = this.#taking.then(run, run);
    this.#taking = taken.catch(() => undefined);
    return taken;
  }

  async #record(reason: 'schema' | 'daily' | 'staff'): Promise<StoredPoint> {
    const point = await this.#take(reason);
    keepPoint(this.deps.storage.kv, point, this.deps.now());
    return point;
  }

  /** After a request was answered. In memory but for one read a start and one point a day. */
  async daily(): Promise<void> {
    if (this.#note || this.#shut || !this.deps.hosted() || !this.#canRecord()) return;
    const now = this.deps.now();
    this.#nextDaily ??= Date.parse(ownPoints(this.deps.storage.kv)[0]?.takenAt ?? '1970-01-01') + DAILY_POINT_MS;
    if (now < this.#nextDaily) return;
    // Before the await, so the requests meanwhile do not each take one; and one that fails waits an hour.
    this.#nextDaily = now + 3_600_000;
    await this.#record('daily');
    this.#nextDaily = now + DAILY_POINT_MS;
  }

  async #points(): Promise<StoredPoint[]> {
    const undo = this.deps.keeper() ? await this.#ask('undoPoints') : [];
    return [...ownPoints(this.deps.storage.kv), ...undo].sort((a, b) => (a.takenAt < b.takenAt ? 1 : -1));
  }

  async #point(id: string): Promise<StoredPoint> {
    const point = (await this.#points()).find((p) => p.id === id);
    if (!point) throw new RewindRefused(409, 'this issuer recorded no such point');
    return point;
  }

  // -- the staff doors ----------------------------------------------------------

  async state(): Promise<IssuerRewindState> {
    const { storage: { sql, kv }, now } = this.deps;
    const state = await this.gate();
    const closedAt = kv.get<number>(CLOSED_AT);
    const lists = state === 'rewound' ? (await this.#ask('forEnd')).lists : null;
    const back = lists && await returned(sql, lists);
    return {
      state,
      endFrom: state === 'rewound' && closedAt !== undefined ? new Date(closedAt + CLOSED_AT_LEAST_MS).toISOString() : null,
      returned: back && {
        administrators: back.administrators, clients: back.clients, passwords: back.passwords, addresses: back.addresses, accounts: back.accounts.length,
      },
      points: (await this.#points()).map((p) => publicPoint(sql, p, now())),
    };
  }

  async check(pointId: string): Promise<IssuerPoint> {
    if (!this.#canRecord()) throw new RewindRefused(409, NO_POINTS);
    if ((await this.gate()) === 'unknown') throw new RewindRefused(503, 'this issuer could not ask its keeper; try again');
    const { sql } = this.deps.storage;
    const point = await this.#point(pointId);
    const refusal = refusalOf(sql, point, this.deps.now());
    if (refusal) throw new RewindRefused(409, `not to this point: ${refusal}`);
    return publicPoint(sql, point, this.deps.now());
  }

  async recordPoint(reason: 'staff' | 'undo'): Promise<IssuerPoint> {
    const { sql } = this.deps.storage;
    const now = this.deps.now();
    if (reason === 'staff') {
      if ((await this.gate()) !== 'open') throw new RewindRefused(409, ISSUER_CLOSED);
      return publicPoint(sql, await this.#record('staff'), now);
    }
    // First, so a note that a cut-off point left is gone, and not in this one's bookmark.
    if ((await this.gate()) === 'unknown') throw new RewindRefused(503, 'this issuer could not ask its keeper; try again');
    const point = await this.#take('undo');
    await this.#ask('putUndo', point, undoHorizon(now));
    return publicPoint(sql, point, now);
  }

  /**
   * Go back. In this order: shut, judge, lock, the lists and "armed" to the keeper, the restore armed, the
   * answer, the restart. Up to the restore a failure leaves the issuer as it was, open again. From there on it
   * restarts whatever the provider said, since a restore that failed may still come: settle says what became of it.
   */
  async start(input: { rewindId: string; pointId: string; undoId: string }): Promise<IssuerRewindStarted> {
    if (this.#shut) throw new RewindRefused(409, 'this issuer is already being taken back');
    const checked = await this.check(input.pointId);
    const [point, undo] = [await this.#point(input.pointId), (await this.#ask('undoPoints')).find((p) => p.id === input.undoId)];
    if (!undo) throw new RewindRefused(409, 'there is no point to undo this with: record one first');
    if (this.#shut) throw new RewindRefused(409, 'this issuer is already being taken back');
    const { storage: { sql, kv }, now } = this.deps;
    const undoRefusal = refusalOf(sql, undo, now());
    if (undoRefusal) throw new RewindRefused(409, `not now, since nothing could undo it: ${undoRefusal}`);
    this.#shut = true;
    let told = false;
    try {
      await this.#taking;
      // From here a deletion or a shut-out is either in what is judged and read, or refused.
      lock(sql);
      const refusal = refusalOf(sql, point, now());
      if (refusal) throw new RewindRefused(409, `not to this point: ${refusal}`);
      // From rewound storage nothing is read: it lacks who was shut out since, and the keeper has them.
      const lists = this.#note ? null : await readLists(sql, this.deps.verifiedOnly(), now());
      kv.put(ASKED, [input.rewindId, ...(kv.get<string[]>(ASKED) ?? [])].slice(0, 20));
      told = true;
      await this.#ask('arm', { rewindId: input.rewindId, pointId: point.id, at: now() }, lists);
      this.#armed = input.rewindId;
      await this.deps.pit().restore(point.bookmark);
    } catch (error) {
      if (this.#armed) {
        log.error('the restore answered with an error, and this issuer restarts to see what became of it', { error });
        this.deps.restart();
        throw new RewindRefused(503, 'the restore did not answer as it should: settle this rewind to see what became of it');
      }
      unlock(sql);
      this.#shut = false;
      // The keeper may hold it as armed, or hear of it only later: the first is called off, the second refused.
      const calledOff = !told || await this.#ask('answer', input.rewindId).then(() => this.#ask('notRewound', input.rewindId)).then(() => true, () => false);
      if (!calledOff) throw new RewindRefused(503, 'the rewind was not started, and the keeper could not be told: settle this rewind');
      if (error instanceof RewindRefused) throw error;
      log.error('a rewind was not armed, and nothing was changed', { error });
      throw new RewindRefused(409, 'the rewind could not be started, and nothing was changed');
    }
    log.warn('this issuer restarts to go back to an earlier point', { point: point.id, takenAt: point.takenAt });
    this.deps.restart();
    return { rewindId: input.rewindId, point: checked };
  }

  /** What became of a rewind. Armed and not restarted is not an answer: a later restart would still go back. */
  async settle(rewindId: string): Promise<IssuerRewindSettled> {
    if (this.#shut) {
      if (this.#armed) this.deps.restart();
      return { outcome: 'restarting' };
    }
    const entry = await this.#ask('answer', rewindId);
    if (entry.state === 'not-rewound') return { outcome: 'not-rewound' };
    if (entry.state === 'ended') return { outcome: 'ended' };
    const state = await this.gate();
    // First, since a restart may still be to come.
    if (state !== 'open' && state !== 'rewound') throw new RewindRefused(503, 'this issuer could not ask its keeper; try again');
    const { kv } = this.deps.storage;
    // Before the note is believed: that may be an earlier rewind's. Storage that went back does not hold the
    // id, since every point is from before its own start.
    if (kv.get<string[]>(ASKED)?.includes(rewindId)) {
      await this.#ask('notRewound', rewindId);
      return { outcome: 'not-rewound' };
    }
    if (state === 'rewound') return { outcome: 'rewound' };
    // Open, and the keeper still waits: the end's last call was lost, or the restore never came.
    const ended = kv.get<IssuerRewindEnded>(ENDED);
    if (ended?.rewindIds.includes(rewindId)) {
      await this.#ask('ended', ended.rewindIds);
      return { outcome: 'ended' };
    }
    // Other storage than the one that was asked, and no note in it. "It did not go back" is never a guess: close.
    log.error('this issuer went back to an earlier point, and the point carried no note', { point: entry.pointId });
    this.#note = { pointId: entry.pointId };
    kv.put(NOTE, this.#note);
    return this.settle(rewindId);
  }

  /** End what the rewind brought back, and open. Repeated, it answers what the first one did. */
  async end(keep: IssuerRewindKeep = { administrators: [], clients: [] }): Promise<IssuerRewindEnded> {
    const { storage, now } = this.deps;
    const state = await this.gate();
    if (state === 'open') {
      const ended = storage.kv.get<IssuerRewindEnded>(ENDED);
      if (!ended) throw new RewindRefused(409, 'this issuer was not taken back, so there is nothing to end');
      await this.#ask('ended', ended.rewindIds);
      return ended;
    }
    if (state !== 'rewound') throw new RewindRefused(503, 'this issuer is not ready for it; try again');
    const from = storage.kv.get<number>(CLOSED_AT)! + CLOSED_AT_LEAST_MS;
    if (now() < from) throw new RewindRefused(409, `not before ${new Date(from).toISOString()}: signed calls from before the rewind could still be sent again`);
    const { lists, rewindIds } = await this.#ask('forEnd');
    if (!lists) {
      // Ended by another call meanwhile, which dropped them.
      if (!this.#note) return this.end();
      throw new RewindRefused(503, 'who was shut out could not be read, so this issuer stays closed');
    }
    const report = endEverything(storage, lists, rewindIds, keep, await returned(storage.sql, lists), this.deps.verifiedOnly(), now());
    this.#note = undefined;
    this.#confirmed = false;
    await this.#ask('ended', rewindIds);
    return report;
  }
}
