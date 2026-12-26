/** A mail client reduced to what a load run needs: TLS, the commands, and timings. */
import tls from 'node:tls';

export class Client {
  private buf = '';
  private waiter?: { re: RegExp; res: (m: string) => void; rej: (e: Error) => void; timer: NodeJS.Timeout };
  closed = false;
  bytes = 0;
  onClose?: () => void;
  /** Milliseconds from connect to the TLS handshake finishing, and to the greeting. */
  tlsMs = 0;
  greetMs = 0;

  private constructor(readonly sock: tls.TLSSocket) {
    sock.setNoDelay(true);
    sock.on('data', (b: Buffer) => {
      this.bytes += b.length;
      this.buf += b.toString('latin1');
      this.check();
      // Only the tail can start a match; a large message must not pile up here.
      if (this.buf.length > 8192) this.buf = this.buf.slice(-2048);
    });
    sock.on('error', () => {});
    sock.on('close', () => {
      this.closed = true;
      this.waiter?.rej(new Error('closed'));
      this.onClose?.();
    });
  }

  /** Opens a connection and waits for the greeting. */
  static async open(port: number, ca: string, timeoutMs = 30_000): Promise<Client> {
    const t0 = performance.now();
    const sock = tls.connect({ host: '127.0.0.1', port, ca, servername: 'localhost' });
    const c = new Client(sock);
    sock.once('secureConnect', () => (c.tlsMs = performance.now() - t0));
    try {
      await c.expect(/\* OK[^\r]*\r\n/, timeoutMs);
    } catch (e) {
      sock.destroy();
      throw e;
    }
    c.greetMs = performance.now() - t0;
    return c;
  }

  private check(): void {
    const w = this.waiter;
    if (!w) return;
    const m = w.re.exec(this.buf);
    if (!m) return;
    this.buf = this.buf.slice(m.index + m[0].length);
    clearTimeout(w.timer);
    this.waiter = undefined;
    w.res(m[0]);
  }

  expect(re: RegExp, ms = 30_000): Promise<string> {
    return new Promise((res, rej) => {
      if (this.closed) return rej(new Error('closed'));
      const timer = setTimeout(() => {
        this.waiter = undefined;
        rej(new Error(`timed out waiting for ${re}`));
      }, ms);
      this.waiter = { re, res, rej, timer };
      this.check();
    });
  }

  send(line: string | Buffer): void {
    this.sock.write(line);
  }

  async cmd(tag: string, line: string, ms = 30_000): Promise<string> {
    const p = this.expect(new RegExp(`${tag} (OK|NO|BAD)[^\\r]*\\r\\n`), ms);
    this.send(`${tag} ${line}\r\n`);
    const r = await p;
    if (!r.includes(`${tag} OK`)) throw new Error(r.trim());
    return r;
  }

  async login(user: string, password: string): Promise<void> {
    await this.cmd('a1', `LOGIN "${user}" "${password}"`);
    await this.cmd('a2', 'SELECT INBOX');
  }

  async idle(): Promise<void> {
    const p = this.expect(/\+ idling\r\n/);
    this.send('a3 IDLE\r\n');
    await p;
  }

  /** Appends a message of `size` bytes; returns its uid. */
  async append(size: number, tag = 'ap'): Promise<number> {
    const head = 'From: a@example.test\r\nTo: b@example.test\r\nSubject: load\r\n\r\n';
    const body = head + 'x'.repeat(Math.max(0, size - head.length - 2)) + '\r\n';
    const cont = this.expect(/\+ [^\r]*\r\n/);
    this.send(`${tag} APPEND INBOX {${Buffer.byteLength(body)}}\r\n`);
    await cont;
    const done = this.expect(new RegExp(`${tag} (OK|NO|BAD)[^\\r]*\\r\\n`), 120_000);
    this.send(body + '\r\n');
    const r = await done;
    const uid = /APPENDUID \d+ (\d+)/.exec(r)?.[1];
    if (!uid) throw new Error(r.trim());
    return Number(uid);
  }

  /** Fetches one message by uid and returns the bytes that crossed. */
  async fetch(uid: number, tag = 'ft'): Promise<number> {
    const before = this.bytes;
    await this.cmd(tag, `UID FETCH ${uid} (BODY.PEEK[])`, 120_000);
    return this.bytes - before;
  }

  /** A TLS socket cannot be ended with a reset in node, so each close leaves a TIME_WAIT: `gate()` in run.ts budgets them. */
  close(): void {
    this.sock.destroy();
  }
}

export function pct(xs: number[], p: number): number {
  if (xs.length === 0) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]!;
}
