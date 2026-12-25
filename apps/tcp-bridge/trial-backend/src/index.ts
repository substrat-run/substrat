/**
 * THROWAWAY. Just enough IMAP over the bridge's WebSocket to drive the bridge with a real IMAP
 * library: greeting, CAPABILITY, LOGIN with one generated test account, LIST/LSUB, SELECT/EXAMINE,
 * FETCH, APPEND, IDLE, NOOP, LOGOUT. One mailbox, no EXPUNGE, no search, no flags changes. It is
 * not the app's IMAP server and must not grow into one; it exists so the bridge's tests and its
 * trial have a far end. docs/rfc/region-tcp-bridge.md §5.
 *
 * Shape, which the real app is expected to share:
 *   worker: verifies the bridge's signed upgrade, routes by connection id
 *   Session (one per connection): owns the hibernatable WebSocket, speaks IMAP
 *   Mailbox (one per account): holds the messages, wakes idling sessions on new mail
 */
import { DurableObject } from 'cloudflare:workers';
import { MAX_FRAME, PING, PONG, WINDOW, importVerifyKey, parseControl, verifyClaim } from '../../src/wire.js';

interface Env {
  SESSION: DurableObjectNamespace<Session>;
  MAILBOX: DurableObjectNamespace<Mailbox>;
  /** JSON: [{ "keyId": "...", "jwk": { "kty": "OKP", "crv": "Ed25519", "x": "..." } }] */
  BRIDGE_PUBLIC_KEYS: string;
  /** The URL the bridge is configured to call, exactly. */
  TARGET_URL: string;
  TEST_USER: string;
  /** Hex SHA-256 of the test account's app-specific password. A secret. */
  TEST_PASSWORD_SHA256: string;
}

const MAX_MESSAGE = 20 * 1024 * 1024;
const CHUNK = 1024 * 1024;
const MAX_LINE = 8 * 1024;
const MAX_FAILURES = 3;
const enc = new TextEncoder();
const dec = new TextDecoder();

let keyCache: { raw: string; keys: Map<string, CryptoKey> } | undefined;

async function bridgeKeys(env: Env): Promise<Map<string, CryptoKey>> {
  if (keyCache?.raw === env.BRIDGE_PUBLIC_KEYS) return keyCache.keys;
  const list = JSON.parse(env.BRIDGE_PUBLIC_KEYS) as { keyId: string; jwk: JsonWebKey }[];
  const keys = new Map<string, CryptoKey>();
  for (const k of list) keys.set(k.keyId, await importVerifyKey(k.jwk));
  keyCache = { raw: env.BRIDGE_PUBLIC_KEYS, keys };
  return keys;
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname !== new URL(env.TARGET_URL).pathname) return new Response('not found', { status: 404 });
    if (req.headers.get('upgrade')?.toLowerCase() !== 'websocket') return new Response('upgrade required', { status: 426 });
    const v = await verifyClaim(req.headers, env.TARGET_URL, await bridgeKeys(env), Date.now());
    if (!v.ok) {
      console.log(JSON.stringify({ event: 'refused', reason: v.reason }));
      return new Response('forbidden', { status: 403 });
    }
    const stub = env.SESSION.get(env.SESSION.idFromName(v.claim.connection));
    const inner = new Request('https://session/accept', {
      headers: {
        upgrade: 'websocket',
        'x-connection': v.claim.connection,
        'x-client': v.claim.client,
        'x-listener': v.claim.listener,
      },
    });
    return stub.fetch(inner);
  },
};

// ---------------------------------------------------------------- mailbox

