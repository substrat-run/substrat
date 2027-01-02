/**
 * Several switches in one setting. Cloudflare allows a Worker 128 variables and secrets together, so a
 * switch that takes a place of its own is a place a credential cannot have. `SWITCHES` holds them as
 * lines, `NAME=value`, one switch a line.
 *
 * A switch named in {@link LINE_SWITCHES} is read through {@link switchOf} and never off `env`: neither the
 * worker's `Env` nor a reader's own type declares it, so a reader that goes round the line does not compile. A setting of the same
 * name always wins over the line, `off` and the empty string included, so a switch can be taken back with
 * one command whatever the line says.
 *
 * What stays a setting of its own: a key, a credential or an address; a switch that must not read as unset when
 * its row is lost, such as a stop (`ENVIRONMENT_QUEUED_PEER_CALLS`, `CONNECTOR_SWEEP_PAUSED`) or a check that is
 * on (`RELAY_REQUIRE_CALLER`); and a switch a second worker reads too (`GATED_FENCE`), since the line is this
 * worker's alone. A name that is not in the table is shown to staff and applied to nothing.
 *
 * `scripts/switch.mjs` imports this file as Node runs it, so it imports nothing.
 */

/** What each switch the line may hold does. Its values are its own reader's to judge. */
export const LINE_SWITCHES = {
  /**
   * scope-facets.md §8: the apps whose pushes may carry a supervised broker's facet, in the forms
   * `SCOPE_FACETS` takes and never opened by it: a script that has run one takes no version without it again.
   */
  BROKER_FACETS: '`on` for every app, or exact registry app IDs, comma-separated. Unset: none.',
} as const;

export type LineSwitch = keyof typeof LINE_SWITCHES;

export const isLineSwitch = (name: string): name is LineSwitch => Object.hasOwn(LINE_SWITCHES, name);

/** What the worker's own `Env` declares of all this. */
export interface SwitchLineEnv {
  /** The line: one `NAME=value` a line, each name one of `LINE_SWITCHES`. Changed with `scripts/switch.mjs`, never by hand. */
  SWITCHES?: string;
}

export interface SwitchLine {
  /** What the line gives each name, known or not. A name given twice has no value: which row was meant is not known. */
  readonly values: ReadonlyMap<string, string>;
  /** Names this release reads nothing from: a switch of a later release, or one whose reader is gone. */
  readonly unknown: readonly string[];
  /** What is wrong with the line, in words and without any row's text. The other rows are read as written. */
  readonly problems: readonly string[];
}

export function parseSwitchLine(raw: string | undefined): SwitchLine {
  const values = new Map<string, string>();
  const twice = new Set<string>();
  const problems: string[] = [];
  for (const [i, row] of (raw ?? '').split('\n').entries()) {
    const text = row.trim();
    if (text === '') continue;
    const eq = text.indexOf('=');
    const name = text.slice(0, Math.max(eq, 0)).trim();
    // The text is not repeated: what a person pasted here by mistake may be a credential. Nor is one in capitals
    // and digits that ends in `=` taken for a name: a name has an underscore.
    if (!/^[A-Z][A-Z0-9]*(_[A-Z0-9]+)+$/.test(name)) problems.push(`row ${i + 1} is not NAME=value, and says nothing`);
    else if (values.has(name)) twice.add(name);
    else values.set(name, text.slice(eq + 1).trim());
  }
  for (const name of twice) {
    values.delete(name);
    problems.push(`${name} is given more than once, and is read as unset`);
  }
  return { values, unknown: [...values.keys()].filter((name) => !isLineSwitch(name)), problems };
}

let last: { raw: string | undefined; line: SwitchLine } | undefined;

