import { z } from 'zod';
import {
  addDecimal,
  CONNECTOR_ATTACHMENT_BUFFERED_MAX_BYTES,
  connectionActivity,
  connectionId as connectionIdSchema,
  entityRef,
  instant,
  money,
  mulDecimal,
  scopeId as scopeIdSchema,
  tenantId as tenantIdSchema,
  type ConnectionActivity,
  type ConnectionConsent,
  type ConnectionCredential,
  type ConnectionProbe,
  type ConnectionId,
  type ScopeId,
} from '@substrat-run/contracts';
import type {
  ConnectionContext,
  ConnectorConnection,
  FetchLike,
} from '@substrat-run/kernel';
import { deadlineFetch, runtimeSha256, ulid, type SizedByteStream } from '@substrat-run/kernel';
import {
  FortnoxApi,
  FortnoxApiError,
  fortnoxErrorCode,
  FORTNOX_API_BASE,
  FORTNOX_OAUTH_BASE,
  fortnoxSecret,
  type FortnoxApiOptions,
  type FortnoxFinancialYear,
  type FortnoxSupplierInvoice,
  type FortnoxSupplierInvoiceFile,
} from './api.js';
import { currentFinancialYear, financialYearFor, ledgerSum } from './aggregate.js';
import { readSie4, sieReader, sieWithoutExportStamp } from './sie4.js';
import {
  FORTNOX_CONSENT_SCOPES,
  FORTNOX_INVOICE_FILE_SCOPES,
  FORTNOX_INVOICE_SCOPES,
  FORTNOX_LEDGER_SCOPES,
  FortnoxConsentShortfall,
  fortnoxConsentOf,
  needsReconsent,
  readFortnoxConsent,
  recordFortnoxConsent,
  requireFortnoxScopes,
} from './consent.js';
import type { FortnoxBindingDoor, FortnoxConnectionDoor, FortnoxConnectionState, FortnoxOpened } from './connection.js';

// Web-standard everywhere this runs (Node, Workers); declared locally so the
// connector pulls in no platform typings, exactly as `connector-scrive` does.
declare const AbortSignal: { timeout(ms: number): unknown };
declare const crypto: { subtle: { digest(algorithm: string, data: Uint8Array): Promise<ArrayBuffer> } };
declare const TextEncoder: new () => { encode(input: string): Uint8Array };

export {
  FortnoxApi,
  FortnoxApiError,
  fortnoxErrorCode,
  FORTNOX_API_BASE,
  FORTNOX_OAUTH_BASE,
  fortnoxConsentUrl,
  fortnoxSecret,
  type FortnoxCompany,
  type FortnoxFinancialYear,
  type FortnoxSecret,
  type FortnoxApiOptions,
  type FortnoxSupplierInvoice,
  type FortnoxSupplierInvoiceFile,
} from './api.js';
export {
  parseSie4,
  splitSieLine,
  sieAmount,
  sieDate,
  type SieAccount,
  type SieDimension,
  type SieLedger,
  type SieObject,
  type SieTransaction,
  type SieVoucher,
} from './sie4.js';
export {
  COST_CENTRE_DIMENSION,
  financialYearFor,
  summarizeLedger,
  type LedgerBalance,
  type LedgerSummary,
} from './aggregate.js';
export { FortnoxMock, type FortnoxMockOptions, type FortnoxMockSupplierInvoice } from './mock.js';
export { completeFortnoxConsent, type FortnoxConsentCompletion } from './connect.js';
export {
  FORTNOX_CONSENT_SCOPES,
  FORTNOX_INVOICE_FILE_SCOPES,
  FORTNOX_INVOICE_SCOPES,
  FORTNOX_LEDGER_SCOPES,
  FortnoxConsentShortfall,
  FORTNOX_PROBE_WRITES,
  fortnoxConsentWrite,
  readFortnoxConsent,
} from './consent.js';
export type { FortnoxBindingDoor, FortnoxConnectionDoor, FortnoxConnectionState, FortnoxOpened } from './connection.js';
export {
  FORTNOX_PROBE_TIMEOUT_MS,
  FORTNOX_SWEEP_TIMEOUT_MS,
  fortnoxCallConfig,
  fortnoxCallOptionsOf,
  runFortnoxCall,
  type FortnoxCallDeps,
} from './call.js';

/**
 * The Fortnox connector — the INBOUND half of accounting integration.
 *
 * ## Poll-only, and that is a design fact rather than an omission
 *
 * `connector-scrive` has two halves: a dispatch handler driven by an engine event, and
 * a sweep that polls the provider. This connector has **only the sweep**, and registers
 * no event handler at all, because nothing inside a scope initiates the work. A
 * vertical does not *ask* for last month's bookkeeping the way it asks for a signature;
 * the bookkeeping simply changes at Fortnox, and the platform finds out by looking.
 *
 * So there is no `registerFortnoxConnector`. The platform's sweeper polls each connection as
 * one `sweep` call of {@link runFortnoxCall} per bound scope (#3377), and that is the whole
 * trigger surface.
 *
 * ## One connection per call, and nothing past it (#3377)
 *
 * Every function here is handed one connection's worth of the platform ({@link FortnoxOpened},
 * {@link FortnoxConnectionDoor}, {@link FortnoxBindingDoor}, or its state), never a `ScopeHost`
 * or a `HostAdmin`. The probes, a poll of one scope on request and the scheduled sweep of every
 * binding are calls of the one connector call contract ({@link runFortnoxCall}); a poll and each
 * scope of the sweep are its `sweep` role, carrying the deployment's configuration. The bindings
 * are no role of it and are handed the connection's binding door, which the platform builds.
 *
 * ## Where the data lands, and why the connector does not decide
 *
 * A sweep has no delivered event, so it has neither a scope to write to nor authority
 * to write with. Scrive gets both from its dispatch ledger — the row it wrote when the
 * event arrived. This connector has no such moment, so the scope is declared **once**,
 * explicitly, by {@link bindFortnoxScope}: which scope, which operation to land the
 * ledger through, and which permission that operation checks.
 *
 * The operation is the *consumer's*, not this connector's, and that is deliberate. What
 * comes out of Fortnox is neutral accounting fact — accounts, cost centres, months,
 * debit-positive sums. What a business *means* by them (which account is
 * `lokal_grundhyra`, which sign normalizes it, which group it rolls into) is vocabulary,
 * and vocabulary is the vertical's layer. A connector that mapped accounts to row keys
 * would be a vertical wearing a connector's clothes, and the second customer with a
 * different chart of accounts would have to fork it.
 */

/**
 * The standing grants this connector requires — deliberately EMPTY, with a mechanism
 * in place of a declaration.
 *
 * Every other connector names its return-path permissions here so `lint:connector-grants`
 * can prove the dashboard's door is able to grant them. This one genuinely cannot: the
 * permission it needs is whatever the *consumer's* landing operation checks, which
 * differs per vertical and is unknown at this package's build time.
 *
 * That would be an invisible hole — the exact shape of #841, where a connector needed a
 * grant no door could give and the way it surfaced was a failure months later. So the
 * check moves from build time to bind time: {@link bindFortnoxScope} verifies the
 * connection actually holds the named permission in the named scope and **refuses the
 * binding otherwise**, naming what is missing. A sweep can therefore never be configured
 * into a state where it fetches a year of bookkeeping and cannot write it down.
 */
export const FORTNOX_CONNECTION_GRANTS = [] as const;

/** The connector-state key prefix every binding lives under — what the sweep enumerates. */
const BINDING_PREFIX = 'fortnox:binding:';
const bindingKey = (scope: string): string => `${BINDING_PREFIX}${scope}`;

/**
 * What the connector remembers about one scope it syncs into.
 *
 * Directory-side (`putConnectorState`) for the same reason Scrive's ledger is: this is
 * a connector's own bookkeeping, it must survive across sweeps, and it must be readable
 * without entering a scope.
 */
export interface FortnoxBinding {
  scopeId: string;
  tenantId: string;
  /** The scope's vertical — half the key that reopens the connection to poll. */
  vertical: string;
  /**
   * The operation the parsed ledger is landed through, e.g. `'ledger/record-period'`.
   *
   * Named by whoever binds, never defaulted. A default here would be a name this
   * package invented for an operation it does not implement — so the first deployment
   * to get it wrong would find out at sweep time, from an `unknown operation` error
   * three layers down, rather than at bind time from this function.
   */
  operation: string;
  /**
   * The permission `operation` checks, which the connection must hold on `scopeId`.
   *
   * Recorded so the sweep can re-verify cheaply and so an operator can read the whole
   * authority of this binding without opening the vertical's source.
   */
  permission: string;
  /** Absent on pre-kind bindings, which are ledger bindings. */
  kind?: 'ledger' | 'supplier-invoice';
  /**
   * What a ledger binding lands. Absent is `'summary'`: the monthly sums of {@link fortnoxLedgerPage}.
   * `'sie'` is the year's whole SIE4 file, {@link fortnoxSieFile}, for a vertical that keeps what the
   * sums leave out: opening and closing balances, and the vouchers themselves.
   */
  form?: FortnoxLedgerForm;
  /**
   * How many financial years before the current one a ledger binding keeps, or `'all'`. Absent is
   * none: the current year alone. With it, landings of several years arrive in turn, each naming its
   * own `financialYear`, so the landing operation replaces that year and no other.
   */
  years?: FortnoxLedgerYears;
  /**
   * How far back an invoice binding's first pass reads: a number of days, or `'all'` for every
   * invoice the company has. Absent means {@link INVOICE_FIRST_LOOKBACK_DAYS}.
   */
  firstPass?: FortnoxInvoiceFirstPass;
  /**
   * The operations an invoice binding writes back through. Absent, the binding writes nothing to
   * Fortnox. See {@link fortnoxInvoiceWriteback}.
   */
  writeback?: FortnoxInvoiceWritebackOperations;
  /**
   * WHICH company's connection reads the books (#2316): the connection's `externalAccountRef`.
   *
   * A bureau holds one Fortnox connection per client company in the same (tenant, vertical)
   * (#1267), so the credential cannot be found from those two alone: opening without the account
   * throws as soon as a second company is connected, which failed every company's sweep. Recorded
   * at bind from the connection being bound. Absent on a binding written before it existed, which
   * still opens the single live connection and fails, naming the re-bind, once there are several.
   */
  externalAccountRef?: string | null;
  /**
   * The scope that OWNS this connection (#3410), for a scope's own connection: always the bound
   * scope, and every open names it, so a scope's own company's books are never read for another
   * scope or as the tenant's. Absent for the tenant's connection.
   */
  ownerScopeId?: string | null;
  boundAt: string;
  /** Set after the first successful sync — the cursor that makes a re-sync cheap. */
  lastSync?: {
    financialYearId: number;
    syncedAt: string;
    /**
     * SHA-256 of the SIE payload, less its `#GEN` and `#KSUMMA` records, AND the window it was read through.
     * Unchanged ⇒ the sync is skipped without landing. The window is in here because what lands is the
     * payload filtered to it, so the same bytes read through a different period are a
     * different result — see the note where this is computed.
     */
    contentHash: string;
    balances: number;
  };
  /**
   * What a binding that keeps years, or lands whole files, has landed, per financial year id. `syncedAt`
   * moves when the year was last read, changed or not, which is how an older year knows it is due.
   */
  yearSync?: Record<string, { syncedAt: string; contentHash: string }>;
  /**
   * When such a binding last failed to land a year, per financial year id, cleared once it
   * lands. An older year waits as long after a failure as after a read, so one the landing keeps
   * refusing does not hold back the years behind it.
   */
  yearFailedAt?: Record<string, string>;
  /** Set while the company has no financial year open for today, as the last pass without a period found it. */
  yearNotOpen?: FortnoxYearNotOpen;
  /** An invoice binding's cursor (#2422), written only after a landing succeeded. */
  invoiceSync?: {
    /**
     * Invoices changed at or after this instant, less {@link INVOICE_OVERLAP_MS}, are read next
     * pass. `null` while a `firstPass: 'all'` run drains: the list then has no filter.
     */
    since: string | null;
    syncedAt: string;
    /** How many invoices the last landing carried. */
    landed: number;
    /**
     * A change set larger than one pass's budget: when the run began, and the last `GivenNumber`
     * landed. `since` stays put until the run drains, then moves to `startedAt`, so an invoice
     * that changed again mid-run is read again rather than skipped.
     */
    pending?: { startedAt: string; through: string };
  };
  /**
   * An invoice binding's files still to be read, oldest first. Held because an invoice that does
   * not change is never landed again, so nothing else would ask for its file a second time.
   * Bounded: a pass reads what is queued before it lands more. Beside the cursor rather than in it,
   * so a re-bind, which starts the cursor over, keeps what was asked.
   */
  files?: FortnoxInvoiceFileEntry[];
  /**
   * An invoice binding's invoices that could not be read, which the cursor has moved past (#3103).
   * Nothing else would ask for them again, so each is tried again by number until it is read or gone.
   * Beside the cursor, as `files` is, so a re-bind keeps them. At most {@link INVOICES_SET_ASIDE_MAX}.
   */
  unreadable?: FortnoxUnreadableInvoice[];
}

/**
 * No financial year of the company contains today: it has not opened the new one yet. `reading` is the
 * year a pass reads meanwhile, or null when there is none to read.
 */
export interface FortnoxYearNotOpen {
  reading: { from: string; to: string } | null;
}

const yearNotOpenSaid = ({ reading }: FortnoxYearNotOpen): string =>
  `the current financial year is not open in Fortnox; ${reading ? `${reading.from} to ${reading.to} is read meanwhile` : 'there is no year to read'}`;

/** One supplier invoice whose answer this connector cannot read (#3103). */
export interface FortnoxUnreadableInvoice {
  givenNumber: string;
  /** The fields it could not read, as the connector names them; empty when it cannot say. Never a value. */
  fields: string;
  firstFailedAt: string;
  /** When it was last asked for, answered or not: the longest-waiting is tried first. */
  triedAt: string;
  /** How many passes read it and could not make sense of it. */
  attempts: number;
}

/** What a ledger binding lands. See {@link FortnoxBinding.form}. */
export type FortnoxLedgerForm = 'summary' | 'sie';
/** How many older years a ledger binding keeps. See {@link FortnoxBinding.years}. */
export type FortnoxLedgerYears = 'all' | number;

/** How far back an invoice binding's first pass reads. See {@link FortnoxBinding.firstPass}. */
export type FortnoxInvoiceFirstPass = 'all' | number;

/**
 * The vertical's two operations behind an invoice write-back. `read` answers what is waiting and
 * `record` takes the receipt. Both run as the connection, so both check the landing's permission.
 */
export interface FortnoxInvoiceWritebackOperations {
  read: string;
  record: string;
}

/** One invoice whose file the landing asked for. */
export interface FortnoxInvoiceFileEntry {
  givenNumber: string;
  /** The entity the file lands on, as the landing named it. */
  entity: { entityType: string; entityId: string };
  /** Passes that failed to read it. At {@link INVOICE_FILE_ATTEMPTS} it is skipped by name. */
  attempts?: number;
}

/**
 * The files of one invoice already landed on an entity, one row per invoice, so an invoice asked
 * about again (it changed, the binding was re-bound) lands only what is new. A row naming another
 * entity counts for nothing: the landing moved the invoice, and its files follow it.
 */
interface FortnoxInvoiceFilesLanded {
  entity: { entityType: string; entityId: string };
  fileIds: string[];
}
const FILES_LANDED_PREFIX = 'fortnox:files-landed:';
const filesLandedKey = (scope: string, givenNumber: string): string => `${FILES_LANDED_PREFIX}${scope}:${givenNumber}`;

