import { z } from 'zod';
import { EmailError, prepareMessage, type EmailMessage, type EmailTransport, type SendResult } from '@substrat-run/adapter-email';
import { globalFetch, type FetchLike } from '@substrat-run/kernel';
import {
  Microsoft365CertificateRefusal,
  microsoft365Certificate,
  microsoft365Secret,
  prepareMicrosoft365,
  probeMicrosoft365Secret,
  sendMicrosoft365MailWith,
  sendersOf,
  OWN_CERTIFICATE_FIELD,
  OWN_KEY_FIELD,
  ROTATE_FIELD,
  SIGN_IN_FIELD,
  CLIENT_SECRET_EXPIRY_FIELD,
  type Microsoft365Options,
} from '@substrat-run/connector-microsoft365';
import type { SqlExec } from './introspect.js';
import { log } from './log.js';

/**
 * The issuer's own email provider: the mail this issuer sends — password resets, verifications,
 * invitations, the GitHub and BankID address steps — goes out through the organisation's own
 * Microsoft 365 instead of the platform's sender. Set up here, in the issuer, by whoever
 * administers it, the way an Auth0 tenant's email provider is set up in Auth0: the issuer is the
 * product, so its mail is one of its settings, not a connection somebody makes on the platform's
 * dashboard.
 *
 * The credential is the Microsoft 365 connector's (`@substrat-run/connector-microsoft365`): an app
 * registration in the organisation's Entra directory, signing in app-only with a certificate this
 * issuer generates (the default — its private key never leaves this issuer's database), the
 * organisation's own certificate, or a client secret. The connector's code finishes the candidate,
 * signs in and sends; this module only keeps the record and decides when it is used. The right to
 * send is the organisation's Exchange grant (RBAC for Applications), scoped to the From address.
 *
 * **One record, in the `config` table**, the way BankID keeps its own (`bankid.ts`). Singleton by
 * nature: an issuer sends from one address.
 *
 * **Used only while enabled, and enabling needs a passing test.** A generated certificate cannot
 * be on the app registration on its first save — the administrator downloads it from here — so a
 * freshly saved provider is never switched on by the save that created it, and turning it on is
 * refused until Microsoft has accepted the credential. Without that, saving a provider would stop
 * every reset link until somebody uploaded a certificate.
 *
 * **A refused send fails; it never falls back to the platform's sender.** The administrator chose
 * the address mail comes from; a person getting a reset from a different one is the phishing shape
 * they would be told to ignore. The failure is recorded on the record (`lastFailure`, no address,
 * no content) and in the log, and the request that asked for the mail fails as it would with any
 * other transport's refusal.
 */

const CONFIG_KEY = 'email-provider';

/** The sign-in methods the connector offers — the same three as the dashboard's connection. */
export const EMAIL_PROVIDER_SIGN_IN = ['certificate', 'own-certificate', 'client-secret'] as const;
export type EmailProviderSignIn = (typeof EMAIL_PROVIDER_SIGN_IN)[number];

/** A connection test's outcome: the connector's probe, reduced to what the panel shows. */
const probe = z.object({
  ok: z.boolean(),
  at: z.number(),
  /** Microsoft refused the credential for good, rather than "not yet" or "not reachable". */
  refused: z.boolean(),
  error: z.string().nullable(),
  facts: z.array(z.object({ label: z.string(), value: z.string() })),
});
export type EmailProviderProbe = z.infer<typeof probe>;

/** The last send that failed, or a test mail's outcome. Never the address, never the content. */
const outcome = z.object({ ok: z.boolean(), at: z.number(), error: z.string().nullable() });

const stored = z.object({
  provider: z.literal('microsoft365'),
  /** The connector's credential as `prepareMicrosoft365Candidate` finished it. Its `senders` is the From address. */
  credential: z.record(z.string(), z.string()),
  enabled: z.boolean(),
  updatedAt: z.number(),
  /** The last connection test (sign-in), recorded on a save that changed the credential and on Test. */
  probe: probe.optional(),
  /** The last test mail, sent from the panel. */
  testMail: outcome.optional(),
  /** The last mail this issuer failed to send through the provider — cleared by the next that goes. */
  lastFailure: outcome.optional(),
});
export type EmailProviderConfig = z.infer<typeof stored>;

export function readEmailProvider(sql: SqlExec): EmailProviderConfig | undefined {
  const row = sql.exec('SELECT value FROM config WHERE key = ?', CONFIG_KEY).toArray()[0] as { value: string } | undefined;
  if (!row) return undefined;
  let raw: unknown;
  try {
    raw = JSON.parse(row.value);
  } catch {
    return undefined;
  }
  const parsed = stored.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}

