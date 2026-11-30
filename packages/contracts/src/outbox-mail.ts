/**
 * A local run's mail, written to a file instead of sent (#3017, #3525): the message a mail client
 * opens, and the settle a platform drain would journal for it.
 *
 * Two local drains write the same files: adapter-sqlite's `devMailOutbox`, behind a node dev
 * server, and `substrat serve`, behind a worker entry run locally. Both live here so the two
 * agree byte for byte, and so the CLI, which may depend on nothing but permissive packages,
 * reaches them. Web-standard only (`TextEncoder`, `btoa`): no file is written here.
 */
import { EMAIL_SENT, PLATFORM_REQUEST_ENTITY_TYPE, type PlatformOutcomeEvent, type SendEmailRequest } from './email-intent.js';
import type { PlatformRequest } from './platform-request.js';

/** The scope a mail was queued in, as the file's headers name it. */
export interface OutboxMailNode {
  readonly tenantId: string;
  readonly scopeId: string;
}

/**
 * A header value, RFC 2047-encoded when it is not plain ASCII: as encoded words of at most 75
 * characters (45 bytes of UTF-8 each, split between characters), folded one to a line.
 */
function header(value: string): string {
  const flat = value.replace(/[\r\n]+/g, ' ');
  if (/^[\x20-\x7e]*$/.test(flat)) return flat;
  const encoder = new TextEncoder();
  const words: string[] = [];
  let chunk: number[] = [];
  const flush = () => {
    if (chunk.length > 0) words.push(`=?UTF-8?B?${btoa(String.fromCharCode(...chunk))}?=`);
    chunk = [];
  };
  for (const char of flat) {
    const bytes = encoder.encode(char);
    if (chunk.length + bytes.length > 45) flush();
    chunk.push(...bytes);
  }
  flush();
  return words.join('\r\n ');
}

/** The file name a request's mail is written under. A rewrite of the same request is the same file. */
export function outboxMailFileName(request: Pick<PlatformRequest, 'id'>): string {
  return `${request.id}.eml`;
}

/** The mail as a message a mail client opens: both bodies, and the headers a reader needs. */
export function outboxMailOf(request: PlatformRequest, mail: SendEmailRequest, node: OutboxMailNode): string {
  const boundary = `substrat-${request.id}`;
  const fromAddress = mail.from ?? 'platform@localhost';
  const from = mail.fromName ? `${header(mail.fromName)} <${fromAddress}>` : fromAddress;
  return [
    `From: ${from}`,
    `To: ${header(mail.to)}`,
    `Subject: ${header(mail.subject)}`,
    `Date: ${new Date(request.requestedAt).toUTCString()}`,
    `Message-ID: <${request.id}@outbox.localhost>`,
    `X-Substrat-Request: ${request.id}`,
    `X-Substrat-Scope: ${node.tenantId}/${node.scopeId}`,
    ...(mail.about ? [`X-Substrat-About: ${mail.about.entityType}/${mail.about.entityId}`] : []),
    ...(mail.attachments?.length ? [`X-Substrat-Attachments: ${mail.attachments.map((a) => a.attachmentId).join(', ')}`] : []),
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: 8bit',
    '',
    mail.text,
    `--${boundary}`,
    'Content-Type: text/html; charset=utf-8',
    'Content-Transfer-Encoding: 8bit',
    '',
    mail.html,
    `--${boundary}--`,
    '',
  ].join('\r\n');
}

/**
 * The settle for a mail written to `file`: `done`, with the `email.sent` event the platform's
 * handler writes, so the vertical's timeline reads as it would hosted.
 */
export function outboxMailSettlement(
  request: Pick<PlatformRequest, 'id' | 'attempts'>,
  mail: SendEmailRequest,
  file: string,
): { status: 'done'; result: { sent: true; sender: 'platform' | 'tenant'; messageId: null; outbox: string }; event: PlatformOutcomeEvent } {
  const sender = mail.from === undefined ? ('platform' as const) : ('tenant' as const);
  const about = mail.about ?? null;
  return {
    status: 'done',
    result: { sent: true, sender, messageId: null, outbox: file },
    event: {
      type: EMAIL_SENT,
      entity: about ?? { entityType: PLATFORM_REQUEST_ENTITY_TYPE, entityId: request.id },
      payload: { request: request.id, about, sender, messageId: null, attempts: request.attempts + 1, code: null, status: null },
    },
  };
}
