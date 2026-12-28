/**
 * THROWAWAY. Just enough IMAP to drive the inbound hosts with a real IMAP library: greeting,
 * CAPABILITY, LOGIN with one generated test account, LIST/LSUB, SELECT/EXAMINE, FETCH, APPEND,
 * IDLE, NOOP, LOGOUT. One mailbox, no EXPUNGE, no search, no flag changes. It is not the app's
 * IMAP server and must not grow into one. docs/rfc/region-tcp-bridge.md §5 and §14.
 *
 * Written against `@substrat-run/inbound-connection/inbound` only, so the same code runs behind the bridge (in a Durable
 * Object that may sleep) and behind a `connect()` handler (Spectrum, or workerd's own TLS socket).
 * What must survive a sleep is in `ImapState`; the partial line and a literal in flight live in
 * fields, under `hold()`.
 */
import type { Inbound, InboundHandler, InboundInfo } from '@substrat-run/inbound-connection/inbound';

export interface MessageMeta {
  uid: number;
  size: number;
  internaldate: string;
  flags: string;
  chunks: number;
}

/** The account's messages, wherever they live. */
export interface MailStore {
  uids(): Promise<number[]>;
  uidNext(): Promise<number>;
  meta(uids: number[]): Promise<MessageMeta[]>;
  chunk(uid: number, seq: number): Promise<ArrayBuffer>;
  append(parts: ArrayBuffer[], flags: string): Promise<{ uid: number; exists: number }>;
}

export interface ImapDeps {
  store(user: string): MailStore;
  /** Checks an app-specific password; the app, never the bridge, decides. */
  checkLogin(user: string, password: string): Promise<boolean>;
  /** How long a connection may stay unauthenticated. Default 15 s, as the app's own handler has it. */
  preAuthMs?: number;
  /** How long a literal may go without a byte arriving. Default 60 s. */
  literalMs?: number;
}

export interface ImapState {
  phase: 'notauth' | 'auth' | 'selected' | 'logout';
  user?: string;
  idleTag?: string;
  failures: number;
  exists: number;
}

/** The topic a mailbox publishes `{ exists }` to when mail arrives. */
export const mailboxTopic = (user: string) => `mailbox:${user}`;

export const MAX_MESSAGE = 20 * 1024 * 1024;
const CHUNK = 1024 * 1024;
const MAX_LINE = 8 * 1024;
const MAX_FAILURES = 3;
/** Before sign-in, a literal can only be a user name or a password. */
const PRE_AUTH_LITERAL = 1024;
/** A literal must move this many bytes per literal deadline (64 KiB a minute is about 1 KiB/s). */
const LITERAL_PROGRESS = 64 * 1024;
/** Stands in a command line for a literal, where it sat; NUL cannot occur in an IMAP atom or quoted string. */
const LIT = '\u0000';
const dec = new TextDecoder();

interface Literal {
  head: string;
  need: number;
  parts: Uint8Array[];
  got: number;
  done: Uint8Array[];
}

export class ImapHandler implements InboundHandler<ImapState> {
  private inbuf = new Uint8Array(0);
  private literal: Literal | null = null;
  private holding = false;
  /** Bytes received since the literal deadline was last armed; null while no literal is in flight. */
  private literalProgress: number | null = null;

  constructor(private readonly deps: ImapDeps) {}

  initial(_info: InboundInfo): ImapState {
    return { phase: 'notauth', failures: 0, exists: 0 };
  }

  async open(c: Inbound<ImapState>): Promise<void> {
    // Port 993 is implicit TLS. A stream nobody decrypted (Spectrum on Pro or Business, which
    // neither ends TLS nor lets the Worker) is ciphertext here: refuse rather than answer it.
    if (!c.tlsEnded) {
      log({ event: 'refused', reason: 'tls not ended', connection: c.id });
      return c.close('tls not ended');
    }
    c.deadline(this.deps.preAuthMs ?? 15_000);
    await c.write('* OK substrat trial IMAP ready\r\n');
  }

