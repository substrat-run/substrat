/**
 * Measure, in a Fortnox SANDBOX, how a ledger sweep could learn that nothing changed without
 * downloading the year, and print what Fortnox actually answered.
 *
 * ## The questions
 *
 * 1. `GET /3/vouchers?lastmodified=` is documented as a DATE, while the same filter on supplier
 *    invoices works to the minute. Which is it? A date would answer "changed" for the rest of the day.
 * 2. Does the list state how many vouchers the year has (`@TotalResources`), also with `limit=1`?
 * 3. What does the filter miss: a deleted voucher, an edited one, an account's or a cost centre's name?
 * 4. `GET /3/sie/4` documents `fromdate` and `todate`. Do the months add up to the whole year, and
 *    does a file of one month still carry every account and cost-centre name?
 * 5. Is the export the same bytes when nothing changed?
 *
 * ## Why it is a script, and needs a person for two steps
 *
 * It writes: it creates vouchers, and renames an account and a cost centre and names them back. It
 * refuses any company whose organisation number is not Fortnox's sandbox marker (`sandbox-guard.mts`),
 * and has no `--force`. Fortnox's API can neither edit nor delete a voucher, so for those two the
 * script stops and says what to do in Fortnox itself. `--no-hand` skips them, and so does a run
 * without a terminal.
 *
 * Usage, from the repo root. It takes about five minutes:
 *
 *   pnpm fortnox:measure-voucher-changes                   # answers and transcript to stdout
 *   pnpm fortnox:measure-voucher-changes --out=calls.json  # and every call as JSON
 *
 * Credentials come from `secrets/connectors.env`, the same file the live suite reads. Neither they nor
 * the access token are ever printed. Harness code: `node:*` is fine here.
 */
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { connectionId } from '@substrat-run/contracts';
import { globalFetch, type ConnectorConnection } from '@substrat-run/kernel';
import { financialYearFor, summarizeLedger } from '../src/aggregate.js';
import { FORTNOX_API_BASE, FortnoxApi } from '../src/api.js';
import { decodeSie, parseSie4 } from '../src/sie4.js';
import { loadDevSecrets, providerEnv } from './dev-secrets.mjs';
import { requireSandbox } from './sandbox-guard.mjs';

const SCRIPT = 'fortnox:measure-voucher-changes';
const HERE = dirname(fileURLToPath(import.meta.url));
const out = process.argv.find((a) => a.startsWith('--out='))?.slice('--out='.length);
const byHand = process.stdin.isTTY === true && !process.argv.includes('--no-hand');

const env = {
  ...loadDevSecrets(join(HERE, '..', '..', '..', 'secrets', 'connectors.env'), join(HERE, '..', '.dev.vars')),
  ...providerEnv('FORTNOX_'),
};
const { FORTNOX_CLIENT_ID: clientId, FORTNOX_CLIENT_SECRET: clientSecret, FORTNOX_TENANT_ID: tenantId } = env;
if (!clientId || !clientSecret || !tenantId) {
  console.error(
    `${SCRIPT}: need FORTNOX_CLIENT_ID / FORTNOX_CLIENT_SECRET / FORTNOX_TENANT_ID\n` +
      '  in secrets/connectors.env (run `pnpm fortnox:connect` for the tenant id).',
  );
  process.exit(2);
}

const connection: ConnectorConnection = {
  id: connectionId.parse('00000000000000000000000000'),
  tenantId: '',
  vertical: '',
  provider: 'fortnox',
  secret: { clientId, clientSecret, tenantId },
  expiresAt: null,
  fetch: globalFetch,
};
const api = new FortnoxApi(connection);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// ---------------------------------------------------------------------------
// Every REST call this script makes itself, in order. The token mint goes through `FortnoxApi` and
// is never recorded.
// ---------------------------------------------------------------------------
interface Call {
  step: string;
  method: string;
  path: string;
  request: unknown;
  status: number;
  ms: number;
  bytes: number;
  response: string;
}
const calls: Call[] = [];
const answers: string[] = [];
let step = 'setup';
const begin = (name: string): void => {
  step = name;
  console.log(`\n${name}`);
};
const answer = (text: string): void => {
  answers.push(`${step}: ${text}`);
  console.log(`  ${text}`);
};

