import { ImapSyntaxError } from './errors.js';
import type { Meter } from './glob.js';

/** The longest mailbox name taken, in wire characters. */
export const MAX_MAILBOX_NAME = 1024;

const B64 = /^[A-Za-z0-9+,]+$/;

/** A mailbox name off the wire (RFC 3501 §5.1.3, modified UTF-7) as text. Strict: a malformed name is refused. */
export function decodeMailboxName(wire: string, meter?: Meter): string {
  if (wire.length > MAX_MAILBOX_NAME) throw new ImapSyntaxError('mailbox name too long');
  let out = '';
  for (let i = 0; i < wire.length; ) {
    if (meter) meter.steps++;
    const c = wire[i]!;
    const code = c.charCodeAt(0);
    if (code < 0x20 || code > 0x7e) throw new ImapSyntaxError('invalid character in a mailbox name');
    if (c !== '&') {
      out += c;
      i++;
      continue;
    }
    const end = wire.indexOf('-', i);
    if (meter) meter.steps += (end < 0 ? wire.length : end) - i;
    if (end < 0) throw new ImapSyntaxError('unterminated shift in a mailbox name');
    const body = wire.slice(i + 1, end);
    i = end + 1;
    if (body === '') {
      out += '&';
      continue;
    }
    if (!B64.test(body)) throw new ImapSyntaxError('invalid shift in a mailbox name');
    let bytes: string;
    try {
      bytes = atob(body.replaceAll(',', '/'));
    } catch {
      throw new ImapSyntaxError('invalid shift in a mailbox name');
    }
    if (bytes.length % 2 !== 0) throw new ImapSyntaxError('invalid shift in a mailbox name');
    let units = '';
    for (let k = 0; k < bytes.length; k += 2) units += String.fromCharCode((bytes.charCodeAt(k) << 8) | bytes.charCodeAt(k + 1));
    if (!units.isWellFormed()) throw new ImapSyntaxError('invalid UTF-16 in a mailbox name');
    // RFC 3501 §5.1.3: printable ASCII is never shifted (one folder, one wire name), and a control
    // character has no place in a name that reaches the store.
    if (/[\x00-\x7f]/.test(units)) throw new ImapSyntaxError('invalid shifted character in a mailbox name');
    out += units;
  }
  return out;
}

/** A mailbox name as the wire carries it. */
export function encodeMailboxName(name: string): string {
  let out = '';
  let run = '';
  const flush = () => {
    if (!run) return;
    let bin = '';
    for (let k = 0; k < run.length; k++) bin += String.fromCharCode(run.charCodeAt(k) >> 8, run.charCodeAt(k) & 0xff);
    out += `&${btoa(bin).replace(/=+$/, '').replaceAll('/', ',')}-`;
    run = '';
  };
  for (const ch of name) {
    const code = ch.codePointAt(0)!;
    if (code >= 0x20 && code <= 0x7e) {
      flush();
      out += ch === '&' ? '&-' : ch;
    } else run += ch;
  }
  flush();
  return out;
}
