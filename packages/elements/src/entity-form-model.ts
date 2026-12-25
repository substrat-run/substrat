/**
 * What `<sub-entity-form>` decides, with no DOM in it: the draft a person is editing, what is
 * checked before a save and what is sent, how the server's refusal lands on its fields, and the
 * round trip after a 412 (someone else saved first). A second renderer gets the same answers
 * from the same code.
 *
 * Imports nothing, so a helper costs no element.
 *
 *   - the draft holds what the controls hold (strings, and a boolean for a switch); `payloadOf`
 *     turns it into what the operation takes: a number as a number, money as its decimal string,
 *     a cleared nullable field as `null`. An edit sends only the fields that changed;
 *   - a 400 or 422 with `errors: [{ path, message }]` lands on the field named by the first
 *     segment of each path, and the rest on the form; a 403 is a wall, never a failure;
 *   - a 412 stops in `conflict`. `reload` reads the latest and takes it for every field the person
 *     did not touch, keeps the ones they did, and names those the server moved under them. The
 *     write's `If-Match` is the transport's: a generated client remembers it from the read.
 */

export type FieldKind = 'text' | 'longtext' | 'number' | 'money' | 'boolean' | 'date' | 'datetime' | 'choice' | 'reference';

export interface FieldSpec {
  key: string;
  label: string;
  /** Defaults to `text`. */
  kind?: FieldKind;
  /** An empty box is refused before any save. */
  required?: boolean;
  /** An emptied field is sent as `null`. Otherwise an empty one is left out (text sends `''`). */
  nullable?: boolean;
  hint?: string;
  placeholder?: string;
  readOnly?: boolean;
  /** For `choice`. */
  options?: readonly { value: string; label: string }[];
  /** For `reference`: the picker's source, filters, key and label. */
  source?: unknown;
  filters?: Readonly<Record<string, string>>;
  keyOf?(row: never): string;
  labelOf?(row: never): string;
  /** For `date` and `datetime`, `YYYY-MM-DD`. */
  min?: string;
  max?: string;
}

export type Values = Record<string, unknown>;
export type Draft = Record<string, string | boolean>;

export interface Issue {
  path: string;
  message: string;
}

export interface Problem {
  status: number | undefined;
  message: string;
  issues: Issue[];
}

export type FormPhase = 'editing' | 'saving' | 'saved' | 'conflict' | 'reloading';

/** A client-side refusal: the renderer turns each into its words. */
export type FormRefusal = 'required' | 'number' | 'decimal' | 'clear';

export interface FormState {
  phase: FormPhase;
  draft: Draft;
  /** A field's complaint: a `FormRefusal` from the form, or the server's own message. */
  errors: Record<string, string>;
  /** What the server said that belongs to no field, or why a reload failed. */
  formError: string | null;
  /** A 403: the person may not do this. */
  forbidden: boolean;
  /** The fields the person edited that the server changed meanwhile, after a reload. */
  movedUnder: string[];
  dirty: boolean;
}

export interface FormOptions {
  /** Sends `payload`. A refusal is a thrown error carrying `status` (and `errors`, or `body.errors`). */
  save(payload: Values): Promise<unknown>;
  /** The latest values, for the round trip after a 412. */
  load?(): Promise<Values>;
}

const kindOf = (field: FieldSpec): FieldKind => field.kind ?? 'text';
const DECIMAL = /^-?\d+(\.\d+)?$/;

const boxOf = (field: FieldSpec, value: unknown): string | boolean => {
  if (kindOf(field) === 'boolean') return value === true || value === 1 || value === '1';
  return value === null || value === undefined ? '' : String(value);
};

/** What the controls hold for these values; a field with no value is empty. */
export function draftOf(fields: readonly FieldSpec[], values: Values = {}): Draft {
  return Object.fromEntries(fields.map((f) => [f.key, boxOf(f, values[f.key])]));
}

