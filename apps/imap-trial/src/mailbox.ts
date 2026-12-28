/**
 * The trial's mailbox: five fixed, made-up messages, read-only. Nothing adds, changes or deletes one,
 * so message numbers and UIDs never move. Built once per isolate, byte for byte the same every time.
 */
import { MemoryStore } from '@substrat-run/imap-server';

/** What the trial reads whole into memory per message: the largest message stays under it. */
export const MESSAGE_LIMIT = 1024 * 1024;

const enc = new TextEncoder();
const FROM = 'From: Test Sender <sender@example.test>\r\nTo: Trial <trial@example.test>\r\n';

/** `=?UTF-8?B?…?=`, since a header carries ASCII only. */
function word(text: string): string {
  let bin = '';
  for (const b of enc.encode(text)) bin += String.fromCharCode(b);
  return `=?UTF-8?B?${btoa(bin)}?=`;
}

/** Deterministic printable filler in 76-character lines: no randomness, so the message is the same every run. */
function filler(bytes: number): string {
  const line = 'The quick brown fox jumps over the lazy dog, again and again and again. 0123456789\r\n'.slice(0, 74) + '\r\n';
  return line.repeat(Math.ceil(bytes / line.length)).slice(0, bytes);
}

function base64Of(bytes: number): string {
  let bin = '';
  for (let i = 0; i < bytes; i++) bin += String.fromCharCode((i * 31 + 7) & 0xff);
  return btoa(bin).replace(/.{76}/g, '$&\r\n');
}

export function messages(): { subject: string; raw: string; seen: boolean }[] {
  const date = 'Date: Fri, 25 Dec 2026 10:00:00 +0000\r\n';
  const plain = `${FROM}Subject: A plain message\r\n${date}MIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nFive made-up messages, and this is the first.\r\n`;
  const html =
    `${FROM}Subject: A message with HTML\r\n${date}MIME-Version: 1.0\r\nContent-Type: multipart/alternative; boundary="alt"\r\n\r\n` +
    `--alt\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nHello in plain text.\r\n` +
    `--alt\r\nContent-Type: text/html; charset=utf-8\r\n\r\n<html><body><p>Hello in <b>HTML</b>.</p></body></html>\r\n--alt--\r\n`;
  const attachment =
    `${FROM}Subject: A message with an attachment\r\n${date}MIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary="mix"\r\n\r\n` +
    `--mix\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nThe file is attached.\r\n` +
    `--mix\r\nContent-Type: application/octet-stream; name="data.bin"\r\nContent-Disposition: attachment; filename="data.bin"\r\nContent-Transfer-Encoding: base64\r\n\r\n${base64Of(3000)}\r\n--mix--\r\n`;
  const nonEnglish = `From: ${word('Avsändare Ünïcode')} <sender@example.test>\r\nTo: Trial <trial@example.test>\r\nSubject: ${word('Välkommen – ¡Hola! 你好')}\r\n${date}MIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: 8bit\r\n\r\nÅngström, ñandú, 你好, привет.\r\n`;
  const head = `${FROM}Subject: A large message\r\n${date}MIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n`;
  const large = head + filler(MESSAGE_LIMIT - 64 * 1024 - head.length);
  return [
    { subject: 'A plain message', raw: plain, seen: true },
    { subject: 'A message with HTML', raw: html, seen: false },
    { subject: 'A message with an attachment', raw: attachment, seen: false },
    { subject: 'Välkommen – ¡Hola! 你好', raw: nonEnglish, seen: false },
    { subject: 'A large message', raw: large, seen: false },
  ];
}

let store: MemoryStore | undefined;

/** The one store every session reads. */
export function trialMailbox(): MemoryStore {
  if (store) return store;
  const s = new MemoryStore([{ name: 'INBOX', readOnly: true, uidValidity: 1 }]);
  for (const m of messages()) s.deliver('INBOX', enc.encode(m.raw), { flags: m.seen ? ['\\Seen'] : [], internalDate: '2026-12-25T10:00:00.000Z' });
  store = s;
  return s;
}
