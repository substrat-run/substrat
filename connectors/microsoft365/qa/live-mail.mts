/**
 * Live QA for the mail half of this connector (#2101, which took over #2100's live run), against a
 * real Microsoft 365 TEST tenant. Run by a person, by hand, following `RUNBOOK.md`, part B. CI never
 * runs it: it is not a vitest file and no script names it.
 *
 * It calls the connector's own functions with the real `fetch`. The keypair is made the way the
 * platform makes one for a connection, so this run also shows that Entra accepts that certificate,
 * which the channel-folder run does not (it signs in with a client secret).
 *
 * The private key stays in this process and is never written down. The public certificate is written
 * to a temporary directory for the person to upload, and removed at the end. The paste-back block
 * holds check names, PASS/FAIL, counts and timings: no tenant, site or address. Error details go to
 * stderr, marked as not for pasting.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { globalFetch, ulid, type FetchLike, type OutboundMail } from '@substrat-run/kernel';
import {
  GraphError,
  MAX_ATTACHMENT_BYTES,
  microsoft365Certificate,
  prepareMicrosoft365,
  probeMicrosoft365Secret,
  sendMicrosoft365MailWith,
} from '../src/index.js';

// ── configuration ────────────────────────────────────────────────────────────

const env = (name: string): string => {
  const value = process.env[name]?.trim() ?? '';
  if (!value) {
    console.warn(`missing ${name}: see RUNBOOK.md, step B2`);
    process.exit(2);
  }
  return value;
};
const DIRECTORY = env('M365_QA_DIRECTORY_ID');
const CLIENT = env('M365_QA_CLIENT_ID');
const SITE = env('M365_QA_SITE_URL');
/** Inside the Exchange scope. */
const SENDER = env('M365_QA_SENDER');
/** A real mailbox of the tenant, outside the Exchange scope. */
const OUTSIDE = env('M365_QA_OUTSIDE_SENDER');
const RECIPIENT = env('M365_QA_RECIPIENT');
if (SENDER.toLowerCase() === OUTSIDE.toLowerCase()) {
  console.warn('M365_QA_SENDER and M365_QA_OUTSIDE_SENDER are the same address: see RUNBOOK.md, step B2');
  process.exit(2);
}
/** How long to wait for Entra to accept the uploaded certificate. */
const WAIT_MS = Number(process.env.M365_QA_WAIT_SECONDS ?? 180) * 1000;

let calls = 0;
const fetchImpl: FetchLike = async (input, init) => {
  calls += 1;
  return globalFetch(input, init);
};
const options = { fetch: fetchImpl };
/** In every subject, so this run's messages can be told from an earlier run's. */
const RUN = ulid().slice(-6).toLowerCase();

// ── reporting ────────────────────────────────────────────────────────────────

const results: string[] = [];
const local = (line: string) => console.warn(`  (local only, do not paste) ${line}`);
const describeError = (e: unknown) =>
  e instanceof GraphError ? `GraphError ${e.status}${e.code ? ` ${e.code}` : ''}` : e instanceof Error ? e.name : typeof e;

async function check(name: string, fn: () => Promise<string>): Promise<boolean> {
  const started = Date.now();
  let line: string;
  let passed = false;
  try {
    line = `[${name}] PASS ${await fn()} (${Date.now() - started} ms)`;
    passed = true;
  } catch (e) {
    line = `[${name}] FAIL ${describeError(e)} (${Date.now() - started} ms)`;
    local(e instanceof Error ? e.message : String(e));
  }
  results.push(line);
  console.log(line);
  return passed;
}

function expect(ok: boolean, what: string): asserts ok {
  if (!ok) throw new Error(what);
}

const prompt = createInterface({ input: process.stdin, output: process.stdout });
const ask = async (instruction: string) => void (await prompt.question(`\n→ ${instruction}\n  Press Enter when done. `));
/** A person's own look in the recipient's inbox. Anything but `y` fails the check that asked. */
const confirm = async (question: string) => /^y(es)?$/i.test((await prompt.question(`\n→ ${question} [y/n] `)).trim());

// ── messages ─────────────────────────────────────────────────────────────────

const message = (from: string, what: string, attachments: OutboundMail['attachments'] = []): OutboundMail => ({
  from: { email: from, name: 'Substrat QA' },
  to: [{ email: RECIPIENT }],
  subject: `substrat-qa-${RUN} ${what}`,
  html: `<p>Substrat QA, ${what}.</p>`,
  text: `Substrat QA, ${what}.`,
  attachments,
});
/** A text file of exactly `size` bytes whose last line is `mark`, so a person can see that its end arrived. */
const textFile = (filename: string, size: number, mark: string): OutboundMail['attachments'][number] => {
  const end = `\n${mark}\n`;
  const line = `${'substrat qa '.repeat(5)}\n`;
  const body = line.repeat(Math.ceil(size / line.length)).slice(0, size - end.length) + end;
  return { filename, contentType: 'text/plain', content: new TextEncoder().encode(body) };
};

// ── the run ──────────────────────────────────────────────────────────────────

const dir = mkdtempSync(join(tmpdir(), 'substrat-m365-mail-qa-'));

