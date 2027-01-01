/**
 * A restore of a copy that has cells with no value in it: refused, or loaded with those cells NULL when a
 * person accepts that with a reason (`acceptEmptyCells`), which the restore's admin row records. The cells
 * are made NULL here, before anything is sent, so it is the same for a deployment built with an older kernel.
 */
import { shownDumpName, withoutEmptyCells, type EmptyCells, type ScopeDumpTable } from '@substrat-run/contracts';
import { blankSqlComments, type AcceptedEmptyCells } from '@substrat-run/kernel';
import { ControlPlaneError } from '@substrat-run/control-plane-client';

const TOKEN = /"(?:[^"]|"")*"|'(?:[^']|'')*'|`(?:[^`]|``)*`|\[[^\]]*\]|[(),]|[^\s(),"'`[]+/g;

const unquoted = (token: string): string => {
  const quote = token[0]!;
  if (quote === '[') return token.slice(1, -1);
  return quote === '"' || quote === "'" || quote === '`' ? token.slice(1, -1).replaceAll(quote + quote, quote) : token;
};

/** Whether `column` of the table `ddl` makes must hold a value: declared NOT NULL, or part of the primary key. */
export function mustHoldValue(ddl: string, column: string): boolean {
  // Each definition between the table's own brackets: its tokens, and those inside brackets of its own.
  const definitions: { outer: string[]; inner: string[] }[] = [{ outer: [], inner: [] }];
  let depth = 0;
  for (const token of blankSqlComments(ddl).match(TOKEN) ?? []) {
    if (token === ')') depth -= 1;
    else if (token === '(') depth += 1;
    else if (token === ',' && depth === 1) definitions.push({ outer: [], inner: [] });
    else if (depth > 0) definitions.at(-1)![depth === 1 ? 'outer' : 'inner'].push(token);
  }
  const named = (token: string | undefined): boolean => token !== undefined && unquoted(token).toLowerCase() === column.toLowerCase();
  return definitions.some(({ outer, inner }) => {
    const words = outer.map((token) => token.toUpperCase());
    const says = (a: string, b: string, from: number): boolean => words.some((word, i) => i >= from && word === a && words[i + 1] === b);
    const clause = words[0] === 'CONSTRAINT' ? 2 : 0;
    if (words[clause] === 'PRIMARY' && words[clause + 1] === 'KEY') return inner.some(named);
    return named(outer[0]) && (says('NOT', 'NULL', 1) || says('PRIMARY', 'KEY', 1));
  });
}

const place = ({ table, column }: EmptyCells): string => `table "${shownDumpName(table)}", column "${shownDumpName(column)}"`;
const listed = (cells: readonly EmptyCells[]): string => cells.map((c) => `${place(c)} (${c.cells})`).join('; ');

/** One restore's judge of the tables it is about to load, in as many parts as they come. */
export function emptyCellJudge(accept: { reason: string } | undefined) {
  const found = new Map<string, EmptyCells>();
  return {
    /** `tables` as the load takes them. Throws where they have an empty cell nobody accepted, or one its column cannot take. */
    take<T extends ScopeDumpTable>(tables: readonly T[]): T[] {
      const { tables: kept, empty } = withoutEmptyCells(tables);
      if (empty.length === 0) return kept;
      const cannot = empty.filter((cell) => mustHoldValue(cell.ddl, cell.column));
      if (cannot.length > 0) {
        throw new ControlPlaneError(
          409,
          `this copy has cells with no value in a column that must hold one (NOT NULL, or part of the primary key), so it cannot be restored: ${listed(cannot)}. Nothing was loaded: restore another copy.`,
        );
      }
      if (!accept) {
        throw new ControlPlaneError(
          409,
          `this copy has cells with no value: ${listed(empty)}. Nothing was loaded. Platform staff can load it anyway with acceptEmptyCells and a reason, which the admin log records: those cells are then NULL.`,
        );
      }
      for (const { table, column, cells } of empty) {
        const key = JSON.stringify([table, column]);
        found.set(key, { table, column, cells: cells + (found.get(key)?.cells ?? 0) });
      }
      return kept;
    },
    /** What the admin row records: the reason whenever one was given, and the columns loaded as NULL. */
    accepted: (): AcceptedEmptyCells | undefined => accept && { reason: accept.reason, cells: [...found.values()] },
  };
}

export type EmptyCellJudge = ReturnType<typeof emptyCellJudge>;
