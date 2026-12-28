import type { Connection, ConnectionInfo, Handler } from './contract.js';
import { ImapSyntaxError } from './errors.js';
import { CommandReader, type ReaderEvent } from './reader.js';
import type { ParsedCommand, Token } from './tokens.js';
import { after, imapDate, parseFetchItems, type FetchItem } from './fetch.js';
import { bodyStructure, envelope, fromBinaryString, parseMessage, sectionOf, type ParsedMessage } from './mime.js';
import { parseSequenceSet, resolveSequenceSet } from './sequence.js';
import type { Authenticator, FolderInfo, LoginResult, MailStore, MessageInfo } from './store.js';
import { MAX_WILDCARDS, matchGlob, wildcardCount } from './glob.js';
import { decodeMailboxName, encodeMailboxName } from './utf7.js';

export interface ImapDeps {
  auth: Authenticator;
  /** The store of a signed-in account. Called once per command, so it must be cheap to make. */
  store(account: string): MailStore;
  /** One structured line per event, never a byte of a password or a message. The app decides where it goes. */
  log?(event: Record<string, unknown>): void;
  /**
   * How long a connection may stay unauthenticated, from its greeting; bytes received do not renew it,
   * so a client trickling a command or a literal it never finishes is closed on time. Default 15 s.
   */
  preAuthMs?: number;
  /**
   * The signed-in connections of each account, kept by the app across every connection and node. With
   * none, the number is not limited. The handler claims at sign-in and releases on every close it sees,
   * and at once if subscribing after the claim fails; a connection can also end without its handler
   * hearing it (the bridge's idle limit, a reset), so an app drops a claim when the host removes the
   * connection's subscription to `accountTopic(account)`, and gives every claim an expiry of its own
   * (renewed while the connection lives) so that one lost both ways still goes.
   */
  sessions?: SessionRegistry;
  /** The most connections one account may hold signed in at once. Default 20: a phone and a few desktops, each opening several. */
  maxSessionsPerAccount?: number;
  /**
   * How long a signed-in connection may be silent before it is closed with a goodbye; renewed by every
   * byte received. Unset, none: the host's own idle limit applies (RFC 3501 §5.4 asks for 30 minutes at least).
   */
  idleMs?: number;
  /**
   * Asks whether an account may still be served: at sign-in, before each chunk a signed-in client sends, between the
   * commands of a chunk and the messages of a FETCH once `everyMs` has passed since the last ask, and every `everyMs` while
   * signed in even when the client sends nothing (an IDLE). It is also the app's chance to renew the connection's session
   * claim. A connection whose account is no longer allowed (or whose check throws or takes too long: it fails closed) is
   * sent a goodbye and closed, so ending access ends the sessions within about `everyMs` plus one check.
   *
   * There is no default `everyMs`, and each check costs a wake of the connection's object and a call of the app's: choose
   * seconds only where a revoke must be that quick, minutes otherwise. With a watch the silence limit can overshoot by up to
   * `everyMs`, so above about a minute the bridge's own 31-minute idle limit closes a silent IDLE first, with no BYE.
   */
  watch?: { everyMs: number; allowed(account: string, connection: string): Promise<boolean> };
  /** The clock `watch` and the silence limit read, in epoch milliseconds. Default `Date.now`. */
  now?(): number;
}

/**
 * The connections signed in to each account, kept by the app. The handler releases a claim when it
 * closes the connection and when the host reports the connection closed (`closed`), but a host that is
 * lost reports nothing: a claim needs an end of its own too, such as the removal of the connection's
 * `accountTopic` subscription, or an expiry the app renews while the connection is alive.
 */
export interface SessionRegistry {
  /** Records `connection` as signed in to `account` unless `max` are already, in one step atomic per account; false refuses. */
  claim(account: string, connection: string, max: number): Promise<boolean>;
  release(account: string, connection: string): Promise<void>;
}

/** The topic a signed-in connection subscribes to, so the host's removal of it tells the app the connection is gone. */
export const accountTopic = (account: string): string => `imap-account/${account}`;

export const DEFAULT_PRE_AUTH_MS = 15_000;
export const DEFAULT_MAX_SESSIONS_PER_ACCOUNT = 20;
/** The longest a watch check may take before it counts as a refusal (half of `everyMs` if that is less). */
const MAX_WATCH_WAIT_MS = 5_000;
/**
 * How long a client may sit in IDLE saying nothing before it is closed, when `idleMs` names no other limit.
 * RFC 2177 has a client end and re-issue IDLE at least every 29 minutes, which is what keeps this and the
 * bridge's 31-minute idle limit from ever being reached by a client that is alive.
 */
