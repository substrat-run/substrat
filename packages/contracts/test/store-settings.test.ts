import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  checkSettingsDocument,
  RESERVED_STORE_OPERATIONS,
  settingsDocumentBytes,
  settingsRevision,
  STORE_SETTINGS_DOCUMENT_MAX_BYTES,
  STORE_SETTINGS_MAX_DEPTH,
  STORE_SETTINGS_OPERATIONS,
  STORE_SETTINGS_REFUSAL,
  storeReadSettingsResult,
  storeSelfcheckResult,
  storeSettingsList,
  storeSettingsNamespace,
  STORE_SETTINGS_MAX_NAMESPACES,
  STORE_SETTINGS_COLUMNS,
  STORE_SETTINGS_TABLE,
  storeSettingsRowsRefusal,
  storeSettingsWriteBody,
  storeSettingsWriteRecord,
  storeWriteSettingsInput,
} from '../src/index.js';

/** A document nested `depth` levels deep, the top-level object counting as one. */
const nested = (depth: number): string => '{"a":'.repeat(depth - 1) + '{}' + '}'.repeat(depth - 1);

/** A document of exactly `bytes` bytes of UTF-8, ending in a 3-byte character so the edge falls on one. */
const ofBytes = (bytes: number): string => {
  const frame = '{"a":""}';
  const text = `{"a":"${'x'.repeat(bytes - frame.length - 3)}€"}`;
  expect(new TextEncoder().encode(text).length).toBe(bytes);
  return text;
};

describe('checkSettingsDocument holds a document to D-100 before it is signed', () => {
  const refused = (text: string, reason: RegExp) => {
    const checked = checkSettingsDocument(text);
    expect(checked.ok, text.slice(0, 40)).toBe(false);
    expect(checked.ok ? '' : checked.reason).toMatch(reason);
  };

  it.each([
    ['a byte order mark', '﻿{"a":1}', /byte order mark/],
    ['a lone high surrogate', '{"a":"\uD800"}', /well-formed UTF-8/],
    ['a lone low surrogate', '{"a":"\uDC00x"}', /well-formed UTF-8/],
    ['an array', '[]', /object at its top level/],
    ['a string', '"x"', /object at its top level/],
    ['a number', '1', /object at its top level/],
    ['null', 'null', /object at its top level/],
    ['text that is not JSON', '{"a":}', /does not parse/],
    ['the empty text', '', /does not parse/],
    ['a key named twice', '{"a":1,"a":2}', /names "a" twice/],
    ['a key named twice in a nested object', '{"a":{"b":1,"c":[{"d":1,"d":2}]}}', /names "d" twice/],
    ['a key named twice in two spellings', '{"a":1,"\\u0061":2}', /names "a" twice/],
    ['a key named twice, once as a pair of escapes', '{"\\ud83d\\ude00":1,"😀":2}', /names "😀" twice/],
    ['a key named twice, once with an escaped slash', '{"\\/":1,"/":2}', /names "\/" twice/],
    ['an escaped lone high surrogate in a value', '{"a":"\\ud800"}', /well-formed UTF-8/],
    ['an escaped lone low surrogate in a value', '{"a":["x\\uDC00"]}', /well-formed UTF-8/],
    ['an escaped lone low surrogate in a key', '{"\\udc00":1}', /well-formed UTF-8/],
    ['an escaped high surrogate followed by no low one', '{"a":"\\ud83d\\u0041"}', /well-formed UTF-8/],
    ['two escaped surrogates in the wrong order', '{"a":"\\ude00\\ud83d"}', /well-formed UTF-8/],
  ])('refuses %s', (_label, text, reason) => refused(text, reason));

  it('quotes at most 64 characters of a key it refuses', () => {
    const key = `${'é'.repeat(63)}😀${'z'.repeat(500)}`;
    const checked = checkSettingsDocument(`{${JSON.stringify(key)}:1,${JSON.stringify(key)}:2}`);
    expect(checked.ok ? '' : checked.reason).toBe(`a settings document names no key twice in one object, and this one names "${'é'.repeat(63)}😀"… twice`);
    const short = 'k'.repeat(64);
    expect(checkSettingsDocument(`{"${short}":1,"${short}":2}`)).toEqual({ ok: false, reason: `a settings document names no key twice in one object, and this one names "${short}" twice` });
  });

  it.each([
    ['the empty object', '{}'],
    ['equal keys in two objects', '{"a":{"a":1},"b":{"a":2}}'],
    ['a key that is also a value', '{"a":"a","b":["a","a"]}'],
    ['escaped quotes and backslashes in keys', '{"a\\"b":1,"a\\\\":2,"a\\\\\\"":3}'],
    ['a well-formed surrogate pair', '{"a":"😀"}'],
    ['a surrogate pair as two escapes', '{"\\ud83d\\ude00":"\\uD83D\\uDE00"}'],
    ['an escaped NUL and an escaped slash', '{"\\u0000":"\\/","/":"\\u0000"}'],
    ['whitespace around everything', ' \n{ "a" : [ 1 , { "b" : null } ] }\t'],
  ])('accepts %s', (_label, text) => expect(checkSettingsDocument(text)).toEqual({ ok: true }));

  it(`accepts ${STORE_SETTINGS_MAX_DEPTH} levels and refuses one more, arrays counting as levels`, () => {
    expect(checkSettingsDocument(nested(STORE_SETTINGS_MAX_DEPTH))).toEqual({ ok: true });
    refused(nested(STORE_SETTINGS_MAX_DEPTH + 1), /no deeper than 32/);
    const arrays = '{"a":' + '['.repeat(STORE_SETTINGS_MAX_DEPTH - 1) + ']'.repeat(STORE_SETTINGS_MAX_DEPTH - 1) + '}';
    expect(checkSettingsDocument(arrays)).toEqual({ ok: true });
    refused('{"a":' + '['.repeat(STORE_SETTINGS_MAX_DEPTH) + ']'.repeat(STORE_SETTINGS_MAX_DEPTH) + '}', /no deeper than 32/);
  });

  it('accepts 16 KiB of UTF-8 and refuses one byte more, counted in bytes and not in code units', () => {
    expect(checkSettingsDocument(ofBytes(STORE_SETTINGS_DOCUMENT_MAX_BYTES))).toEqual({ ok: true });
    refused(ofBytes(STORE_SETTINGS_DOCUMENT_MAX_BYTES + 1), /at most 16384 bytes/);
    // Fewer code units than bytes: a length check in code units would let it through.
    const wide = ofBytes(STORE_SETTINGS_DOCUMENT_MAX_BYTES + 1);
    expect(wide.length).toBeLessThan(STORE_SETTINGS_DOCUMENT_MAX_BYTES + 1);
  });
});

