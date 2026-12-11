import { defineEntities, z } from '@substrat-run/contracts';

// ============================================================================
// Start's ENTITY REGISTRY: what this vertical declares exists.
//
// The first half of the declared model. `src/operations.ts` declares the
// operations against these, and the compiler checks the joins between the two.
// Field names mirror the SQL columns in `src/migrations.ts` verbatim.
//
// Column names are ASCII Swedish (`lage`, not `läge`): a SQL identifier with a
// letter outside ASCII is legal in SQLite and a trap in every tool around it.
// ============================================================================

/** The two modes a dialog runs in. `guidad` asks fixed questions and fills the draft from templates. */
export const lage = z.enum(['ai', 'guidad']);

/** A dialog's steps: öppen → utkast klart → övertagen, or → utgången when nobody claims it. */
export const dialogStatus = z.enum(['oppen', 'utkast-klart', 'overtagen', 'utgangen']);

/** Why a dialog runs guided, when it does. Null for an AI dialog. Only the counters read it. */
export const guidatSkal = z.enum(['besokargrans', 'timkvot', 'dygnstak', 'turer', 'modellfel']);

/** Who wrote a turn. `guide` is a fixed question the vertical asks, never a model's words. */
export const sida = z.enum(['besokare', 'assistent', 'guide']);

export const sprak = z.enum(['sv', 'en']);

export const startEntities = defineEntities({
  /**
   * One conversation with one visitor.
   *
   * `nyckel_hash` is the SHA-256 of the dialog key the visitor's browser holds in an
   * HttpOnly cookie. Every visitor shares one service principal, so this hash, not
   * the principal, is what tells visitor A from visitor B: every visitor operation
   * checks it, and a wrong key reads as `not_found`.
   *
   * Trashable under `start:rensa`, a key only the expiry schedule holds. A dialog
   * nobody claimed within 30 days is trashed, and purged a day later with its turns
   * and its draft (`start/radera-dialog`).
   */
  dialog: {
    table: 'start_dialoger',
    fields: z.object({
      id: z.string(),
      startad: z.string(),
      lage,
      status: dialogStatus,
      sprak,
      turer: z.number(),
      guidat_skal: guidatSkal.nullable(),
      nyckel_hash: z.string(),
    }),
    trash: { permission: 'start:rensa', purgeAfterDays: 1 },
  },

  /**
   * The draft specification a dialog writes: five parts, a sketch, a version.
   *
   * Everything here but the bookkeeping is the visitor's own words, or a model's
   * paraphrase of them, so all of it is erasable: it may name a person or a firm,
   * and no event may ever carry it.
   *
   * `skiss` is JSON text, `{ steg: string[], roller: string[] }`, parsed on the way
   * out (`skiss` in `src/operations.ts`). `dela_hash` is the SHA-256 of the share
   * key, which gives read access only. `overtagen_av` is the principal who claimed
   * it, and the column the `utkast` grant shape's holder names.
   */
  utkast: {
    table: 'start_utkast',
    fields: z.object({
      id: z.string(),
      dialog_id: z.string(),
      titel: z.string().nullable(),
      arbetssatt: z.string(),
      roller: z.string(),
      regler: z.string(),
      kopplingar: z.string(),
      nasta_ar: z.string(),
      skiss: z.string(),
      version: z.number(),
      dela_hash: z.string().nullable(),
      overtagen_av: z.string().nullable(),
      overtagen_at: z.string().nullable(),
      gar_ut: z.string(),
      uppdaterad: z.string(),
    }),
    key: ['dialog_id'],
    erasable: ['titel', 'arbetssatt', 'roller', 'regler', 'kopplingar', 'nasta_ar', 'skiss'],
  },

  /**
   * The conversation itself, append-only and numbered per dialog.
   *
   * The vertical keeps it rather than engine-assistant, for one reason the build
   * found: the engine erases per owner, and every anonymous visitor shares one
   * owner, so a dialog's conversation could not be purged on its own. The engine's
   * other guarantee is kept here by keys: a `besokare` turn is written only under
   * `dialog:svara`, an `assistent` turn only under `dialog:assistera`, which is
   * declared `holder: 'system'`.
   *
   * Composite key, so not pointable: nothing grants on, links to or emits about
   * one turn. Events name the dialog.
   */
  tur: {
    table: 'start_turer',
    fields: z.object({
      dialog_id: z.string(),
      seq: z.number(),
      sida,
      text: z.string(),
      skapad: z.string(),
    }),
    primaryKey: ['dialog_id', 'seq'],
    erasable: ['text'],
  },
});