  async data(c: Inbound<ImapState>, bytes: Uint8Array): Promise<void> {
    const joined = new Uint8Array(this.inbuf.byteLength + bytes.byteLength);
    joined.set(this.inbuf);
    joined.set(bytes, this.inbuf.byteLength);
    this.inbuf = joined;
    await this.drainInput(c);
    // A literal (or a chain of them) that stops arriving is closed. The deadline is armed when the
    // command's first literal starts and pushed back only after every LITERAL_PROGRESS bytes, so a
    // client trickling a byte at a time cannot keep a held object awake. Before sign-in the
    // sign-in deadline already bounds it.
    if (c.state.phase !== 'notauth' && c.state.phase !== 'logout') {
      const ms = this.deps.literalMs ?? 60_000;
      if (this.literal) {
        if (this.literalProgress === null) {
          this.literalProgress = 0;
          c.deadline(ms);
        } else if ((this.literalProgress += bytes.byteLength) >= LITERAL_PROGRESS) {
          this.literalProgress = 0;
          c.deadline(ms);
        }
      } else if (this.literalProgress !== null) {
        c.deadline(null);
        this.literalProgress = null;
      }
    }
    // Unsaved bytes pin the handler in memory; with none, the host may let it sleep.
    const pending = this.inbuf.byteLength > 0 || this.literal !== null;
    if (pending && !this.holding) c.hold();
    if (!pending && this.holding) c.release();
    this.holding = pending;
  }

  async end(c: Inbound<ImapState>): Promise<void> {
    c.close('client eof');
  }

  async closed(c: Inbound<ImapState>, reason: string): Promise<void> {
    log({ event: 'handler-closed', connection: c.id, reason });
  }

  async timeout(c: Inbound<ImapState>): Promise<void> {
    await c.write('* BYE timed out\r\n');
    c.close('timeout');
  }

  async drain(c: Inbound<ImapState>): Promise<void> {
    await c.write('* BYE server restarting, please reconnect\r\n');
    c.close('drain');
  }

  async notify(c: Inbound<ImapState>, topic: string, payload: unknown): Promise<void> {
    const s = c.state;
    if (!s.user || topic !== mailboxTopic(s.user)) return;
    // Outside IDLE nothing can announce the count now; NOOP or the next SELECT will.
    if (!s.idleTag) return;
    const exists = (payload as { exists: number }).exists;
    // The trial mailbox only grows: a notification queued behind a newer count is stale.
    if (exists <= s.exists) return;
    c.save({ ...s, exists });
    await c.write(`* ${exists} EXISTS\r\n`);
  }

