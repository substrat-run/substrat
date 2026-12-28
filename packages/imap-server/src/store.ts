/** A folder as the store holds it. Message-level reads and writes join this interface step by step. */
export interface FolderInfo {
  /** Text, not wire form; `INBOX` is the one name matched without regard to case, and is always spelled so. */
  name: string;
  /** Changes only when a folder's UIDs can no longer be trusted. */
  uidValidity: number;
  /** The UID the next message gets: it only grows. */
  uidNext: number;
  exists: number;
  unseen: number;
  /** The message sequence number of the first unseen message, when there is one. */
  firstUnseen: number | null;
  specialUse?: '\\Sent' | '\\Drafts' | '\\Trash' | '\\Junk' | '\\Archive' | '\\All' | '\\Flagged';
  subscribed: boolean;
  /** SELECT answers READ-ONLY, as EXAMINE does. */
  readOnly?: boolean;
}

/** A message as a list shows it: what FETCH answers without reading its bytes. */
export interface MessageInfo {
  /** Its place in the folder now, counted from 1. */
  seq: number;
  uid: number;
  /** System flags with a backslash (`\\Seen`) and keywords as written. */
  flags: string[];
  /** ISO 8601, the moment the message arrived. */
  internalDate: string;
  size: number;
}

/** What a FETCH asks of a folder: ranges of message numbers, or of UIDs. */
export interface MessageRange {
  by: 'seq' | 'uid';
  /** Inclusive, already resolved against the folder and merged. */
  ranges: [number, number][];
}

/** One account's mail, wherever it is kept. A store is made per signed-in account and never sees another's. */
export interface MailStore {
  folders(): Promise<FolderInfo[]>;
  folder(name: string): Promise<FolderInfo | null>;
  /**
   * The messages in the ranges, in order of number, and no more than `limit`: the caller asks again for
   * the rest. A store reads a range, never the whole folder, so opening one of 10,000 messages costs
   * what the client asks.
   */
  messages(folder: string, range: MessageRange, limit: number): Promise<MessageInfo[]>;
  /** The message's bytes exactly as received, or null when it is gone. */
  raw(folder: string, uid: number): Promise<Uint8Array | null>;
}

export type LoginResult =
  | { ok: true; /** The account the store is made for; kept in the connection's saved state, so short. */ account: string }
  /**
   * `throttled`: too many failures from this place for this account. `paused`: sign-in from this
   * place is paused for anyone it does not know, whatever this attempt did. `unavailable`: the check
   * could not be made (its store failed, or it threw); refused, never admitted.
   */
  | { ok: false; reason: 'invalid' | 'throttled' | 'paused' | 'unavailable' };

/** What the app supplies to check a password. The protocol knows no hash, no table and no account directory. */
export interface Authenticator {
  /**
   * Checks an app-specific password for the user name the client gave. Counts attempts across every
   * connection and node, since only the app sees them all: a `throttled` or `paused` answer ends the connection.
   * One that throws, or answers `unavailable`, refuses the attempt with a tagged NO [UNAVAILABLE].
   */
  login(user: string, password: string, from: { address: string; connection: string }): Promise<LoginResult>;
}