function write(sql: SqlExec, cfg: EmailProviderConfig): void {
  sql.exec('INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)', CONFIG_KEY, JSON.stringify(cfg));
}

export function deleteEmailProvider(sql: SqlExec): void {
  sql.exec('DELETE FROM config WHERE key = ?', CONFIG_KEY);
}

/** The provider this issuer sends through right now, or undefined for the default sender. */
export function activeEmailProvider(sql: SqlExec): EmailProviderConfig | undefined {
  const cfg = readEmailProvider(sql);
  return cfg?.enabled ? cfg : undefined;
}

/**
 * What an administrator sets. Credential fields are optional on an edit and mean "keep the stored
 * one" when absent, as BankID's and the OAuth providers' do; empty strings are refused rather than
 * read as an instruction to clear a working credential.
 */
export const emailProviderPut = z
  .object({
    provider: z.literal('microsoft365'),
    from: z.string().trim().email(),
    tenantId: z.string().trim().min(1),
    clientId: z.string().trim().min(1),
    signInWith: z.enum(EMAIL_PROVIDER_SIGN_IN),
    clientSecret: z.string().trim().min(1).optional(),
    /** `YYYY-MM-DD`, as Entra shows the secret's end. Optional; it drives the expiry warning. */
    clientSecretExpiresOn: z.string().trim().min(1).optional(),
    ownPrivateKey: z.string().trim().min(1).optional(),
    ownCertificate: z.string().trim().min(1).optional(),
    /** Mint a successor certificate now, ahead of the 30-day window. */
    rotateCertificate: z.boolean().optional(),
    enabled: z.boolean(),
  })
  .strict();
export type EmailProviderInput = z.infer<typeof emailProviderPut>;

/** A refusal of an input, in words the panel shows as they are. */
export class EmailProviderRefusal extends Error {
  constructor(
    message: string,
    readonly status: 400 | 409 = 400,
  ) {
    super(message);
    this.name = 'EmailProviderRefusal';
  }
}

export interface EmailProviderRuntime {
  /** Microsoft's egress: `globalFetch` in a deployment, a stand-in in a test. */
  fetch: FetchLike;
  /** The name a generated certificate carries — Entra shows it beside the thumbprint. */
  commonName: string;
  now?: () => Date;
  /** Overrides for a test pointed at a stub; unset means Microsoft's real hosts. */
  loginBase?: string;
  graphBase?: string;
}

function optionsOf(rt: EmailProviderRuntime): Microsoft365Options {
  return {
    fetch: rt.fetch,
    ...(rt.now ? { now: rt.now } : {}),
    ...(rt.loginBase ? { loginBase: rt.loginBase } : {}),
    ...(rt.graphBase ? { graphBase: rt.graphBase } : {}),
  };
}

const nowOf = (rt: Pick<EmailProviderRuntime, 'now'>) => (rt.now ? rt.now() : new Date());

/**
 * Save the provider. The connector finishes the candidate — a generated keypair, the owner's own
 * pair checked, a client secret kept — and a credential that changed is tested before the answer
 * goes back, so the panel shows Microsoft's answer now rather than at somebody's password reset.
 * Turning the provider on is refused unless the test it would run with has passed.
 */