  private async drainInput(c: Inbound<ImapState>): Promise<void> {
    for (;;) {
      if (c.state.phase === 'logout') return;
      if (this.literal) {
        const lit = this.literal;
        const take = Math.min(lit.need - lit.got, this.inbuf.byteLength);
        if (take > 0) {
          lit.parts.push(this.inbuf.slice(0, take));
          lit.got += take;
          this.inbuf = this.inbuf.slice(take);
        }
        if (lit.got < lit.need) return;
        const nl = this.indexOfCrlf();
        if (nl < 0) {
          if (this.inbuf.byteLength > MAX_LINE) return this.refuse(c, 'line too long');
          return;
        }
        const rest = dec.decode(this.inbuf.subarray(0, nl));
        this.inbuf = this.inbuf.slice(nl + 2);
        const done = [...lit.done, concat(lit.parts)];
        const more = /^(.*)\{(\d+)\}$/.exec(rest);
        if (more) {
          const need = Number(more[2]);
          if (need + done.reduce((n, d) => n + d.byteLength, 0) > this.literalLimit(c)) return this.refuse(c, 'literal too large');
          this.literal = { head: `${lit.head}${more[1]!.trimEnd()} ${LIT}`, need, parts: [], got: 0, done };
          await c.write('+ Ready for literal data\r\n');
          continue;
        }
        this.literal = null;
        // Every byte arrived: the literal's deadline is met, however long the command then takes.
        if (this.literalProgress !== null) {
          c.deadline(null);
          this.literalProgress = null;
        }
        await this.command(c, lit.head + rest, done);
        continue;
      }
      const nl = this.indexOfCrlf();
      if (nl < 0) {
        if (this.inbuf.byteLength > MAX_LINE) await this.refuse(c, 'line too long');
        return;
      }
      const line = dec.decode(this.inbuf.subarray(0, nl));
      this.inbuf = this.inbuf.slice(nl + 2);
      const m = /^(.*)\{(\d+)\}$/.exec(line);
      if (m) {
        const need = Number(m[2]);
        if (need > this.literalLimit(c)) {
          // Without LITERAL+ a client waits for "+" and sends no payload, so a refusal here would
          // leave the next bytes ambiguous: close instead.
          await c.write(`${line.split(' ')[0]} NO [TOOBIG] message too large\r\n`);
          return this.refuse(c, 'literal too large');
        }
        this.literal = { head: `${m[1]!.trimEnd()} ${LIT}`, need, parts: [], got: 0, done: [] };
        await c.write('+ Ready for literal data\r\n');
        continue;
      }
      await this.command(c, line, []);
    }
  }

  private literalLimit(c: Inbound<ImapState>): number {
    return c.state.phase === 'notauth' ? PRE_AUTH_LITERAL : MAX_MESSAGE;
  }

  private async refuse(c: Inbound<ImapState>, reason: string): Promise<void> {
    this.inbuf = new Uint8Array(0);
    this.literal = null;
    await c.write(`* BYE ${reason}\r\n`);
    c.close(reason);
  }

  private indexOfCrlf(): number {
    const b = this.inbuf;
    for (let i = 0; i + 1 < b.byteLength; i++) if (b[i] === 13 && b[i + 1] === 10) return i;
    return -1;
  }

