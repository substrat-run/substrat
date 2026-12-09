/**
 * `search` on the code-mode endpoint (#3705, `docs/rfc/mcp-code-mode.md` §4): find an app's
 * operations by what they do, instead of reading every tool on every turn.
 *
 * It indexes the `McpTool[]` the MCP mount already derives from the operation declarations, so
 * nothing new is declared and nothing can drift from `/api/mcp`. Two things here and nothing else:
 *
 *  - **The index** (`McpToolIndex`), built once when the endpoint is mounted and asked per request
 *    with the set of tools that caller may see. The caller's set is decided by the mount, by the
 *    same filter `tools/list` uses, BEFORE anything is ranked, so the limit is never spent on a
 *    tool the caller could not call and nothing about such a tool reaches the answer.
 *    `keywordToolIndex` ranks by keyword; the interface is there so an embedding index can replace
 *    it without the mount changing.
 *  - **The match**, compact on purpose: an id the client can call, a sentence, whether it reads or
 *    writes, and the input and output as short TypeScript signatures rendered from the JSON Schema
 *    the mount already derives. Each signature has a character budget, and a search answers at most
 *    `MCP_SEARCH_LIMIT_MAX` matches, so an answer is bounded whatever the app declares.
 *
 * No code runs here and nothing is invoked: `search` reads declarations only.
 */
import type { McpTool } from './mcp.js';

/**
 * What ranking and a match read of a tool: its name, the operation it is named for, its summary,
 * its arguments and whether it reads. An app's own derived tools are this, and so is a tool another
 * app listed (`mcp-apps.ts`), whose operation is its name.
 */
export type McpSearchable = Pick<McpTool, 'name' | 'operation' | 'description' | 'inputSchema'> & {
  readonly annotations: Pick<McpTool['annotations'], 'readOnlyHint'>;
};

/** How many matches `search` answers when the caller names no `limit`. */
export const MCP_SEARCH_LIMIT_DEFAULT = 10;
/** The most matches one `search` answers. Above it is refused, not capped, as a paged read's limit is. */
export const MCP_SEARCH_LIMIT_MAX = 25;
/** The longest `query` accepted, in characters. */
export const MCP_SEARCH_QUERY_MAX = 200;
/** The most characters one rendered signature may take; past it the signature is cut and ends in `…`. */
export const MCP_SIGNATURE_BUDGET = 320;

/** The tool the code-mode endpoint lists, as `tools/list` shows it. */
export const MCP_SEARCH_TOOL = {
  name: 'search',
  description:
    'Find the operations of this app you may call, by what they do. Answers each match\'s `id` (the tool name ' +
    'to call), a summary, whether it reads or writes, and TypeScript signatures for its input and output. ' +
    'Search with a few words ("open tickets", "invoice by customer"); an empty query lists them in name order.',
  inputSchema: {
    type: 'object',
    properties: {
      query: {
        type: 'string',
        maxLength: MCP_SEARCH_QUERY_MAX,
        description: 'Words describing the operation you need.',
      },
      limit: {
        type: 'integer',
        minimum: 1,
        maximum: MCP_SEARCH_LIMIT_MAX,
        default: MCP_SEARCH_LIMIT_DEFAULT,
        description: `How many matches to return (1–${MCP_SEARCH_LIMIT_MAX}, default ${MCP_SEARCH_LIMIT_DEFAULT}). Above the maximum is refused, not capped.`,
      },
    },
    required: ['query'],
    additionalProperties: false,
  },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
} as const;

/** One operation `search` found. */
export interface McpSearchMatch {
  /** The tool name (`ticket0_list-tickets`): stable, because the operation name it is derived from is. */
  readonly id: string;
  /** `read` when the operation is served by `GET`, otherwise `write`. A declaration, as `readOnlyHint` is. */
  readonly kind: 'read' | 'write';
  readonly summary: string;
  /** The arguments, as a TypeScript object type. */
  readonly input: string;
  /** The answer, as a TypeScript type; `unknown` when the operation declares no output. */
  readonly output: string;
}