/** The refusals the form itself can make, by field. */
export function checkDraft(fields: readonly FieldSpec[], draft: Draft, base?: Draft): Record<string, FormRefusal> {
  const out: Record<string, FormRefusal> = {};
  for (const f of fields) {
    if (f.readOnly) continue;
    const raw = draft[f.key];
    const text = typeof raw === 'string' ? raw.trim() : '';
    if (kindOf(f) === 'boolean') continue;
    if (text === '') {
      if (f.required) out[f.key] = 'required';
      // An edit that empties a field no write can send as empty would be left out, and the form
      // would say saved over a value the server still holds.
      else if (base && base[f.key] !== '' && !f.nullable && kindOf(f) !== 'text' && kindOf(f) !== 'longtext') out[f.key] = 'clear';
      continue;
    }
    if (kindOf(f) === 'number' && !Number.isFinite(Number(text))) out[f.key] = 'number';
    if (kindOf(f) === 'money' && !DECIMAL.test(text)) out[f.key] = 'decimal';
  }
  return out;
}

function valueOf(field: FieldSpec, raw: string | boolean | undefined): { send: boolean; value?: unknown } {
  const kind = kindOf(field);
  if (kind === 'boolean') return { send: true, value: raw === true };
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (text === '') {
    if (field.nullable) return { send: true, value: null };
    return kind === 'text' || kind === 'longtext' ? { send: true, value: '' } : { send: false };
  }
  if (kind === 'number') return { send: true, value: Number(text) };
  if (kind === 'text' || kind === 'longtext') return { send: true, value: raw };
  return { send: true, value: text };
}

/**
 * What the operation takes. With `base` (the values the form was opened on) only a field whose
 * box differs from it is sent, so an edit never overwrites what the person did not touch.
 */
export function payloadOf(fields: readonly FieldSpec[], draft: Draft, base?: Values): Values {
  return payloadFrom(fields, draft, base === undefined ? undefined : draftOf(fields, base));
}

function payloadFrom(fields: readonly FieldSpec[], draft: Draft, baseDraft?: Draft): Values {
  const out: Values = {};
  for (const f of fields) {
    if (f.readOnly) continue;
    if (baseDraft && draft[f.key] === baseDraft[f.key]) continue;
    const { send, value } = valueOf(f, draft[f.key]);
    if (send) out[f.key] = value;
  }
  return out;
}

/** The field issues in an error: its own `errors`, or those of a `body` or `problem` it carries. */
export function issuesOf(error: unknown): Issue[] {
  const e = error as { errors?: unknown; body?: { errors?: unknown }; problem?: { errors?: unknown } } | null;
  const list = [e?.errors, e?.body?.errors, e?.problem?.errors].find(Array.isArray) as unknown[] | undefined;
  return (list ?? []).flatMap((i) => {
    const issue = i as { path?: unknown; message?: unknown };
    return typeof issue?.message === 'string' ? [{ path: typeof issue.path === 'string' ? issue.path : '', message: issue.message }] : [];
  });
}

export function problemOf(error: unknown): Problem {
  const status = (error as { status?: unknown } | null)?.status;
  return {
    status: typeof status === 'number' ? status : undefined,
    message: error instanceof Error ? error.message : String((error as { message?: unknown } | null)?.message ?? error),
    issues: issuesOf(error),
  };
}

/** Each issue on the field its path starts with (the first complaint wins); the rest go on the form. */
export function errorsByField(fields: readonly FieldSpec[], issues: readonly Issue[]): { fields: Record<string, string>; form: string[] } {
  const keys = new Set(fields.map((f) => f.key));
  const out = { fields: {} as Record<string, string>, form: [] as string[] };
  for (const issue of issues) {
    const key = issue.path.split('.')[0]!;
    if (key === '') out.form.push(issue.message);
    else if (!keys.has(key)) out.form.push(`${issue.path}: ${issue.message}`);
    else if (!(key in out.fields)) out.fields[key] = issue.message;
  }
  return out;
}

export class EntityFormModel {
  state: FormState;
  #base: Draft;
  /** Whether this edits a row (sends what changed) or creates one (sends everything). */
  readonly #editing: boolean;