async function call(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown): Promise<{ status: number; bytes: Uint8Array; json: any }> {
  const token = await api.accessToken();
  await sleep(220); // 25 requests in 5 s is Fortnox's limit.
  const started = Date.now();
  const res = await fetch(`${FORTNOX_API_BASE}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const bytes = new Uint8Array(await res.arrayBuffer());
  const text = path.startsWith('/sie/') && res.ok ? `(SIE file, ${bytes.byteLength} bytes)` : new TextDecoder().decode(bytes);
  let json: unknown = null;
  try {
    json = JSON.parse(text);
  } catch {
    // A SIE file, or a page that is not JSON: the transcript has it.
  }
  calls.push({ step, method, path, request: body ?? null, status: res.status, ms: Date.now() - started, bytes: bytes.byteLength, response: text });
  return { status: res.status, bytes, json };
}

/** Printed however the run ends: what a run wrote before it failed is evidence too. */
process.on('exit', () => {
  console.log(`\n# Voucher change measurement, ${new Date().toISOString()}\n`);
  for (const a of answers) console.log(`- ${a}`);
  console.log('\n## Calls\n');
  for (const c of calls) {
    console.log(`[${c.step}] ${c.method} ${c.path}  ${c.status}  ${c.ms} ms  ${c.bytes} bytes`);
    if (c.request !== null) console.log(`  request:  ${JSON.stringify(c.request)}`);
    console.log(`  response: ${c.response.length > 600 ? `${c.response.slice(0, 600)}…` : c.response}`);
  }
  if (out !== undefined) {
    writeFileSync(out, JSON.stringify({ answers, calls }, null, 2));
    console.log(`\nevery call as JSON: ${out}`);
  }
});

const STOCKHOLM = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Europe/Stockholm',
  dateStyle: 'short',
  timeStyle: 'short',
});
/** An instant as Swedish wall time to the minute, `YYYY-MM-DD HH:MM`, as the invoice read sends it. */
const minute = (ms: number): string => STOCKHOLM.format(new Date(ms));
const DAY = 86_400_000;

// ---------------------------------------------------------------------------
// The guard. Nothing below runs against a company that is not a sandbox.
// ---------------------------------------------------------------------------
await requireSandbox(api, { script: SCRIPT, writes: 'vouchers, and renames an account and a cost centre' });

const today = minute(Date.now()).slice(0, 10);
const year = financialYearFor(await api.financialYears(), { from: today, to: today });
if (year === null) {
  console.error(`${SCRIPT}: no financial year covers ${today}. Run \`pnpm fortnox:seed\` first.`);
  process.exit(1);
}

/** How many vouchers of the year the list finds, and which, as `series number`. */
async function vouchers(lastmodified?: string): Promise<{ status: number; total: number | undefined; found: string[] }> {
  const filter = lastmodified === undefined ? '' : `&lastmodified=${encodeURIComponent(lastmodified)}`;
  const found: string[] = [];
  let total: number | undefined;
  for (let page = 1; ; page += 1) {
    const res = await call('GET', `/vouchers?financialyear=${year!.Id}${filter}&limit=500&page=${page}`);
    if (res.status !== 200) return { status: res.status, total: undefined, found };
    total = res.json?.MetaInformation?.['@TotalResources'];
    for (const v of res.json?.Vouchers ?? []) found.push(`${v.VoucherSeries} ${v.VoucherNumber}`);
    if (page >= (res.json?.MetaInformation?.['@TotalPages'] ?? 1)) return { status: 200, total, found };
  }
}

const sie = (range = ''): Promise<{ status: number; bytes: Uint8Array }> => call('GET', `/sie/4?financialyear=${year.Id}${range}`);
const sameBytes = (a: Uint8Array, b: Uint8Array): boolean => a.byteLength === b.byteLength && a.every((x, i) => x === b[i]);