/**
 * Ranks tools against a query. Built once, when the endpoint is mounted, over every tool the app
 * derives; asked per request with the names that caller may see.
 */
export interface McpToolIndex<T extends McpSearchable = McpTool> {
  /**
   * The tools among `visible` that match `query`, best first. A query with no searchable words
   * matches every visible tool, in name order. Never answers a tool outside `visible`.
   */
  rank(query: string, visible: ReadonlySet<string>): readonly T[];
}

/** Words too common to tell two operations apart. */
const STOP = new Set(['a', 'an', 'and', 'all', 'by', 'for', 'from', 'in', 'is', 'it', 'of', 'on', 'or', 'the', 'to', 'with']);
/** The mount's own page and projection arguments: on every read, so they say nothing about one. */
const MOUNT_ARGUMENTS = new Set(['limit', 'cursor', 'order', 'sort', 'fields']);

/** `listOpenTickets`, `list-open_tickets` → `list`, `open`, `ticket`. Lower-cased, a plural `s` dropped. */
function wordsOf(text: string): string[] {
  return text
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 0 && !STOP.has(w))
    .map((w) => (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w));
}

/** A tool's words, by how much a match on them says: its name most, its summary next, its argument names least. */
interface Indexed<T extends McpSearchable> {
  readonly tool: T;
  readonly fields: readonly { readonly words: ReadonlySet<string>; readonly weight: number }[];
}

const NAME_WEIGHT = 3;
const SUMMARY_WEIGHT = 2;
const ARGUMENT_WEIGHT = 1;

/** The best weight `term` earns in `entry`: whole word at full weight, a prefix either way at half. */
function scoreOf(entry: Indexed<McpSearchable>, term: string): number {
  let best = 0;
  for (const field of entry.fields) {
    if (field.weight <= best) continue;
    if (field.words.has(term)) {
      best = field.weight;
      continue;
    }
    if (term.length < 3) continue;
    for (const word of field.words) {
      if (word.length >= 3 && (word.startsWith(term) || term.startsWith(word))) {
        best = Math.max(best, field.weight / 2);
        break;
      }
    }
  }
  return best;
}

/**
 * Keyword ranking over each tool's operation name, description and argument names. Deterministic:
 * equal scores are ordered by tool name, so the same query over the same app answers the same list.
 */
export function keywordToolIndex<T extends McpSearchable>(tools: readonly T[]): McpToolIndex<T> {
  const entries: Indexed<T>[] = tools.map((tool) => {
    const properties = (tool.inputSchema as { properties?: Record<string, unknown> }).properties ?? {};
    const argumentNames = Object.keys(properties).filter((k) => !MOUNT_ARGUMENTS.has(k));
    return {
      tool,
      fields: [
        { words: new Set(wordsOf(tool.operation)), weight: NAME_WEIGHT },
        { words: new Set(wordsOf(tool.description)), weight: SUMMARY_WEIGHT },
        { words: new Set(argumentNames.flatMap(wordsOf)), weight: ARGUMENT_WEIGHT },
      ],
    };
  });
  const byName = (a: T, b: T) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

  return {
    rank(query, visible) {
      const among = entries.filter((e) => visible.has(e.tool.name));
      const terms = [...new Set(wordsOf(query))];
      if (terms.length === 0) return among.map((e) => e.tool).sort(byName);
      return among
        .map((e) => ({ tool: e.tool, score: terms.reduce((sum, term) => sum + scoreOf(e, term), 0) }))
        .filter((s) => s.score > 0)
        .sort((a, b) => b.score - a.score || byName(a.tool, b.tool))
        .map((s) => s.tool);
    },
  };
}

// ── Signatures ───────────────────────────────────────────────────────────────

type Schema = Record<string, unknown>;

/** A property key as TypeScript writes it: bare when it is an identifier, quoted otherwise. */
const keyOf = (k: string) => (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(k) ? k : JSON.stringify(k));