  constructor(
    public fields: readonly FieldSpec[],
    private readonly options: FormOptions,
    private readonly onChange: (state: FormState) => void,
    values?: Values,
  ) {
    this.#editing = values !== undefined;
    this.#base = draftOf(fields, values);
    this.state = { phase: 'editing', draft: { ...this.#base }, errors: {}, formError: null, forbidden: false, movedUnder: [], dirty: false };
  }

  /** The person edited a box. Its complaint goes, and a finished save is editing again. */
  change(key: string, value: string | boolean): void {
    const draft = { ...this.state.draft, [key]: value };
    const { [key]: _gone, ...errors } = this.state.errors;
    this.#set({
      draft,
      errors,
      dirty: this.#differs(draft),
      phase: this.state.phase === 'saved' ? 'editing' : this.state.phase,
    });
  }

  async submit(): Promise<void> {
    if (this.state.phase !== 'editing' && this.state.phase !== 'saved') return;
    const refused = checkDraft(this.fields, this.state.draft, this.#editing ? this.#base : undefined);
    if (Object.keys(refused).length > 0) {
      this.#set({ errors: refused, formError: null, forbidden: false });
      return;
    }
    const payload = payloadFrom(this.fields, this.state.draft, this.#editing ? this.#base : undefined);
    // Nothing changed on an edit: there is nothing to write, so no empty write is made.
    if (this.#editing && Object.keys(payload).length === 0) return;
    this.#set({ phase: 'saving', errors: {}, formError: null, forbidden: false });
    try {
      await this.options.save(payload);
    } catch (error) {
      this.#refused(problemOf(error));
      return;
    }
    this.#base = { ...this.state.draft };
    this.#set({ phase: 'saved', dirty: false, movedUnder: [] });
  }

  /**
   * After a 412: read the latest and take it for every field the person did not touch. With
   * `keepMine` (the default) their own edits stay, and a field the server also moved is named in
   * `movedUnder`; without it the form is the latest again.
   */
  async reload({ keepMine = true }: { keepMine?: boolean } = {}): Promise<void> {
    if (this.state.phase !== 'conflict' || !this.options.load) return;
    this.#set({ phase: 'reloading', formError: null });
    let latest: Values;
    try {
      latest = await this.options.load();
    } catch (error) {
      this.#set({ phase: 'conflict', formError: problemOf(error).message });
      return;
    }
    this.rebase(latest, keepMine);
    this.#set({ phase: 'editing', formError: null });
  }

  /**
   * Take `latest` as the stored row: every box the person has not touched shows it, the ones
   * they have touched stay, and a touched one the stored row also moved is named in `movedUnder`.
   * What a refreshed read and a reload after a 412 both do, so a live page never wipes typing.
   */
  rebase(latest: Values, keepMine = true): void {
    const was = this.#base;
    const next = draftOf(this.fields, latest);
    const draft: Draft = { ...next };
    const movedUnder: string[] = [];
    if (keepMine) {
      for (const f of this.fields) {
        if (this.state.draft[f.key] === was[f.key]) continue;
        draft[f.key] = this.state.draft[f.key]!;
        if (next[f.key] !== was[f.key]) movedUnder.push(f.key);
      }
    }
    this.#base = next;
    const kept = keepMine ? this.state.errors : {};
    this.#set({ draft, errors: Object.fromEntries(Object.entries(kept).filter(([k]) => draft[k] === this.state.draft[k])), movedUnder, dirty: this.#differs(draft, next) });
  }

  /** After a created row is saved: empty boxes for the next one, still saying it saved. */
  clear(): void {
    this.#base = draftOf(this.fields);
    this.#set({ draft: { ...this.#base }, errors: {}, movedUnder: [], dirty: false });
  }

  #differs(draft: Draft, base: Draft = this.#base): boolean {
    return this.fields.some((f) => draft[f.key] !== base[f.key]);
  }

  #refused(problem: Problem): void {
    if (problem.status === 412) return this.#set({ phase: 'conflict' });
    if (problem.status === 403) return this.#set({ phase: 'editing', forbidden: true });
    const mapped = errorsByField(this.fields, problem.issues);
    const formError = mapped.form.length > 0 ? mapped.form.join(' ') : Object.keys(mapped.fields).length > 0 ? null : problem.message;
    this.#set({ phase: 'editing', errors: mapped.fields, formError });
  }

  #set(change: Partial<FormState>): void {
    this.state = { ...this.state, ...change };
    this.onChange(this.state);
  }
}