/**
 * One page of parsed bookkeeping, as it crosses into a scope.
 *
 * Parsed with this schema on the way OUT, before every `invoke`. The engine-seam rule
 * (`returns()`) exists because a value crossing a version boundary must be pinned to a
 * published shape rather than to whatever the code currently produces, and a connector
 * seam is the same boundary with a network in the middle: a vertical compiled against
 * one version of this package and running against another must get a throw, never a
 * silently-reshaped ledger on a screen.
 */
export const fortnoxLedgerPage = z.object({
  /**
   * Identifies this sync RUN, and it is the content hash rather than a ULID on purpose:
   * two syncs of unchanged books produce the same `syncId`, so a consumer's upsert is
   * naturally idempotent and a redelivered page cannot double a balance.
   */
  syncId: z.string().min(1),
  connectionId: z.string().min(1),
  company: z.object({
    name: z.string(),
    organizationNumber: z.string(),
  }),
  financialYear: z.object({
    id: z.number(),
    from: z.string(),
    to: z.string(),
  }),
  page: z.number().int().nonnegative(),
  pageCount: z.number().int().positive(),
  /** True on the last page — the signal a consumer commits or swaps on. */
  final: z.boolean(),
  /** Present on page 0 only; the labels every later page's codes refer to. */
  accounts: z.array(z.object({ number: z.string(), name: z.string() })).default([]),
  costCentres: z.array(z.object({ code: z.string(), name: z.string() })).default([]),
  balances: z.array(
    z.object({
      account: z.string(),
      costCentre: z.string().nullable(),
      month: z.string(),
      /** Debit-positive, as SIE states it. The consumer applies its own sign. */
      amount: money,
    }),
  ),
});
export type FortnoxLedgerPage = z.infer<typeof fortnoxLedgerPage>;

/** How many balance rows ride one `invoke`. */
const PAGE_SIZE = 500;

/**
 * One financial year's whole SIE4 file, as a `form: 'sie'` binding lands it, in one `invoke`.
 *
 * The file itself, because it already is the neutral statement of the books, and everything a
 * reader could want is in it: the opening and closing balances the sums skip, every voucher, every
 * account name. A vertical that takes uploaded SIE files has a reader for it already, and this way
 * a file from Fortnox and a file from a person go through the same door.
 *
 * Decoded from PC8, so `sie` is text. Parsed on the way out like {@link fortnoxLedgerPage}.
 */
export const fortnoxSieFile = z.object({
  /**
   * The content hash: unchanged books present the same id, so a landing can answer it once. It leaves
   * out the file's `#GEN` line (the day of the export) and `#KSUMMA` lines (a checksum covering it), so
   * `sie` can differ there under one id.
   */
  syncId: z.string().min(1),
  connectionId: z.string().min(1),
  company: z.object({
    name: z.string(),
    organizationNumber: z.string(),
  }),
  financialYear: z.object({
    id: z.number(),
    from: z.string(),
    to: z.string(),
  }),
  sie: z.string().min(1),
});
export type FortnoxSieFile = z.infer<typeof fortnoxSieFile>;

/** How long a binding leaves an older year before reading it again. */
const OLDER_YEAR_REFRESH_MS = 24 * 3_600_000;

/**
 * The supplier invoices an invoice binding lands (#2422) — one page per pass that found changes.
 *
 * Parsed on the way OUT, like {@link fortnoxLedgerPage}, and frozen the same way: fields are only
 * ever added. Neutral provider facts; what an invoice means to its reader is the vertical's.
 */
export const fortnoxSupplierInvoicePage = z.object({
  connectionId: z.string().min(1),
  /** The company the invoices belong to — a bureau lands many companies into one install. */
  company: z.object({
    name: z.string(),
    organizationNumber: z.string(),
  }),
  invoices: z
    .array(
      z.object({
        /**
         * Fortnox's own number for the invoice in this company. With `connectionId`, the key a
         * landing upserts by: a later page resends an invoice whenever it changes, and the
         * cursor's overlap can resend one that did not.
         */
        givenNumber: z.string().min(1),
        supplierNumber: z.string(),
        supplierName: z.string(),
        invoiceNumber: z.string(),
        invoiceDate: z.string(),
        dueDate: z.string(),
        /** In the invoice's own currency. */
        total: money,
        /** What is left to pay, in the invoice's currency. Absent when Fortnox states none. */
        balance: money.optional(),
        /** In the invoice's currency. Absent when Fortnox states none. */
        vat: money.optional(),
        ocr: z.string().nullable().optional(),
        booked: z.boolean(),
        cancelled: z.boolean(),
        /** A credit note. */
        credit: z.boolean().optional(),
        /** A payment of the invoice is on its way. */
        paymentPending: z.boolean().optional(),
        /** The old single comment, while an invoice still has one. New comments are in `commentLog`. */
        comments: z.string().nullable().optional(),
        /** Fortnox's comment log, oldest first as Fortnox lists it. Its web UI writes only here. */
        commentLog: z
          .array(z.object({ comment: z.string(), createdAt: z.string().nullable(), userName: z.string().nullable() }))
          .optional(),
        /** The voucher the invoice was booked on. `year` is Fortnox's number for the financial year. */
        voucher: z.object({ series: z.string().nullable(), number: z.number().int(), year: z.number().int().nullable() }).nullable().optional(),
        project: z.string().nullable().optional(),
        costCentre: z.string().nullable().optional(),
        /** The invoice's accounting rows: debit-positive, in SEK, as the ledger page states them. */
        rows: z.array(
          z.object({
            account: z.string(),
            /** The account's name, as Fortnox writes it on the row. */
            accountDescription: z.string().nullable().optional(),
            costCentre: z.string().nullable(),
            project: z.string().nullable().optional(),
            transactionInformation: z.string().nullable().optional(),
            amount: money,
          }),
        ),
      }),
    )
    .min(1),
});
export type FortnoxSupplierInvoicePage = z.infer<typeof fortnoxSupplierInvoicePage>;

/**
 * What a landing operation may answer. `files` names the invoices whose file the vertical wants
 * and the entity each one lands on, which must be a declared attachment target the connection
 * can write. An answer without it, or that does not parse, asks for no file.
 */
export const fortnoxSupplierInvoiceLandingAnswer = z
  .object({ files: z.array(z.object({ givenNumber: z.string().min(1), entity: entityRef })).optional() })
  .passthrough();
export type FortnoxSupplierInvoiceLandingAnswer = z.infer<typeof fortnoxSupplierInvoiceLandingAnswer>;

/**
 * What a binding's `writeback.read` answers when the sweep asks what to write for one company.
 *
 * The sweep asks rather than listens. Asking is what makes a lost pass harmless: what the vertical
 * still answers is what is still to do, and nothing about a decision has to ride an event or sit
 * in a ledger of its own. It reads `{ connectionId, company }`, and a vertical holding several
 * companies answers for that company alone, because `GivenNumber` repeats between companies.
 *
 * The answer is instructions, not vocabulary: what a decision means is the vertical's, and all the
 * connector knows is what to do in Fortnox.
 */
export const fortnoxInvoiceWriteback = z.object({
  /** Invoices to keep from being paid until they are decided: `DisablePaymentFile`, set once. */
  hold: z.array(z.object({ givenNumber: z.string().min(1) })).default([]),
  decisions: z
    .array(
      z.object({
        /** Handed back in the receipt. A retry of the same decision carries the same key. */
        key: z.string().min(1),
        givenNumber: z.string().min(1),
        /** Book the invoice, unless it already is. */
        book: z.boolean(),
        /** Clear a hold this binding set. A block anyone else set is never touched. */
        release: z.boolean(),
        /** One entry for Fortnox's comment log, added once. It is written last. */
        comment: z.string().min(1).nullable(),
      }),
    )
    .default([]),
});
export type FortnoxInvoiceWriteback = z.infer<typeof fortnoxInvoiceWriteback>;

/** What a binding's `writeback.record` receives, once for each decision that is settled. */
export const fortnoxInvoiceWritebackReceipt = z.object({
  key: z.string().min(1),
  status: z.enum(['done', 'failed']),
  /** Fortnox's reason, for a `failed` one. */
  error: z.string().nullable(),
});
export type FortnoxInvoiceWritebackReceipt = z.infer<typeof fortnoxInvoiceWritebackReceipt>;

/**
 * Invoice details read per connection per pass. The client paces every read to Fortnox's limit,
 * so this bounds how long one pass runs (about 40 seconds at the limit) rather than the rate. A
 * larger change set resumes on the next pass.
 */
const INVOICE_DETAILS_PER_PASS = 200;
/**
 * How long one binding's pass keeps starting invoice reads. Pacing alone puts 200 reads at about
 * 40 seconds, but every 429 adds its wait, and a sweep holds one of a few concurrent slots while
 * it runs. Past this, what was read lands and the next pass resumes after it.
 */
const INVOICE_PASS_DEADLINE_MS = 90_000;
/** What one held invoice can cost a pass: its read and the write. */
const INVOICE_HOLD_CALLS = 2;
/**
 * What one decision can cost a pass: its read, booking, the block, the log's read and its write, plus
 * a refused booking and the approval in a company that requires approval.
 */
const INVOICE_DECISION_CALLS = 7;
/**
 * Fortnox's codes the write-back branches on, measured in a sandbox (MEASUREMENTS-writeback.md).
 * `NEEDS_APPROVAL`: the company books only approved invoices, and this one is not. `APPROVED_LOCKED`:
 * the invoice is approved, so the API changes nothing but OCR, invoice number and due date, and its
 * payment block can be lifted only in Fortnox's web UI.
 */
const NEEDS_APPROVAL = 2001109;
const APPROVED_LOCKED = 2003576;
/** Tries at a write that keeps failing for no stated reason, before the vertical is told. */
const INVOICE_WRITE_ATTEMPTS = 8;
/** Passes a queued file may fail before it is skipped, so a file that never reads cannot hold the budget. */
const INVOICE_FILE_ATTEMPTS = 8;
/**
 * The most invoices one binding sets aside (#3103). Past it the walk waits at the next one it cannot
 * read: a hundred alike is this connector's reading gone wrong, not a hundred bad invoices.
 */
const INVOICES_SET_ASIDE_MAX = 100;
/** Set-aside invoices tried again in one pass, so they cost it at most this many reads. */
const INVOICE_RETRIES_PER_PASS = 10;
const invoiceHoldKey = (givenNumber: string): string => `fortnox:invoice-hold:${givenNumber}`;
const invoiceWriteKey = (key: string): string => `fortnox:invoice-write:${key}`;
const invoiceApprovalKey = (givenNumber: string): string => `fortnox:invoice-approval:${givenNumber}`;

/** How far back a binding's first pass reads when its declaration does not say. */
export const INVOICE_FIRST_LOOKBACK_DAYS = 90;
/** What one queued invoice costs from a pass's budget at the least: its connections, one file. */
const INVOICE_FILE_READS = 2;
/** The largest file a pass will hold. A larger one is skipped by name, never truncated. */
const INVOICE_FILE_MAX_BYTES = CONNECTOR_ATTACHMENT_BUFFERED_MAX_BYTES;
/**
 * From this size a file goes to the app as a stream (#4471), never held whole. Below it a buffer is
 * small beside the isolate, and every deployment takes one, so it keeps the multipart route.
 */
const INVOICE_FILE_STREAM_FROM = 1024 * 1024;
/** The streamed route's own "this deployment does not have me" answer: the platform client's 501. */
const needsRedeploy = (e: unknown): boolean => typeof e === 'object' && e !== null && (e as { status?: unknown }).status === 501;
/** A file's type by its name, for an archive read that does not say or says only "bytes". */
const FILE_TYPES: Record<string, string> = {
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  tif: 'image/tiff',
  tiff: 'image/tiff',
};
const fileType = (name: string, stated: string | null): string => {
  const type = stated?.split(';')[0]?.trim().toLowerCase();
  if (type && type !== 'application/octet-stream') return type;
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  return Object.hasOwn(FILE_TYPES, ext) ? FILE_TYPES[ext]! : 'application/octet-stream';
};
/**
 * Read back from each cursor. Fortnox's filter is to the minute in Swedish local time, and the
 * landing upserts, so re-reading a few minutes costs a resend and missing them costs an invoice.
 */
const INVOICE_OVERLAP_MS = 5 * 60_000;

const STOCKHOLM = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Stockholm',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/** An instant as Swedish wall time to the minute: `YYYY-MM-DD HH:MM`. */
const stockholmMinute = (ms: number): string => {
  const p = Object.fromEntries(STOCKHOLM.formatToParts(new Date(ms)).map((part) => [part.type, part.value]));
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
};

/**
 * The `lastmodified` filter for a cursor. Fortnox filters by wall time, and the autumn change
 * repeats an hour: a cursor in the FIRST 02:xx would hide a change made in the second 02:xx at
 * an earlier minute. So inside the first pass of a repeated hour, the filter starts at that
 * hour's beginning; the landing upserts, so the extra minutes cost only resends.
 */
const lastModifiedFilter = (ms: number): string => {
  const wall = stockholmMinute(ms);
  return stockholmMinute(ms + 3_600_000) === wall ? `${wall.slice(0, 14)}00` : wall;
};

/**
 * The options of a call handed an opened connection or its door: the connection brings its own
 * `fetch`, bounded and recorded by the platform, so none is passed here.
 */
export type FortnoxPassOptions = Omit<FortnoxConnectorOptions, 'fetch' | 'timeoutMs'>;

export interface FortnoxConnectorOptions {
  fetch: FetchLike;
  apiBase?: string;
  oauthBase?: string;
  timeoutMs?: number;
  /** Injected so a test can assert elapsed time without sleeping. */
  now?: () => number;
  /** Injected for the same reason: the rate-limit waits go through this. */
  sleep?: (ms: number) => Promise<void>;
  /** One window for every client of a pass; see {@link FortnoxApiOptions.rateWindow}. */
  rateWindow?: number[];
  /**
   * The scopes this deployment's Connect asks for (#2422), which a consent is held to: one that
   * lacks any of them is recorded as needing a new consent. Defaults to {@link FORTNOX_CONSENT_SCOPES}.
   */
  consentScopes?: readonly string[];
}

/**
 * Record what this consent covers (#2422) — what a console reads back as "needs re-consent".
 * Costs no round trip: the mint it reads from is the one the pass needs anyway.
 */
async function noteConsent(
  state: FortnoxConnectionState,
  api: FortnoxApi,
  options: FortnoxPassOptions,
): Promise<void> {
  const at = new Date(options.now?.() ?? Date.now()).toISOString();
  const consent = await fortnoxConsentOf(api, options.consentScopes ?? FORTNOX_CONSENT_SCOPES, at);
  if (consent) await recordFortnoxConsent(state, consent);
}

/**
 * The connection as the client reads it: the credential and the egress. The client reads nothing
 * else, so a probe's connection, which the call carries without the rest, is built the same way.
 */
function apiConnection(conn: { connection?: ConnectionContext['connection']; secret: Readonly<Record<string, string>>; fetch: FetchLike }): ConnectorConnection {
  return {
    id: conn.connection?.id ?? connectionIdSchema.parse('00000000000000000000000000'), // never read
    tenantId: conn.connection?.tenantId ?? '',
    vertical: conn.connection?.vertical ?? '',
    provider: 'fortnox',
    secret: conn.secret,
    expiresAt: conn.connection?.expiresAt ?? null,
    fetch: conn.fetch,
  };
}

/** The client options a sync builds its `FortnoxApi` with. */
const apiOptions = (options: FortnoxPassOptions): FortnoxApiOptions => ({
  apiBase: options.apiBase,
  oauthBase: options.oauthBase,
  now: options.now,
  sleep: options.sleep,
  rateWindow: options.rateWindow,
});

