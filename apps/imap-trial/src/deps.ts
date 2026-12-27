/**
 * What the IMAP handler is given: the password check with its limits, the sessions, the mailbox, and the
 * check that ends a session when the settings no longer name its account. Written against `TrialApi`
 * rather than a Durable Object, so a node test runs it with the object's logic in memory.
 */
import { limitLogins, passwordAuthenticator, type AttemptChange, type AttemptRow, type ImapDeps } from '@substrat-run/imap-server';
import { trialMailbox } from './mailbox.js';
import { accountOf, type Settings } from './settings.js';

/** What the trial's one object answers. */
export interface TrialApi {
  attempts(changes: readonly AttemptChange[], now: number): Promise<(AttemptRow | null)[]>;
  claim(account: string, connection: string, max: number, now: number, ttlMs: number): Promise<boolean>;
  touch(connection: string, now: number, ttlMs: number): Promise<boolean>;
  release(connection: string): Promise<void>;
}

/** Sessions open at once, in all. */
export const MAX_SESSIONS = 5;
/** A session's place runs out this long after its last check, if it is lost without being given back. */
export const CLAIM_MS = 2 * 60_000;
/** How often a session asks whether its account is still current: a revoke ends it within this and the check's own time. */
export const WATCH_MS = 4_000;

const enc = new TextEncoder();
const hex = (buf: ArrayBuffer): string => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');

function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

export function trialDeps(settings: () => Settings | null | Promise<Settings | null>, trial: TrialApi, o: { watchMs?: number; log?: (e: Record<string, unknown>) => void } = {}): ImapDeps {
  const limited = limitLogins(
    passwordAuthenticator({
      async find(user) {
        const s = await settings();
        return s && user === s.user ? { account: accountOf(s), stored: s.hash } : null;
      },
      async verify(password, stored) {
        return sameText(hex(await crypto.subtle.digest('SHA-256', enc.encode(password))), stored);
      },
      decoy: '0'.repeat(64),
    }),
    { store: { add: (changes, now) => trial.attempts(changes, now) } },
  );
  return {
    auth: {
      // Off is no reason to look at a password, or to count one.
      async login(user, password, from) {
        return (await settings()) ? limited.login(user, password, from) : { ok: false, reason: 'unavailable' };
      },
    },
    store: () => trialMailbox(),
    maxSessionsPerAccount: MAX_SESSIONS,
    sessions: {
      claim: (account, connection, max) => trial.claim(account, connection, max, Date.now(), CLAIM_MS),
      release: (_account, connection) => trial.release(connection),
    },
    watch: {
      everyMs: o.watchMs ?? WATCH_MS,
      async allowed(account, connection) {
        const s = await settings();
        // The settings say which account is current; the place says this session is one of the open ones, and the check renews it.
        return s !== null && account === accountOf(s) && (await trial.touch(connection, Date.now(), CLAIM_MS));
      },
    },
    ...(o.log ? { log: o.log } : {}),
  };
}
