import { defineOperations, modelUsageLine, z } from '@substrat-run/contracts';
import { guidatSkal, lage, sprak, startEntities } from './entities.js';

// ============================================================================
// Start's DECLARED OPERATION SURFACE: what each operation accepts, answers,
// which permission gates it, and, for a signed-in caller's, where it lives.
//
// `src/module.ts` binds its handlers with `operationsFor(startOperations)`, so a
// handler that disagrees with its declaration is a compile error at the method.
//
// ## Who calls what
//
// Most of this surface has NO `http` line, on purpose. A visitor is not signed in:
// the routes in `src/entry-routes.ts` act for them as a service account
// (`besokare`, `lanklasare`, `assistent`) and read the dialog key from an HttpOnly
// cookie, which a derived route cannot. A declared route is mounted for a SIGNED-IN
// caller only, so the operations that carry one are the owner's and the staff's.
// ============================================================================

/**
 * The permission keys an operation here may name. One array, two readers:
 * `defineOperations` below and `definePermissions` in `src/provision.ts`, which
 * throws at load if this and `MODULES` disagree.
 */
export const START_PERMISSIONS = [
  'dialog:starta',
  'dialog:svara',
  'dialog:glomma',
  'utkast:redigera',
  'utkast:dela',
  'utkast:las-delat',
  'dialog:assistera',
  'utkast:ta-over',
  'utkast:las',
  'utkast:andra',
  'start:raknare',
  'start:rensa',
] as const;

// ---------------------------------------------------------------------------
// Shapes on the way out. The rows hold hashes and a principal; a view never does.
// ---------------------------------------------------------------------------

/** The sketch beside the draft, in the visitor's own words. Bounded, so a model cannot grow it. */
export const skiss = z.object({
  steg: z.array(z.string().min(1).max(40)).max(8),
  roller: z.array(z.string().min(1).max(40)).max(8),
});
export type Skiss = z.infer<typeof skiss>;

/**
 * The platform's own record of the model call, as the model host made it. The operation that takes
 * it passes it on to the platform in the same transaction as what the call produced.
 */
const anvandning = modelUsageLine.optional();

/** The five parts, and the title. What an edit names. */
export const utkastDel = z.enum(['titel', 'arbetssatt', 'roller', 'regler', 'kopplingar', 'nasta_ar']);

/** A dialog as anyone sees it: no key hash. */
export const dialogVy = startEntities.dialog.fields.omit({ nyckel_hash: true });

/** A turn, as stored. */
export const turVy = startEntities.tur.fields;

/** A draft as the visitor, a link reader and the assistant see it: no hashes, no principal. */
export const utkastVy = startEntities.utkast.fields
  .omit({ skiss: true, dela_hash: true, overtagen_av: true, overtagen_at: true })
  .extend({ skiss, delad: z.boolean(), overtagen: z.boolean() });

/**
 * What the dialog key learns of a draft once it is claimed: that it was, and its id. The content is
 * its owner's from then on, read through `start/utkast` by whoever holds the `utkast` shape on it.
 */
export const overtagetVy = z.object({ id: z.string(), overtagen: z.literal(true) });

/** A draft as the person who claimed it sees it. */
export const agarVy = utkastVy.extend({ overtagen_at: z.string() });

/** One change to a draft: a part's text, or the sketch. */
export const andring = z.discriminatedUnion('del', [
  z.object({ del: utkastDel, text: z.string().max(4000) }),
  z.object({ del: z.literal('skiss'), skiss }),
]);

/** What a visitor presents: which dialog, and the key that proves it is theirs. */
const nyckelInput = { dialogId: z.string().min(1), nyckel: z.string().min(20).max(100) };

/**
 * The refusal of a dialog the key does not open. The homepage's script (`site/assets/start.js`) reads
 * this sentence to tell it from the 404 the router answers for a hostname that is not serving.
 */
export const INGEN_DIALOG = 'dialog not found';