export class Mailbox extends DurableObject<Env> {
  private sql: SqlStorage;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS messages (
      uid INTEGER PRIMARY KEY AUTOINCREMENT, size INTEGER NOT NULL, internaldate TEXT NOT NULL,
      flags TEXT NOT NULL, chunks INTEGER NOT NULL)`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS chunks (uid INTEGER NOT NULL, seq INTEGER NOT NULL,
      data BLOB NOT NULL, PRIMARY KEY (uid, seq))`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS watchers (conn TEXT PRIMARY KEY)`);
  }

  uids(): number[] {
    return this.sql.exec<{ uid: number }>('SELECT uid FROM messages ORDER BY uid').toArray().map((r) => r.uid);
  }

  uidNext(): number {
    const r = this.sql.exec<{ seq: number }>("SELECT seq FROM sqlite_sequence WHERE name = 'messages'").toArray();
    return (r[0]?.seq ?? 0) + 1;
  }

  meta(uids: number[]): { uid: number; size: number; internaldate: string; flags: string; chunks: number }[] {
    if (!uids.length) return [];
    const out = [];
    for (const uid of uids) {
      const r = this.sql
        .exec<{ uid: number; size: number; internaldate: string; flags: string; chunks: number }>(
          'SELECT uid, size, internaldate, flags, chunks FROM messages WHERE uid = ?',
          uid,
        )
        .toArray();
      if (r[0]) out.push(r[0]);
    }
    return out;
  }

  chunk(uid: number, seq: number): ArrayBuffer {
    const r = this.sql.exec<{ data: ArrayBuffer }>('SELECT data FROM chunks WHERE uid = ? AND seq = ?', uid, seq).one();
    return r.data;
  }

  async append(parts: ArrayBuffer[], flags: string): Promise<{ uid: number; exists: number }> {
    const size = parts.reduce((n, p) => n + p.byteLength, 0);
    const uid = this.sql
      .exec<{ uid: number }>(
        'INSERT INTO messages (size, internaldate, flags, chunks) VALUES (?, ?, ?, ?) RETURNING uid',
        size,
        new Date().toISOString(),
        flags,
        parts.length,
      )
      .one().uid;
    parts.forEach((p, seq) => this.sql.exec('INSERT INTO chunks (uid, seq, data) VALUES (?, ?, ?)', uid, seq, p));
    const exists = this.uids().length;
    const watchers = this.sql.exec<{ conn: string }>('SELECT conn FROM watchers').toArray();
    await Promise.all(
      watchers.map(async ({ conn }) => {
        try {
          await this.env.SESSION.get(this.env.SESSION.idFromName(conn)).notify(exists);
        } catch {
          this.sql.exec('DELETE FROM watchers WHERE conn = ?', conn);
        }
      }),
    );
    return { uid, exists };
  }

  watch(conn: string): void {
    this.sql.exec('INSERT OR IGNORE INTO watchers (conn) VALUES (?)', conn);
  }

  unwatch(conn: string): void {
    this.sql.exec('DELETE FROM watchers WHERE conn = ?', conn);
  }
}

// ---------------------------------------------------------------- session

type State = 'notauth' | 'auth' | 'selected' | 'logout';

interface Attachment {
  conn: string;
  client: string;
  state: State;
  user?: string;
  idleTag?: string;
  failures: number;
  exists: number;
}

interface Literal {
  /** The command line up to the literal marker. */
  head: string;
  need: number;
  parts: Uint8Array[];
  got: number;
  /** Earlier literals of the same command, each whole. */
  done: Uint8Array[];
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

function hex(buf: ArrayBuffer): string {
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
}

function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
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

/** Resolves an IMAP sequence set against `max` (the highest number that exists). */
function sequenceSet(set: string, max: number): number[] {
  const out = new Set<number>();
  const num = (x: string) => (x === '*' ? max : Number(x));
  for (const part of set.split(',')) {
    const [a, b] = part.split(':');
    const lo = num(a!);
    const hi = b === undefined ? lo : num(b);
    for (let n = Math.min(lo, hi); n <= Math.max(lo, hi) && n <= max; n++) if (n >= 1) out.add(n);
  }
  return [...out].sort((x, y) => x - y);
}

export class Session extends DurableObject<Env> {
  private inbuf = new Uint8Array(0);
  private literal: Literal | null = null;
  private sent = 0; // bytes sent to the bridge
  private credited = 0; // bytes the bridge has credited
  private creditWaiters: (() => void)[] = [];
  private chain: Promise<void> = Promise.resolve();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(PING, PONG));
  }

  async fetch(req: Request): Promise<Response> {
    if (await this.ctx.storage.get('used')) return new Response('replayed', { status: 409 });
    await this.ctx.storage.put('used', true);
    const pair = new WebSocketPair();
    const [client, server] = [pair[0], pair[1]];
    this.ctx.acceptWebSocket(server);
    const att: Attachment = {
      conn: req.headers.get('x-connection') ?? '',
      client: req.headers.get('x-client') ?? '',
      state: 'notauth',
      failures: 0,
      exists: 0,
    };
    server.serializeAttachment(att);
    this.sendNow(server, enc.encode('* OK substrat trial IMAP ready\r\n'));
    return new Response(null, { status: 101, webSocket: client });
  }

  /** Called by the mailbox when new mail arrives while this session idles. */
  async notify(exists: number): Promise<void> {
    const ws = this.ctx.getWebSockets()[0];
    if (!ws) throw new Error('gone');
    const att = ws.deserializeAttachment() as Attachment;
    att.exists = exists;
    ws.serializeAttachment(att);
    if (att.idleTag) await this.write(ws, `* ${exists} EXISTS\r\n`);
  }

  async webSocketMessage(ws: WebSocket, msg: string | ArrayBuffer): Promise<void> {
    if (typeof msg === 'string') {
      const c = parseControl(msg);
      if (!c) return ws.close(1002, 'protocol');
      if (c.t === 'credit') {
        this.credited += c.n;
        const w = this.creditWaiters;
        this.creditWaiters = [];
        w.forEach((f) => f());
      } else if (c.t === 'eof') {
        ws.close(1000, 'client eof');
      } else if (c.t === 'drain') {
        this.chain = this.chain.then(async () => {
          await this.write(ws, '* BYE server restarting, please reconnect\r\n');
          ws.close(1000, 'drain');
        });
      }
      return;
    }
    const bytes = new Uint8Array(msg);
    // Credit at once: the bytes are in memory, and the window bounds how much can be.
    ws.send(JSON.stringify({ t: 'credit', n: bytes.byteLength }));
    const joined = new Uint8Array(this.inbuf.byteLength + bytes.byteLength);
    joined.set(this.inbuf);
    joined.set(bytes, this.inbuf.byteLength);
    this.inbuf = joined;
    this.chain = this.chain.then(() => this.drainInput(ws)).catch((e) => {
      console.log(JSON.stringify({ event: 'session error', error: String(e).slice(0, 200) }));
      ws.close(1011, 'error');
    });
    await this.chain;
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    const att = ws.deserializeAttachment() as Attachment;
    if (att.user && att.idleTag) await this.mailbox(att.user).unwatch(att.conn);
    // Keep the replay marker past the signature's freshness window, then forget the session.
    await this.ctx.storage.setAlarm(Date.now() + 2 * 60_000);
  }

  async alarm(): Promise<void> {
    if (this.ctx.getWebSockets().length === 0) await this.ctx.storage.deleteAll();
  }

  private mailbox(user: string) {
    return this.env.MAILBOX.get(this.env.MAILBOX.idFromName(user));
  }

  private sendNow(ws: WebSocket, b: Uint8Array): void {
    for (let i = 0; i < b.byteLength; i += MAX_FRAME) {
      const part = b.subarray(i, Math.min(i + MAX_FRAME, b.byteLength));
      ws.send(part);
      this.sent += part.byteLength;
    }
  }

  /** Sends within the bridge's credit window, waiting for credit when it is spent. */
  private async write(ws: WebSocket, data: string | Uint8Array): Promise<void> {
    const b = typeof data === 'string' ? enc.encode(data) : data;
    for (let i = 0; i < b.byteLength; i += MAX_FRAME) {
      const part = b.subarray(i, Math.min(i + MAX_FRAME, b.byteLength));
      while (this.sent - this.credited + part.byteLength > WINDOW) {
        await new Promise<void>((r) => this.creditWaiters.push(r));
      }
      ws.send(part);
      this.sent += part.byteLength;
    }
  }

  private async drainInput(ws: WebSocket): Promise<void> {
    for (;;) {
      if (this.literal) {
        const lit = this.literal;
        const take = Math.min(lit.need - lit.got, this.inbuf.byteLength);
        if (take > 0) {
          lit.parts.push(this.inbuf.slice(0, take));
          lit.got += take;
          this.inbuf = this.inbuf.slice(take);
        }
        if (lit.got < lit.need) return;
        // The literal is complete; the rest of its command line follows it, and may end in
        // another literal.
        const nl = this.indexOfCrlf();
        if (nl < 0) return;
        const rest = dec.decode(this.inbuf.subarray(0, nl));
        this.inbuf = this.inbuf.slice(nl + 2);
        const done = [...lit.done, concat(lit.parts)];
        const more = /^(.*)\{(\d+)\}$/.exec(rest);
        if (more) {
          this.literal = { head: `${lit.head} {}${more[1]!.trimEnd()}`, need: Number(more[2]), parts: [], got: 0, done };
          await this.write(ws, '+ Ready for literal data\r\n');
          continue;
        }
        this.literal = null;
        await this.command(ws, lit.head + rest, done);
        continue;
      }
      const nl = this.indexOfCrlf();
      if (nl < 0) {
        if (this.inbuf.byteLength > MAX_LINE) {
          await this.write(ws, '* BAD line too long\r\n');
          ws.close(1000, 'line too long');
        }
        return;
      }
      const line = dec.decode(this.inbuf.subarray(0, nl));
      this.inbuf = this.inbuf.slice(nl + 2);
      const m = /^(.*)\{(\d+)\}$/.exec(line);
      if (m) {
        const need = Number(m[2]);
        if (need > MAX_MESSAGE) {
          const tag = line.split(' ')[0];
          await this.write(ws, `${tag} NO [TOOBIG] message too large\r\n`);
          continue;
        }
        this.literal = { head: m[1]!.trimEnd(), need, parts: [], got: 0, done: [] };
        await this.write(ws, '+ Ready for literal data\r\n');
        continue;
      }
      await this.command(ws, line, []);
    }
  }

  private indexOfCrlf(): number {
    const b = this.inbuf;
    for (let i = 0; i + 1 < b.byteLength; i++) if (b[i] === 13 && b[i + 1] === 10) return i;
    return -1;
  }

  private async command(ws: WebSocket, line: string, literals: Uint8Array[]): Promise<void> {
    const att = ws.deserializeAttachment() as Attachment;
    const save = () => ws.serializeAttachment(att);

    if (att.idleTag) {
      if (line.toUpperCase() !== 'DONE') return this.write(ws, '* BAD expected DONE\r\n');
      const tag = att.idleTag;
      delete att.idleTag;
      save();
      await this.mailbox(att.user!).unwatch(att.conn);
      return this.write(ws, `${tag} OK IDLE terminated\r\n`);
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
    const ok = (text: string) => this.write(ws, `${tag} OK ${text}\r\n`);
    const no = (text: string) => this.write(ws, `${tag} NO ${text}\r\n`);
    const bad = (text: string) => this.write(ws, `${tag} BAD ${text}\r\n`);

    switch (cmd) {
      case 'CAPABILITY':
        await this.write(ws, '* CAPABILITY IMAP4rev1 IDLE UIDPLUS APPENDLIMIT=20971520\r\n');
        return ok('CAPABILITY completed');
      case 'NOOP':
        if (att.state === 'selected') {
          const n = (await this.mailbox(att.user!).uids()).length;
          if (n !== att.exists) {
            att.exists = n;
            save();
            await this.write(ws, `* ${n} EXISTS\r\n`);
          }
        }
        return ok('NOOP completed');
      case 'LOGOUT':
        att.state = 'logout';
        save();
        await this.write(ws, '* BYE logging out\r\n');
        await ok('LOGOUT completed');
        ws.close(1000, 'logout');
        return;
      case 'LOGIN': {
        if (att.state !== 'notauth') return bad('already authenticated');
        const user = literals[0] ? dec.decode(literals[0]) : a[0];
        const pass = literals[1] ? dec.decode(literals[1]) : literals[0] ? a[0] : a[1];
        const digest = hex(await crypto.subtle.digest('SHA-256', enc.encode(pass ?? '')));
        if (user === this.env.TEST_USER && sameText(digest, this.env.TEST_PASSWORD_SHA256)) {
          att.state = 'auth';
          att.user = user;
          save();
          console.log(JSON.stringify({ event: 'login', outcome: 'ok', client: att.client }));
          return ok('LOGIN completed');
        }
        att.failures++;
        save();
        console.log(JSON.stringify({ event: 'login', outcome: 'failed', client: att.client }));
        await no('[AUTHENTICATIONFAILED] invalid credentials');
        if (att.failures >= MAX_FAILURES) {
          await this.write(ws, '* BYE too many failures\r\n');
          ws.close(1000, 'failures');
        }
        return;
      }
    }

    if (att.state === 'notauth') return bad('authenticate first');
    const box = this.mailbox(att.user!);

    switch (cmd) {
      case 'LIST':
      case 'LSUB': {
        const pattern = a[1] ?? '';
        if (pattern === '') await this.write(ws, `* ${cmd} (\\Noselect) "/" ""\r\n`);
        else await this.write(ws, `* ${cmd} (\\HasNoChildren) "/" INBOX\r\n`);
        return ok(`${cmd} completed`);
      }
      case 'SELECT':
      case 'EXAMINE': {
        if ((a[0] ?? '').toUpperCase() !== 'INBOX') return no('no such mailbox');
        const uids = await box.uids();
        const next = await box.uidNext();
        att.state = 'selected';
        att.exists = uids.length;
        save();
        await this.write(
          ws,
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
        if (att.state !== 'selected') return bad('select first');
        att.idleTag = tag;
        save();
        await box.watch(att.conn);
        return this.write(ws, '+ idling\r\n');
      case 'FETCH': {
        if (att.state !== 'selected') return bad('select first');
        const uids = await box.uids();
        const items = (a.slice(1).join(' ') || '').toUpperCase();
        let picked: number[]; // sequence numbers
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
          if (items.includes('INTERNALDATE')) fields.push(`INTERNALDATE "${m.internaldate}"`);
          let head = `* ${picked[i]} FETCH (${fields.join(' ')}`;
          if (!body) {
            await this.write(ws, head + ')\r\n');
            continue;
          }
          head += ` BODY[] {${m.size}}\r\n`;
          await this.write(ws, head);
          // One chunk in memory at a time; the window paces it to the client.
          for (let seq = 0; seq < m.chunks; seq++) await this.write(ws, new Uint8Array(await box.chunk(m.uid, seq)));
          await this.write(ws, ')\r\n');
        }
        return ok(`${uidMode ? 'UID ' : ''}FETCH completed`);
      }
      default:
        return bad('unknown command');
    }
  }
}