/**
 * Declare that a connection should sync one scope — the one-time setup a poll-only
 * connector needs in place of a dispatch.
 *
 * **Refuses a binding whose grant is missing**, except for the automatic landing pass
 * after it has validated the declaration and before it writes that grant. The alternative —
 * write the binding, discover at sweep time that the connection cannot invoke the operation —
 * fails in the worst possible place: after a year of bookkeeping has been fetched, in a background timer
 * nobody is watching, with a provider round trip already spent. Here it fails in the
 * operator's hands, naming the permission to grant.
 */
export async function bindFortnoxScope(
  door: FortnoxBindingDoor,
  input: {
    connectionId: ConnectionId;
    tenantId: string;
    scopeId: string;
    vertical: string;
    operation: string;
    permission: string;
    kind?: 'ledger' | 'supplier-invoice';
    /** What a ledger binding lands. See {@link FortnoxBinding.form}. */
    form?: FortnoxLedgerForm;
    /** How many older years it keeps. See {@link FortnoxBinding.years}. */
    years?: FortnoxLedgerYears;
    /** An invoice binding's first pass. See {@link FortnoxBinding.firstPass}. */
    firstPass?: FortnoxInvoiceFirstPass;
    /** An invoice binding's write-back. See {@link FortnoxBinding.writeback}. */
    writeback?: FortnoxInvoiceWritebackOperations;
    /** Internal automatic-pass path: the declaration was checked and its grant follows this write. */
    grantPreflighted?: boolean;
    /** The connection's `externalAccountRef` — the company. See {@link FortnoxBinding.externalAccountRef}. */
    externalAccountRef?: string | null;
    /** The connection's owner, for a scope's own. See {@link FortnoxBinding.ownerScopeId}. */
    ownerScopeId?: string | null;
    now?: () => number;
  },
): Promise<FortnoxBinding> {
  tenantIdSchema.parse(input.tenantId);
  scopeIdSchema.parse(input.scopeId);
  if (input.ownerScopeId && input.ownerScopeId !== input.scopeId) {
    throw new Error(`connection ${input.connectionId} is scope ${input.ownerScopeId}'s own, and lands in that scope alone, not ${input.scopeId}`);
  }
  if (input.form !== undefined && (input.kind ?? 'ledger') !== 'ledger') {
    throw new Error(`form applies to a ledger binding, not to '${String(input.kind)}'`);
  }
  if (input.years !== undefined && (input.kind ?? 'ledger') !== 'ledger') {
    throw new Error(`years applies to a ledger binding, not to '${String(input.kind)}'`);
  }
  if (input.years !== undefined && input.years !== 'all' && !(Number.isInteger(input.years) && input.years >= 0)) {
    throw new Error(`years is 'all' or a whole number of years, not ${String(input.years)}`);
  }
  if ((input.firstPass !== undefined || input.writeback !== undefined) && input.kind !== 'supplier-invoice') {
    throw new Error(`firstPass and writeback apply to a supplier-invoice binding, not to '${input.kind ?? 'ledger'}'`);
  }
  const current = (await listFortnoxBindings(door.state)).find((b) => b.scopeId === input.scopeId);
  if (current && (current.kind ?? 'ledger') !== (input.kind ?? 'ledger')) {
    throw new Error(`one Fortnox landing kind per scope; use a separate scope for the other kind (${current.kind ?? 'ledger'} to ${input.kind ?? 'ledger'} on scope ${input.scopeId})`);
  }

  // The door reads the same projection the permission checker reads, so a binding is verified
  // against the tuples that will actually gate the invoke — not against a directory row that may
  // not have reached the scope yet.
  const held =
    input.grantPreflighted ||
    (await door.holds({ tenantId: input.tenantId, scopeId: input.scopeId, permission: input.permission }));
  if (!held) {
    throw new Error(
      `connection ${input.connectionId} does not hold '${input.permission}' on scope ${input.scopeId} — ` +
        `a sweep would fetch the ledger and then fail to land it. Grant it first ` +
        `(grantToConnection), then bind.`,
    );
  }

  const binding: FortnoxBinding = {
    scopeId: input.scopeId,
    tenantId: input.tenantId,
    vertical: input.vertical,
    operation: input.operation,
    permission: input.permission,
    ...(input.kind ? { kind: input.kind } : {}),
    ...(input.form !== undefined ? { form: input.form } : {}),
    ...(input.years !== undefined ? { years: input.years } : {}),
    ...(input.firstPass !== undefined ? { firstPass: input.firstPass } : {}),
    ...(input.writeback !== undefined ? { writeback: input.writeback } : {}),
    ...(input.externalAccountRef ? { externalAccountRef: input.externalAccountRef } : {}),
    ...(input.ownerScopeId ? { ownerScopeId: input.ownerScopeId } : {}),
    // A re-bind that changes nothing keeps the years already landed: an operator re-PUT or a scope
    // asking again must not re-download a whole history. Any change starts over, a newly recorded
    // company included, since the years held may be another company's.
    ...(current?.yearSync && (input.form ?? 'summary') === (current.form ?? 'summary') && current.years === input.years &&
      current.operation === input.operation && (current.externalAccountRef ?? null) === (input.externalAccountRef ?? null)
      ? { yearSync: current.yearSync }
      : {}),
    // A re-bind starts the cursor over but keeps the files already asked for: an invoice outside a
    // narrowed first pass would otherwise never be asked about again.
    ...(current?.files?.length ? { files: current.files } : {}),
    ...(current?.unreadable?.length ? { unreadable: current.unreadable } : {}),
    // A re-bind that changes what is written back keeps the invoice cursor and its queued files, so
    // turning writeback on does not re-land the company's history. A different operation or first
    // pass reads from the start again, since what was landed was landed for the old one.
    ...(current?.invoiceSync && current.operation === input.operation && current.firstPass === input.firstPass
      ? { invoiceSync: current.invoiceSync }
      : {}),
    boundAt: new Date(input.now?.() ?? Date.now()).toISOString(),
  };
  await door.state.put(bindingKey(input.scopeId), binding);
  return binding;
}

/** Every scope this connection syncs into. */
export async function listFortnoxBindings(state: Pick<FortnoxConnectionState, 'list'>): Promise<FortnoxBinding[]> {
  const rows = await state.list(BINDING_PREFIX);
  // Tombstones filtered, exactly as the sweep and the activity projection do.
  // `unbindFortnoxScope` writes `null` under the same key, and casting that to
  // `FortnoxBinding` hands a caller a typed value that throws on the first property
  // read — a lie the type system cannot catch.
  return rows
    .filter((r) => r.value !== null && typeof r.value === 'object')
    .map((r) => r.value as FortnoxBinding);
}

/**
 * Stop syncing one scope. The binding row is replaced with a tombstone rather than
 * removed, because `putConnectorState` is the only verb this surface has — and an
 * unbound scope that a later sweep silently re-adopts would be worse than a visible
 * dead row.
 */
export async function unbindFortnoxScope(state: Pick<FortnoxConnectionState, 'put'>, scopeId: string): Promise<void> {
  await state.put(bindingKey(scopeId), null);
}

/**
 * Write what a pass did onto its binding, as the binding now stands. A pass reads for minutes, and the
 * scope may be unbound or bound again meanwhile: that is left as the person left it, and false says the
 * binding this pass was made for is gone.
 */
async function saveToBinding(
  state: Pick<FortnoxConnectionState, 'get' | 'put'>,
  binding: FortnoxBinding,
  change: (now: FortnoxBinding) => Partial<FortnoxBinding>,
): Promise<boolean> {
  const key = bindingKey(binding.scopeId);
  const now = (await state.get(key)) as FortnoxBinding | null | undefined;
  if (!now || typeof now !== 'object' || now.boundAt !== binding.boundAt) return false;
  await state.put(key, { ...now, ...change(now) } satisfies FortnoxBinding);
  return true;
}

/** What one scope's sync did. */
export interface FortnoxSyncResult {
  scopeId: string;
  /** False when the file, its `#GEN` and `#KSUMMA` records aside, was as at the last sync — nothing was landed. */
  changed: boolean;
  syncId: string;
  /** Null when there was no financial year to read. */
  financialYearId: number | null;
  /** Present when no financial year contains today; never on a pass that named its period. */
  yearNotOpen?: FortnoxYearNotOpen;
  balances: number;
  pages: number;
  /** Transactions dropped for falling outside the requested window. */
  outOfRange: number;
}

/**
 * The SHA-256 of a text's UTF-8, given in pieces, so a year is never held whole to be hashed (#4189).
 * Web Crypto has no running digest, so a runtime without its own (Node) keeps the pieces to the end.
 * Any cut is safe: a SIE file decodes to characters that are one UTF-16 unit each.
 */
function textSha256(): { update(text: string): Promise<void>; hex(): Promise<string> } {
  const encoder = new TextEncoder();
  const running = runtimeSha256()?.();
  if (running) return { update: async (text) => running.update(encoder.encode(text)), hex: () => running.hex() };
  const pieces: string[] = [];
  return {
    update: async (text) => void pieces.push(text),
    hex: async () => {
      const digest = await crypto.subtle.digest('SHA-256', encoder.encode(pieces.join('')));
      return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
    },
  };
}

/**
 * The identity of a year as it was read: `scope`, which says how, and the file's text less what
 * stamps the export ({@link sieWithoutExportStamp}), so the same books exported on another day are
 * the same year.
 */
async function sieSha256(scope: string): Promise<{ update(text: string): Promise<void>; hex(): Promise<string> }> {
  const hash = textSha256();
  await hash.update(scope);
  const books = sieWithoutExportStamp();
  return {
    update: (text) => hash.update(books.push(text)),
    hex: async () => {
      await hash.update(books.end());
      return hash.hex();
    },
  };
}

/**
 * The year a pass without a period reads ({@link currentFinancialYear}), and whether the company has
 * none open for today. That is noted on the binding when it changes, where the console reads it.
 */
async function yearToRead(
  state: FortnoxConnectionState,
  binding: FortnoxBinding,
  years: readonly FortnoxFinancialYear[],
  nowMs: number,
): Promise<{ year: FortnoxFinancialYear | null; yearNotOpen?: FortnoxYearNotOpen }> {
  const today = new Date(nowMs).toISOString().slice(0, 10);
  const year = currentFinancialYear(years, today);
  const open = year !== null && year.FromDate <= today && year.ToDate >= today;
  const yearNotOpen = open ? undefined : { reading: year && { from: year.FromDate, to: year.ToDate } };
  if (JSON.stringify(yearNotOpen) !== JSON.stringify(binding.yearNotOpen)) await saveToBinding(state, binding, () => ({ yearNotOpen }));
  return { year, ...(yearNotOpen ? { yearNotOpen } : {}) };
}

/**
 * Sync ONE bound scope: read the year that covers `period`, or without one the current year
 * ({@link currentFinancialYear}), summing it as it arrives, and land it through the binding's
 * operation as the connection itself (#97).
 *
 * Idempotent and cheap on a no-op. The SIE payload is hashed as it is read, before anything is landed,
 * and an unchanged hash returns `changed: false` without a single `invoke` — which
 * matters because a sweep runs on a timer and most passes find books nobody has touched.
 */
export async function syncFortnoxScope(
  conn: FortnoxOpened,
  binding: FortnoxBinding,
  options: FortnoxPassOptions & {
    /**
     * On a summary binding this window lands in place of its whole year. A later pass without a period
     * lands that year whole again only if the binding reads it: the current year, or one within `years`.
     * For any other year, name the whole year.
     */
    period?: { from: string; to: string };
  },
): Promise<FortnoxSyncResult> {
  if (binding.kind !== undefined && binding.kind !== 'ledger') {
    throw new Error(`ledger sync cannot use Fortnox binding kind '${String(binding.kind)}'`);
  }
  const connectionId = conn.connection.id;
  ownerOf(connectionId, binding);
  const api = new FortnoxApi(apiConnection(conn), apiOptions(options));
  // #2422: a consent without `bookkeeping` answers every read 403; say so before reading.
  await noteConsent(conn.state, api, options);
  await requireFortnoxScopes(api, FORTNOX_LEDGER_SCOPES, 'a ledger binding');

  const nowMs = options.now?.() ?? Date.now();
  const years = await api.financialYears();
  // A caller back-filling names its own period; a recurring sync reads the current year.
  const { year: financialYear, ...note } = options.period
    ? { year: financialYearFor(years, options.period) }
    : await yearToRead(conn.state, binding, years, nowMs);
  if (!financialYear) {
    return {
      scopeId: binding.scopeId,
      changed: false,
      syncId: '',
      financialYearId: null,
      balances: 0,
      pages: 0,
      outOfRange: 0,
      ...note,
    };
  }

  const landing = await landSummaryYear(conn, binding, api, financialYear, binding.lastSync?.contentHash, options.period);
  const { contentHash, changed, balances } = landing;
  // Written only AFTER every page landed, so a failure mid-way leaves the cursor at the
  // previous hash and the next sweep retries the whole year rather than resuming into a
  // half-written ledger.
  if (changed) {
    const lastSync = { financialYearId: financialYear.Id, syncedAt: new Date(nowMs).toISOString(), contentHash, balances };
    await saveToBinding(conn.state, binding, (now) => {
      if (!options.period || yearsKept(binding) === 0) return { lastSync };
      // A named period may be part of its year, and a receiver puts it in that year's place. Forgetting
      // what the year was landed as has the next standing pass land the whole year again.
      const { [String(financialYear.Id)]: _replaced, ...yearSync } = now.yearSync ?? {};
      return { lastSync, yearSync };
    });
  }
  return {
    scopeId: binding.scopeId,
    changed,
    syncId: contentHash,
    financialYearId: financialYear.Id,
    balances,
    pages: landing.pages,
    outOfRange: landing.outOfRange,
    ...note,
  };
}

/** What reading one year, and landing it unless it was as `landed` says, came to. */
interface YearLanding {
  contentHash: string;
  changed: boolean;
  balances: number;
  pages: number;
  outOfRange: number;
}