describe('storeSettingsRowsRefusal holds the settings rows a stage carries to a write\'s rules (D-100)', () => {
  const table = (rows: unknown[][], columns: string[] = [...STORE_SETTINGS_COLUMNS]) => ({ name: STORE_SETTINGS_TABLE, ddl: 'settings', columns, rows });
  const nodes = { name: 'nodes', ddl: 'nodes', columns: ['namespace', 'document'], rows: [['Not A Label', '[]']] };

  it('admits documents a write would send, an empty table, and any table of another name', () => {
    expect(storeSettingsRowsRefusal([nodes, table([]), table([['index', '{"start":"r1"}'], ['cap', nested(STORE_SETTINGS_MAX_DEPTH)]])])).toBeNull();
  });

  it.each([
    ['a document that is not an object', [['index', '[1]']], /namespace 'index' whose document is refused: .*JSON object/],
    ['a document past 32 levels', [['index', nested(STORE_SETTINGS_MAX_DEPTH + 1)]], /namespace 'index' .*no deeper than 32/],
    ['a document past 16 KiB', [['index', ofBytes(STORE_SETTINGS_DOCUMENT_MAX_BYTES + 1)]], /namespace 'index' .*at most 16384 bytes/],
    ['a document that is not text', [['index', { start: 'r1' }]], /namespace 'index' .*text of a JSON object/],
    ['a namespace that is not a label', [['Index', '{}']], /the namespace "Index", and a namespace is a label/],
    ['a namespace that is not text', [[7, '{}']], /a namespace that is not text/],
  ])('refuses %s, naming the namespace', (_label, rows, reason) => {
    expect(storeSettingsRowsRefusal([table([['ok', '{}'], ...rows])])).toMatch(reason);
  });

  it('refuses the table with columns other than namespace and document, in that order', () => {
    expect(storeSettingsRowsRefusal([table([], ['document', 'namespace'])])).toMatch(/with the columns \[document, namespace\], not \[namespace, document\]/);
  });
});

