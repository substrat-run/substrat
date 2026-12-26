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
}

/** One account's mail, wherever it is kept. A store is made per signed-in account and never sees another's. */
export interface MailStore {
  folders(): Promise<FolderInfo[]>;
  folder(name: string): Promise<FolderInfo | null>;
}

export type LoginResult =
  | { ok: true; /** The account the store is made for; kept in the connection's saved state, so short. */ account: string }
  | { ok: false; reason: 'invalid' | 'throttled' };

/** What the app supplies to check a password. The protocol knows no hash, no table and no account directory. */
export interface Authenticator {
  /**
   * Checks an app-specific password for the user name the client gave. Counts attempts across every
   * connection and node, since only the app sees them all: a `throttled` answer ends the connection.
   */
  login(user: string, password: string, from: { address: string; connection: string }): Promise<LoginResult>;
}