/** The lines two exports do not share, at most six of each. */
function lineDiff(a: Uint8Array, b: Uint8Array): string {
  const [x, y] = [decodeSie(a).split('\n'), decodeSie(b).split('\n')];
  const [inX, inY] = [new Set(x), new Set(y)];
  return JSON.stringify({ gone: x.filter((l) => !inY.has(l)).slice(0, 6), added: y.filter((l) => !inX.has(l)).slice(0, 6) });
}

/** A balanced voucher dated the first day of the year, so its own date never explains a `lastmodified` hit. */
async function createVoucher(text: string): Promise<string> {
  const res = await call('POST', '/vouchers', {
    Voucher: {
      Description: text,
      TransactionDate: year!.FromDate,
      VoucherSeries: 'A',
      VoucherRows: [
        { Account: 1930, Debit: 125 },
        { Account: 3001, Credit: 100 },
        { Account: 2611, Credit: 25 },
      ],
    },
  });
  if (res.status >= 300) throw new Error(`could not create a voucher (HTTP ${res.status}); see the last call`);
  return `${res.json.Voucher.VoucherSeries} ${res.json.Voucher.VoucherNumber}`;
}

// ---------------------------------------------------------------------------
begin('1 list');
const atStart = await vouchers();
const one = await call('GET', `/vouchers?financialyear=${year.Id}&limit=1`);
answer(`the year has ${atStart.found.length} vouchers; @TotalResources says ${atStart.total}, and with limit=1 ${one.json?.MetaInformation?.['@TotalResources']}`);

begin('2 lastmodified');
const beforeCreate = minute(Date.now() - 60_000);
const created = await createVoucher('Substrat measure: created');
const createdAt = Date.now();
console.log('  waiting two minutes, so that a filter to the minute can leave the new voucher out');
await sleep(125_000);
for (const [name, value, expected] of [
  ['the minute before it was created', beforeCreate, 'found'],
  ['a minute after it was created', minute(createdAt + 90_000), 'found only if the filter goes by date'],
  ['today, as a date', today, 'found'],
  ['tomorrow', minute(Date.now() + DAY).slice(0, 10), 'not found, unless the filter is ignored'],
] as const) {
  const r = await vouchers(value);
  answer(`lastmodified = ${name} (${value}): HTTP ${r.status}, ${r.total} vouchers, the new one ${r.found.includes(created) ? 'FOUND' : 'not found'} (expected: ${expected})`);
}

begin('3 export unchanged');
const full = await sie();
if (full.status !== 200) throw new Error(`the export answered HTTP ${full.status}; see the last call`);
const again = await sie();
answer(`two exports in a row are ${sameBytes(full.bytes, again.bytes) ? 'THE SAME bytes' : `DIFFERENT: ${lineDiff(full.bytes, again.bytes)}`}`);
answer(`the export's own date line: ${/^#GEN.*$/m.exec(decodeSie(full.bytes))?.[0]?.trim() ?? 'none'} (a date here changes the file once a day)`);

begin('4 export by month');
const whole = parseSie4(decodeSie(full.bytes));
const wanted = summarizeLedger(whole);
const key = (b: (typeof wanted.balances)[number]): string => JSON.stringify(b);
const parts: string[] = [];
let vouchersInParts = 0;
let sizes = 0;
let namesKept = true;
let incomplete = false;
for (let month = year.FromDate.slice(0, 7); month <= year.ToDate.slice(0, 7); ) {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const last = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
  const first = `${month}-01`;
  const part = await sie(`&fromdate=${first < year.FromDate ? year.FromDate : first}&todate=${last > year.ToDate ? year.ToDate : last}`);
  if (part.status !== 200) {
    answer(`${month}: HTTP ${part.status}`);
    incomplete = true;
  } else {
    const parsed = parseSie4(decodeSie(part.bytes));
    vouchersInParts += parsed.vouchers.length;
    sizes += part.bytes.byteLength;
    parts.push(...summarizeLedger(parsed).balances.map(key));
    if (parsed.accounts.length !== whole.accounts.length || parsed.objects.length !== whole.objects.length) namesKept = false;
  }
  month = new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 7);
}
const same = JSON.stringify([...parts].sort()) === JSON.stringify(wanted.balances.map(key).sort());
answer(`whole year: ${whole.vouchers.length} vouchers, ${full.bytes.byteLength} bytes; by month: ${vouchersInParts} vouchers, ${sizes} bytes${incomplete ? ', and some months were refused' : ''}`);
answer(`the monthly sums ${same ? 'EQUAL' : 'DIFFER FROM'} the whole year's, and a month's file ${namesKept ? 'carries' : 'does NOT carry'} every account and cost centre`);