/**
 * The scan is a tokenizer pass over text `JSON.parse` accepted, fuzzed against `JSON.parse` itself.
 * A random object is written with random whitespace between tokens and random spellings of its
 * strings (`\/`, `\u0000`, a surrogate pair as two escapes, upper- and lowercase hex). Written so, it
 * parses back to itself and is accepted. With one key of one object named again, in a spelling of
 * its own, `JSON.parse` still parses it and the scan refuses it. With an array chain hung from one
 * object, it is accepted at 32 levels and refused past them.
 */
describe('the scan, fuzzed against JSON.parse', () => {
  // mulberry32: a seeded generator in 32-bit integer arithmetic, so a failure names the case that broke it.
  let seed = 0x5eed;
  const random = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)]!;
  const KEY_PARTS = ['a', 'b', 'key', '"', '\\', '/', ',', ':', '{', '}', '[', ']', 'é', '😀', ' ', '\u0000', '\u0001', '\n', 'x y'];
  const SCALARS = [null, true, false, 0, -1.5, 1e21, 'v', '"quoted"', '\\', '/', '{', ']', '😀', '\u0000', 'a/b\tc'] as const;

  type Value = null | boolean | number | string | Value[] | { [key: string]: Value };
  const value = (level: number): Value => {
    const roll = random();
    if (level > 5 || roll < 0.35) return pick<Value>(SCALARS);
    if (roll < 0.55) return Array.from({ length: Math.floor(random() * 4) }, () => value(level + 1));
    return object(level + 1, 0);
  };
  const object = (level: number, least: number): { [key: string]: Value } => {
    const out: { [key: string]: Value } = {};
    const size = least + Math.floor(random() * 5);
    for (let i = 0; i < size; i++) out[Array.from({ length: 1 + Math.floor(random() * 3) }, () => pick(KEY_PARTS)).join('')] = value(level);
    return out;
  };

  /** One code unit as `\uXXXX`, in lower- or uppercase hex. */
  const unit = (code: number): string => {
    const hex = code.toString(16).padStart(4, '0');
    return `\\u${random() < 0.5 ? hex : hex.toUpperCase()}`;
  };
  const SHORT: Record<string, string> = { '"': '\\"', '\\': '\\\\', '/': '\\/', '\b': '\\b', '\f': '\\f', '\n': '\\n', '\r': '\\r', '\t': '\\t' };
  /** A string in a random spelling, one code point at a time, so a surrogate pair is escaped whole or not at all. */
  const spell = (text: string): string => {
    let out = '"';
    for (const point of text) {
      const mustEscape = point === '"' || point === '\\' || point.charCodeAt(0) < 0x20;
      const roll = random();
      if (!mustEscape && roll < 0.6) out += point;
      else if (SHORT[point] !== undefined && roll < 0.8) out += SHORT[point];
      else out += point.split('').map((ch) => unit(ch.charCodeAt(0))).join('');
    }
    return `${out}"`;
  };
  const WHITESPACE = ['', '', '', ' ', '\n', '\t', '\r\n', '  '];
  const gap = () => pick(WHITESPACE);

  /** One more member written into the object `target`, given the level that object sits at. */
  type Extra = { readonly target: object; readonly member: (level: number) => string };
  const write = (v: Value, level: number, extra?: Extra): string => {
    if (Array.isArray(v)) return `[${gap()}${v.map((inner) => write(inner, level + 1, extra)).join(`${gap()},${gap()}`)}${gap()}]`;
    if (typeof v === 'string') return spell(v);
    if (v === null || typeof v !== 'object') return JSON.stringify(v);
    const members = Object.entries(v).map(([k, inner]) => `${spell(k)}${gap()}:${gap()}${write(inner, level + 1, extra)}`);
    if (v === extra?.target) members.splice(Math.floor(random() * (members.length + 1)), 0, extra.member(level));
    return `{${gap()}${members.join(`${gap()},${gap()}`)}${gap()}}`;
  };
  const document = (root: { [key: string]: Value }, extra?: Extra) => `${gap()}${write(root, 1, extra)}${gap()}`;

  /** Every object holding keys, with the level it sits at, the top-level object being level 1. */
  const holders = (root: { [key: string]: Value }) => {
    const out: { target: { [key: string]: Value }; level: number }[] = [];
    const walk = (v: Value, level: number) => {
      if (Array.isArray(v)) v.forEach((inner) => walk(inner, level + 1));
      else if (v !== null && typeof v === 'object') {
        if (Object.keys(v).length > 0) out.push({ target: v, level });
        Object.values(v).forEach((inner) => walk(inner, level + 1));
      }
    };
    walk(root, 1);
    return out;
  };

  it('accepts 2000 random objects JSON.parse accepts, refuses each with a key named twice, and holds an array chain to 32 levels', () => {
    const accepted = new Set<string>();
    const twice = new Set<string>();
    const deep = { accepted: 0, refused: 0 };
    for (let n = 0; n < 2000; n++) {
      const root = object(1, 1);
      const text = document(root);
      expect(JSON.parse(text), text).toEqual(root);
      expect(checkSettingsDocument(text), text).toEqual({ ok: true });
      accepted.add(text);

      const { target, level } = pick(holders(root));
      const key = pick(Object.keys(target));
      const repeated = document(root, { target, member: () => `${spell(key)}${gap()}:${gap()}${write(pick<Value>(SCALARS), level + 1)}` });
      expect(() => JSON.parse(repeated), repeated).not.toThrow();
      const checked = checkSettingsDocument(repeated);
      expect(checked.ok ? '' : checked.reason, repeated).toMatch(/twice/);
      twice.add(repeated);

      // A chain of arrays hung from the object, ending 28 to 36 levels down.
      const total = 28 + Math.floor(random() * 9);
      const chain = total - level;
      const hung = document(root, { target, member: () => `"deep\\u0000"${gap()}:${gap()}${'['.repeat(chain)}${gap()}${']'.repeat(chain)}` });
      expect(() => JSON.parse(hung), hung).not.toThrow();
      if (total <= STORE_SETTINGS_MAX_DEPTH) {
        expect(checkSettingsDocument(hung), hung).toEqual({ ok: true });
        deep.accepted += 1;
      } else {
        const refusedDeep = checkSettingsDocument(hung);
        expect(refusedDeep.ok ? '' : refusedDeep.reason, hung).toMatch(/no deeper than 32/);
        deep.refused += 1;
      }
    }
    // A floor on distinct cases: a generator that cycles early would repeat the same few objects.
    expect(accepted.size).toBeGreaterThanOrEqual(1990);
    expect(twice.size).toBeGreaterThanOrEqual(1990);
    expect(deep.accepted).toBeGreaterThan(600);
    expect(deep.refused).toBeGreaterThan(600);
  });
});