/** Read one year and land its monthly sums, unless what lands is what `landed` names. */
async function landSummaryYear(
  conn: FortnoxOpened,
  binding: FortnoxBinding,
  api: FortnoxApi,
  financialYear: FortnoxFinancialYear,
  landed: string | undefined,
  named?: { from: string; to: string },
): Promise<YearLanding> {
  // Every calendar year the financial year touches, so a broken year lands whole. Whole calendar years,
  // not the financial year's own dates, because the window is in the sync's identity below: a calendar
  // year, and a first year begun mid-year, keep the id they have always landed under.
  const period = named ?? {
    from: `${financialYear.FromDate.slice(0, 4)}-01-01`,
    to: `${financialYear.ToDate.slice(0, 4)}-12-31`,
  };

  // Hashed and summed as it arrives, keeping only the sums: the file, or a parsed year, which is many
  // times the file, has no place in a worker that shares 128 MB (#4189). An unchanged year is summed
  // for nothing, which costs less than a second read of a changed one.
  const sum = ledgerSum(period);
  const reader = sieReader(sum.add);
  // The WINDOW is part of the sync's identity, not just the payload.
  //
  // What lands is `summarizeLedger(ledger, period)` — the payload filtered to the
  // window — so hashing the payload alone makes two genuinely different results share
  // an identity, and the skip below then drops the second one: an explicit back-fill over
  // a different window inside an already-synced year would be a silent no-op.
  //
  // Folding the window in fixes the second half too: `syncId` IS this hash, and it is
  // the consumer's idempotency key. Two windows that land different rows must never
  // present the same key to an upsert.
  const hash = await sieSha256(`${financialYear.Id}\n${period.from}\n${period.to}\n`);
  for await (const text of api.sieText(financialYear.Id)) {
    await hash.update(text);
    reader.push(text);
  }
  const contentHash = await hash.hex();
  const ledger = reader.end();
  const summary = sum.summary(ledger);
  const balances = summary.balances.length;
  if (landed === contentHash) return { contentHash, changed: false, balances, pages: 0, outOfRange: 0 };

  // The connection acting as itself (#97). Refuses a scope in another tenant or running
  // another vertical by construction, and the invoke below is gated on the connection's
  // own grant — the one `bindFortnoxScope` verified.
  const scope = await conn.scope(scopeIdSchema.parse(binding.scopeId));

  const pageCount = Math.max(1, Math.ceil(summary.balances.length / PAGE_SIZE));
  for (let page = 0; page < pageCount; page += 1) {
    const slice = summary.balances.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
    const payload = fortnoxLedgerPage.parse({
      syncId: contentHash,
      connectionId: conn.connection.id,
      company: { name: ledger.company, organizationNumber: ledger.organizationNumber },
      financialYear: {
        id: financialYear.Id,
        from: financialYear.FromDate,
        to: financialYear.ToDate,
      },
      page,
      pageCount,
      final: page === pageCount - 1,
      // The labels ride page 0 only: they are the same on every page, and repeating a
      // full chart of accounts across twenty pages is bytes through a clone pipe for
      // nothing.
      accounts: page === 0 ? summary.accounts : [],
      costCentres: page === 0 ? summary.costCentres : [],
      balances: slice,
    });
    await scope.invoke(binding.operation, payload);
  }
  return { contentHash, changed: true, balances, pages: pageCount, outOfRange: summary.outOfRange };
}

/** Read one year's file as it arrives: its identity, and the text itself only if `keep`. */
async function readSieYear(api: FortnoxApi, financialYearId: number, keep: boolean): Promise<{ contentHash: string; sie: string }> {
  const hash = await sieSha256(`sie\n${financialYearId}\n`);
  const blocks: string[] = [];
  for await (const text of api.sieText(financialYearId)) {
    await hash.update(text);
    if (keep) blocks.push(text);
  }
  return { contentHash: await hash.hex(), sie: blocks.join('') };
}

/** Read one year and land its whole file, unless it is as `landed` names. */
async function landSieYear(
  conn: FortnoxOpened,
  binding: FortnoxBinding,
  api: FortnoxApi,
  financialYear: FortnoxFinancialYear,
  landed: string | undefined,
): Promise<YearLanding> {
  let read = landed === undefined ? null : await readSieYear(api, financialYear.Id, false);
  const changed = read === null || read.contentHash !== landed;
  // The landing takes the file as one text. So a year that moved is read again, and held once; its
  // hash is taken again too, since this read is the one that lands.
  if (read === null || changed) read = await readSieYear(api, financialYear.Id, true);
  const { contentHash, sie } = read;
  if (changed) {
    // The file names its company (#FNAMN, #ORGNR), as the summary form reads it.
    const ledger = readSie4(sie);
    // The connection acting as itself (#97), gated on the grant the binding was seated with.
    const scope = await conn.scope(scopeIdSchema.parse(binding.scopeId));
    await scope.invoke(
      binding.operation,
      fortnoxSieFile.parse({
        syncId: contentHash,
        connectionId: conn.connection.id,
        company: { name: ledger.company, organizationNumber: ledger.organizationNumber },
        financialYear: { id: financialYear.Id, from: financialYear.FromDate, to: financialYear.ToDate },
        sie,
      }),
    );
  }
  return { contentHash, changed, balances: 0, pages: changed ? 1 : 0, outOfRange: 0 };
}

/** Sync ONE `form: 'sie'` binding: each year as its whole SIE4 file. See {@link syncYears}. */
export async function syncFortnoxSieFiles(
  conn: FortnoxOpened,
  binding: FortnoxBinding,
  options: FortnoxPassOptions & { period?: { from: string; to: string } },
): Promise<FortnoxYearsSynced> {
  return syncYears(conn, binding, options, landSieYear);
}

/** What one pass over the years a ledger binding keeps did. */
export interface FortnoxYearsSynced {
  synced: FortnoxSyncResult[];
  failed: { financialYearId: number; error: unknown }[];
  yearNotOpen?: FortnoxYearNotOpen;
}

/** How many years before the current one a ledger binding keeps. */
const yearsKept = (binding: FortnoxBinding): number => (binding.years === 'all' ? Infinity : (binding.years ?? 0));

/**
 * Sync ONE ledger binding that keeps years: land the current year if it changed, and bring one older
 * year up to date, each through `land`.
 *
 * One older year per pass, because a year is one large download and a pass runs on a timer. A
 * company's history therefore lands newest year first, a year a quarter of an hour, and after that
 * each older year is read once a day: a closed year rarely moves, but nothing stops it moving. A
 * year whose file has not changed, its `#GEN` and `#KSUMMA` records aside, lands nothing.
 *
 * Each year is written to the binding right after it lands, so a failure on one costs only that one,
 * and the years that did land are answered beside the ones that failed.
 */
async function syncYears(
  conn: FortnoxOpened,
  binding: FortnoxBinding,
  options: FortnoxPassOptions & { period?: { from: string; to: string } },
  land: (conn: FortnoxOpened, binding: FortnoxBinding, api: FortnoxApi, year: FortnoxFinancialYear, landed: string | undefined) => Promise<YearLanding>,
): Promise<FortnoxYearsSynced> {
  ownerOf(conn.connection.id, binding);
  const api = new FortnoxApi(apiConnection(conn), apiOptions(options));
  await noteConsent(conn.state, api, options);
  await requireFortnoxScopes(api, FORTNOX_LEDGER_SCOPES, 'a ledger binding');

  const nowMs = options.now?.() ?? Date.now();
  const years = await api.financialYears();
  const { year: current, ...note } = options.period
    ? { year: financialYearFor(years, options.period) }
    : await yearToRead(conn.state, binding, years, nowMs);
  if (!current) return { synced: [], failed: [], ...note };

  const held = (y: FortnoxFinancialYear) => binding.yearSync?.[String(y.Id)];
  // The last time a year was tried, landed or failed: a failed year waits its turn like a read one.
  const tried = (y: FortnoxFinancialYear) => {
    const read = held(y)?.syncedAt;
    const failed = binding.yearFailedAt?.[String(y.Id)];
    return read === undefined || (failed !== undefined && failed > read) ? failed : read;
  };
  // Never tried comes first, newest first (the sort is stable), because the recent years are the
  // ones a reader wants. After that, the one tried longest ago.
  const due = years
    .filter((y) => y.FromDate < current.FromDate)
    .sort((a, b) => (a.FromDate < b.FromDate ? 1 : -1))
    .slice(0, yearsKept(binding))
    .filter((y) => {
      const last = tried(y);
      return last === undefined || nowMs - Date.parse(last) >= OLDER_YEAR_REFRESH_MS;
    })
    .sort((a, b) => (tried(a) ?? '').localeCompare(tried(b) ?? ''));

  const synced: FortnoxSyncResult[] = [];
  const failed: { financialYearId: number; error: unknown }[] = [];
  for (const financialYear of [current, ...due.slice(0, 1)]) {
    try {
      const landing = await land(conn, binding, api, financialYear, held(financialYear)?.contentHash);
      const { contentHash, changed, balances } = landing;
      const syncedAt = new Date(nowMs).toISOString();
      const saved = await saveToBinding(conn.state, binding, (now) => {
        const { [String(financialYear.Id)]: _landed, ...stillFailed } = now.yearFailedAt ?? {};
        return {
          yearSync: { ...now.yearSync, [String(financialYear.Id)]: { syncedAt, contentHash } },
          yearFailedAt: Object.keys(stillFailed).length > 0 ? stillFailed : undefined,
          ...(financialYear === current ? { lastSync: { financialYearId: current.Id, syncedAt, contentHash, balances } } : {}),
        };
      });
      if (!saved) break;
      synced.push({
        scopeId: binding.scopeId,
        changed,
        syncId: contentHash,
        financialYearId: financialYear.Id,
        balances,
        pages: landing.pages,
        outOfRange: landing.outOfRange,
      });
    } catch (error) {
      failed.push({ financialYearId: financialYear.Id, error });
      // The current year is tried every pass anyway; an older one is put back in the queue.
      if (financialYear !== current) await markYearFailed(conn.state, binding, financialYear.Id, nowMs);
    }
  }
  return { synced, failed, ...note };
}

/**
 * Record that an older year failed, onto the binding as it stands ({@link saveToBinding}). The
 * year's error is already answered, so a failure to record it only means the year is tried again
 * next pass, as it was before this was recorded.
 */
async function markYearFailed(state: FortnoxConnectionState, binding: FortnoxBinding, financialYearId: number, nowMs: number) {
  try {
    await saveToBinding(state, binding, (now) => ({
      yearFailedAt: { ...now.yearFailedAt, [String(financialYearId)]: new Date(nowMs).toISOString() },
    }));
  } catch {
    // Answered above: the year's own error is in `failed`.
  }
}

/** What one invoice binding's pass did. */
export interface FortnoxInvoiceSyncResult {
  scopeId: string;
  /** Invoices landed this pass; 0 when nothing changed or the pass's budget was spent. */
  landed: number;
  /** Invoice files landed this pass. */
  files: number;
  /** Files stepped over, and why. Their invoice is asked about again when it next lands. */
  skipped?: { givenNumber: string; reason: string }[];
  /** Invoices newly held from payment this pass. */
  held: number;
  /** Decisions settled in Fortnox this pass. */
  written: number;
  /** True when changed invoices, queued files or waiting writes are left for a later pass. */
  pending: boolean;
  /** Every invoice still set aside after this pass (#3103), present when there is one: the pass is not a full success. */
  unreadable?: FortnoxUnreadableInvoice[];
}

/**
 * Sync ONE invoice binding (#2422): read the files earlier passes left, list the supplier invoices
 * changed since its cursor, read each one's rows, land them in one page through the binding's
 * operation as the connection, read the files the landing asked for, then write back what the
 * vertical says is waiting.
 *
 * Read-only toward Fortnox unless the binding declares `writeback`. Reads at most
 * `budget.details` times for invoices and files, oldest number first, and spends from the budget so
 * bindings sharing a pass share Fortnox's rate limit. The cursor is written only after the landing
 * succeeded, so a refused page is read again next pass.
 *
 * Files come after the cursor, because a file that cannot be read says nothing about the invoice:
 * the invoices keep landing, and the file stays queued and fails the scope's row by its number.
 *
 * An invoice that cannot be read is set aside and the rest land (#3103); the answer's `unreadable`
 * lists every one still waiting, and a sweep fails the scope's row with them. Anything else that goes
 * wrong is thrown, once the pass's parts have run.
 */
export async function syncFortnoxSupplierInvoices(
  conn: FortnoxOpened,
  binding: FortnoxBinding,
  options: FortnoxPassOptions & { budget?: { details: number } },
): Promise<FortnoxInvoiceSyncResult> {
  const { result, failure } = await supplierInvoicePass(conn, binding, options);
  if (failure) throw failure;
  return result;
}

/** One invoice pass: what it did, and the first thing that failed beside the invoices it set aside. */
interface InvoicePass {
  result: FortnoxInvoiceSyncResult;
  failure: Error | null;
  /** The set-aside invoices as the scope's row says them, or null when there are none. */
  setAside: FortnoxSaidFailure | null;
}

async function supplierInvoicePass(
  conn: FortnoxOpened,
  binding: FortnoxBinding,
  options: FortnoxPassOptions & { budget?: { details: number } },
): Promise<InvoicePass> {
  if (binding.kind !== 'supplier-invoice') {
    throw new Error(`supplier-invoice sync cannot use Fortnox binding kind '${String(binding.kind ?? 'ledger')}'`);
  }
  ownerOf(conn.connection.id, binding);
  const api = new FortnoxApi(apiConnection(conn), apiOptions(options));
  // #2422: without these nothing lands, so the binding fails saying so rather than on a 403. The
  // files' scopes are checked by the file half, because the invoices land without them.
  await noteConsent(conn.state, api, options);
  await requireFortnoxScopes(api, FORTNOX_INVOICE_SCOPES, 'a supplier-invoice binding');

  const nowMs = options.now?.() ?? Date.now();
  const expired = () => (options.now?.() ?? Date.now()) - nowMs >= INVOICE_PASS_DEADLINE_MS;
  const cursor = binding.invoiceSync;
  const budget = options.budget ?? { details: INVOICE_DETAILS_PER_PASS };
  const scopeRef = scopeIdSchema.parse(binding.scopeId);

  let companyRead: ReturnType<FortnoxApi['companyInformation']> | undefined;
  const company = () => (companyRead ??= api.companyInformation());
  const files = new InvoiceFiles(conn, binding.scopeId, scopeRef, api, budget, expired, binding.files);
  const setAside = new SetAsideInvoices(binding.unreadable, new Date(nowMs).toISOString());
  // False once the scope was unbound or bound again under this pass: the rest of it is not this pass's.
  let bound = true;
  const save = async (cursor: Pick<FortnoxBinding, 'invoiceSync'> = {}): Promise<boolean> => {
    bound = await saveToBinding(conn.state, binding, () => ({ ...cursor, files: files.held().files, unreadable: setAside.held().unreadable }));
    files.moved = false;
    setAside.moved = false;
    return bound;
  };
  // The queue goes first, so it never outgrows one pass's budget, and it is saved at once, so a
  // landing that throws below does not cost what was read. Its failures wait for the end.
  await files.drain();
  if (files.moved) await save();
  const done = (pass: Pick<FortnoxInvoiceSyncResult, 'landed' | 'held' | 'written' | 'pending'>): FortnoxInvoiceSyncResult => ({
    scopeId: binding.scopeId,
    landed: pass.landed,
    files: files.landed,
    ...(files.skipped.length > 0 ? { skipped: files.skipped } : {}),
    held: pass.held,
    written: pass.written,
    pending: pass.pending,
    // Of a binding that is gone, nothing is waiting any more.
    ...(bound ? setAside.held() : {}),
  });
  const gone = (landed: number): InvoicePass => ({ result: done({ landed, held: 0, written: 0, pending: false }), failure: null, setAside: null });
  if (!bound) return gone(0);

  // A pass's parts are independent: a landing that throws says nothing about a decision waiting to be
  // written, and an idle pass is when most decisions are. The first failure is thrown at the end.
  const landing = await landChangedInvoices(conn, binding, { api, company, files, setAside, budget, expired, nowMs, save })
    .catch((err: unknown): InvoiceLanding => ({ landed: 0, more: true, failure: asError(err) }));
  if (!bound) return gone(landing.landed);
  const writes = binding.writeback
    ? await writeBackInvoices(conn, binding, binding.writeback, { api, company, budget, expired, nowMs })
        .catch((err: unknown): InvoiceWrites => ({ held: 0, written: 0, more: true, failure: asError(err) }))
    : { held: 0, written: 0, more: false, failure: null };
  return {
    result: done({ landed: landing.landed, held: writes.held, written: writes.written, pending: landing.more || writes.more || files.queued > 0 }),
    failure: landing.failure ?? files.failed ?? writes.failure,
    setAside: setAside.failure(),
  };
}

const asError = (err: unknown): Error => (err instanceof Error ? err : new Error(String(err)));

/**
 * A read or a write-back that failed, with what the binding's tenant may be told about it (#3103,
 * #3452). The message is staff's: it carries Fortnox's own answer. `said` is built only from what
 * this connector names itself (the invoice number, the step, the field our schema could not read,
 * the HTTP status, Fortnox's numeric code), so the sweep's row can say why the binding did not land
 * without carrying a provider's text.
 */