/** The answer limit a visitor may send. A long paste is a document, not an answer. */
export const MAX_SVAR = 2000;

export const startOperations = defineOperations(startEntities, START_PERMISSIONS)({
  // ── The visitor (service account `besokare`) ──────────────────────────────

  'start/starta': {
    summary: 'Start a dialog: AI or guided, decided by the limits, with its key',
    permission: 'dialog:starta',
    input: z.object({
      sprak,
      /**
       * Who the visitor is for the per-visitor limit: the address the route saw.
       * Hashed with a salt that changes every day, in the handler; never stored.
       */
      besokare: z.string().min(1).max(100),
    }),
    // Flat, so the event can name its fields. `nyckel` is the dialog key, answered
    // once and never again: the route sets it as a cookie and strips it.
    output: dialogVy.extend({ nyckel: z.string(), utkast_id: z.string(), fraga: turVy }),
    emits: {
      entity: 'dialog',
      entityIdFrom: 'id',
      type: 'start.dialog-startad',
      schemaVersion: 1,
      piiClass: 'none',
      payload: ['id', 'lage', 'sprak', 'guidat_skal'],
    },
  },

  'start/dialog': {
    summary: 'The visitor’s own dialog: its turns and its draft. Once the draft is claimed, only that it was',
    permission: 'dialog:svara',
    input: z.object(nyckelInput),
    output: z.object({ dialog: dialogVy, turer: z.array(turVy), utkast: z.union([utkastVy, overtagetVy]) }),
  },

  'start/svara': {
    summary: 'The visitor answers. In guided mode the next fixed question comes back with it',
    permission: 'dialog:svara',
    input: z.object({ ...nyckelInput, text: z.string().trim().min(1).max(MAX_SVAR) }),
    output: z.object({
      dialog_id: z.string(),
      seq: z.number(),
      lage,
      status: startEntities.dialog.fields.shape.status,
      /** The guided mode's next question; null in AI mode, where the assistant answers next. */
      nasta: turVy.nullable(),
      utkast: utkastVy,
    }),
    emits: {
      entity: 'dialog',
      entityIdFrom: 'dialog_id',
      type: 'start.besokare-svarade',
      schemaVersion: 1,
      piiClass: 'none',
      payload: ['dialog_id', 'seq', 'lage', 'status'],
    },
  },

  'start/glom': {
    summary:
      'The visitor forgets their dialog: its turns, its draft and its share link are deleted for good. A claimed draft is its owner’s, so only the dialog key is retired',
    permission: 'dialog:glomma',
    input: z.object(nyckelInput),
    output: z.object({
      id: z.string(),
      /** True when the conversation and the draft were deleted; false for a claimed draft, whose key alone is retired. */
      glomd: z.boolean(),
    }),
    emits: {
      entity: 'dialog',
      entityIdFrom: 'id',
      type: 'start.dialog-glomd',
      schemaVersion: 1,
      piiClass: 'none',
      payload: ['id', 'glomd'],
    },
  },

  'start/redigera-utkast': {
    summary: 'The visitor changes a part of their draft, or its sketch',
    permission: 'utkast:redigera',
    input: z.object({ ...nyckelInput, andring }),
    output: utkastVy,
    emits: {
      entity: 'utkast',
      entityIdFrom: 'id',
      type: 'start.utkast-andrat',
      schemaVersion: 1,
      piiClass: 'none',
      payload: ['id', 'dialog_id', 'version'],
    },
  },

  'start/dela': {
    summary: 'Make a read-only share key for the draft, replacing any earlier one',
    permission: 'utkast:dela',
    input: z.object(nyckelInput),
    output: z.object({ utkast_id: z.string(), delnyckel: z.string() }),
    emits: {
      entity: 'utkast',
      entityIdFrom: 'utkast_id',
      type: 'start.utkast-delat',
      schemaVersion: 1,
      piiClass: 'none',
      payload: ['utkast_id'],
    },
  },

  // ── The link reader (service account `lanklasare`) ────────────────────────

  'start/las-delat': {
    summary: 'Read a shared draft by its share key. Nothing else: no dialog, no turns',
    permission: 'utkast:las-delat',
    input: z.object({ delnyckel: z.string().min(20).max(100) }),
    output: utkastVy,
  },

  // ── The assistant (service account `assistent`, a system-held role) ───────

  'start/forbered-svar': {
    summary: 'What the assistant may answer with: the turns, the draft, and whether a model may run',
    permission: 'dialog:assistera',
    input: z.object({ dialogId: z.string().min(1) }),
    output: z.object({
      tillat: z.boolean(),
      /** Why not, when not: the run goes guided with this reason. */
      skal: guidatSkal.nullable(),
      sprak,
      turer: z.array(turVy),
      utkast: utkastVy,
    }),
  },

  'start/assistent-svar': {
    summary: 'Write the assistant’s answer and its changes to the draft, and count what it cost',
    permission: 'dialog:assistera',
    input: z.object({
      dialogId: z.string().min(1),
      text: z.string().min(1).max(MAX_SVAR),
      utkast: z
        .object({
          titel: z.string().max(80).optional(),
          arbetssatt: z.string().max(4000).optional(),
          roller: z.string().max(4000).optional(),
          regler: z.string().max(4000).optional(),
          kopplingar: z.string().max(4000).optional(),
          nasta_ar: z.string().max(4000).optional(),
          skiss: skiss.optional(),
        })
        .default({}),
      /** The model says the draft is complete. */
      klar: z.boolean().default(false),
      /** The list price the model host put on the call, in USD. Required: an unpriced call is never counted as free. */
      kostnadUsd: z.string().regex(/^\d+(\.\d+)?$/),
      usage: anvandning,
    }),
    output: z.object({
      dialog_id: z.string(),
      seq: z.number(),
      version: z.number(),
      status: startEntities.dialog.fields.shape.status,
    }),
    emits: {
      entity: 'dialog',
      entityIdFrom: 'dialog_id',
      type: 'start.assistent-svarade',
      schemaVersion: 1,
      piiClass: 'none',
      payload: ['dialog_id', 'seq', 'version', 'status'],
    },
  },

  'start/ga-over-till-guidat': {
    summary: 'Switch an AI dialog to guided mode and ask the next fixed question. Never back',
    permission: 'dialog:assistera',
    input: z.object({
      dialogId: z.string().min(1),
      skal: z.enum(['dygnstak', 'turer', 'modellfel']),
      /** Only for a call that came back without a price: it is not counted toward the cap, but it was made. */
      usage: anvandning,
    }),
    output: z.object({
      dialog_id: z.string(),
      guidat_skal: guidatSkal,
      status: startEntities.dialog.fields.shape.status,
      nasta: turVy.nullable(),
    }),
    emits: {
      entity: 'dialog',
      entityIdFrom: 'dialog_id',
      type: 'start.dialog-guidad',
      schemaVersion: 1,
      piiClass: 'none',
      payload: ['dialog_id', 'guidat_skal', 'status'],
    },
  },

  'start/rakna-anrop': {
    summary: 'Count a priced model call that produced no answer toward the day’s cost, before the dialog goes guided',
    permission: 'dialog:assistera',
    input: z.object({
      dialogId: z.string().min(1),
      /** The list price the model host put on the call, in USD. Required, as for `start/assistent-svar`. */
      kostnadUsd: z.string().regex(/^\d+(\.\d+)?$/),
      usage: anvandning,
    }),
    output: z.object({ dialog_id: z.string(), kostnad_usd: z.string() }),
    emits: {
      entity: 'dialog',
      entityIdFrom: 'dialog_id',
      type: 'start.anrop-utan-svar',
      schemaVersion: 1,
      piiClass: 'none',
      payload: ['dialog_id', 'kostnad_usd'],
    },
  },

  'start/dygnstak': {
    summary: 'Today’s model cost against the daily cap: what the model host’s guard asks',
    permission: 'dialog:assistera',
    output: z.object({ dag: z.string(), kostnad_sek: z.string(), tak_sek: z.string(), natt: z.boolean() }),
  },

  // ── The signed-in person (role `utkastagare`, and the `utkast` shape) ─────

  'start/ta-over': {
    summary: 'Claim the draft of a dialog you hold the key to. Once, and by one person',
    permission: 'utkast:ta-over',
    input: z.object(nyckelInput),
    output: agarVy,
    emits: {
      entity: 'utkast',
      entityIdFrom: 'id',
      type: 'start.utkast-overtaget',
      schemaVersion: 1,
      piiClass: 'none',
      payload: ['id', 'dialog_id'],
    },
  },

  'start/mina-utkast': {
    summary: 'The drafts you have claimed',
    narrows: {
      reason: 'a person holds utkast:las on the drafts they claimed and nothing at the node',
      checks: ['utkast:las'],
    },
    output: agarVy,
    paged: { sortKey: 'id' },
    http: { method: 'GET', path: '/start/utkast' },
  },

  'start/utkast': {
    summary: 'One draft you have claimed',
    permission: { key: 'utkast:las', entity: 'utkast', idFrom: 'utkastId' },
    input: z.object({ utkastId: z.string().min(1) }),
    output: agarVy,
    http: { method: 'GET', path: '/start/utkast/{utkastId}' },
  },

  'start/andra-mitt-utkast': {
    summary: 'Change a draft you have claimed',
    permission: { key: 'utkast:andra', entity: 'utkast', idFrom: 'utkastId' },
    input: z.object({ utkastId: z.string().min(1), andring }),
    output: agarVy,
    http: { method: 'POST', path: '/start/utkast/{utkastId}' },
    emits: {
      entity: 'utkast',
      entityIdFrom: 'id',
      type: 'start.overtaget-utkast-andrat',
      schemaVersion: 1,
      piiClass: 'none',
      payload: ['id', 'version'],
    },
  },

  // ── Substrat's staff (role `start-personal`): counters, never content ─────

  'start/raknare': {
    summary: 'Dialogs per day by mode, model cost per day, and how many drafts were claimed',
    permission: 'start:raknare',
    input: z.object({ dagar: z.coerce.number().int().min(1).max(31).default(7) }),
    output: z.object({
      dagar: z.array(
        z.object({
          dag: z.string(),
          ai: z.number(),
          guidade: z.number(),
          kostnad_sek: z.string(),
          anrop: z.number(),
        }),
      ),
      /** The busiest hour in the window: what the 50-per-hour limit is measured against. */
      mest_ai_pa_en_timme: z.number(),
      overtagna: z.number(),
    }),
    http: { method: 'GET', path: '/start/raknare' },
  },

  // ── The schedules (system principals) ─────────────────────────────────────

  'start/utga': {
    summary: 'Expire the dialogs nobody claimed in 30 days, and drop the per-visitor counts after two',
    permission: 'start:rensa',
    output: z.object({ utgangna: z.number(), rensade_kvoter: z.number() }),
  },

  'start/radera-dialog': {
    summary: 'Delete an expired dialog for good: its turns and its unclaimed draft go with it',
    permission: { key: 'start:rensa', entity: 'dialog', idFrom: 'dialogId' },
    trashed: 'purges',
    // Strict: a purge's parsed input is the id and nothing else.
    input: z.strictObject({ dialogId: z.string() }),
    output: z.object({ id: z.string(), deleted: z.boolean() }),
    emits: {
      entity: 'dialog',
      entityIdFrom: 'id',
      type: 'start.dialog-raderad',
      schemaVersion: 1,
      piiClass: 'none',
      payload: ['id'],
    },
  },
});
