import type { MailFailureTextReport, SettledMailAnswer, StoredMailMode } from '@substrat-run/kernel';

/**
 * Whether the pass clears mail that was settled before every settle cleared it, or only counts it.
 *
 * `on` clears. Unset, blank or `off` counts. Anything else counts too, and says so once a pass: a word
 * nobody defined must never be what starts something that cannot be undone. Mail settled since needs no
 * switch and does not read this one.
 */
export function storedMailModeOf(setting: unknown): StoredMailMode {
  if (setting === 'on') return 'clear';
  const off = setting === undefined || setting === 'off' || (typeof setting === 'string' && setting.trim() === '');
  if (!off) console.error(JSON.stringify({ substrat: 'settled-mail', refused: `CLEAR_STORED_MAIL: expected on or off, not ${JSON.stringify(setting).slice(0, 40)}; stored mail is only counted` }));
  return 'count';
}

/** Scopes one line names at most; the totals cover every one. */
const NAMED_SCOPES = 100;

/**
 * What one pass's visits answered about settled mail, as one log line. A scope answers in its own prune hour
 * alone, so a day of lines holds every scope that was visited: while mail is counted, on that hour's first pass;
 * while it is cleared, on each. Ids and figures only.
 */
export class SettledMailTally {
  private answered = 0;
  private due = 0;
  private readonly dueMore: string[] = [];
  private readonly stored = { mails: 0, erased: 0, unreadable: 0 };
  private readonly scopes: Record<string, unknown>[] = [];
  /** Apps with a scope that was asked and answered nothing: its version is older than the clearing, or the step failed, which its own log says. */
  private readonly silent = new Map<string, number>();

  /** What the pass did with old failure records about a mail, in the one hour it looks at them. */
  failures: MailFailureTextReport | undefined;

  constructor(readonly mode: StoredMailMode) {}

  /** A due visit's answer; `undefined` where the deployment gave none. */
  add(scopeId: string, app: string, answer: SettledMailAnswer | undefined): void {
    if (!answer) {
      this.silent.set(app, (this.silent.get(app) ?? 0) + 1);
      return;
    }
    this.answered += 1;
    this.due += answer.due;
    if (answer.dueMore && this.dueMore.length < NAMED_SCOPES) this.dueMore.push(scopeId);
    const stored = answer.stored;
    if (!stored || stored.mails + stored.erased + stored.unreadable === 0) return;
    this.stored.mails += stored.mails;
    this.stored.erased += stored.erased;
    this.stored.unreadable += stored.unreadable;
    const { mode: _mode, ...figures } = stored;
    this.scopes.push({ scopeId, app, ...figures });
  }

  /** The pass's line, or null when it visited no scope in its hour and read no failure record. */
  line(): Record<string, unknown> | null {
    const { failures } = this;
    if (this.answered === 0 && this.silent.size === 0 && !failures) return null;
    return {
      substrat: 'settled-mail',
      mode: this.mode,
      answered: this.answered,
      due: this.due,
      ...(this.dueMore.length ? { dueMore: this.dueMore } : {}),
      stored: this.stored,
      ...(this.scopes.length ? { scopes: this.scopes.slice(0, NAMED_SCOPES) } : {}),
      ...(this.scopes.length > NAMED_SCOPES ? { scopesNotNamed: this.scopes.length - NAMED_SCOPES } : {}),
      ...(this.silent.size ? { unanswered: Object.fromEntries([...this.silent].slice(0, NAMED_SCOPES)) } : {}),
      ...(failures ? { failureRecords: failures } : {}),
    };
  }
}