class FortnoxSaidFailure extends Error {
  readonly said: string;
  constructor(message: string, said: string) {
    super(message);
    this.name = 'FortnoxSaidFailure';
    this.said = said;
  }
}

/** A field path our schema names: keys we declared and array indexes, never a key Fortnox chose. */
const SCHEMA_SEGMENT = /^[A-Za-z@][A-Za-z0-9]{0,63}$/;

/** The fields a refused parse names, the first three of them, or empty when it names none of ours. */
function unreadFields(err: z.ZodError): string {
  const fields = [...new Set(err.issues.map((i) => i.path.filter((p) => typeof p === 'number' || (typeof p === 'string' && SCHEMA_SEGMENT.test(p))).join('.')))]
    .filter((f) => f !== '');
  return fields.slice(0, 3).join(', ') + (fields.length > 3 ? ` and ${fields.length - 3} more` : '');
}

const unreadSaid = (givenNumber: string, fields: string): string =>
  `supplier invoice ${givenNumber} has a value this connector cannot read${fields ? ` in ${fields}` : ''}`;

/** What the tenant may read about a failed read of supplier invoice `givenNumber`, or null when it has nothing of ours to say. */
function invoiceReadSaid(givenNumber: string, err: unknown): string | null {
  if (err instanceof z.ZodError) return unreadSaid(givenNumber, unreadFields(err));
  if (err instanceof FortnoxApiError) return `Fortnox answered ${err.status} for supplier invoice ${givenNumber}`;
  return null;
}

/** `Fortnox answered 400 (code 2003576)`, from the status and the envelope's code alone, or null for a failure that is not Fortnox's. */
function fortnoxAnswered(err: unknown): string | null {
  if (!(err instanceof FortnoxApiError)) return null;
  const code = fortnoxErrorCode(err);
  return `Fortnox answered ${err.status}${code === null ? '' : ` (code ${code})`}`;
}

/** A write-back failure, staff's text and the tenant's line: `<what> <how>`, then why when Fortnox answered. */
function writeFailure(what: string, how: string, err: unknown): FortnoxSaidFailure {
  const answered = fortnoxAnswered(err);
  return new FortnoxSaidFailure(`${what} ${how}: ${asError(err).message}`, `${what} ${how}${answered === null ? '' : `: ${answered}`}`);
}

/** A failed read of one invoice as the pass throws it: staff's text, and the tenant's line when there is one. */
function invoiceReadFailure(givenNumber: string, err: unknown): Error {
  const text = `supplier invoice ${givenNumber}: ${asError(err).message}`;
  const said = invoiceReadSaid(givenNumber, err);
  return said === null ? new Error(text) : new FortnoxSaidFailure(text, said);
}

/** What asking Fortnox for one invoice came to. */
type InvoiceRead =
  | { invoice: FortnoxSupplierInvoicePage['invoices'][number] }
  /** Deleted between the list and the read: there is nothing to land. */
  | { gone: true }
  /** Fortnox answered with this invoice, and it holds a value this connector cannot read (#3103). */
  | { unreadable: string; error: Error }
  /** Says nothing about the invoice (an outage, a rate limit, a refused sign-in, an answer that is no invoice). */
  | { failed: Error };

async function readInvoice(api: FortnoxApi, givenNumber: string): Promise<InvoiceRead> {
  let read: FortnoxSupplierInvoice;
  try {
    read = await api.supplierInvoice(givenNumber);
  } catch (err) {
    if (err instanceof FortnoxApiError && err.status === 404) return { gone: true };
    // An answer without the invoice's own number, or that is no object at all (an issue at the root), is
    // not an invoice, so it says nothing about this one.
    if (err instanceof z.ZodError && !err.issues.some((i) => i.path.length === 0 || i.path[0] === 'GivenNumber')) {
      return { unreadable: unreadFields(err), error: invoiceReadFailure(givenNumber, err) };
    }
    return { failed: invoiceReadFailure(givenNumber, err) };
  }
  try {
    return { invoice: landedInvoice(read) };
  } catch (err) {
    // No request is made here, so whatever throws is the invoice's own. Only the rows' sums throw
    // something other than a refused parse.
    return { unreadable: err instanceof z.ZodError ? unreadFields(err) : 'SupplierInvoiceRows', error: invoiceReadFailure(givenNumber, err) };
  }
}

/** The invoices a binding has set aside (#3103), carried from the pass before and changed by this one. */
class SetAsideInvoices {
  private rows: FortnoxUnreadableInvoice[];
  /** Staff's text for the first one read this pass. */
  private error: string | null = null;
  /** True once the list differs from what the binding holds. */
  moved = false;

  constructor(
    held: readonly FortnoxUnreadableInvoice[] = [],
    private readonly at: string,
  ) {
    this.rows = [...held];
  }

  /** The binding's `unreadable` field: absent when nothing is set aside. */
  held(): { unreadable?: FortnoxUnreadableInvoice[] } {
    return this.rows.length > 0 ? { unreadable: this.rows } : {};
  }

  /** Set `givenNumber` aside, or note one more failed read of it. False when there is no room. */
  add(givenNumber: string, fields: string, error: Error): boolean {
    const before = this.rows.find((r) => r.givenNumber === givenNumber);
    if (!before && this.rows.length >= INVOICES_SET_ASIDE_MAX) return false;
    this.error ??= error.message;
    const row = { givenNumber, fields, firstFailedAt: before?.firstFailedAt ?? this.at, triedAt: this.at, attempts: (before?.attempts ?? 0) + 1 };
    this.rows = before ? this.rows.map((r) => (r === before ? row : r)) : [...this.rows, row];
    this.moved = true;
    return true;
  }

  /** It was read, or is gone from Fortnox. */
  settle(givenNumber: string): void {
    const left = this.rows.filter((r) => r.givenNumber !== givenNumber);
    if (left.length < this.rows.length) this.moved = true;
    this.rows = left;
  }

  /** Its retry met a failure that is not its own: it goes behind the others, so it cannot hold them back. */
  postpone(givenNumber: string): void {
    this.rows = this.rows.map((r) => (r.givenNumber === givenNumber ? { ...r, triedAt: this.at } : r));
    this.moved = true;
  }

  /** The numbers to try again, the longest-waiting first, less those the change list reads itself. */
  due(listed: readonly string[], limit: number): string[] {
    const reading = new Set(listed);
    return this.rows
      .filter((r) => !reading.has(r.givenNumber))
      .sort((a, b) => Date.parse(a.triedAt) - Date.parse(b.triedAt) || Number(a.givenNumber) - Number(b.givenNumber))
      .slice(0, Math.min(limit, INVOICE_RETRIES_PER_PASS))
      .map((r) => r.givenNumber);
  }

  /** Why the scope's row is not a success while any is set aside: each by number and field. */
  failure(): FortnoxSaidFailure | null {
    const [first] = this.rows;
    if (!first) return null;
    // The count leads, because a sweep row cuts a long line at its end.
    const said =
      this.rows.length === 1
        ? `${unreadSaid(first.givenNumber, first.fields)}; it is set aside and tried again`
        : `${this.rows.length} supplier invoices have a value this connector cannot read; they are set aside and tried again: ` +
          this.rows.map((r) => (r.fields ? `${r.givenNumber} (${r.fields})` : r.givenNumber)).join(', ');
    return new FortnoxSaidFailure(this.error === null ? said : `${said}. ${this.error}`, said);
  }
}

interface InvoiceLanding {
  landed: number;
  more: boolean;
  failure: Error | null;
}

/** Land what changed since the cursor and what was set aside before, then read the files the landing asked for. */
async function landChangedInvoices(
  conn: FortnoxOpened,
  binding: FortnoxBinding,
  pass: {
    api: FortnoxApi;
    company: () => ReturnType<FortnoxApi['companyInformation']>;
    files: InvoiceFiles;
    setAside: SetAsideInvoices;
    budget: { details: number };
    expired: () => boolean;
    nowMs: number;
    /** Write the cursor, when there is one, and the file queue. False when the binding is gone. */
    save: (cursor?: Pick<FortnoxBinding, 'invoiceSync'>) => Promise<boolean>;
  },
): Promise<InvoiceLanding> {
  const { api, company: companyOf, files, setAside, budget, expired, nowMs, save } = pass;
  const connectionId = conn.connection.id;
  if (budget.details <= 0 || expired()) return { landed: 0, more: true, failure: null };

  const cursor = binding.invoiceSync;
  const since = cursor ? (cursor.since === null ? null : Date.parse(cursor.since)) : firstPassSince(binding, nowMs);
  const through = cursor?.pending ? Number(cursor.pending.through) : -Infinity;
  const filter = since === null ? null : lastModifiedFilter(since - INVOICE_OVERLAP_MS);
  const changed = [...new Set(await api.supplierInvoicesModifiedSince(filter))]
    .filter((n) => Number(n) > through)
    .sort((a, b) => Number(a) - Number(b));
  const batch = changed.slice(0, budget.details);
  budget.details -= batch.length;

  // Read in number order. What was read lands and the cursor moves past it, so a failure costs the
  // pass the rest of its batch, never the progress already made. An invoice that cannot be read is
  // set aside (#3103): the cursor moves past it too, and the binding's own list, not the change list,
  // is what asks for it again. Any other failure (a 429 past its retries, a 5xx, a refused sign-in)
  // ends the reads naming the invoice, and the next pass starts from it.
  const invoices: FortnoxSupplierInvoicePage['invoices'] = [];
  let handled = 0;
  let failure: Error | null = null;
  /** Fortnox did not answer for an invoice, so nothing more is asked of it here. */
  let halted = false;
  for (const givenNumber of batch) {
    const read = await readInvoice(api, givenNumber);
    if ('failed' in read) {
      failure = read.failed;
      halted = true;
      break;
    }
    if ('unreadable' in read) {
      if (!setAside.add(givenNumber, read.unreadable, read.error)) {
        const full = `and ${INVOICES_SET_ASIDE_MAX} are set aside already, so the ones after it wait`;
        failure = new FortnoxSaidFailure(`${read.error.message}, ${full}`, `${unreadSaid(givenNumber, read.unreadable)}, ${full}`);
        break;
      }
    } else {
      setAside.settle(givenNumber);
      if ('invoice' in read) invoices.push(read.invoice);
    }
    handled += 1;
    // Checked after a read, so every pass makes progress however slow the list was.
    if (expired()) break;
  }

  // The set-aside ones last, with what the pass has left: they never hold back what changed. One the
  // change list still names is left to it, so no invoice is in the page twice.
  for (const givenNumber of halted ? [] : setAside.due(changed, budget.details)) {
    if (expired()) break;
    budget.details -= 1;
    const read = await readInvoice(api, givenNumber);
    if ('failed' in read) {
      setAside.postpone(givenNumber);
      failure ??= read.failed;
      break;
    }
    if ('unreadable' in read) {
      setAside.add(givenNumber, read.unreadable, read.error);
      continue;
    }
    setAside.settle(givenNumber);
    if ('invoice' in read) invoices.push(read.invoice);
  }
  const more = changed.length > handled;
  if (handled === 0 && !setAside.moved) return { landed: 0, more, failure };

  if (invoices.length > 0) {
    const company = await companyOf();
    const payload = fortnoxSupplierInvoicePage.parse({
      connectionId,
      company: { name: company.CompanyName, organizationNumber: company.OrganizationNumber },
      invoices,
    });
    // The connection acting as itself (#97), gated on the grant the binding was seated with.
    const scope = await conn.scope(scopeIdSchema.parse(binding.scopeId));
    files.ask(await scope.invoke(binding.operation, payload));
  }

  const startedAt = cursor?.pending?.startedAt ?? new Date(nowMs).toISOString();
  // A pass that only tried set-aside invoices read nothing from the change list, so its cursor stays.
  const saved = await save(
    handled === 0
      ? {}
      : {
          invoiceSync: {
            since: more ? (since === null ? null : new Date(since).toISOString()) : startedAt,
            syncedAt: new Date(nowMs).toISOString(),
            landed: invoices.length,
            ...(more ? { pending: { startedAt, through: batch[handled - 1]! } } : {}),
          },
        },
  );
  if (!saved) return { landed: invoices.length, more: false, failure: null };
  await files.drain();
  if (files.moved) await save();
  return { landed: invoices.length, more, failure };
}

interface InvoiceWrites {
  held: number;
  written: number;
  more: boolean;
  failure: Error | null;
}

/** What the connector remembers about a hold, per connection: `GivenNumber` is unique within a company. */
interface InvoiceHold {
  /** True when this connector set the block. A block it found is someone else's and stays. */
  ours: boolean;
  at: string;
  cleared?: string;
  /** The block was asked for and Fortnox has not answered yet, so it may or may not be set. */
  unconfirmed?: true;
  /** The invoice was approved before it could be held, so the API cannot block it. Not asked again. */
  approved?: true;
  /**
   * Fortnox refused the block in its own words (#3452): a company whose approval flow lets only the
   * current approver change an invoice, say. Not asked again while the note stands, because the next
   * pass would get the same answer. A settled decision clears it.
   */
  refused?: { status: number; code: number | null; at: string };
}

/**
 * An approval this connector gave an invoice, per connection, kept for the invoice's life: the
 * connector approves an invoice at most once (#3452). `unconfirmed` while Fortnox has not answered,
 * so it may or may not have been given.
 */
interface InvoiceApproval {
  at: string;
  /** The pass that wrote the note, so a pass drops only its own (connector state has no compare-and-set). */
  token?: string;
  unconfirmed?: true;
}

/** A refusal in Fortnox's own words: the request was read and not carried out. */
const statedRefusal = (err: unknown): boolean =>
  err instanceof FortnoxApiError && err.status >= 400 && err.status < 500 && err.status !== 429;

/**
 * Write what the vertical says is waiting: hold what is undecided, then settle the decisions.
 *
 * A decision's steps run in the order that fails safe. The block is cleared only after booking went
 * through, so an invoice that could not be booked stays unpaid, and the comment goes last because
 * the log is append-only. Every step reads first, so a pass cut off part-way repeats nothing.
 *
 * A company that requires approval before booking refuses the booking (`NEEDS_APPROVAL`), and once
 * approved an invoice's block can no longer be lifted over the API. There the board's decision is the
 * approval: the block is lifted first, while it still can be, then the invoice is approved and booked.
 * That order leaves nothing payable unblocked, because such a company cannot pay an unbooked invoice.
 * It approves an invoice at most once, and never one whose hold Fortnox refused in words it does not
 * know, which is what a company whose approval flow names its approvers answers (#3452).
 *
 * Only transient failures are retried here. A refusal in Fortnox's own words is not, because the next
 * pass would get the same answer and a person has to act: a decision's goes to the vertical at once,
 * and a hold's is remembered on the invoice's note and fails one pass, not every pass (#3452).
 */
