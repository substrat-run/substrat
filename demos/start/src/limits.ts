/**
 * The limits, in the order the concept checks them (section 5). Constants changed by a deploy,
 * and an option of `createStartModule`, so a scenario can set 50 per hour to 2 rather than start
 * 51 dialogs.
 *
 * No limit is an error. Every one of them ends in guided mode, which has the same questions and
 * the same draft template, so a visitor always gets a draft. That is why they can be set tight.
 */
export interface StartLimits {
  /** AI dialogs one visitor may start per day; then guided. */
  readonly perBesokareOchDygn: number;
  /** AI dialogs the whole site starts per hour; the next one is guided. */
  readonly aiPerTimme: number;
  /** Model cost per day, in kronor, as a decimal string. Reached: no model call runs. */
  readonly dygnstakSek: string;
  /** USD → SEK, for the cap. The model host prices in USD; the owner's cap is in kronor. */
  readonly usdTillSek: string;
  /** Assistant answers per dialog; the rest of the questions are asked guided. */
  readonly maxTurer: number;
  /** Days an unclaimed dialog lives before it is trashed. */
  readonly dagarTillUtgang: number;
  /** Days a per-visitor count and its day's salt are kept. */
  readonly kvotDagar: number;
  /** Dialogs one expiry pass trashes at most; the rest wait for the next pass. */
  readonly utgangPerPass: number;
}

export const DEFAULT_LIMITS: StartLimits = {
  perBesokareOchDygn: 3,
  aiPerTimme: 50,
  dygnstakSek: '200',
  usdTillSek: '11',
  maxTurer: 12,
  dagarTillUtgang: 30,
  kvotDagar: 2,
  utgangPerPass: 50,
};