async function main(): Promise<void> {
  // 1. The keypair, made as the platform makes a connection's.
  const { secret } = await prepareMicrosoft365({ ...options, commonName: `substrat-qa-${RUN}` })(
    { tenantId: DIRECTORY, clientId: CLIENT, senders: SENDER, siteUrl: SITE, signInWith: 'certificate' },
    undefined,
  );
  const certificate = await microsoft365Certificate(secret);
  if (!certificate) throw new Error('no certificate was generated');
  const file = join(dir, `substrat-qa-${RUN}.cer`);
  writeFileSync(file, certificate.pem);

  // 2. Before the upload, Entra must refuse it: otherwise the next check proves nothing.
  await check('certificate-unknown', async () => {
    const probe = await probeMicrosoft365Secret(secret, options);
    expect(!probe.ok, 'signed in with a certificate nobody uploaded');
    local(probe.error ?? 'no error text');
    // Any other refusal (a mistyped directory or client id, say) is not the one this checks.
    expect(!!probe.error?.includes('not on the app registration'), 'refused, but not for the missing certificate');
    return 'a certificate that is not uploaded does not sign in';
  });

  local(`certificate file: ${file}`);
  local(`thumbprint: ${certificate.thumbprint}`);
  await ask(
    'In Entra, open the app registration → Certificates & secrets → Certificates → Upload certificate, and upload the file above. Check that Entra shows the same thumbprint.',
  );

  // 3. Sign in with it, and read the site: what Test connection does.
  const signedIn = await check('probe', async () => {
    const started = Date.now();
    for (;;) {
      const probe = await probeMicrosoft365Secret(secret, options);
      if (probe.ok) {
        expect(!!probe.accountLabel, 'the probe named no site');
        local(`the site is named: ${probe.accountLabel}`);
        return `signed in with the certificate and named the site within ${Math.round((Date.now() - started) / 1000)} s`;
      }
      if (Date.now() - started > WAIT_MS) throw new Error(probe.error ?? 'the probe failed');
      await new Promise((resolve) => setTimeout(resolve, 5000));
    }
  });
  if (!signedIn) {
    console.warn('The checks below all need the sign-in, so the run stops here.');
    return;
  }

  // 4. A sender the connection does not list: refused by the connector, before any request.
  await check('sender-not-listed', async () => {
    const before = calls;
    const refused = await sendMicrosoft365MailWith(secret, message(OUTSIDE, 'must not arrive (1)'), options).then(
      () => false,
      () => true,
    );
    expect(refused, 'the message was sent');
    expect(calls === before, `${calls - before} requests were sent`);
    return 'refused, 0 requests';
  });

  // 5. A sender the connection lists but Exchange's scope does not hold: Exchange refuses, and the error says so.
  await check('sender-out-of-scope', async () => {
    const error = await sendMicrosoft365MailWith({ ...secret, senders: OUTSIDE }, message(OUTSIDE, 'must not arrive (2)'), options).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(error !== undefined, 'Exchange sent it: this address is inside the scope, or the app holds Mail.Send in Entra');
    if (!(error instanceof GraphError) || error.status !== 403) throw error;
    expect(error.message.includes('outside the scope'), 'the refusal does not name the scope');
    return `refused by Exchange (${error.code ?? 'no code'}), and named as the scope`;
  });

  // 6. The three ways a message goes out, each seen by a person in the recipient's inbox.
  const end = `END-${RUN}`;
  const sends: [string, string, OutboundMail['attachments'], string][] = [
    ['send-plain', 'plain', [], 'from the sender address'],
    ['send-inline', 'inline attachment', [textFile('inline.txt', 200_000, end)], `with inline.txt, whose last line is ${end}`],
    [
      'send-draft',
      'large attachments',
      // Over the inline limit together, so it goes as a draft: one file posted to it whole, one by upload session.
      [textFile('whole.txt', 1_000_000, end), textFile('session.txt', 4_000_000, end)],
      `with whole.txt and session.txt, and the last line of each is ${end}`,
    ],
  ];
  for (const [label, what, attachments, look] of sends) {
    await check(label, async () => {
      const total = attachments.reduce((n, a) => n + a.content.byteLength, 0);
      expect(label === 'send-draft' ? total > MAX_ATTACHMENT_BYTES : total <= MAX_ATTACHMENT_BYTES, 'the attachments miss the path this checks');
      const before = calls;
      const result = await sendMicrosoft365MailWith(secret, message(SENDER, what, attachments), options);
      const requests = calls - before;
      expect(result.queued.length === 1 && result.bounced.length === 0, 'the message was not queued for its one recipient');
      expect(await confirm(`Has "substrat-qa-${RUN} ${what}" arrived ${look}?`), 'the person did not see it arrive');
      return `accepted in ${requests} requests, and seen in the inbox`;
    });
  }

  await check('nothing-else-arrived', async () => {
    expect(await confirm(`Is the inbox free of any "substrat-qa-${RUN} must not arrive" message?`), 'a refused message arrived');
    return 'neither refused message arrived';
  });
}

try {
  await main();
} finally {
  prompt.close();
  rmSync(dir, { recursive: true, force: true });
  const failed = results.filter((l) => l.includes('] FAIL ')).length;
  console.log('\n==== PASTE BACK FROM HERE ====');
  console.log(`microsoft365 mail QA · ${results.length} checks, ${failed} failed · ${calls} requests`);
  for (const line of results) console.log(line);
  console.log('==== PASTE BACK TO HERE ====');
}