export async function putEmailProvider(
  sql: SqlExec,
  input: EmailProviderInput,
  rt: EmailProviderRuntime,
): Promise<{ config: EmailProviderConfig; created: boolean }> {
  const existing = readEmailProvider(sql);
  if ((input.ownPrivateKey === undefined) !== (input.ownCertificate === undefined)) {
    throw new EmailProviderRefusal('your private key and certificate replace each other as a pair — give both, or neither');
  }
  const candidate: Record<string, string> = {
    tenantId: input.tenantId,
    clientId: input.clientId,
    senders: input.from,
    [SIGN_IN_FIELD]: input.signInWith,
    ...(input.clientSecret ? { clientSecret: input.clientSecret } : {}),
    ...(input.clientSecretExpiresOn ? { [CLIENT_SECRET_EXPIRY_FIELD]: input.clientSecretExpiresOn } : {}),
    ...(input.ownPrivateKey ? { [OWN_KEY_FIELD]: input.ownPrivateKey } : {}),
    ...(input.ownCertificate ? { [OWN_CERTIFICATE_FIELD]: input.ownCertificate } : {}),
    ...(input.rotateCertificate ? { [ROTATE_FIELD]: 'yes' } : {}),
  };
  let credential: Record<string, string>;
  try {
    credential = (await prepareMicrosoft365({ ...optionsOf(rt), commonName: rt.commonName })(candidate, existing?.credential))
      .secret;
  } catch (e) {
    if (e instanceof Microsoft365CertificateRefusal) throw new EmailProviderRefusal(e.message);
    throw e;
  }
  const same = existing !== undefined && sameCredential(existing.credential, credential);
  // A passed test of this same credential stands; anything else is asked again, so a save made after
  // the certificate was uploaded meets Microsoft's answer now, not the one from before the upload.
  const tested = same && existing.probe?.ok ? existing.probe : await testCredential(credential, rt);
  if (input.enabled && !tested.ok) {
    throw new EmailProviderRefusal(
      `Microsoft 365 has not accepted this credential yet, so mail cannot go through it: ${tested.error ?? 'no answer'}. ` +
        'Save it switched off, finish the setup in Entra, test it, then switch it on.',
      409,
    );
  }
  const next: EmailProviderConfig = {
    provider: 'microsoft365',
    credential,
    enabled: input.enabled,
    updatedAt: nowOf(rt).getTime(),
    probe: tested,
    // A test mail and a failure were about the credential they were sent with.
    ...(same && existing.testMail ? { testMail: existing.testMail } : {}),
    ...(same && existing.lastFailure ? { lastFailure: existing.lastFailure } : {}),
  };
  write(sql, next);
  return { config: next, created: existing === undefined };
}

/** Whether two credentials sign in and send the same way — what a test's answer is about. */
function sameCredential(a: Record<string, string>, b: Record<string, string>): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) if (a[k] !== b[k]) return false;
  return true;
}

/** Sign in with the credential, as the connector's connect-time probe does. Never sends. */
async function testCredential(credential: Record<string, string>, rt: EmailProviderRuntime): Promise<EmailProviderProbe> {
  const p = await probeMicrosoft365Secret(credential, optionsOf(rt));
  return { ok: p.ok, at: nowOf(rt).getTime(), refused: p.refused, error: p.error, facts: p.facts };
}

/**
 * Test the stored credential and record the answer — only while it is still the stored one: a slow
 * answer about a replaced credential must not land on its successor.
 */
export async function testEmailProvider(sql: SqlExec, rt: EmailProviderRuntime): Promise<EmailProviderConfig | undefined> {
  const cfg = readEmailProvider(sql);
  if (!cfg) return undefined;
  const tested = await testCredential(cfg.credential, rt);
  return record(sql, cfg.credential, { probe: tested });
}

/** Record an outcome on the stored config, if `credential` is still the stored one. */
function record(
  sql: SqlExec,
  credential: Record<string, string>,
  patch: Partial<Pick<EmailProviderConfig, 'probe' | 'testMail' | 'lastFailure'>> & { clearFailure?: true },
): EmailProviderConfig | undefined {
  const cfg = readEmailProvider(sql);
  if (!cfg || !sameCredential(cfg.credential, credential)) return cfg;
  const { clearFailure, ...rest } = patch;
  const next: EmailProviderConfig = { ...cfg, ...rest };
  if (clearFailure) delete next.lastFailure;
  write(sql, next);
  return next;
}

/** The From address: the one sender the credential holds. */
export function emailProviderFrom(cfg: EmailProviderConfig): string {
  return sendersOf(microsoft365Secret.parse(cfg.credential))[0]!;
}

/** The panel's view. Key material and the client secret never leave; the public certificate does. */
export async function toWireEmailProvider(cfg: EmailProviderConfig) {
  const secret = microsoft365Secret.parse(cfg.credential);
  const certificate = await microsoft365Certificate(cfg.credential);
  const clientSecret = Boolean(secret.clientSecret?.trim());
  return {
    provider: cfg.provider,
    from: emailProviderFrom(cfg),
    tenantId: secret.tenantId,
    clientId: secret.clientId,
    signInWith: (clientSecret ? 'client-secret' : certificate?.supplied ? 'own-certificate' : 'certificate') as EmailProviderSignIn,
    clientSecretSet: clientSecret,
    clientSecretExpiresAt: clientSecret ? (secret.clientSecretExpiresAt ?? null) : null,
    certificate,
    enabled: cfg.enabled,
    updatedAt: cfg.updatedAt,
    probe: cfg.probe ?? null,
    testMail: cfg.testMail ?? null,
    lastFailure: cfg.lastFailure ?? null,
  };
}

/** Microsoft's real hosts through the runtime's own `fetch`: what a deployment runs with. */
export function defaultEmailProviderRuntime(commonName = 'Substrat sign-in'): EmailProviderRuntime {
  return { fetch: globalFetch, commonName };
}

