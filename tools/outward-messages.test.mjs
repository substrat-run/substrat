import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inScope, judge, messagesIn, retiredSpans } from './outward-messages.mjs';

const words = (src) => messagesIn(src).flatMap((m) => m.words);

test('a message a person reads is refused, in a string or a template', () => {
  const src = [
    "throw new Error('the vertical did not answer');",
    'const m = `unknown vertical \'${slug}\'`;',
    "refuse(409, 'a composed engine owns that table');",
    "say('the scope predates it: redeploy the vertical. Nothing changed.');",
    "say('choose a vertical OR an engine');",
    "say('which vertical?');",
    "say('the vertical failed; outward-words-allow: legacy wording');",
  ].join('\n');
  assert.deepEqual(words(src), ['vertical', 'vertical', 'engine', 'vertical', 'vertical', 'engine', 'vertical', 'vertical']);
});

test("SQL keeps the code's words: a statement, a fragment, a column list, a placeholder", () => {
  const src = [
    "db.prepare('SELECT vertical FROM scopes WHERE scope_id = ?');",
    "const cols = 'id, tenant_id, vertical, provider';",
    "const tail = 'id, vertical, ';",
    "const where = 'vertical = ?';",
    'const sel = `${byScope ? "\'\' AS vertical" : `${p.vertical} AS vertical`}`;',
    "const ddl = 'vertical TEXT';",
    "const ins = 'INSERT INTO scopes (id, vertical) VALUES (?, ?)';",
    "const cond = 'AND vertical IN (?, ?)';",
  ].join('\n');
  assert.deepEqual(words(src), []);
});

test('a name is not a word: a field, a path, a flag, a header, a shape', () => {
  const src = [
    "say('set substrat.vertical in package.json');",
    "say('GET /verticals/todo answered 404');",
    "say('ask rebind-review?vertical=<target> first');",
    "say('end the URL with ?vertical= and the slug');",
    "say('deploy it through POST /verticals/:slug/deploy instead');",
    "say('pass --vertical to name it');",
    "say('the x-substrat-vertical header is missing');",
    "say('expected { vertical, scope }');",
    "say('a `vertical` field is required');",
  ].join('\n');
  assert.deepEqual(words(src), []);
});

test('what is not text passes: a module source, a key, a type, a tag, an identifier', () => {
  const src = [
    "import x from 'some vertical thing';",
    "const o = { 'the vertical': 1 };",
    "type T = 'a vertical';",
    'const q = sql`a vertical`;',
    "const id = 'vertical';",
  ].join('\n');
  assert.deepEqual(words(src), []);
});

test("a mention, D-75's untouched senses and an allowed literal pass", () => {
  const src = [
    "say('the code calls an app a \"vertical\"');",
    "say('Workers Analytics Engine answered 429');",
    "say('a search engine is not ours');",
    '// outward-words-allow: the scaffold answers this exact value',
    "const pointer = 'substrat vertical';",
  ].join('\n');
  assert.deepEqual(words(src), []);
});

test('a span points at the word in the text, so a rewrite can change it alone', () => {
  const text = "this host serves vertical '${…}', set in substrat.vertical";
  const spans = retiredSpans(text);
  assert.deepEqual(spans.map((s) => text.slice(s.index, s.index + s.word.length)), ['vertical']);
});

test('the ledger is exact both ways, and a stale entry is refused', () => {
  const files = [{ path: 'packages/kernel/src/a.ts', source: "say('a vertical');\nsay('the vertical');" }];
  assert.deepEqual(judge(files, [{ path: 'packages/kernel/src/a.ts', literals: 2 }]).offences, []);
  assert.match(judge(files, [{ path: 'packages/kernel/src/a.ts', literals: 1 }]).offences[0], /2 literal\(s\) say a retired word, the ledger allows 1/);
  assert.match(judge(files, [{ path: 'packages/kernel/src/a.ts', literals: 3 }]).offences[0], /the ledger allows 3 literal\(s\), the file has 2/);
  assert.match(judge([], [{ path: 'packages/kernel/src/gone.ts', literals: 1 }]).offences[0], /gone or out of scope/);
});

test('it reads shipped source only', () => {
  assert.equal(inScope('packages/kernel/src/peer.ts'), true);
  assert.equal(inScope('packages/kernel/test/peer.test.ts'), false);
  assert.equal(inScope('packages/adapter-cloudflare/supplied-sweeper/fixture/perms.ts'), false);
  assert.equal(inScope('apps/dashboard/src/x.ts'), false);
});
