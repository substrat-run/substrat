/**
 * What an entity detail knows, with no DOM in it: one record's read, which of four things a read
 * can come to, the label/value pairs a record's fields make, the related lists it carries, and
 * what an action on it comes to.
 *
 * Its pairs are the table's cells. A field has the table's kinds (`text`, `number`, `money`,
 * `date`, `datetime`, `relative`, `badge`, `boolean`, `code`) and is formatted by the table's own
 * `cellText`, so a value reads the same in a row and on its record. A field's link goes through
 * `safeHref`, the one rule for an address that came from data.
 *
 * A read that does not give the record is one of four, and each is told apart on screen:
 *
 *   - 404: the record is not there (`not-found`), which is not an error and not a wall;
 *   - 403: the person may not see it (`forbidden`), never "not found";
 *   - any other failure with nothing shown: `error`, with the server's message, to try again;
 *   - any failure over a record already on screen: the record stays, the problem shows above it.
 *
 * An action is the table's `RowAction`, with the table's answers: a 403 is about this record
 * (`refused`), a 409 or 404 means it went stale, so it is read again before the problem is
 * shown, and anything else is `failed`. A re-read keeps the record on screen until the new one
 * lands, and an answer to an older read is dropped.
 */
import { safeHref } from './internal/safe-href.js';
import {
  actionsIn,
  cellText,
  type CellKind,
  type CellText,
  type CellWords,
  type ColumnSpec,
  type Problem,
  type RowAction,
  type TableSource,
  type Tone,
} from './entity-table-model.js';

export { safeHref };

/** One field of the record: the table's column without its sorting and width, plus a group. */
export interface DetailField<T> {
  key: string;
  label: string;
  /** Defaults to `record[key]`. */
  value?(record: T): unknown;
  /** Defaults to `text`. */
  kind?: CellKind;
  /** For `badge`: a tone per value. An unlisted value is `neutral`. */
  tones?: Readonly<Record<string, Tone>>;
  /** For `money`: an ISO 4217 code. */
  currency?: string;
  /** Makes the value a link. Only a hash, a path or an http(s) address is drawn as one. */
  href?(record: T): string | null;
  /** Fields with the same group are listed together under its heading. */
  group?: string;
}

/** A list of child entities shown with the record: a read for them, given the record. */
export interface RelatedSpec<T, C = unknown> {
  id: string;
  label: string;
  /** The child entity's read for this record — the table's own source. */
  source(record: T): TableSource<C>;
  /** Absent, always shown. */
  when?(record: T): boolean;
}

export type DetailPhase = 'loading' | 'ready' | 'not-found' | 'forbidden' | 'error';

export interface DetailState<T> {
  phase: DetailPhase;
  record: T | null;
  /** A re-read is under way over the record on screen. */
  refreshing: boolean;
  /** The id of the action running, or null. */
  busy: string | null;
  /** Something to say above the record that does not replace it; over nothing, the `error`'s message. */
  problem: Problem | null;
}

/** A field, read from a record: what it says and how. */
export interface DetailPair {
  key: string;
  label: string;
  kind: CellKind | undefined;
  cell: CellText;
  /** Set only when the field links somewhere a link may go. */
  href: string | null;
}

const statusOf = (error: unknown): number | undefined => {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === 'number' ? status : undefined;
};

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The record's fields as label/value pairs, formatted as the table formats a cell. */
export function detailPairs<T>(fields: readonly DetailField<T>[], record: T, now: Date, locale?: string, words?: CellWords): DetailPair[] {
  return fields.map((field) => {
    const column: ColumnSpec<T, string> = {
      key: field.key,
      label: field.label,
      ...(field.value ? { value: field.value } : {}),
      ...(field.kind ? { kind: field.kind } : {}),
      ...(field.tones ? { tones: field.tones } : {}),
      ...(field.currency ? { currency: field.currency } : {}),
    };
    const cell = cellText(column, record, now, locale, words);
    const raw = cell.blank ? null : (field.href?.(record) ?? null);
    return { key: field.key, label: field.label, kind: field.kind, cell, href: raw === null ? null : (safeHref(raw) ?? null) };
  });
}

/** The pairs under their group headings, in the order the groups and fields first appear. */
export function groupPairs<T>(fields: readonly DetailField<T>[], pairs: readonly DetailPair[]): Array<{ group: string | undefined; pairs: DetailPair[] }> {
  const out: Array<{ group: string | undefined; pairs: DetailPair[] }> = [];
  pairs.forEach((pair, i) => {
    const group = fields[i]?.group;
    const into = out.find((entry) => entry.group === group);
    if (into) into.pairs.push(pair);
    else out.push({ group, pairs: [pair] });
  });
  return out;
}

/** The related lists that apply to this record. */
export const relatedFor = <T, R extends RelatedSpec<T, any>>(related: readonly R[], record: T): R[] => related.filter((r) => !r.when || r.when(record));

export class EntityDetailModel<T> {
  state: DetailState<T> = { phase: 'loading', record: null, refreshing: false, busy: null, problem: null };

  /** Bumped by every read, so an answer that lands after a newer one is dropped, not shown. */
  #generation = 0;

  constructor(
    private readonly read: () => Promise<T>,
    private readonly onChange: (state: DetailState<T>) => void,
  ) {}

  #set(patch: Partial<DetailState<T>>): void {
    this.state = { ...this.state, ...patch };
    this.onChange(this.state);
  }

  /** Read the record. Over a record already shown it is a refresh, and a failure leaves the record. */
  async load(keep: Problem | null = null): Promise<void> {
    const generation = ++this.#generation;
    const shown = this.state.phase === 'ready';
    this.#set(shown ? { refreshing: true } : { phase: 'loading', problem: null });
    try {
      const record = await this.read();
      if (generation !== this.#generation) return;
      this.#set({ phase: 'ready', record, refreshing: false, problem: keep });
    } catch (error) {
      if (generation !== this.#generation) return;
      const status = statusOf(error);
      if (status === 403) this.#set({ phase: 'forbidden', record: null, refreshing: false, problem: null });
      else if (status === 404) this.#set({ phase: 'not-found', record: null, refreshing: false, problem: null });
      else if (shown) this.#set({ refreshing: false, problem: { kind: 'failed', message: messageOf(error) } });
      else this.#set({ phase: 'error', record: null, refreshing: false, problem: { kind: 'failed', message: messageOf(error) } });
    }
  }

  /** The actions on offer. A detail has no views, so every action that is not for a view only. */
  actions(all: readonly RowAction<T>[]): RowAction<T>[] {
    return actionsIn(all, null);
  }

  /** Run an action on the record, then read it again. True when it ran and the read after it raised no problem. */
  async run(action: RowAction<T>): Promise<boolean> {
    const record = this.state.record;
    if (this.state.busy || record === null || this.state.phase !== 'ready') return false;
    this.#set({ busy: action.id, problem: null });
    try {
      await action.run(record);
      this.#set({ busy: null });
      await this.load();
      return this.state.problem === null;
    } catch (error) {
      const status = statusOf(error);
      this.#set({ busy: null });
      if (status === 409 || status === 404) {
        await this.load({ kind: 'stale', message: 'This changed somewhere else. It was read again.', said: { kind: 'changed' } });
      } else {
        this.#set({ problem: { kind: status === 403 ? 'refused' : 'failed', message: messageOf(error) } });
      }
      return false;
    }
  }
}