export const IDLE_SILENCE_MS = 30 * 60_000;

export interface ImapState {
  phase: 'notauth' | 'auth' | 'selected' | 'logout';
  account?: string;
  failures: number;
  selected?: { name: string; readOnly: boolean };
  /** Set between an IDLE and the DONE that ends it: the tag of the IDLE. */
  idle?: { tag: string };
  /** When the last chunk arrived (epoch ms), kept only under `watch`, which needs it to judge silence. */
  last?: number;
}

export const MAX_FAILURES = 3;
/** Before sign-in a line holds a tag, LOGIN, a user name and a password: nothing needs more. */
const PRE_AUTH_LINE = 2 * 1024;
const PRE_AUTH_LITERAL = 1024;
/** A signed-in client's long lines are sequence sets and search keys. */
const LINE = 64 * 1024;
/** A literal is a name or a search string until a command takes a message: no command does yet. */
const SMALL_LITERAL = 8 * 1024;
const MAX_LITERALS = 8;
/** What one command may hold in memory, its lines and literals together, once signed in. */
const MAX_COMMAND = 1024 * 1024;
const CAPABILITIES = 'IMAP4rev1 ID IDLE NAMESPACE CHILDREN UNSELECT SPECIAL-USE LITERAL+';
/** What changes mail: this server does none of it, and says so rather than call the command unknown. */
const WRITES = new Set(['STORE', 'EXPUNGE', 'COPY', 'MOVE', 'APPEND', 'CREATE', 'DELETE', 'RENAME', 'SUBSCRIBE', 'UNSUBSCRIBE']);
/** The commands that may follow a UID prefix. */
const UID_COMMANDS = new Set(['FETCH', 'SEARCH', ...['STORE', 'COPY', 'MOVE', 'EXPUNGE']]);
const FLAGS = '(\\Seen \\Answered \\Flagged \\Deleted \\Draft)';
const STATUS_ITEMS = new Set(['MESSAGES', 'RECENT', 'UIDNEXT', 'UIDVALIDITY', 'UNSEEN']);
/** How many messages one FETCH reads from the store at a time. */
const FETCH_PAGE = 100;
/** How much of one message's bytes goes out between two asks of the account. */
const FETCH_PIECE = 64 * 1024;
const dec = new TextDecoder();

export const quote = (s: string): string => `"${s.replace(/[\\"]/g, '\\$&')}"`;

/** An argument that is an atom, a quoted string or a literal, as text. */
function text(t: Token | undefined): string | null {
  if (!t) return null;
  if (t.t === 'atom' || t.t === 'string') return t.v;
  return t.t === 'literal' ? dec.decode(t.v) : null;
}

function mailboxName(t: Token | undefined): string {
  const wire = text(t);
  if (wire === null) throw new ImapSyntaxError('a mailbox name was expected');
  const name = decodeMailboxName(wire);
  return name.toUpperCase() === 'INBOX' ? 'INBOX' : name;
}

/**
 * IMAP4rev1 for the inbound-connection contract. The handler object may be dropped and rebuilt
 * between events, so what must live on is in `ImapState`; only a partial command is kept in the
 * reader, under `hold()`.
 */
export class ImapHandler implements Handler<ImapState> {
  private readonly reader: CommandReader;
  private holding = false;
  private signedIn = false;
  /** When the account was last asked about (this object's own, so a rebuilt handler asks again). */
  private checkedAt = 0;

  constructor(private readonly deps: ImapDeps) {
    const self = this;
    this.reader = new CommandReader({
      get maxLine() {
        return self.signedIn ? LINE : PRE_AUTH_LINE;
      },
      get maxCommand() {
        return self.signedIn ? MAX_COMMAND : 4 * PRE_AUTH_LINE;
      },
      maxLiteral: () => (self.signedIn ? SMALL_LITERAL : PRE_AUTH_LITERAL),
      maxLiterals: MAX_LITERALS,
    });
  }

  initial(_info: ConnectionInfo): ImapState {
    return { phase: 'notauth', failures: 0 };
  }