/** The line, parsed once for as long as it is the same. Its problems are logged then, without any value. */
function lineOf(env: SwitchLineEnv): SwitchLine {
  if (!last || last.raw !== env.SWITCHES) {
    last = { raw: env.SWITCHES, line: parseSwitchLine(env.SWITCHES) };
    const { problems, unknown } = last.line;
    const said = [...problems, ...unknown.map((name) => `${name} is not a switch this release reads from the line`)];
    if (said.length) console.error(`SWITCHES: ${said.join('; ')}`);
  }
  return last.line;
}

/** Read here alone: no reader's type declares a name of the line, so the compiler refuses one that goes round it. */
const ownOf = (env: SwitchLineEnv, name: LineSwitch): string | undefined => (env as Partial<Record<LineSwitch, string>>)[name];

/** A switch's value: its own setting where there is one, else the line's. */
export function switchOf(env: SwitchLineEnv, name: LineSwitch): string | undefined {
  return ownOf(env, name) ?? lineOf(env).values.get(name);
}

/** Where a switch's value comes from. An own setting decides, whatever the line says. */
export interface SwitchSource {
  readonly setting: LineSwitch;
  readonly value: string | null;
  readonly from: 'own setting' | 'line' | 'unset';
  /** Only where both say something: whether deleting the own setting would change anything. */
  readonly lineSays?: 'the same' | 'DIFFERENT';
}

/** The line as staff may read it. A value is in it only for a name in {@link LINE_SWITCHES}: anything else may be a pasted credential. */
export interface SwitchLineRead {
  /** The rows this release reads, as a line of their own. The whole line, where `unknown` and `problems` are empty. */
  readonly line: string;
  readonly switches: readonly SwitchSource[];
  readonly unknown: readonly string[];
  readonly problems: readonly string[];
}

export function switchLineRead(env: SwitchLineEnv): SwitchLineRead {
  const { values, unknown, problems } = parseSwitchLine(env.SWITCHES);
  const switches = (Object.keys(LINE_SWITCHES) as LineSwitch[]).map((setting): SwitchSource => {
    const own = ownOf(env, setting);
    const line = values.get(setting);
    if (own === undefined) return { setting, value: line ?? null, from: line === undefined ? 'unset' : 'line' };
    return { setting, value: own, from: 'own setting', ...(line === undefined ? {} : { lineSays: line === own ? ('the same' as const) : ('DIFFERENT' as const) }) };
  });
  return { line: lineFrom([...values].filter(([name]) => isLineSwitch(name))), switches, unknown, problems };
}

const lineFrom = (rows: readonly (readonly [string, string])[]): string => rows.map(([name, value]) => `${name}=${value}`).join('\n');

/** Cloudflare refuses a variable over 5 KB. Refused here with room left, so the next switch still fits. */
export const SWITCH_LINE_MAX_BYTES = 4_500;

/**
 * The line with one switch changed, or taken out where `value` is null, and every other as it was. Throws, in
 * words for the person typing, where the change cannot be made. A line that holds anything else is not changed:
 * its other rows are not in the read, so putting it would drop them without a word.
 */
export function withSwitch(read: Pick<SwitchLineRead, 'line' | 'unknown' | 'problems'>, name: string, value: string | null): string {
  if (!isLineSwitch(name)) throw new Error(`${name} is not a switch the line may hold. It holds: ${Object.keys(LINE_SWITCHES).join(', ')}`);
  if (read.problems.length || read.unknown.length) throw new Error('the line in force holds more than switches this release reads (above). Put it right first: --clean');
  if (value !== null && (value.trim() === '' || /[\r\n]/.test(value))) throw new Error(`${name} needs a value on one row. To take it out of the line: --unset ${name}`);
  const rows = new Map(parseSwitchLine(read.line).values);
  if (value === null) rows.delete(name);
  else rows.set(name, value.trim());
  const next = lineFrom([...rows]);
  const bytes = new TextEncoder().encode(next).length;
  if (bytes > SWITCH_LINE_MAX_BYTES) throw new Error(`the line would be ${bytes} bytes, over the ${SWITCH_LINE_MAX_BYTES} allowed here (Cloudflare refuses 5 KB)`);
  return next;
}