describe('the settings operations, their shapes and their codes (D-100)', () => {
  it('settingsRevision is the sha256 of the UTF-8 bytes, in lowercase hex', async () => {
    expect(await settingsRevision('{}')).toBe('44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a');
    const text = '{"name":"é😀"}';
    expect(await settingsRevision(text)).toBe(createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex'));
  });

  it.each([
    ['a', true],
    ['a-b-1', true],
    ['a'.repeat(32), true],
    ['A', false],
    ['1a', false],
    ['-a', false],
    ['a_b', false],
    ['a'.repeat(33), false],
    ['', false],
  ])('the namespace %j is %s', (namespace, valid) => expect(storeSettingsNamespace.safeParse(namespace).success).toBe(valid));

  it('a read answers a document and its revision both set or both null, and a status of at most 1 KiB', () => {
    const revision = 'a'.repeat(64);
    expect(storeReadSettingsResult.safeParse({ document: null, revision: null }).success).toBe(true);
    expect(storeReadSettingsResult.safeParse({ document: '{}', revision, status: 'building' }).success).toBe(true);
    expect(storeReadSettingsResult.safeParse({ document: '{}', revision: null }).success).toBe(false);
    expect(storeReadSettingsResult.safeParse({ document: null, revision }).success).toBe(false);
    expect(storeReadSettingsResult.safeParse({ document: '{}', revision: 'A'.repeat(64) }).success).toBe(false);
    expect(storeReadSettingsResult.safeParse({ document: null, revision: null, status: 'é'.repeat(512) }).success).toBe(true);
    expect(storeReadSettingsResult.safeParse({ document: null, revision: null, status: `${'é'.repeat(512)}x` }).success).toBe(false);
  });

  it('a write takes a document or null, and an ifRevision of 64 hex or null', () => {
    expect(storeWriteSettingsInput.safeParse({ namespace: 'index', document: null, ifRevision: null }).success).toBe(true);
    expect(storeWriteSettingsInput.safeParse({ namespace: 'index', document: '{}', ifRevision: 'b'.repeat(64) }).success).toBe(true);
    expect(storeWriteSettingsInput.safeParse({ namespace: 'index', document: {}, ifRevision: null }).success).toBe(false);
    expect(storeWriteSettingsInput.safeParse({ namespace: 'index', document: '{}' }).success).toBe(false);
    expect(storeWriteSettingsInput.safeParse({ namespace: 'Index', document: '{}', ifRevision: null }).success).toBe(false);
  });

  it('the refusal codes are a store\'s, not the platform\'s, so the caller passes them through', () => {
    expect(Object.values(STORE_SETTINGS_REFUSAL)).toEqual([
      { code: 'settings_unknown', status: 404 },
      { code: 'settings_conflict', status: 409 },
      { code: 'settings_refused', status: 422 },
    ]);
    for (const { code } of Object.values(STORE_SETTINGS_REFUSAL)) expect(code.startsWith('substrat.')).toBe(false);
  });

  it('the two operations are reserved, and a selfcheck names at most 16 namespaces', () => {
    for (const operation of STORE_SETTINGS_OPERATIONS) expect(RESERVED_STORE_OPERATIONS as readonly string[]).toContain(operation);
    expect(storeSelfcheckResult.safeParse({ operations: [] }).success).toBe(true);
    expect(storeSelfcheckResult.safeParse({ operations: [], settings: ['index'] }).success).toBe(true);
    expect(storeSelfcheckResult.safeParse({ operations: [], settings: Array.from({ length: 17 }, (_, i) => `n${i}`) }).success).toBe(false);
    expect(storeSelfcheckResult.safeParse({ operations: [], settings: ['Index'] }).success).toBe(false);
  });
});

describe('the admin row of a settings write, and the route body (D-100)', () => {
  const row = { binding: 'GRAPH', namespace: 'index', ifRevision: null, outcome: 'written', revisionAfter: 'a'.repeat(64), documentBytes: 12 };

  it('holds labels, digests, an outcome and a length, and refuses anything more, the document first', () => {
    expect(storeSettingsWriteRecord.parse(row)).toEqual(row);
    const { revisionAfter: _, ...unsaid } = row;
    expect(storeSettingsWriteRecord.parse({ ...unsaid, outcome: 'unanswered', documentBytes: null })).toEqual({ ...unsaid, outcome: 'unanswered', documentBytes: null });
    for (const wrong of [
      { ...row, document: '{}' },
      { ...row, status: 'building' },
      { ...row, outcome: 'stored' },
      { ...row, binding: 'graph' },
      { ...row, namespace: 'Index' },
      { ...row, ifRevision: 'abc' },
      { ...row, documentBytes: STORE_SETTINGS_DOCUMENT_MAX_BYTES + 1 },
    ]) {
      expect(storeSettingsWriteRecord.safeParse(wrong).success, JSON.stringify(wrong)).toBe(false);
    }
  });

  it('counts a document in UTF-8 bytes, as its revision does', () => {
    expect(settingsDocumentBytes('{"a":"€"}')).toBe(11);
  });

  it('takes a document and a revision, and nothing else, as the body of a write', () => {
    expect(storeSettingsWriteBody.safeParse({ document: null, ifRevision: null }).success).toBe(true);
    expect(storeSettingsWriteBody.safeParse({ document: '{}', ifRevision: null, namespace: 'index' }).success).toBe(false);
    expect(storeSettingsWriteBody.safeParse({ document: '{}' }).success).toBe(false);
  });

  it('lists each namespace with what a read of it answers, a document and its revision both set or both null', async () => {
    const revision = await settingsRevision('{}');
    const listed = { namespaces: [{ namespace: 'index', document: '{}', revision, status: 'ready' }, { namespace: 'cap', document: null, revision: null }] };
    expect(storeSettingsList.parse(listed)).toEqual(listed);
    expect(storeSettingsList.safeParse({ namespaces: [{ namespace: 'index', document: '{}', revision: null }] }).success).toBe(false);
    expect(storeSettingsList.safeParse({ namespaces: [{ namespace: 'Index', document: null, revision: null }] }).success).toBe(false);
    expect(storeSettingsList.safeParse({ namespaces: ['index'] }).success).toBe(false);
    const many = Array.from({ length: STORE_SETTINGS_MAX_NAMESPACES + 1 }, (_, i) => ({ namespace: `n${i}`, document: null, revision: null }));
    expect(storeSettingsList.safeParse({ namespaces: many }).success).toBe(false);
  });
});