  async open(c: Connection<ImapState>): Promise<void> {
    // Port 993 is implicit TLS. A stream nobody decrypted is ciphertext here: refuse rather than answer it.
    if (!c.tlsEnded) {
      this.deps.log?.({ event: 'refused', reason: 'tls not ended', connection: c.id });
      return this.closing(c, 'tls not ended');
    }
    c.deadline(this.deps.preAuthMs ?? DEFAULT_PRE_AUTH_MS);
    await c.write(`* OK [CAPABILITY ${CAPABILITIES}] substrat IMAP ready\r\n`);
  }

  /** Closes, and remembers that the session is over, so no byte that follows is read, even after a sleep. */
  private closing(c: Connection<ImapState>, reason: string): void {
    const { phase, account } = c.state;
    c.save({ ...c.state, phase: 'logout' });
    c.close(reason);
    if (this.deps.sessions && account !== undefined && phase !== 'notauth' && phase !== 'logout')
      this.deps.sessions.release(account, c.id).catch((e: unknown) => this.deps.log?.({ event: 'session-release-failed', connection: c.id, error: e instanceof Error ? e.name : 'unknown' }));
  }

  async data(c: Connection<ImapState>, bytes: Uint8Array): Promise<void> {
    // A session that is closing reads nothing more: what the client pipelined behind a goodbye is not run.
    if (c.state.phase === 'logout') return;
    this.signedIn = c.state.phase !== 'notauth';
    if (this.signedIn && this.deps.watch) {
      if (!(await this.stillAllowed(c))) return this.ended(c);
      c.save({ ...c.state, last: this.now() });
    }
    for (const ev of this.reader.push(bytes)) {
      if ((c.state.phase as ImapState['phase']) === 'logout') break;
      if (!(await this.recheck(c))) return this.ended(c);
      if (!(await this.event(c, ev))) break;
      this.signedIn = c.state.phase !== 'notauth';
    }
    // Unsaved bytes pin the handler in memory; with none, the host may let it sleep.
    const pending = this.reader.pending;
    if (pending && !this.holding) c.hold();
    if (!pending && this.holding) c.release();
    this.holding = pending;
    this.arm(c);
  }

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  /** The silence a signed-in connection may keep: what `idleMs` says, else the IDLE limit while idling, else the host's. */
  private silence(s: ImapState): number | null {
    return this.deps.idleMs ?? (s.idle ? IDLE_SILENCE_MS : null);
  }

  /** Sets the deadline of a signed-in connection: its silence limit, or the next access check if that comes sooner. */
  private arm(c: Connection<ImapState>): void {
    const s = c.state;
    if (s.phase === 'notauth' || s.phase === 'logout') return;
    const silence = this.silence(s);
    const every = this.deps.watch?.everyMs;
    c.deadline(every === undefined ? silence : Math.min(every, silence ?? every));
  }

  private async stillAllowed(c: Connection<ImapState>): Promise<boolean> {
    const account = c.state.account;
    if (!this.deps.watch || account === undefined) return true;
    return this.allowedNow(account, c.id);
  }