/** Whether `type` is a union or intersection at its top level, so `[]` after it needs parentheses. */
function combinesAtTop(type: string): boolean {
  let depth = 0;
  let quoted = false;
  for (let i = 0; i < type.length; i++) {
    const ch = type[i]!;
    if (quoted) {
      if (ch === '\\') i++;
      else if (ch === '"') quoted = false;
    } else if (ch === '"') quoted = true;
    else if (ch === '{' || ch === '(' || ch === '<' || ch === '[') depth++;
    else if (ch === '}' || ch === ')' || ch === '>' || ch === ']') depth--;
    else if (depth === 0 && (ch === '|' || ch === '&')) return true;
  }
  return false;
}

/** How deep an object type is spelled out; deeper ones are written `{…}`. */
const DEPTH = 3;

function typeOf(schema: unknown, depth: number): string {
  if (schema === true || schema === undefined) return 'unknown';
  if (schema === false) return 'never';
  if (schema === null || typeof schema !== 'object') return 'unknown';
  const s = schema as Schema;
  if ('const' in s) return JSON.stringify(s['const']) ?? 'unknown';
  if (Array.isArray(s['enum'])) return s['enum'].map((v) => JSON.stringify(v) ?? 'unknown').join(' | ') || 'never';
  for (const key of ['anyOf', 'oneOf'] as const) {
    const options = s[key];
    if (Array.isArray(options)) return [...new Set(options.map((o) => typeOf(o, depth)))].join(' | ') || 'never';
  }
  if (Array.isArray(s['allOf'])) return s['allOf'].map((o) => typeOf(o, depth)).join(' & ') || 'unknown';
  const type = s['type'];
  if (Array.isArray(type)) return type.map((t) => typeOf({ ...s, type: t }, depth)).join(' | ');
  switch (type) {
    case 'string':
      return 'string';
    case 'integer':
    case 'number':
      return 'number';
    case 'boolean':
      return 'boolean';
    case 'null':
      return 'null';
    case 'array': {
      const item = typeOf(s['items'], depth);
      return combinesAtTop(item) ? `(${item})[]` : `${item}[]`;
    }
    case 'object':
      return objectOf(s, depth);
    default:
      return 'unknown';
  }
}

function objectOf(s: Schema, depth: number): string {
  const properties = (s['properties'] ?? {}) as Record<string, unknown>;
  const names = Object.keys(properties);
  const extra = s['additionalProperties'];
  if (names.length === 0) {
    if (extra && typeof extra === 'object') return `Record<string, ${typeOf(extra, depth + 1)}>`;
    return '{}';
  }
  if (depth >= DEPTH) return '{…}';
  const required = new Set(Array.isArray(s['required']) ? (s['required'] as unknown[]) : []);
  const members = names.map((n) => `${keyOf(n)}${required.has(n) ? '' : '?'}: ${typeOf(properties[n], depth + 1)}`);
  return `{ ${members.join('; ')} }`;
}

/**
 * A JSON Schema as a one-line TypeScript type, at most `budget` characters. Cut past it, ending in
 * `…`: the model learns the shape's start and that there is more, and an answer stays small.
 */
export function tsSignatureOf(schema: unknown, budget: number = MCP_SIGNATURE_BUDGET): string {
  const full = typeOf(schema, 0);
  return full.length <= budget ? full : `${full.slice(0, Math.max(0, budget - 1))}…`;
}

/** What `search` answers for one tool. `output` is the JSON Schema of its answer, when it declares one. */
export function searchMatchOf(tool: McpSearchable, output: Schema | undefined): McpSearchMatch {
  return {
    id: tool.name,
    kind: tool.annotations.readOnlyHint ? 'read' : 'write',
    summary: tool.description,
    input: tsSignatureOf(tool.inputSchema),
    output: output ? tsSignatureOf(output) : 'unknown',
  };
}