async function writeBackInvoices(
  conn: FortnoxOpened,
  binding: FortnoxBinding,
  operations: FortnoxInvoiceWritebackOperations,
  pass: {
    api: FortnoxApi;
    company: () => ReturnType<FortnoxApi['companyInformation']>;
    budget: { details: number };
    expired: () => boolean;
    nowMs: number;
  },
): Promise<InvoiceWrites> {
  const { api, budget, expired, nowMs } = pass;
  const connectionId = conn.connection.id;
  const state = conn.state;
  // A pass with no budget left for one write asks nothing of Fortnox, not even who the company is.
  if (budget.details < INVOICE_HOLD_CALLS || expired()) return { held: 0, written: 0, more: true, failure: null };
  const scope = await conn.scope(scopeIdSchema.parse(binding.scopeId));
  const company = await pass.company();
  const waiting = fortnoxInvoiceWriteback.parse(
    await scope.invoke(operations.read, {
      connectionId,
      company: { name: company.CompanyName, organizationNumber: company.OrganizationNumber },
    }),
  );
  const at = new Date(nowMs).toISOString();
  const out: InvoiceWrites = { held: 0, written: 0, more: false, failure: null };

  for (const { givenNumber } of waiting.hold) {
    const key = invoiceHoldKey(givenNumber);
    // A released hold does not count: an invoice can come back to the queue, and then it is held again.
    const known = (await state.get(key)) as InvoiceHold | null | undefined;
    const live = known && !known.cleared ? known : null;
    // Only a block this connector saw set is left alone. Someone else's is looked at again, because
    // lifting it would leave the undecided invoice payable, and so is one Fortnox never confirmed.
    if ((live?.ours && !live.unconfirmed) || live?.approved || live?.refused) continue;
    if (budget.details < INVOICE_HOLD_CALLS || expired()) {
      out.more = true;
      break;
    }
    budget.details -= INVOICE_HOLD_CALLS;
    let asked = false;
    try {
      if ((await api.supplierInvoice(givenNumber)).DisablePaymentFile) {
        // Blocked already: ours when our unconfirmed write went through, someone else's otherwise.
        if (!live || live.unconfirmed) {
          await state.put(key, { ours: !!live?.ours, at: live?.at ?? at } satisfies InvoiceHold);
        }
        continue;
      }
      // Remembered before the write: a pass that dies between them must not leave a block nobody
      // knows is ours, which no approval would ever clear and which keeps a good invoice unpaid.
      await state.put(key, { ours: true, at, unconfirmed: true } satisfies InvoiceHold);
      asked = true;
      await api.setSupplierInvoicePaymentBlock(givenNumber, true);
      await state.put(key, { ours: true, at } satisfies InvoiceHold);
      out.held += 1;
    } catch (err) {
      // Only a stated refusal says the block was not set. Any other failure may have set it, so the
      // note stays unconfirmed and the next pass reads the invoice to find out.
      if (fortnoxErrorCode(err) === APPROVED_LOCKED) {
        // Approved before it could be held: asking again gets the same answer every pass.
        await state.put(key, { ours: false, at, approved: true } satisfies InvoiceHold);
        out.failure ??= new FortnoxSaidFailure(
          `hold of supplier invoice ${givenNumber}: it was approved in Fortnox before it could be held, ` +
            `so it cannot be blocked over the API. Block it in Fortnox if it must wait for the decision. ${asError(err).message}`,
          `supplier invoice ${givenNumber} was approved in Fortnox before it could be held: ${fortnoxAnswered(err)}`,
        );
        continue;
      }
      if (asked && statedRefusal(err) && err instanceof FortnoxApiError) {
        // Refused in Fortnox's words, so the block was not set and asking again gets the same answer:
        // remembered, and failed for once (#3452), rather than asked and failed on every pass.
        const refused = { status: err.status, code: fortnoxErrorCode(err), at };
        await state.put(key, { ours: false, at, refused } satisfies InvoiceHold);
        out.failure ??= writeFailure(`hold of supplier invoice ${givenNumber}`, 'was refused, and is not asked again until the invoice is decided', err);
        continue;
      }
      out.failure ??= writeFailure(`hold of supplier invoice ${givenNumber}`, 'failed', err);
    }
  }

  for (const decision of waiting.decisions) {
    if (budget.details < INVOICE_DECISION_CALLS || expired()) {
      out.more = true;
      break;
    }
    budget.details -= INVOICE_DECISION_CALLS;
    const tries = invoiceWriteKey(decision.key);
    const progress: DecisionProgress = { step: 'the read' };
    try {
      await settleInvoiceDecision(state, api, decision, at, progress);
      progress.step = 'the receipt';
      await scope.invoke(operations.record, fortnoxInvoiceWritebackReceipt.parse({ key: decision.key, status: 'done', error: null }));
      await state.put(tries, null);
      await forgetRefusedHold(state, decision.givenNumber, at);
      out.written += 1;
    } catch (err) {
      const error = asError(err);
      const attempts = (((await state.get(tries)) as { attempts?: number } | null | undefined)?.attempts ?? 0) + 1;
      // The step says how far the decision got (#3452): a refused second booking reads apart from a
      // first booking that was refused for another reason.
      out.failure ??= writeFailure(`write-back of supplier invoice ${decision.givenNumber}`, `failed at ${progress.step}`, err);
      if (statedRefusal(err) || attempts >= INVOICE_WRITE_ATTEMPTS) {
        try {
          await scope.invoke(operations.record, fortnoxInvoiceWritebackReceipt.parse({ key: decision.key, status: 'failed', error: error.message }));
          await state.put(tries, null);
          await forgetRefusedHold(state, decision.givenNumber, at);
          continue;
        } catch {
          // The receipt did not land, so the vertical still lists the decision: the next pass tries
          // again, and this pass goes on to the rest. The first failure is already the one reported.
        }
      }
      await state.put(tries, { attempts, lastError: error.message });
    }
  }
  return out;
}

/** The step a decision has reached, for the failure that stops it. */
interface DecisionProgress {
  step: 'the read' | 'the booking' | 'the release' | 'the approval' | 'the booking after approval' | 'the comment' | 'the receipt';
}

/**
 * A settled decision ends what a refused hold remembered, so an invoice that comes back to the queue
 * is asked about again. A note for any other hold stays: whether to lift that block is the release's.
 */
async function forgetRefusedHold(state: FortnoxConnectionState, givenNumber: string, at: string): Promise<void> {
  const key = invoiceHoldKey(givenNumber);
  const hold = (await state.get(key)) as InvoiceHold | null | undefined;
  if (hold?.refused && !hold.cleared) await state.put(key, { ...hold, cleared: at } satisfies InvoiceHold);
}

/**
 * Whether the connector may approve an invoice whose booking `NEEDS_APPROVAL`. Throws, in Fortnox's
 * answer, where it may not, so the decision fails at once and the invoice stays unbooked and held.
 *
 * Approval is accounting data in the name of the connection's user (#3452), so it is given at most
 * once per invoice. A booking that still needs approval after it means the company's routine wants
 * more approvers than one, or that the approval's answer was lost and it may have gone through:
 * either way the rest is for the company's approvers in Fortnox. And where Fortnox refused to let the
 * connector hold the invoice in words it does not know, as a company whose approval flow names who
 * approves does ("Endast aktuell attestant …"), approving is left to those approvers from the start.
 */
async function mayApprove(state: FortnoxConnectionState, givenNumber: string, err: FortnoxApiError): Promise<void> {
  const refuse = (why: string): never => {
    throw new FortnoxApiError(
      `supplier invoice ${givenNumber} needs approval in Fortnox, and ${why}. Approve it in Fortnox, ` +
        `then write the decision again: ${err.message}`,
      err.status,
      err.body,
    );
  };
  const approval = (await state.get(invoiceApprovalKey(givenNumber))) as InvoiceApproval | null | undefined;
  if (approval) {
    refuse(
      `this connection ${approval.unconfirmed ? 'may have asked to approve it' : 'approved it'} at ${approval.at}: ` +
        `the connector does not approve an invoice twice`,
    );
  }
  const hold = (await state.get(invoiceHoldKey(givenNumber))) as InvoiceHold | null | undefined;
  if (hold?.refused) {
    const code = hold.refused.code === null ? '' : ` (code ${hold.refused.code})`;
    refuse(
      `Fortnox refused to let this connection hold it (${hold.refused.status}${code}), as it does where ` +
        `an approval flow names who approves: the connector does not approve on their behalf`,
    );
  }
}

/** Bring Fortnox to what one decision says. Safe to repeat: every step looks before it writes. */
async function settleInvoiceDecision(
  state: FortnoxConnectionState,
  api: FortnoxApi,
  decision: FortnoxInvoiceWriteback['decisions'][number],
  at: string,
  progress: DecisionProgress,
): Promise<void> {
  const { givenNumber, book, release, comment } = decision;
  progress.step = 'the read';
  const invoice = await api.supplierInvoice(givenNumber);
  const key = invoiceHoldKey(givenNumber);
  /** Lift the block this binding set, once. */
  const releaseHold = async (): Promise<void> => {
    const hold = (await state.get(key)) as InvoiceHold | null | undefined;
    if (!hold?.ours || hold.cleared) return;
    progress.step = 'the release';
    if (invoice.DisablePaymentFile) {
      try {
        await api.setSupplierInvoicePaymentBlock(givenNumber, false);
      } catch (err) {
        if (fortnoxErrorCode(err) !== APPROVED_LOCKED || !(err instanceof FortnoxApiError)) throw err;
        throw new FortnoxApiError(
          `supplier invoice ${givenNumber} was approved in Fortnox before the decision was written back, ` +
            `so its payment block can be lifted only in Fortnox: ${err.message}`,
          err.status,
          err.body,
        );
      }
    }
    await state.put(key, { ...hold, cleared: at } satisfies InvoiceHold);
  };

  let released = false;
  if (book && !invoice.Booked) {
    try {
      progress.step = 'the booking';
      await api.bookSupplierInvoice(givenNumber);
    } catch (err) {
      if (fortnoxErrorCode(err) !== NEEDS_APPROVAL || !(err instanceof FortnoxApiError)) throw err;
      progress.step = 'the approval';
      await mayApprove(state, givenNumber, err);
      // The decision is the approval. Lift the block before approving, because approval locks it.
      if (release) await releaseHold();
      released = true;
      progress.step = 'the approval';
      const approvalKey = invoiceApprovalKey(givenNumber);
      // Remembered before the call: an approval whose answer is lost may have been given (#3452).
      const token = ulid();
      await state.put(approvalKey, { at, token, unconfirmed: true } satisfies InvoiceApproval);
      try {
        await api.approveSupplierInvoice(givenNumber);
      } catch (approvalErr) {
        // Refused in Fortnox's words, so this pass approved nothing, and a later decision may ask
        // again. Only this pass's note is dropped: another pass past the lease may have approved the
        // invoice and written its own, and that record must stay.
        if (statedRefusal(approvalErr)) {
          const note = (await state.get(approvalKey)) as InvoiceApproval | null | undefined;
          if (note?.token === token) await state.put(approvalKey, null);
        }
        throw approvalErr;
      }
      await state.put(approvalKey, { at, token } satisfies InvoiceApproval);
      progress.step = 'the booking after approval';
      await api.bookSupplierInvoice(givenNumber);
    }
  }
  if (release && !released) await releaseHold();
  progress.step = 'the comment';
  if (comment !== null && !(await api.supplierInvoiceComments(givenNumber)).includes(comment)) {
    await api.addSupplierInvoiceComment(givenNumber, comment);
  }
}

/** Where an invoice binding's first pass starts: a number of days back, or `null` for everything. */
const firstPassSince = (binding: FortnoxBinding, nowMs: number): number | null =>
  binding.firstPass === 'all' ? null : nowMs - (binding.firstPass ?? INVOICE_FIRST_LOOKBACK_DAYS) * 86_400_000;

const triedKey = (entry: FortnoxInvoiceFileEntry): string =>
  JSON.stringify([entry.givenNumber, entry.entity.entityType, entry.entity.entityId]);

/**
 * The invoice files one pass reads: the queue the binding carries, plus what the landing asks for.
 *
 * Each queued invoice costs its connections plus one read per file. A failure names the invoice and
 * moves it to the back, so one file that cannot be read does not stop the others. A refusal stops
 * them all: it is the company's consent, and every other file would answer the same.
 */
class InvoiceFiles {
  private queue: FortnoxInvoiceFileEntry[];
  private attachments: Awaited<ReturnType<FortnoxOpened['attachments']>> | undefined;
  private failure: Error | null = null;
  /** The company's consent refused a read, so the rest of the pass asks nothing more. */
  private refused = false;
  /**
   * What failed this pass, by invoice and entity, so the drain after the landing does not read it
   * again. A landing that names another entity for the invoice is a new request, and is read.
   */
  private readonly tried = new Set<string>();
  /** Files landed so far this pass. */
  landed = 0;
  readonly skipped: { givenNumber: string; reason: string }[] = [];
  /** True once the queue differs from what the binding holds. */
  moved = false;

  constructor(
    private readonly conn: FortnoxOpened,
    private readonly scopeId: string,
    private readonly scopeRef: ScopeId,
    private readonly api: FortnoxApi,
    private readonly budget: { details: number },
    private readonly expired: () => boolean,
    held: readonly FortnoxInvoiceFileEntry[] = [],
  ) {
    this.queue = [...held];
  }

  get queued(): number {
    return this.queue.length;
  }

  /** The binding's `files` field: absent when nothing is queued. */
  held(): { files?: FortnoxInvoiceFileEntry[] } {
    return this.queue.length > 0 ? { files: this.queue } : {};
  }

  /** Queue what a landing asked for. Re-asking for a queued invoice takes its newer entity. */
  ask(answer: unknown): void {
    const asked = fortnoxSupplierInvoiceLandingAnswer.safeParse(answer);
    if (!asked.success) return;
    for (const { givenNumber, entity } of asked.data.files ?? []) {
      const entry: FortnoxInvoiceFileEntry = { givenNumber, entity };
      const at = this.queue.findIndex((e) => e.givenNumber === givenNumber);
      if (at >= 0) this.queue[at] = { ...this.queue[at]!, entity };
      else this.queue.push(entry);
      this.moved = true;
    }
  }