/**
 * The transport this issuer sends through: the organisation's Microsoft 365 while its provider is
 * enabled, otherwise `fallback` — the platform's intent, Cloudflare's binding or the dev mock,
 * whichever the runtime chose. Read per call, so switching the provider takes effect on the next
 * request.
 */
export function emailTransportFor(
  sql: SqlExec,
  fallback: () => EmailTransport,
  runtime: EmailProviderRuntime = defaultEmailProviderRuntime(),
): EmailTransport {
  const config = activeEmailProvider(sql);
  return config ? new Microsoft365EmailTransport({ sql, config, runtime }) : fallback();
}

/** The test mail the panel sends to the administrator asking for it. */
export function testMailMessage(to: string, issuer: string): EmailMessage {
  const text =
    `This is a test mail from the sign-in service at ${issuer}, sent through your Microsoft 365.\n\n` +
    'If you can read it, password resets, verifications and invitations will reach people the same way.';
  return {
    to,
    from: { email: 'unused@invalid', name: 'Sign-in test' },
    subject: 'Test mail from your sign-in service',
    text,
    html: `<p>${escapeHtml(text).replace(/\n\n/g, '</p><p>')}</p>`,
  };
}

/** Send the test mail through the stored provider, enabled or not, and record how it went. */
export async function sendTestMail(
  sql: SqlExec,
  to: string,
  issuer: string,
  rt: EmailProviderRuntime,
): Promise<EmailProviderConfig | undefined> {
  const cfg = readEmailProvider(sql);
  if (!cfg) return undefined;
  const transport = new Microsoft365EmailTransport({ sql, config: cfg, runtime: rt, recordFailures: false });
  let testMail: z.infer<typeof outcome>;
  try {
    await transport.send(testMailMessage(to, issuer));
    testMail = { ok: true, at: nowOf(rt).getTime(), error: null };
  } catch (e) {
    testMail = { ok: false, at: nowOf(rt).getTime(), error: e instanceof Error ? e.message : String(e) };
  }
  return record(sql, cfg.credential, testMail.ok ? { testMail, clearFailure: true } : { testMail });
}

/**
 * Mail through the organisation's Microsoft 365. Same `EmailTransport` seam as the platform's
 * intent and Cloudflare's binding, so Better Auth's callbacks and the issuer's own steps neither
 * know nor care which one they were handed. The message's display name is kept; its address is the
 * provider's From, whatever the caller set — the issuer has one sender, and it is this one.
 *
 * Synchronous: Microsoft accepting the message (Graph's 202) is the answer, so a refusal fails the
 * request that asked for the mail, in the words Microsoft or the connector gave.
 */
export class Microsoft365EmailTransport implements EmailTransport {
  constructor(
    private readonly opts: {
      sql: SqlExec;
      config: EmailProviderConfig;
      runtime: EmailProviderRuntime;
      /** Record a failure on the config (`lastFailure`). Off for the test mail, which records its own. */
      recordFailures?: boolean;
    },
  ) {}

  async send(message: EmailMessage): Promise<SendResult> {
    const m = prepareMessage(message);
    if (m.attachments?.length) throw new EmailError('the issuer sends no attachments');
    const { config, runtime } = this.opts;
    try {
      const result = await sendMicrosoft365MailWith(
        config.credential,
        {
          from: { email: emailProviderFrom(config), ...(m.from.name ? { name: m.from.name } : {}) },
          to: m.to,
          ...(m.replyTo ? { replyTo: m.replyTo } : {}),
          subject: m.subject,
          html: m.html,
          text: m.text,
          ...(m.headers ? { headers: m.headers } : {}),
          attachments: [],
        },
        optionsOf(runtime),
      );
      if (this.opts.recordFailures !== false && config.lastFailure) {
        record(this.opts.sql, config.credential, { clearFailure: true });
      }
      return { delivered: result.delivered, queued: result.queued, bounced: result.bounced };
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      // No address and no content: the line says which provider refused and why.
      log.error('email provider: Microsoft 365 did not send', { error });
      if (this.opts.recordFailures !== false) {
        record(this.opts.sql, config.credential, { lastFailure: { ok: false, at: nowOf(runtime).getTime(), error } });
      }
      throw new EmailError(`Microsoft 365 did not send the mail: ${error}`);
    }
  }
}

const HTML_ESCAPE: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' };
function escapeHtml(value: string): string {
  return value.replace(/[&<>"]/g, (ch) => HTML_ESCAPE[ch]!);
}