  private async command(c: Inbound<ImapState>, line: string, literals: Uint8Array[]): Promise<void> {
    const s = { ...c.state };
    const save = () => c.save({ ...s });

    if (s.idleTag) {
      if (line.toUpperCase() !== 'DONE') return c.write('* BAD expected DONE\r\n');
      const tag = s.idleTag;
      delete s.idleTag;
      save();
      await c.unsubscribe(mailboxTopic(s.user!));
      return c.write(`${tag} OK IDLE terminated\r\n`);
    }

    const sp = line.indexOf(' ');
    const tag = sp < 0 ? line : line.slice(0, sp);
    const rest = sp < 0 ? '' : line.slice(sp + 1);
    let [cmd = '', ...a] = args(rest);
    cmd = cmd.toUpperCase();
    let uidMode = false;
    if (cmd === 'UID') {
      uidMode = true;
      cmd = (a.shift() ?? '').toUpperCase();
    }
    const ok = (text: string) => c.write(`${tag} OK ${text}\r\n`);
    const no = (text: string) => c.write(`${tag} NO ${text}\r\n`);
    const bad = (text: string) => c.write(`${tag} BAD ${text}\r\n`);

    switch (cmd) {
      case 'CAPABILITY':
        await c.write('* CAPABILITY IMAP4rev1 IDLE UIDPLUS APPENDLIMIT=20971520\r\n');
        return ok('CAPABILITY completed');
      case 'NOOP':
        if (s.phase === 'selected') {
          const n = (await this.deps.store(s.user!).uids()).length;
          if (n !== s.exists) {
            s.exists = n;
            save();
            await c.write(`* ${n} EXISTS\r\n`);
          }
        }
        return ok('NOOP completed');
      case 'LOGOUT':
        s.phase = 'logout';
        save();
        await c.write('* BYE logging out\r\n');
        await ok('LOGOUT completed');
        c.close('logout');
        return;
      case 'LOGIN': {
        if (s.phase !== 'notauth') return bad('already authenticated');
        // Each literal sat where its placeholder is, so a quoted user and a literal password stay apart.
        let next = 0;
        const [user, pass] = a.slice(0, 2).map((x) => (x === LIT ? dec.decode(literals[next++] ?? new Uint8Array()) : x));
        if (user && (await this.deps.checkLogin(user, pass ?? ''))) {
          s.phase = 'auth';
          s.user = user;
          save();
          log({ event: 'login', outcome: 'ok', connection: c.id, client: c.client.address });
          c.deadline(null);
          c.signedIn?.();
          return ok('LOGIN completed');
        }
        s.failures++;
        save();
        log({ event: 'login', outcome: 'failed', connection: c.id, client: c.client.address });
        await no('[AUTHENTICATIONFAILED] invalid credentials');
        if (s.failures >= MAX_FAILURES) {
          await c.write('* BYE too many failures\r\n');
          c.close('failures');
        }
        return;
      }
    }

    if (s.phase === 'notauth') return bad('authenticate first');
    const box = this.deps.store(s.user!);

    switch (cmd) {
      case 'LIST':
      case 'LSUB': {
        const pattern = a[1] ?? '';
        if (pattern === '') await c.write(`* ${cmd} (\\Noselect) "/" ""\r\n`);
        else await c.write(`* ${cmd} (\\HasNoChildren) "/" INBOX\r\n`);
        return ok(`${cmd} completed`);
      }
      case 'SELECT':
      case 'EXAMINE': {
        if ((a[0] ?? '').toUpperCase() !== 'INBOX') return no('no such mailbox');
        const uids = await box.uids();
        const next = await box.uidNext();
        s.phase = 'selected';
        s.exists = uids.length;
        save();
        await c.write(
          `* FLAGS (\\Seen \\Answered \\Flagged \\Deleted \\Draft)\r\n* ${uids.length} EXISTS\r\n* 0 RECENT\r\n` +
            `* OK [PERMANENTFLAGS ()] read-only flags\r\n* OK [UIDVALIDITY 1] UIDs valid\r\n* OK [UIDNEXT ${next}] next\r\n`,
        );
        return ok(`[${cmd === 'SELECT' ? 'READ-WRITE' : 'READ-ONLY'}] ${cmd} completed`);
      }
      case 'APPEND': {
        if (!literals[0]) return bad('APPEND needs a literal');
        if ((a[0] ?? '').toUpperCase() !== 'INBOX') return no('[TRYCREATE] no such mailbox');
        const flags = a.find((x) => x.startsWith('(')) ?? '()';
        const data = literals[0];
        const parts: ArrayBuffer[] = [];
        for (let i = 0; i < data.byteLength; i += CHUNK) parts.push(data.slice(i, i + CHUNK).buffer);
        const { uid } = await box.append(parts, flags);
        return ok(`[APPENDUID 1 ${uid}] APPEND completed`);
      }
      case 'IDLE':
        if (s.phase !== 'selected') return bad('select first');
        s.idleTag = tag;
        save();
        await c.subscribe(mailboxTopic(s.user!));
        log({ event: 'idle', connection: c.id });
        await c.write('+ idling\r\n');
        {
          // Mail that arrived before the subscription took effect is announced here.
          const n = (await box.uids()).length;
          if (n !== s.exists) {
            s.exists = n;
            save();
            await c.write(`* ${n} EXISTS\r\n`);
          }
        }
        return;
      case 'FETCH': {
        if (s.phase !== 'selected') return bad('select first');
        const uids = await box.uids();
        const items = (a.slice(1).join(' ') || '').toUpperCase();
        if (!SEQUENCE_SET.test(a[0] ?? '')) return bad('invalid sequence set');
        let picked: number[];
        if (uidMode) {
          const want = new Set(sequenceSet(a[0] ?? '', uids.at(-1) ?? 0));
          picked = uids.flatMap((u, i) => (want.has(u) ? [i + 1] : []));
        } else {
          picked = sequenceSet(a[0] ?? '', uids.length);
        }
        const metas = await box.meta(picked.map((n) => uids[n - 1]!));
        const body = items.includes('BODY[]') || items.includes('BODY.PEEK[]') || items.includes('RFC822)');
        for (const [i, m] of metas.entries()) {
          const fields = [`UID ${m.uid}`];
          if (items.includes('FLAGS')) fields.push(`FLAGS ${m.flags}`);
          if (items.includes('RFC822.SIZE')) fields.push(`RFC822.SIZE ${m.size}`);
          if (items.includes('INTERNALDATE')) fields.push(`INTERNALDATE "${imapDate(m.internaldate)}"`);
          let head = `* ${picked[i]} FETCH (${fields.join(' ')}`;
          if (!body) {
            await c.write(head + ')\r\n');
            continue;
          }
          head += ` BODY[] {${m.size}}\r\n`;
          await c.write(head);
          // One chunk in memory at a time; the host's window paces it to the client.
          for (let seq = 0; seq < m.chunks; seq++) await c.write(new Uint8Array(await box.chunk(m.uid, seq)));
          await c.write(')\r\n');
        }
        return ok(`${uidMode ? 'UID ' : ''}FETCH completed`);
      }
      default:
        return bad('unknown command');
    }
  }
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.byteLength;
  }
  return out;
}