  /** Read what the budget and the deadline allow. */
  async drain(): Promise<void> {
    const failed: FortnoxInvoiceFileEntry[] = [];
    // #2422: a consent the mint says lacks the file scopes would refuse every read; stop before the
    // first, so the row says "needs re-consent" and the connection's health is not written as a 403.
    if (!this.refused && this.queue.length > 0) {
      const missing = await this.api.lacks(FORTNOX_INVOICE_FILE_SCOPES);
      if (missing.length > 0) {
        this.refused = true;
        this.failure = new FortnoxConsentShortfall(missing, "an invoice's files");
      }
    }
    while (!this.refused && this.budget.details >= INVOICE_FILE_READS && !this.expired()) {
      const at = this.queue.findIndex((e) => !this.tried.has(triedKey(e)));
      if (at < 0) break;
      const [entry] = this.queue.splice(at, 1) as [FortnoxInvoiceFileEntry];
      this.moved = true;
      try {
        if (!(await this.read(entry))) {
          // The budget or the deadline ran out between its files: it stays first, and what it
          // landed is recorded, so the next pass reads only the rest.
          this.queue.unshift(entry);
          break;
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (err instanceof FortnoxApiError && err.refused) {
          this.queue.unshift(entry);
          this.refused = true;
          this.failure = new Error(
            `invoice files: Fortnox refused the read (${message}). The company's consent must cover ` +
              `the connectfile and archive scopes; connect the company again (Re-consent).`,
          );
          break;
        }
        this.tried.add(triedKey(entry));
        entry.attempts = (entry.attempts ?? 0) + 1;
        // The last try is reported as a skip, so the pass that drops the file says which and why.
        if (entry.attempts >= INVOICE_FILE_ATTEMPTS) {
          this.skipped.push({ givenNumber: entry.givenNumber, reason: `its file failed ${entry.attempts} passes: ${message}` });
        } else {
          failed.push(entry);
          this.failure ??= new Error(`file of supplier invoice ${entry.givenNumber}: ${message}`);
        }
      }
    }
    this.queue.push(...failed);
  }

  /** Land an invoice's files not yet landed on its entity. False when the pass ran out first. */
  private async read(entry: FortnoxInvoiceFileEntry): Promise<boolean> {
    this.budget.details -= 1;
    const connected = await this.api.supplierInvoiceFiles(entry.givenNumber);
    const key = filesLandedKey(this.scopeId, entry.givenNumber);
    const held = (await this.conn.state.get(key)) as FortnoxInvoiceFilesLanded | null | undefined;
    const sameEntity = held?.entity.entityType === entry.entity.entityType && held.entity.entityId === entry.entity.entityId;
    let landed = sameEntity ? held.fileIds : [];
    for (const file of connected) {
      if (landed.includes(file.FileId)) continue;
      if (this.budget.details < 1 || this.expired()) return false;
      this.budget.details -= 1;
      await this.land(entry, file);
      landed = [...landed, file.FileId];
      await this.conn.state.put(key, { entity: entry.entity, fileIds: landed } satisfies FortnoxInvoiceFilesLanded);
    }
    return true;
  }

  /** Set once a deployment answered 501 to a stream: the rest of the pass reads whole, as before #4471. */
  private streamRefused = false;

  private async land(entry: FortnoxInvoiceFileEntry, file: FortnoxSupplierInvoiceFile): Promise<void> {
    const name = file.Name || `supplier-invoice-${entry.givenNumber}`;
    let read: Awaited<ReturnType<FortnoxApi['openArchiveFile']>>;
    try {
      read = await this.api.openArchiveFile(file.FileId, INVOICE_FILE_MAX_BYTES, this.streamRefused ? Infinity : INVOICE_FILE_STREAM_FROM);
    } catch (err) {
      if (!(err instanceof FortnoxApiError && err.status === 404)) throw err;
      this.skipped.push({ givenNumber: entry.givenNumber, reason: `${name} is gone from the archive` });
      return;
    }
    if (read.kind === 'tooLarge') {
      this.skipped.push({ givenNumber: entry.givenNumber, reason: `${name} is ${read.size} bytes, over ${INVOICE_FILE_MAX_BYTES}` });
      return;
    }
    this.attachments ??= await this.conn.attachments(this.scopeRef);
    const upload = (body: Uint8Array | SizedByteStream, contentType: string | null) =>
      this.attachments!.upload({
        entity: entry.entity,
        filename: name,
        contentType: fileType(name, contentType),
        visibility: 'internal',
        body,
      });
    if (read.kind === 'bytes') {
      await upload(read.bytes, read.contentType);
    } else {
      try {
        await upload(read.body, read.contentType);
      } catch (err) {
        if (!needsRedeploy(err)) throw err;
        // A deployment that predates the streamed route stored nothing, and the stream may be spent:
        // fetch the file again for the buffered route, which every deployment has.
        this.streamRefused = true;
        try {
          await read.body.stream.getReader().cancel();
        } catch {
          // The upload took the reader already (a locked stream throws here) and has cancelled it.
        }
        const again = await this.api.archiveFile(file.FileId, INVOICE_FILE_MAX_BYTES);
        if (again.tooLarge !== undefined) {
          this.skipped.push({ givenNumber: entry.givenNumber, reason: `${name} is ${again.tooLarge} bytes, over ${INVOICE_FILE_MAX_BYTES}` });
          return;
        }
        await upload(again.bytes, again.contentType);
      }
    }
    this.landed += 1;
  }

  /** The first file that could not be read this pass, or the refusal that stopped them. */
  get failed(): Error | null {
    return this.failure;
  }
}

/** One Fortnox invoice as the page carries it, parsed here so a bad one is named by number. */
const landedInvoice = (invoice: FortnoxSupplierInvoice): FortnoxSupplierInvoicePage['invoices'][number] =>
  fortnoxSupplierInvoicePage.shape.invoices.element.parse({
    givenNumber: invoice.GivenNumber,
    supplierNumber: invoice.SupplierNumber,
    supplierName: invoice.SupplierName,
    invoiceNumber: invoice.InvoiceNumber,
    invoiceDate: invoice.InvoiceDate,
    dueDate: invoice.DueDate,
    total: { amount: invoice.Total, currency: invoice.Currency },
    ...(invoice.Balance === null ? {} : { balance: { amount: invoice.Balance, currency: invoice.Currency } }),
    ...(invoice.VAT === null ? {} : { vat: { amount: invoice.VAT, currency: invoice.Currency } }),
    ocr: invoice.OCR || null,
    booked: invoice.Booked,
    cancelled: invoice.Cancelled,
    credit: invoice.Credit,
    paymentPending: invoice.PaymentPending,
    comments: invoice.Comments || null,
    commentLog: invoice.CommentLog.map((c) => ({ comment: c.Comment, createdAt: c.CreatedAt || null, userName: c.UserName || null })),
    voucher:
      invoice.VoucherNumber === null || invoice.VoucherNumber === '0'
        ? null
        : { series: invoice.VoucherSeries || null, number: Number(invoice.VoucherNumber), year: invoice.VoucherYear === null ? null : Number(invoice.VoucherYear) },
    project: invoice.Project || null,
    costCentre: invoice.CostCenter || null,
    rows: invoice.SupplierInvoiceRows.map((row) => ({
      account: row.Account,
      accountDescription: row.AccountDescription || null,
      costCentre: row.CostCenter || null,
      project: row.Project || null,
      transactionInformation: row.TransactionInformation || null,
      amount: { amount: addDecimal(row.Debit, mulDecimal('-1', row.Credit)), currency: 'SEK' },
    })),
  });

/** What one sweep pass over a connection did. */
export interface FortnoxSweepResult {
  found: number;
  /** Ledger bindings whose books changed and landed. */
  synced: FortnoxSyncResult[];
  /** Invoice bindings that landed invoices or files, wrote back, or left work for a later pass. */
  invoices: FortnoxInvoiceSyncResult[];
  unchanged: number;
  /**
   * What the connection's sweep row says beside `ok`, in this connector's own words: that a company has
   * no financial year open for today.
   */
  notes?: { scopeId: string; said: string }[];
  /**
   * The ledger bindings whose company has no financial year open for today, beside where each is counted
   * above: an `unchanged` one named here is reading the year that ended, or none. Absent when there is none.
   */
  yearNotOpen?: ({ scopeId: string } & FortnoxYearNotOpen)[];
  /**
   * One per failed binding. An invoice binding with an invoice set aside is here on every pass, beside
   * its entry in `invoices` when the rest landed. `error` is staff's; `said`, when present, is what the binding's tenant may read about it (#3103).
   */
  failed: { scopeId: string; error: string; said?: string }[];
  /** Bindings another poll was polling (#2672): skipped this pass, never failed; the next pass polls them. */
  busy: string[];
}

/**
 * How long a binding's poll lease lasts (#2672): the invoice pass's deadline and a margin, so a
 * poll that crashed holds no binding past it.
 */
const POLL_LEASE_MS = INVOICE_PASS_DEADLINE_MS + 60_000;
const leaseKey = (scope: string): string => `fortnox:lease:${scope}`;
type FortnoxPollLease = { token: string; until: string };

/**
 * Take a binding's poll lease, so a pass and a poll asked for on request do not poll one binding at
 * once (#2672). Null when a live lease is another's. Best effort: connector state has no
 * compare-and-set, so the take is a write and a read back of its token, and two takers that
 * interleave within those few milliseconds can both hold it.
 */
async function takePollLease(state: FortnoxConnectionState, scopeId: string, nowMs: number): Promise<string | null> {
  const key = leaseKey(scopeId);
  const held = (await state.get(key)) as FortnoxPollLease | null | undefined;
  if (held && Date.parse(held.until) > nowMs) return null;
  const token = ulid();
  await state.put(key, { token, until: new Date(nowMs + POLL_LEASE_MS).toISOString() } satisfies FortnoxPollLease);
  const after = (await state.get(key)) as FortnoxPollLease | null | undefined;
  return after?.token === token ? token : null;
}

/**
 * `fetch`, renewing the lease while the poll still asks Fortnox, so a slow poll (the ledger has no
 * deadline of its own) keeps it. Every request is a step boundary; a lease another poll took over is
 * left alone. A body read is not a boundary: one that streams longer than the lease can outlive it.
 * Best effort, as the release: a renewal that fails leaves the lease to expire, never the request.
 */
function leaseRenewing(state: FortnoxConnectionState, scopeId: string, token: string, fetch: FetchLike, now: () => number): FetchLike {
  let renewedAt = now();
  const renew = async (at: number) => {
    const held = (await state.get(leaseKey(scopeId))) as FortnoxPollLease | null | undefined;
    if (held?.token === token) await state.put(leaseKey(scopeId), { token, until: new Date(at + POLL_LEASE_MS).toISOString() } satisfies FortnoxPollLease);
  };
  return async (input, init) => {
    if (now() - renewedAt >= POLL_LEASE_MS / 3) {
      renewedAt = now();
      await renew(renewedAt).catch(() => undefined);
    }
    return fetch(input, init);
  };
}

/** Give the lease back, unless it expired and another poll took it over. */
async function releasePollLease(state: FortnoxConnectionState, scopeId: string, token: string): Promise<void> {
  const key = leaseKey(scopeId);
  const held = (await state.get(key)) as FortnoxPollLease | null | undefined;
  if (held?.token === token) await state.put(key, null);
}

/**
 * Poll Fortnox for every scope this connection is bound to, or (`scopeId`) for one: the body of a
 * contract `sweep` call (#3377), which the platform makes once per bound scope, handing each call of
 * one scheduled pass the same budget and rate window. A ledger binding syncs its year of books
 * ({@link syncFortnoxScope}); an invoice binding lands the supplier invoices changed since its
 * cursor ({@link syncFortnoxSupplierInvoices}). The name predates invoices and is kept.
 *
 * A timer calls this; it holds no timer itself. That keeps the trigger a deployment
 * concern (`startPlatformSweeper` on node, `definePlatformSweeperDO`'s alarm on
 * Cloudflare) and this a plain, testable function.
 *
 * Robust the way a poller must be: an unchanged year is skipped without landing
 * anything, and a failure on one scope is recorded and stepped over rather than sinking
 * the pass — one vertical's missing grant must not stop another tenant's books syncing.
 */
export async function sweepFortnoxLedger(
  door: FortnoxConnectionDoor,
  options: FortnoxPassOptions & {
    /**
     * On a summary binding this window lands in place of its whole year. A later pass without a period
     * lands that year whole again only if the binding reads it: the current year, or one within `years`.
     * For any other year, name the whole year.
     */
    period?: { from: string; to: string };
    /** Poll only this scope's bindings (#2672): the same pass, budget and deadline, for one scope. */
    scopeId?: string;
    /**
     * The invoice budget this pass spends from, when it is one part of a larger pass (#3377): a pass
     * over every binding made as one call per bound scope hands each call the same budget, with the
     * same `rateWindow`, so together they spend what one pass spent. Absent, the pass has its own.
     */
    budget?: { details: number };
  },
): Promise<FortnoxSweepResult> {
  const connectionId = door.connectionId;
  const state = door.state;
  const rows = await state.list(options.scopeId === undefined ? BINDING_PREFIX : bindingKey(options.scopeId));
  const result: FortnoxSweepResult = { found: 0, synced: [], invoices: [], unchanged: 0, failed: [], busy: [] };
  // One budget and one rate window per pass: every binding on this connection reads the same company.
  const budget = options.budget ?? { details: INVOICE_DETAILS_PER_PASS };
  const pass = { ...options, rateWindow: options.rateWindow ?? [] };
  const clock = () => options.now?.() ?? Date.now();
  const noteYear = (scopeId: string, note: FortnoxYearNotOpen | undefined) => {
    if (!note) return;
    (result.yearNotOpen ??= []).push({ scopeId, ...note });
    (result.notes ??= []).push({ scopeId, said: yearNotOpenSaid(note) });
  };

  for (const { value } of rows) {
    // A tombstoned binding (`unbindFortnoxScope`) — present as a row, not a target.
    if (value === null || typeof value !== 'object') continue;
    const binding = value as FortnoxBinding;
    result.found += 1;
    if (binding.kind !== undefined && binding.kind !== 'ledger' && binding.kind !== 'supplier-invoice') {
      result.failed.push({ scopeId: binding.scopeId, error: `unknown Fortnox binding kind '${String(binding.kind)}'; upgrade this platform before polling this binding` });
      continue;
    }
    // The same for the form, so a file binding is never polled as sums of a shape its landing refuses.
    if (binding.form !== undefined && binding.form !== 'summary' && binding.form !== 'sie') {
      result.failed.push({ scopeId: binding.scopeId, error: `unknown Fortnox ledger form '${String(binding.form)}'; upgrade this platform before polling this binding` });
      continue;
    }
    let lease: string | null = null;
    try {
      lease = await takePollLease(state, binding.scopeId, clock());
      if (lease === null) {
        result.busy.push(binding.scopeId);
        continue;
      }
      // The company the binding records (#2316) and its owner (#3410); the door opens only this
      // connection there, so the credential that reads and the identity that lands are one.
      const opened = await door.open({
        tenantId: binding.tenantId,
        vertical: binding.vertical,
        externalAccountRef: binding.externalAccountRef ?? null,
        ownerScopeId: ownerOf(connectionId, binding),
      });
      const leased: FortnoxOpened = { ...opened, fetch: leaseRenewing(state, binding.scopeId, lease, opened.fetch, clock) };
      if (binding.kind === 'supplier-invoice') {
        const { result: r, failure, setAside } = await supplierInvoicePass(leased, binding, { ...pass, budget });
        // One failure for the binding, whatever it holds: a sweep row counts failures as bindings.
        const why = [failure, setAside].filter((e) => e !== null);
        if (why.length > 0) {
          const said = why.flatMap((e) => (e instanceof FortnoxSaidFailure ? [e.said] : []));
          result.failed.push({ scopeId: binding.scopeId, error: why.map((e) => e.message).join('; '), ...(said.length > 0 ? { said: said.join('; ') } : {}) });
        }
        if (failure) continue;
        if (r.landed > 0 || r.files > 0 || r.held > 0 || r.written > 0 || r.skipped || r.pending) result.invoices.push(r);
        else if (!setAside) result.unchanged += 1;
        continue;
      }
      // A pass that names its period back-fills that one year, as a summary always has.
      if (binding.form === 'sie' || (yearsKept(binding) > 0 && !options.period)) {
        const { synced, failed, yearNotOpen } = await syncYears(leased, binding, pass, binding.form === 'sie' ? landSieYear : landSummaryYear);
        noteYear(binding.scopeId, yearNotOpen);
        const landed = synced.filter((r) => r.changed);
        result.synced.push(...landed);
        for (const f of failed) {
          result.failed.push({
            scopeId: binding.scopeId,
            error: `financial year ${f.financialYearId}: ${f.error instanceof Error ? f.error.message : String(f.error)}`,
          });
        }
        if (landed.length === 0 && failed.length === 0) result.unchanged += 1;
        continue;
      }
      const r = await syncFortnoxScope(leased, binding, pass);
      noteYear(binding.scopeId, r.yearNotOpen);
      if (r.changed) result.synced.push(r);
      else result.unchanged += 1;
    } catch (err) {
      result.failed.push({
        scopeId: binding.scopeId,
        error: err instanceof Error ? err.message : String(err),
        ...(err instanceof FortnoxSaidFailure ? { said: err.said } : {}),
      });
    } finally {
      // A release that fails leaves the lease to expire.
      if (lease !== null) await releasePollLease(state, binding.scopeId, lease).catch(() => undefined);
    }
  }

  return result;
}

/**
 * What one pass over every binding of a connection shares (#3377): one budget of invoice details and
 * one rate window, because every binding on the connection reads the same company. The scheduled pass
 * is made as one contract `sweep` call per bound scope, and the same pass is handed beside each call,
 * in process only, so the calls together spend what one {@link sweepFortnoxLedger} pass spent.
 */
export interface FortnoxSweepPass {
  budget: { details: number };
  rateWindow: number[];
}

/** A fresh pass: the whole budget, and a rate window no read has entered yet. */
export function fortnoxSweepPass(): FortnoxSweepPass {
  return { budget: { details: INVOICE_DETAILS_PER_PASS }, rateWindow: [] };
}

/** The scopes this connection's live bindings name, in the order a pass reads them. */
export async function fortnoxBoundScopes(state: Pick<FortnoxConnectionState, 'list'>): Promise<string[]> {
  return (await listFortnoxBindings(state)).map((b) => b.scopeId);
}

/**
 * A pass over every binding as one answer, from the calls that made it (#3377): each answered call's
 * part of the pass (`swept`, as the `sweep` role answers it beside its poll), and each scope whose call
 * was never answered (a binding that could not be opened there, or a call that threw), a failure of
 * that scope. What {@link sweepFortnoxLedger} over every binding answers, so the sweeper reads the same.
 */
export function fortnoxSweepResultOf(
  parts: readonly FortnoxSweepResult[],
  unanswered: readonly { scopeId: string; error: string }[],
): FortnoxSweepResult {
  const out: FortnoxSweepResult = { found: unanswered.length, synced: [], invoices: [], unchanged: 0, failed: [], busy: [] };
  for (const part of parts) {
    out.found += part.found;
    out.synced.push(...part.synced);
    out.invoices.push(...part.invoices);
    out.unchanged += part.unchanged;
    if (part.notes) (out.notes ??= []).push(...part.notes);
    if (part.yearNotOpen) (out.yearNotOpen ??= []).push(...part.yearNotOpen);
    out.failed.push(...part.failed);
    out.busy.push(...part.busy);
  }
  out.failed.push(...unanswered);
  return out;
}

/** What polling one scope's bindings on request did (#2672): the sync relay's answer for it. */
export interface FortnoxScopePoll {
  /** `not-bound` when the scope has no binding on this connection; `in-progress` when another poll holds it. */
  outcome: 'landed' | 'unchanged' | 'failed' | 'not-bound' | 'in-progress';
  /** True when the pass's budget or deadline left work for a later pass. */
  pending: boolean;
  /** On `landed` or `unchanged`, present when the company has no financial year open for today. */
  yearNotOpen?: FortnoxYearNotOpen;
  /** On `failed`, each binding's own error: staff's to read, never the tenant's. */
  errors: string[];
  /** On `failed`, what the tenant may read about why, for the bindings that say (#3103). */
  said?: string[];
}

/**
 * Poll ONE scope's bindings now — {@link sweepFortnoxLedger} narrowed to the scope, so the same
 * budget, deadline and rate window bound it as bound a pass.
 */
export async function pollFortnoxScope(
  door: FortnoxConnectionDoor,
  scopeId: string,
  options: FortnoxPassOptions,
): Promise<FortnoxScopePoll> {
  return fortnoxScopePollOf(await sweepFortnoxLedger(door, { ...options, scopeId }));
}

/** What a pass narrowed to one scope did, as {@link pollFortnoxScope} answers it. */
export function fortnoxScopePollOf(r: FortnoxSweepResult): FortnoxScopePoll {
  const pending = r.invoices.some((i) => i.pending);
  if (r.failed.length > 0) {
    const said = r.failed.flatMap((f) => (f.said ? [f.said] : []));
    return { outcome: 'failed', pending, errors: r.failed.map((f) => f.error), ...(said.length > 0 ? { said } : {}) };
  }
  if (r.found === 0) return { outcome: 'not-bound', pending: false, errors: [] };
  if (r.busy.length > 0) return { outcome: 'in-progress', pending: false, errors: [] };
  const landed = r.synced.length > 0 || r.invoices.some((i) => i.landed > 0 || i.files > 0 || i.held > 0 || i.written > 0);
  const notOpen = r.yearNotOpen?.[0];
  return { outcome: landed ? 'landed' : 'unchanged', pending, ...(notOpen ? { yearNotOpen: { reading: notOpen.reading } } : {}), errors: [] };
}

/**
 * Where one scope's binding opens this connection, for a platform that opens it before a poll of
 * that scope (a contract `sweep` call, #3377): the binding, and the tenant, vertical, company
 * (#2316) and owner (#3410) it records. `null` when the scope has no binding on this connection.
 * Throws for a binding that names another scope's own connection, as the pass refuses it.
 */
export async function fortnoxScopeBinding(
  connectionId: string,
  state: Pick<FortnoxConnectionState, 'get'>,
  scopeId: string,
): Promise<{ binding: FortnoxBinding; at: { tenantId: string; vertical: string; externalAccountRef: string | null; ownerScopeId: string | null } } | null> {
  const value = await state.get(bindingKey(scopeId));
  // A tombstoned binding (`unbindFortnoxScope`) is no binding.
  if (value === null || value === undefined || typeof value !== 'object') return null;
  const binding = value as FortnoxBinding;
  return {
    binding,
    at: { tenantId: binding.tenantId, vertical: binding.vertical, externalAccountRef: binding.externalAccountRef ?? null, ownerScopeId: ownerOf(connectionId, binding) },
  };
}

/**
 * Probe a credential that is not stored yet — the connect-time check (#605).
 *
 * Takes the candidate secret directly, touches no connection and no store, and records
 * no health: there may be no connection to record against, and a candidate's failure is
 * not a fact about a live one.
 *
 * The probe is a token mint followed by `companyinformation`, and it must be both:
 * minting alone proves the client pair and the consent, but only the company read proves
 * the `TenantId` names a company this integration can actually see — which is the field
 * an operator is most likely to paste wrong.
 */
export async function probeFortnoxSecret(
  secret: Record<string, string>,
  options: FortnoxConnectorOptions,
): Promise<ConnectionProbe> {
  const parsed = fortnoxSecret.safeParse(secret);
  if (!parsed.success) {
    // A malformed credential IS a refusal — Fortnox would reject it, and there is no
    // point spending a round trip to hear so.
    return {
      ok: false,
      refused: true,
      accountRef: null,
      accountLabel: null,
      facts: [],
      error: `incomplete Fortnox credential: ${parsed.error.issues
        .map((i) => i.path.join('.'))
        .join(', ')}`,
    };
  }
  const timeoutMs = options.timeoutMs ?? 15_000;
  // No row yet, so no connection is named; a candidate's failure is not a fact about a live one.
  // Not where expiry is set either: Fortnox mints 1h access tokens via client_credentials and has
  // NO refresh token (api.ts); recording the access token expiry would warn on every row. See
  // connections.md §3.6.
  return probeWith(apiConnection({ secret: parsed.data, fetch: deadlineFetch(options.fetch, timeoutMs) }), options);
}

/**
 * Probe the credential a live connection already holds. Verifying is itself a use: `conn.fetch` is
 * the platform's, bounded and recorded against the connection.
 *
 * The answer names what the consent covers (`consent`). A probe a person asked for is a fresh check,
 * so the platform records it whenever there is one, rewriting what the console reads: over the call
 * contract the probe answers it as a write of the connection's state ({@link runFortnoxCall}).
 */
export async function probeFortnoxConnection(
  conn: { secret: Readonly<Record<string, string>>; fetch: FetchLike },
  options: FortnoxPassOptions,
): Promise<ConnectionProbe> {
  return probeWith(apiConnection(conn), options);
}

async function probeWith(
  conn: ConnectorConnection,
  options: FortnoxPassOptions,
): Promise<ConnectionProbe> {
  const api = new FortnoxApi(conn, {
    apiBase: options.apiBase,
    oauthBase: options.oauthBase,
    now: options.now,
  });
  let consent: ConnectionConsent | null = null;
  try {
    // The mint first: it proves the client pair and the consent, and names what the consent
    // covers (#2422). A read outside that set would answer 403, which is not a refused key.
    consent = await fortnoxConsentOf(
      api,
      options.consentScopes ?? FORTNOX_CONSENT_SCOPES,
      new Date(options.now?.() ?? Date.now()).toISOString(),
    );
    const consentFact = consent
      ? {
          label: 'Consent',
          value:
            consent.missing.length > 0
              ? `needs re-consent — missing ${consent.missing.join(', ')} (granted: ${consent.granted.join(', ')})`
              : `covers ${consent.granted.join(', ')}`,
        }
      : { label: 'Consent', value: 'Fortnox named no scopes' };
    if (consent && !consent.granted.includes('companyinformation')) {
      return {
        ok: false,
        // The keys minted: this is the consent, and a connect must not be refused for it.
        refused: false,
        accountRef: null,
        accountLabel: null,
        facts: [consentFact],
        error: needsReconsent(['companyinformation'], 'naming the company'),
        consent,
      };
    }
    const company = await api.companyInformation();
    const years = !consent || consent.granted.includes('bookkeeping') ? await api.financialYears() : null;
    const ref = company.DatabaseNumber === undefined ? null : String(company.DatabaseNumber);
    return {
      ok: true,
      refused: false,
      accountRef: ref,
      accountLabel: company.CompanyName || null,
      facts: [
        { label: 'Organisationsnummer', value: company.OrganizationNumber || '—' },
        { label: 'Database number', value: ref ?? '—' },
        {
          label: 'Financial years',
          value:
            years === null
              ? 'not readable without the bookkeeping scope'
              : years.length === 0
                ? 'none'
                : `${years.length} (${years
                    .map((y) => y.FromDate.slice(0, 4))
                    .sort()
                    .join(', ')})`,
        },
        consentFact,
      ],
      error: null,
      ...(consent ? { consent } : {}),
    };
  } catch (err) {
    return {
      ok: false,
      // Only "not with these credentials" counts. A timeout or a 5xx says nothing about
      // the credential, and treating it as a refusal would make a Fortnox outage look
      // like every tenant's keys going bad at once.
      refused: err instanceof FortnoxApiError && err.refused,
      accountRef: null,
      accountLabel: null,
      facts: [],
      error: err instanceof Error ? err.message : String(err),
      ...(consent ? { consent } : {}),
    };
  }
}

/** How many set-aside invoices the activity names one by one; the rest are counted. */
const ACTIVITY_SET_ASIDE_NAMED = 10;

/**
 * What this connection has been doing, for a console — one entry per bound scope.
 *
 * Reads the binding ledger rather than the provider: this answers "what has the platform
 * synced", which is the question an operator asks when a figure looks stale, and it
 * answers it without spending a provider round trip.
 */
export async function fortnoxConnectionActivity(state: Pick<FortnoxConnectionState, 'get' | 'list'>): Promise<ConnectionActivity> {
  const rows = await state.list(BINDING_PREFIX);
  const entries = rows
    .filter(({ value }) => value !== null && typeof value === 'object')
    .map(({ key, value }) => {
      const b = value as FortnoxBinding;
      const setAside = b.unreadable ?? [];
      const synced = b.lastSync || b.invoiceSync || (b.yearSync && Object.keys(b.yearSync).length > 0);
      return {
        key,
        title: `${b.vertical} — ${b.scopeId}`,
        reference: b.lastSync ? String(b.lastSync.financialYearId) : null,
        // A file binding may have landed an older year while its current one is refused.
        status: `${synced ? 'synced' : 'bound — not yet synced'}${setAside.length > 0 ? ` — ${setAside.length} set aside` : ''}`,
        at: instant.parse(b.lastSync?.syncedAt ?? b.invoiceSync?.syncedAt ?? b.boundAt),
        facts: [
          { label: 'Lands through', value: b.operation },
          { label: 'Permission', value: b.permission },
          ...(b.lastSync
            ? [
                // A file binding lands no balance rows, so it has no count to show.
                ...(b.form === 'sie' ? [] : [{ label: 'Balances', value: String(b.lastSync.balances) }]),
                { label: 'Financial year', value: String(b.lastSync.financialYearId) },
                // The content hash IS the sync identity, so an operator comparing two
                // scopes can tell "same books" from "same moment" at a glance.
                { label: 'Content hash', value: b.lastSync.contentHash.slice(0, 12) },
              ]
            : []),
          ...(b.yearNotOpen
            ? [{
                label: 'New financial year',
                value: `not opened in Fortnox; ${b.yearNotOpen.reading ? `reading ${b.yearNotOpen.reading.from} to ${b.yearNotOpen.reading.to}` : 'there is no year to read'}`,
              }]
            : []),
          ...(b.yearSync ? [{ label: 'Financial years held', value: String(Object.keys(b.yearSync).length) }] : []),
          ...(b.files?.length ? [{ label: 'Invoice files waiting', value: String(b.files.length) }] : []),
          ...setAside.slice(0, ACTIVITY_SET_ASIDE_NAMED).map((u) => ({
            label: `Set aside: supplier invoice ${u.givenNumber}`,
            value: `cannot be read${u.fields ? ` in ${u.fields}` : ''}, since ${u.firstFailedAt}; last tried ${u.triedAt}`,
          })),
          ...(setAside.length > ACTIVITY_SET_ASIDE_NAMED ? [{ label: 'Set aside, not named', value: `${setAside.length - ACTIVITY_SET_ASIDE_NAMED} more` }] : []),
        ],
      };
    });
  const consent = await readFortnoxConsent(state);
  return connectionActivity.parse({
    source: 'ledger',
    entries,
    // #2422: what the consent covered when a probe or sweep last minted — "needs re-consent"
    // when it lacks a scope the platform asks for. Recorded, never read from Fortnox here.
    ...(consent ? { consent } : {}),
    // Never live: this reads the binding ledger, never the provider. The ledger knows
    // what the platform synced, not what Fortnox has since booked, and a console that
    // blurs the two invents facts.
    live: false,
  });
}

/**
 * The stored credential, REDUCED (#605) — identifiers whole, secrets masked.
 *
 * `tenantId` is deliberately unmasked: it is the company's DatabaseNumber — an
 * identifier, not a secret — and it is the field an operator most needs to read when a
 * connection syncs the wrong company's books.
 */
export function fortnoxCredentialSummary(storedSecret: Readonly<Record<string, unknown>>): ConnectionCredential {
  // #2316: the platform opens this company's connection, not whichever one (tenant, vertical) would
  // pick; and a scope's own (#3410) only when the row says so. The connector reads the credential.
  const secret = fortnoxSecret.parse(storedSecret);
  return {
    fields: [
      { key: 'clientId', label: 'Client ID', value: secret.clientId, masked: false },
      { key: 'clientSecret', label: 'Client secret', value: maskSecret(secret.clientSecret), masked: true },
      { key: 'tenantId', label: 'Tenant ID (DatabaseNumber)', value: secret.tenantId, masked: false },
    ],
  };
}

/** A bullet run plus the last four — or nothing at all when there is too little to hide behind. */
const maskSecret = (value: string): string =>
  value.length < 8 ? '••••••••' : `••••••••${value.slice(-4)}`;

/**
 * The owner a binding opens its connection as (#3410). A scope's own company lands in that scope
 * alone, whatever wrote the binding: one naming another scope's own connection reads nothing.
 */
function ownerOf(connectionId: string, binding: FortnoxBinding): string | null {
  if (binding.ownerScopeId && binding.ownerScopeId !== binding.scopeId) {
    throw new Error(`connection ${connectionId} is scope ${binding.ownerScopeId}'s own, and is bound to ${binding.scopeId}; nothing was read`);
  }
  return binding.ownerScopeId ?? null;
}
export { fortnoxCredentialHosts } from './credential-hosts.js';