  /**
   * The app's check, held to a time limit: one that does not answer in time is one that failed, since a session is never
   * served while the app cannot vouch for it. Every ask goes through here, sign-in's included.
   */
  private async allowedNow(account: string, connection: string): Promise<boolean> {
    const watch = this.deps.watch;
    if (!watch) return true;
    this.checkedAt = this.now();
    let timer: unknown;
    const late = new Promise<false>((resolve) => {
      timer = setTimeout(() => resolve(false), Math.min(MAX_WATCH_WAIT_MS, watch.everyMs / 2));
    });
    try {
      return await Promise.race([watch.allowed(account, connection).catch(() => false), late]);
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Between the commands of one chunk, and between the messages of one FETCH, the account is asked about again
   * once `everyMs` has passed since the last time, so a revoke does not wait for a burst of pipelined commands or a
   * long read to end. Compared against the clock first: no call per command. A write stalled on the client not
   * reading is not reached by this; the host's own stall limit ends that.
   */
  private async recheck(c: Connection<ImapState>): Promise<boolean> {
    const watch = this.deps.watch;
    if (!watch || this.now() - this.checkedAt < watch.everyMs) return true;
    return this.stillAllowed(c);
  }

  private async ended(c: Connection<ImapState>): Promise<void> {
    this.deps.log?.({ event: 'access-ended', connection: c.id });
    await c.write('* BYE access to this account has ended\r\n');
    this.closing(c, 'access ended');
  }

  async end(c: Connection<ImapState>): Promise<void> {
    this.closing(c, 'client eof');
  }

  /**
   * The host reports the connection gone, however it ended. A connection still signed in gives its
   * session claim back; one the handler closed itself gave it back then (its phase is `logout`).
   */
  async closed(c: Connection<ImapState>, reason: string): Promise<void> {
    const { phase, account } = c.state;
    if (!this.deps.sessions || account === undefined || phase === 'notauth' || phase === 'logout') return;
    await this.deps.sessions
      .release(account, c.id)
      .catch((e: unknown) => this.deps.log?.({ event: 'session-release-failed', connection: c.id, reason, error: e instanceof Error ? e.name : 'unknown' }));
  }

  async timeout(c: Connection<ImapState>): Promise<void> {
    const s = c.state;
    if (this.deps.watch && s.account !== undefined && s.phase !== 'notauth' && s.phase !== 'logout') {
      if (!(await this.stillAllowed(c))) return this.ended(c);
      const silence = this.silence(s);
      if (silence === null || this.now() - (s.last ?? this.now()) < silence) return this.arm(c);
    }
    await c.write('* BYE timed out\r\n');
    this.closing(c, 'timeout');
  }

  async drain(c: Connection<ImapState>): Promise<void> {
    await c.write('* BYE server restarting, please reconnect\r\n');
    this.closing(c, 'drain');
  }

  async notify(_c: Connection<ImapState>, _topic: string, _payload: unknown): Promise<void> {}

  /** False when the connection is over and no later event of this chunk may run. */
  private async event(c: Connection<ImapState>, ev: ReaderEvent): Promise<boolean> {
    switch (ev.kind) {
      case 'continue':
        await c.write('+ Ready for literal data\r\n');
        return true;
      case 'reject':
        if (ev.fatal) {
          await c.write(`* BYE ${ev.text}\r\n`);
          this.closing(c, ev.text);
          return false;
        }
        await c.write(`${ev.tag ?? '*'} ${ev.code === 'TOOBIG' ? 'NO [TOOBIG]' : 'BAD'} ${ev.text}\r\n`);
        return true;
      case 'command':
        if (c.state.idle) return this.idling(c, ev.command);
        try {
          await this.command(c, ev.command);
        } catch (e) {
          if (!(e instanceof ImapSyntaxError)) throw e;
          await c.write(`${ev.command.tag} BAD ${e.message}\r\n`);
        }
        return c.state.phase !== 'logout';
    }
  }

  /**
   * What a connection in IDLE may send: DONE. Any other command ends the IDLE as a mistake and is not run: both the IDLE's
   * tag and the line's own are answered BAD, so a client waiting on either is told. A line the reader rejects (a bad tag,
   * an empty line) never gets here: it is answered on the normal path and leaves the IDLE open.
   */
  private async idling(c: Connection<ImapState>, cmd: ParsedCommand): Promise<boolean> {
    const { tag } = c.state.idle!;
    const { idle: _, ...rest } = c.state;
    c.save(rest);
    if (cmd.name === '' && cmd.args.length === 0 && cmd.tag.toUpperCase() === 'DONE') await c.write(`${tag} OK IDLE terminated\r\n`);
    else await c.write(`${tag} BAD IDLE ends with DONE, nothing else\r\n${cmd.tag} BAD not run: IDLE was still open\r\n`);
    return true;
  }

  private async command(c: Connection<ImapState>, cmd: ParsedCommand): Promise<void> {
    const { tag, args } = cmd;
    const s: ImapState = { ...c.state };
    const ok = (t: string) => c.write(`${tag} OK ${t}\r\n`);
    const no = (t: string) => c.write(`${tag} NO ${t}\r\n`);
    const bad = (t: string) => c.write(`${tag} BAD ${t}\r\n`);

    // A UID prefix only means something to the commands that take one: FETCH so far.
    if (cmd.uid && !UID_COMMANDS.has(cmd.name)) return bad(`UID does not go with ${cmd.name || 'that'}`);
    switch (cmd.name) {
      case 'CAPABILITY':
        await c.write(`* CAPABILITY ${CAPABILITIES}\r\n`);
        return ok('CAPABILITY completed');
      case 'NOOP':
        return ok('NOOP completed');
      case 'ID':
        // The client's name is no business of ours: read, bounded by the line, and not kept.
        if (args.length !== 1 || (args[0]!.t !== 'nil' && args[0]!.t !== 'list')) return bad('ID takes a list or NIL');
        await c.write('* ID ("name" "substrat-imap")\r\n');
        return ok('ID completed');
      case 'LOGOUT':
        await c.write('* BYE logging out\r\n');
        await ok('LOGOUT completed');
        return this.closing(c, 'logout');
      case 'LOGIN':
        return this.login(c, s, cmd);
    }
    if (s.phase === 'notauth') return bad('authenticate first');
    if (WRITES.has(cmd.name)) return no('[READ-ONLY] this server does not change mail');
    const store = this.deps.store(s.account!);

    switch (cmd.name) {
      case 'IDLE':
        if (args.length !== 0) return bad('IDLE takes no arguments');
        // Known limit: IDLE announces nothing. A store that grows while a client waits is seen only when the client next asks
        // (its re-issue, within 29 minutes, or any command); no `* n EXISTS` is sent, and `notify` does nothing.
        s.idle = { tag };
        c.save(s);
        return void (await c.write('+ idling\r\n'));
      case 'NAMESPACE':
        await c.write('* NAMESPACE (("" "/")) NIL NIL\r\n');
        return ok('NAMESPACE completed');
      case 'LIST':
      case 'LSUB': {
        if (args.length !== 2) return bad(`${cmd.name} takes a reference and a pattern`);
        const reference = text(args[0]) ?? '';
        const pattern = text(args[1]) ?? '';
        if (pattern === '') {
          await c.write(`* ${cmd.name} (\\Noselect) "/" ""\r\n`);
          return ok(`${cmd.name} completed`);
        }
        const wanted = decodeMailboxName(reference + pattern);
        if (wildcardCount(wanted) > MAX_WILDCARDS) return bad('pattern too complex');
        const all = await store.folders();
        const names = all.map((f) => f.name);
        for (const f of all) {
          if (!matchGlob(wanted, f.name) || (cmd.name === 'LSUB' && !f.subscribed)) continue;
          const attrs = [names.some((n) => n.startsWith(`${f.name}/`)) ? '\\HasChildren' : '\\HasNoChildren'];
          if (f.specialUse && cmd.name === 'LIST') attrs.push(f.specialUse);
          await c.write(`* ${cmd.name} (${attrs.join(' ')}) "/" ${quote(encodeMailboxName(f.name))}\r\n`);
        }
        return ok(`${cmd.name} completed`);
      }
      case 'STATUS': {
        const list = args[1];
        if (args.length !== 2 || list?.t !== 'list') return bad('STATUS takes a mailbox and a list of items');
        const items = list.v.map((t) => (text(t) ?? '').toUpperCase());
        if (items.length === 0 || items.length > STATUS_ITEMS.size || items.some((i) => !STATUS_ITEMS.has(i))) return bad('unknown status item');
        const name = mailboxName(args[0]);
        const f = await store.folder(name);
        if (!f) return no('[NONEXISTENT] no such mailbox');
        const value = (i: string) => ({ MESSAGES: f.exists, RECENT: 0, UIDNEXT: f.uidNext, UIDVALIDITY: f.uidValidity, UNSEEN: f.unseen })[i]!;
        await c.write(`* STATUS ${quote(encodeMailboxName(name))} (${[...new Set(items)].map((i) => `${i} ${value(i)}`).join(' ')})\r\n`);
        return ok('STATUS completed');
      }
      case 'SELECT':
      case 'EXAMINE': {
        if (args.length !== 1) return bad(`${cmd.name} takes a mailbox`);
        // A failed SELECT leaves nothing selected, whatever was before.
        if (s.phase === 'selected') {
          s.phase = 'auth';
          delete s.selected;
          c.save(s);
        }
        const name = mailboxName(args[0]);
        const f = await store.folder(name);
        if (!f) return no('[NONEXISTENT] no such mailbox');
        const readOnly = cmd.name === 'EXAMINE' || f.readOnly === true;
        s.phase = 'selected';
        s.selected = { name, readOnly };
        c.save(s);
        await c.write(selectResponse(f));
        return ok(`[${readOnly ? 'READ-ONLY' : 'READ-WRITE'}] ${cmd.name} completed`);
      }
      case 'FETCH': {
        if (s.phase !== 'selected') return bad('no mailbox selected');
        if (args.length !== 2) return bad('FETCH takes a sequence set and items');
        const set = text(args[0]);
        if (set === null) return bad('invalid sequence set');
        const items = parseFetchItems(args[1]);
        const by = cmd.uid ? 'uid' : 'seq';
        if (cmd.uid && !items.some((i) => i.kind === 'simple' && i.name === 'UID')) items.unshift({ kind: 'simple', name: 'UID' });
        const f = await store.folder(s.selected!.name);
        if (!f) return no('mailbox is gone');
        let ranges = resolveSequenceSet(parseSequenceSet(set), by === 'uid' ? await highestUid(store, f) : f.exists);
        for (;;) {
          const page = await store.messages(s.selected!.name, { by, ranges }, FETCH_PAGE);
          for (const m of page) {
            if (!(await this.recheck(c))) return this.ended(c);
            if (!(await this.fetchOne(c, store, s.selected!.name, m, items))) return;
          }
          if (page.length < FETCH_PAGE) break;
          const last = page.at(-1)!;
          ranges = after(ranges, by === 'uid' ? last.uid : last.seq);
        }
        return ok(`${cmd.uid ? 'UID ' : ''}FETCH completed`);
      }
      case 'SEARCH': {
        if (s.phase !== 'selected') return bad('no mailbox selected');
        const f = await store.folder(s.selected!.name);
        if (!f) return no('mailbox is gone');
        const test = parseSearch(args, f, f.exists === 0 ? 0 : await highestUid(store, f));
        if (typeof test === 'string') return no(`[CANNOT] ${test}`);
        const found: number[] = [];
        let ranges = resolveSequenceSet([{ from: 1, to: '*' }], f.exists);
        while (ranges.length > 0) {
          if (!(await this.recheck(c))) return this.ended(c);
          const page = await store.messages(s.selected!.name, { by: 'seq', ranges }, FETCH_PAGE);
          for (const m of page) if (test(m)) found.push(cmd.uid ? m.uid : m.seq);
          if (page.length < FETCH_PAGE) break;
          ranges = after(ranges, page.at(-1)!.seq);
        }
        await c.write(`* SEARCH${found.map((n) => ` ${n}`).join('')}\r\n`);
        return ok(`${cmd.uid ? 'UID ' : ''}SEARCH completed`);
      }
      case 'UNSELECT':
      case 'CLOSE':
        if (s.phase !== 'selected') return bad('no mailbox selected');
        s.phase = 'auth';
        delete s.selected;
        c.save(s);
        return ok(`${cmd.name} completed`);
      default:
        return bad('unknown or unsupported command');
    }
  }

  /** One message's untagged FETCH response. Bytes are read only when an item needs them. */
  private async fetchOne(c: Connection<ImapState>, store: MailStore, folder: string, m: MessageInfo, items: FetchItem[]): Promise<boolean> {
    const needsBytes = items.some((i) => i.kind === 'section' || (i.kind === 'simple' && (i.name === 'ENVELOPE' || i.name === 'BODY' || i.name === 'BODYSTRUCTURE')));
    const raw = needsBytes ? await store.raw(folder, m.uid) : null;
    if (needsBytes && !raw) return true; // expunged since the page was read: a client learns of it by its own EXPUNGE
    let parsed: ParsedMessage | undefined;
    const msg = () => (parsed ??= parseMessage(raw!));
    let head = `* ${m.seq} FETCH (`;
    /** Whether a section's bytes have gone out already: the account is asked again before the next section's too. */
    let sentData = false;
    let first = true;
    const field = (text: string) => {
      head += (first ? '' : ' ') + text;
      first = false;
    };
    for (const i of items) {
      if (i.kind === 'section') {
        // The whole message is the stored bytes: nothing to parse for it.
        let data = i.section === '' ? raw! : sectionOf(raw!, msg(), i.section, i.fields);
        if (i.partial && data) data = data.subarray(Math.min(i.partial.start, data.byteLength), Math.min(i.partial.start + i.partial.length, data.byteLength));
        field(data ? `${i.label} {${data.byteLength}}\r\n` : `${i.label} NIL`);
        if (data) {
          await c.write(fromBinaryString(head));
          head = '';
          // In slices, so the account is asked about again inside one long message: the host's wait for credit is inside a
          // write, where nothing here can look, and a reader that takes a little at a time never trips the bridge's per-write
          // stall. A refusal in the middle of a literal ends the connection WITHOUT a BYE (the client would read it as message
          // bytes), and nothing more of the message and no tagged OK goes out; between messages `ended` says goodbye instead.
          for (let at = 0; at < data.byteLength; at += FETCH_PIECE) {
            if ((at > 0 || sentData) && !(await this.recheck(c))) {
              this.deps.log?.({ event: 'access-ended', connection: c.id });
              this.closing(c, 'access ended');
              return false;
            }
            await c.write(data.subarray(at, at + FETCH_PIECE));
          }
          sentData = true;
        }
        continue;
      }
      switch (i.name) {
        case 'UID':
          field(`UID ${m.uid}`);
          break;
        case 'FLAGS':
          field(`FLAGS (${m.flags.join(' ')})`);
          break;
        case 'INTERNALDATE':
          field(`INTERNALDATE "${imapDate(m.internalDate)}"`);
          break;
        case 'RFC822.SIZE':
          field(`RFC822.SIZE ${m.size}`);
          break;
        case 'ENVELOPE':
          field(`ENVELOPE ${envelope(msg())}`);
          break;
        case 'BODY':
          field(`BODY ${bodyStructure(msg(), false)}`);
          break;
        case 'BODYSTRUCTURE':
          field(`BODYSTRUCTURE ${bodyStructure(msg(), true)}`);
          break;
      }
    }
    await c.write(fromBinaryString(`${head})\r\n`));
    return true;
  }

  private async login(c: Connection<ImapState>, s: ImapState, cmd: ParsedCommand): Promise<void> {
    const tag = cmd.tag;
    if (s.phase !== 'notauth') return void (await c.write(`${tag} BAD already authenticated\r\n`));
    const user = text(cmd.args[0]);
    const password = text(cmd.args[1]);
    if (cmd.args.length !== 2 || user === null || password === null) return void (await c.write(`${tag} BAD LOGIN takes a user and a password\r\n`));
    const from = { address: c.client.address, connection: c.id };
    // An authenticator (or the store behind it) that throws refuses the attempt, even after a correct
    // password: the client gets a tagged NO [UNAVAILABLE], never a dropped connection or a sign-in.
    const r = await this.deps.auth.login(user, password, from).catch((): LoginResult => ({ ok: false, reason: 'unavailable' }));
    const unavailable = async (why: string) => {
      this.deps.log?.({ event: 'login', outcome: 'unavailable', connection: c.id });
      await c.write(`${tag} NO [UNAVAILABLE] sign-in is unavailable, try again later\r\n* BYE ${why}\r\n`);
      this.closing(c, why);
    };
    if (r.ok) {
      const sessions = this.deps.sessions;
      if (sessions && !(await sessions.claim(r.account, c.id, this.deps.maxSessionsPerAccount ?? DEFAULT_MAX_SESSIONS_PER_ACCOUNT))) {
        this.deps.log?.({ event: 'login', outcome: 'session-limit', connection: c.id });
        await c.write(`${tag} NO [LIMIT] too many connections for this account\r\n* BYE too many connections\r\n`);
        return this.closing(c, 'session limit');
      }
      if (sessions) {
        try {
          await c.subscribe(accountTopic(r.account));
        } catch {
          // Without the subscription nothing would tell the app the connection is gone: give the claim back now.
          await sessions.release(r.account, c.id).catch(() => {});
          return unavailable('sign-in unavailable');
        }
      }
      if (this.deps.watch && !(await this.allowedNow(r.account, c.id))) {
        // Access ended between the password and now (or the check is down): the sign-in does not complete, so nothing pipelined behind it runs.
        if (sessions) await sessions.release(r.account, c.id).catch(() => {});
        this.deps.log?.({ event: 'login', outcome: 'access-ended', connection: c.id });
        await c.write(`${tag} NO [AUTHENTICATIONFAILED] access to this account has ended\r\n* BYE access to this account has ended\r\n`);
        return this.closing(c, 'access ended');
      }
      s.phase = 'auth';
      s.account = r.account;
      if (this.deps.watch) s.last = this.now();
      c.save(s);
      this.arm(c);
      c.signedIn?.();
      this.deps.log?.({ event: 'login', outcome: 'ok', connection: c.id });
      return void (await c.write(`${tag} OK [CAPABILITY ${CAPABILITIES}] LOGIN completed\r\n`));
    }
    if (r.reason === 'unavailable') return unavailable('sign-in unavailable');
    if (r.reason === 'paused') {
      // Not a failure of this person: a new one in a place that is refusing strangers made no attempt.
      this.deps.log?.({ event: 'login', outcome: 'paused', connection: c.id });
      await c.write(`${tag} NO [UNAVAILABLE] sign-in from this network is paused, try again later\r\n* BYE sign-in paused\r\n`);
      return this.closing(c, 'paused');
    }
    s.failures++;
    c.save(s);
    this.deps.log?.({ event: 'login', outcome: r.reason, connection: c.id });
    if (r.reason === 'throttled') {
      await c.write(`${tag} NO [UNAVAILABLE] too many attempts, try again later\r\n* BYE too many attempts\r\n`);
      return this.closing(c, 'throttled');
    }
    await c.write(`${tag} NO [AUTHENTICATIONFAILED] invalid credentials\r\n`);
    if (s.failures >= MAX_FAILURES) {
      await c.write('* BYE too many failures\r\n');
      this.closing(c, 'failures');
    }
  }
}

function selectResponse(f: FolderInfo): string {
  return (
    `* FLAGS ${FLAGS}\r\n* ${f.exists} EXISTS\r\n* 0 RECENT\r\n` +
    (f.firstUnseen === null ? '' : `* OK [UNSEEN ${f.firstUnseen}] first unseen\r\n`) +
    `* OK [PERMANENTFLAGS ()] flags cannot be changed yet\r\n* OK [UIDVALIDITY ${f.uidValidity}] UIDs valid\r\n* OK [UIDNEXT ${f.uidNext}] predicted next UID\r\n`
  );
}

/**
 * SEARCH as far as a mail client needs it to open a mailbox: ALL, the flag keys, a message-number set and
 * `UID set`, joined by AND. Nothing that reads a message is searched. Returns the reason a key is refused
 * as text, since a client takes a NO as "do it yourself" and a BAD as a fault.
 */
/** The highest UID in use: `*` in a UID set, which is not `uidNext - 1` once the last message is gone. One store read. */
async function highestUid(store: MailStore, f: FolderInfo): Promise<number> {
  if (f.exists === 0) return 0;
  return (await store.messages(f.name, { by: 'seq', ranges: [[f.exists, f.exists]] }, 1))[0]?.uid ?? f.uidNext - 1;
}

function parseSearch(args: Token[], f: FolderInfo, highest: number): ((m: MessageInfo) => boolean) | string {
  const tests: ((m: MessageInfo) => boolean)[] = [];
  const flag = (name: string, want: boolean) => (m: MessageInfo) => m.flags.some((x) => x.toLowerCase() === name) === want;
  const FLAG_KEYS: Record<string, [string, boolean]> = {
    SEEN: ['\\seen', true],
    UNSEEN: ['\\seen', false],
    ANSWERED: ['\\answered', true],
    UNANSWERED: ['\\answered', false],
    FLAGGED: ['\\flagged', true],
    UNFLAGGED: ['\\flagged', false],
    DELETED: ['\\deleted', true],
    UNDELETED: ['\\deleted', false],
    DRAFT: ['\\draft', true],
    UNDRAFT: ['\\draft', false],
  };
  const inRanges = (ranges: [number, number][], n: number) => ranges.some(([a, b]) => n >= a && n <= b);
  const list = args.length >= 2 && args[0]!.t === 'atom' && args[0]!.v.toUpperCase() === 'CHARSET' ? args.slice(2) : args;
  if (list.length === 0) return 'SEARCH needs a key';
  for (let i = 0; i < list.length; i++) {
    const t = list[i]!;
    if (t.t !== 'atom') return 'only plain search keys are understood';
    const key = t.v.toUpperCase();
    try {
      if (key === 'ALL') continue;
      if (FLAG_KEYS[key]) {
        const [name, want] = FLAG_KEYS[key]!;
        tests.push(flag(name, want));
      } else if (key === 'UID') {
        const set = list[++i];
        if (set?.t !== 'atom') return 'UID takes a set';
        const ranges = resolveSequenceSet(parseSequenceSet(set.v), highest);
        tests.push((m) => inRanges(ranges, m.uid));
      } else if (/^[0-9*:,]+$/.test(key)) {
        const ranges = resolveSequenceSet(parseSequenceSet(key), f.exists);
        tests.push((m) => inRanges(ranges, m.seq));
      } else return `the search key ${key.length <= 20 && /^[A-Z.]+$/.test(key) ? key : '(unreadable)'} is not supported`;
    } catch (e) {
      if (e instanceof ImapSyntaxError) return e.message;
      throw e;
    }
  }
  return (m) => tests.every((t) => t(m));
}