/** Splits IMAP arguments: atoms, "quoted strings", and (parenthesised lists) kept whole. */
function args(s: string): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < s.length) {
    if (s[i] === ' ') {
      i++;
      continue;
    }
    if (s[i] === '"') {
      let v = '';
      i++;
      while (i < s.length && s[i] !== '"') {
        if (s[i] === '\\') i++;
        v += s[i++];
      }
      i++;
      out.push(v);
    } else if (s[i] === '(') {
      let depth = 0;
      const start = i;
      do {
        if (s[i] === '(') depth++;
        else if (s[i] === ')') depth--;
        i++;
      } while (i < s.length && depth > 0);
      out.push(s.slice(start, i));
    } else {
      const start = i;
      while (i < s.length && s[i] !== ' ') i++;
      out.push(s.slice(start, i));
    }
  }
  return out;
}

/** RFC 3501 sequence-set: positive integers or `*`, single or ranged, comma-separated. */
const SEQUENCE_SET = /^(?:[1-9]\d{0,9}|\*)(?::(?:[1-9]\d{0,9}|\*))?(?:,(?:[1-9]\d{0,9}|\*)(?::(?:[1-9]\d{0,9}|\*))?)*$/;

/** Resolves a sequence set already matched by SEQUENCE_SET against `max` (the highest number that exists). */
function sequenceSet(set: string, max: number): number[] {
  const out = new Set<number>();
  const num = (x: string) => (x === '*' ? max : Number(x));
  for (const part of set.split(',')) {
    const [a, b] = part.split(':');
    const lo = num(a!);
    const hi = b === undefined ? lo : num(b);
    // Bounded by what exists, whatever the client asked for.
    for (let n = Math.max(1, Math.min(lo, hi)); n <= Math.min(Math.max(lo, hi), max); n++) out.add(n);
  }
  return [...out].sort((x, y) => x - y);
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** An ISO timestamp as an IMAP date-time: `25-Dec-2026 10:00:00 +0000`. */
function imapDate(iso: string): string {
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getUTCDate())}-${MONTHS[d.getUTCMonth()]}-${d.getUTCFullYear()} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())} +0000`;
}

function log(fields: Record<string, unknown>): void {
  console.log(JSON.stringify({ at: new Date().toISOString(), ...fields }));
}