// ---------------------------------------------------------------------------
// What else is in the file. Each change is made, looked for, and undone.
// ---------------------------------------------------------------------------
async function rename(what: string, path: string, wrapper: string): Promise<void> {
  const before = await call('GET', path);
  const held = before.json?.[wrapper]?.Description as string | undefined;
  if (before.status !== 200 || held === undefined) {
    answer(`${what}: not readable (HTTP ${before.status}), so not measured`);
    return;
  }
  const since = minute(Date.now());
  const exported = await sie();
  const put = await call('PUT', path, { [wrapper]: { Description: `${held} x` } });
  try {
    if (put.status !== 200) {
      answer(`${what}: the rename was refused (HTTP ${put.status}), so not measured`);
      return;
    }
    const after = await sie();
    const list = await vouchers(since);
    const accounts = await call('GET', `/accounts?lastmodified=${encodeURIComponent(since)}&limit=1`);
    answer(
      `${what} renamed: the export ${sameBytes(exported.bytes, after.bytes) ? 'did not change' : 'CHANGED'}; ` +
        `the voucher filter finds ${list.total}; the account filter HTTP ${accounts.status}, ${accounts.json?.MetaInformation?.['@TotalResources']}`,
    );
  } finally {
    const back = await call('PUT', path, { [wrapper]: { Description: held } });
    if (back.status !== 200) answer(`${what}: COULD NOT BE NAMED BACK (HTTP ${back.status}). Its name was "${held}"`);
  }
}
begin('5 names');
await rename('account 6990', `/accounts/6990?financialyear=${year.Id}`, 'Account');
const centres = await call('GET', '/costcenters?limit=1');
const centre = centres.json?.CostCenters?.[0]?.Code as string | undefined;
if (centre === undefined) answer(`cost centre: none readable (HTTP ${centres.status}), so not measured`);
else await rename('a cost centre', `/costcenters/${encodeURIComponent(centre)}`, 'CostCenter');

// ---------------------------------------------------------------------------
// The two changes only a person can make.
// ---------------------------------------------------------------------------
begin('6 by hand');
if (!byHand) {
  answer('skipped: an edited and a deleted voucher are NOT measured');
} else {
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  const victim = await createVoucher('Substrat measure: edit, then delete');
  // Past the minute it was created in, so that only the person's change can be found.
  console.log('  waiting two minutes');
  await sleep(125_000);
  for (const [what, todo] of [
    ['edited', `In Fortnox, open voucher ${victim}, change the amounts (they must still balance) and save.`],
    ['deleted', `In Fortnox, delete voucher ${victim}.`],
  ] as const) {
    const before = await vouchers();
    const exported = await sie();
    const since = minute(Date.now());
    const said = (await prompt.question(`\n  ${todo}\n  Press Enter when it is done, or type "no" if Fortnox does not let you: `)).trim();
    if (said !== '') {
      answer(`a voucher ${what}: not possible in this company ("${said}")`);
      continue;
    }
    const after = await vouchers();
    const list = await vouchers(since);
    const now = await sie();
    answer(
      `a voucher ${what}: the export ${sameBytes(exported.bytes, now.bytes) ? 'did not change' : 'CHANGED'}; ` +
        `the filter finds ${list.total} (this one: ${list.found.includes(victim) ? 'yes' : 'no'}); the count went ${before.total} → ${after.total}`,
    );
  }
  prompt.close();
}
