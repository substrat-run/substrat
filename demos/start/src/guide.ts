/**
 * Guided mode: the fixed questions, and how an answer fills the draft. Pure functions, no model,
 * no clock. The same order an AI dialog follows, so a dialog that turns guided halfway asks the
 * next part nobody has written yet.
 */
import type { Skiss } from './operations.js';

/** The five parts, in the order they are asked. */
export const DELAR = ['arbetssatt', 'roller', 'regler', 'kopplingar', 'nasta_ar'] as const;
export type Del = (typeof DELAR)[number];

const FRAGOR: Record<'sv' | 'en', Record<Del, string>> = {
  sv: {
    arbetssatt:
      'Hur jobbar ni i dag? Berätta vad ni gör och hur ett ärende går till, från första kontakt till klart.',
    roller: 'Vilka roller finns hos er, och vem ska se vad? Ska kunderna kunna logga in?',
    regler: 'Vad får aldrig bli fel? Till exempel att skickade fakturor är låsta, eller att historiken sparas.',
    kopplingar: 'Vilka system måste det prata med? Till exempel Fortnox, BankID eller en kalender.',
    nasta_ar: 'Vad tror ni ändras nästa år? Fler anställda, nya tjänster, ett nytt kontor?',
  },
  en: {
    arbetssatt:
      'How do you work today? Tell me what you do and how a job goes, from first contact to done.',
    roller: 'Which roles do you have, and who should see what? Should your customers be able to sign in?',
    regler: 'What must never go wrong? For example that sent invoices are locked, or that history is kept.',
    kopplingar: 'Which systems must it talk to? For example your accounting system, e-ID or a calendar.',
    nasta_ar: 'What do you think changes next year? More staff, new services, a new office?',
  },
};

/** The question for a part. */
export function fragaFor(sprak: 'sv' | 'en', del: Del): string {
  return FRAGOR[sprak][del];
}

/** The first part nobody has written yet, or null when all five are. */
export function nastaDel(utkast: Record<Del, string>): Del | null {
  return DELAR.find((d) => utkast[d].trim() === '') ?? null;
}

/** A title from the first answer: its first sentence, at most 60 characters. */
export function titelAv(svar: string): string {
  const forsta = svar.split(/(?<=[.!?])\s|\n/)[0]!.trim();
  return forsta.length <= 60 ? forsta : `${forsta.slice(0, 59).trimEnd()}…`;
}

/** Items named in an answer: split on sentence ends, arrows, commas, "och"/"and" and new lines; at most 8 of 40 characters. */
export function delaUpp(svar: string): string[] {
  return svar
    .split(/(?<=[.!?])\s+|→|->|,|;|\n|\boch\b|\band\b|\bthen\b|\bsedan\b/i)
    .map((s) => s.trim().replace(/[.!?]+$/, ''))
    .filter((s) => s.length > 0 && s.length <= 40)
    .slice(0, 8);
}

/** The sketch after a guided answer to `del`: steps from how they work, roles from who does what. */
export function skissEfter(skiss: Skiss, del: Del, svar: string): Skiss {
  if (del === 'arbetssatt' && skiss.steg.length === 0) return { ...skiss, steg: delaUpp(svar) };
  if (del === 'roller' && skiss.roller.length === 0) return { ...skiss, roller: delaUpp(svar) };
  return skiss;
}
