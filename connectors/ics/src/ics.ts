/**
 * An RFC 5545 reader, as far as a calendar feed needs one: lines unfolded, each content line split
 * into its name, parameters and value, and the `BEGIN`/`END` blocks built into a tree.
 *
 * It refuses a body that is not ONE whole `VCALENDAR` — no `BEGIN:VCALENDAR` first, a block left
 * open, an `END` that closes the wrong block, nothing after the last `END` but blank lines. That is
 * what keeps a truncated download from reading as a calendar whose later events were all deleted:
 * a sync reports an event gone only on a feed that parsed whole.
 */

export interface IcsProperty {
  /** Uppercase. */
  name: string;
  /** Parameter names uppercase; a quoted value without its quotes; several values kept comma-joined. */
  params: Record<string, string>;
  /** As written, still escaped: {@link icsText} reads a TEXT value. */
  value: string;
}

export interface IcsComponent {
  /** Uppercase: `VCALENDAR`, `VEVENT`, `VTIMEZONE`, `STANDARD`, … */
  name: string;
  properties: IcsProperty[];
  components: IcsComponent[];
}

export class IcsParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'IcsParseError';
  }
}

/** Deeper than any calendar nests (VCALENDAR › VEVENT › VALARM, VCALENDAR › VTIMEZONE › STANDARD). */
const MAX_DEPTH = 8;

/** Split one unfolded line. `null` for a line that is not a content line (no name, no colon). */
export function icsContentLine(line: string): IcsProperty | null {
  let i = 0;
  while (i < line.length && line[i] !== ';' && line[i] !== ':') i++;
  const name = line.slice(0, i).trim().toUpperCase();
  if (name === '' || i >= line.length) return null;
  const params: Record<string, string> = {};
  while (line[i] === ';') {
    i++;
    const eq = line.indexOf('=', i);
    if (eq === -1) return null;
    const pname = line.slice(i, eq).trim().toUpperCase();
    i = eq + 1;
    const values: string[] = [];
    for (;;) {
      if (line[i] === '"') {
        const close = line.indexOf('"', i + 1);
        if (close === -1) return null;
        values.push(line.slice(i + 1, close));
        i = close + 1;
      } else {
        let j = i;
        while (j < line.length && line[j] !== ';' && line[j] !== ':' && line[j] !== ',') j++;
        values.push(line.slice(i, j));
        i = j;
      }
      if (line[i] === ',') {
        i++;
        continue;
      }
      break;
    }
    if (pname !== '') params[pname] = values.join(',');
  }
  if (line[i] !== ':') return null;
  return { name, params, value: line.slice(i + 1) };
}

/** Parse a whole feed into its `VCALENDAR`. Throws an {@link IcsParseError} for anything less. */
export function parseIcs(text: string): IcsComponent {
  const body = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  // Unfold: a line break followed by one space or tab continues the line before it.
  const lines = body.replace(/\r?\n[ \t]/g, '').split(/\r?\n|\r/);
  const stack: IcsComponent[] = [];
  let root: IcsComponent | null = null;
  for (const raw of lines) {
    if (raw.trim() === '') continue;
    if (root !== null && stack.length === 0) throw new IcsParseError('the feed has content after its calendar ends');
    const prop = icsContentLine(raw);
    if (prop === null) {
      // A stray line inside a calendar is skipped, as every reader does; before it, nothing is a calendar.
      if (stack.length === 0) throw new IcsParseError('the answer is not an iCalendar feed');
      continue;
    }
    if (prop.name === 'BEGIN') {
      const component: IcsComponent = { name: prop.value.trim().toUpperCase(), properties: [], components: [] };
      if (stack.length === 0) {
        if (component.name !== 'VCALENDAR') throw new IcsParseError('the answer is not an iCalendar feed');
        root = component;
      } else {
        if (stack.length >= MAX_DEPTH) throw new IcsParseError('the feed nests deeper than a calendar does');
        stack[stack.length - 1]!.components.push(component);
      }
      stack.push(component);
      continue;
    }
    if (stack.length === 0) throw new IcsParseError('the answer is not an iCalendar feed');
    if (prop.name === 'END') {
      const open = stack.pop()!;
      if (open.name !== prop.value.trim().toUpperCase()) throw new IcsParseError(`the feed closes a ${prop.value.trim()} where a ${open.name} is open`);
      continue;
    }
    stack[stack.length - 1]!.properties.push(prop);
  }
  if (root === null) throw new IcsParseError('the answer is not an iCalendar feed');
  if (stack.length > 0) throw new IcsParseError('the feed ends before its calendar does: it was cut off');
  return root;
}

/** Read a TEXT value: `\n` is a line break, `\,` `\;` `\\` are themselves. */
export function icsText(value: string): string {
  return value.replace(/\\([nN,;\\])/g, (_, c: string) => (c === 'n' || c === 'N' ? '\n' : c));
}

/** The first property of that name. */
export function prop(component: IcsComponent, name: string): IcsProperty | undefined {
  return component.properties.find((p) => p.name === name);
}

/** Every property of that name. */
export function props(component: IcsComponent, name: string): IcsProperty[] {
  return component.properties.filter((p) => p.name === name);
}

/** A property written back as one content line, parameters quoted where they must be. */
export function icsLine(p: IcsProperty): string {
  const params = Object.entries(p.params)
    .map(([k, v]) => `;${k}=${/[;:,]/.test(v) ? `"${v}"` : v}`)
    .join('');
  return `${p.name}${params}:${p.value}`;
}
