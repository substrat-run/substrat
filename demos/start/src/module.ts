import {
  addDecimal,
  compareDecimal,
  instant,
  listLimitOf,
  MODEL_USAGE_KIND,
  mulDecimal,
  pageOf,
  pageVisible,
  substratError,
  z,
  type EntityRef,
  type HandlerInput,
  type HandlerOutput,
  type ModelUsageLine,
} from '@substrat-run/contracts';
import {
  assertAllowed,
  operationsFor,
  ulid,
  type ModuleRegistration,
  type OperationContext,
  type OperationHandler,
} from '@substrat-run/kernel';
import { startEntities } from './entities.js';
import { DELAR, fragaFor, nastaDel, skissEfter, titelAv, type Del } from './guide.js';
import { DEFAULT_LIMITS, type StartLimits } from './limits.js';
import { startManifest, START_PERM } from './manifest.js';
import { startMigrations } from './migrations.js';
import { INGEN_DIALOG, agarVy, skiss as skissSchema, startOperations, utkastVy, type Skiss } from './operations.js';

// ============================================================================
// Start's HANDLERS. Every operation's first line is its permission check; data
// access is `ctx.sql` only; no network, no clock but `ctx.now()`.
//
// The permission says WHICH KIND of caller may act (the visitor's service
// account, the link reader's, the assistant's). The dialog key says WHICH
// DIALOG: every visitor shares one principal, so a visitor operation also
// proves the key, and a wrong key reads exactly like a dialog that does not
// exist, so one visitor cannot learn that another's dialog is there.
// ============================================================================

type DialogRow = z.infer<typeof startEntities.dialog.fields>;
type UtkastRow = z.infer<typeof startEntities.utkast.fields>;
type TurRow = z.infer<typeof startEntities.tur.fields>;
type UtkastVy = z.infer<typeof utkastVy>;
type AgarVy = z.infer<typeof agarVy>;

type Op<K extends keyof typeof startOperations> = OperationHandler<
  HandlerInput<(typeof startOperations)[K]>,
  HandlerOutput<(typeof startOperations)[K]>
>;

const DAG_MS = 86_400_000;

/** The expiry schedule, due by event: what makes it due names it (`ctx.scheduleDue`). */
const UTGANG = 'start/utga';

const SLUT: Record<'sv' | 'en', string> = {
  sv: 'Tack! Utkastet är klart. Du kan ändra i det, dela det med en kollega, eller logga in och spara det.',
  en: 'Thank you! The draft is ready. You can change it, share it with a colleague, or sign in and save it.',
};

// ── Small pure helpers ──────────────────────────────────────────────────────

const dagOf = (iso: string) => iso.slice(0, 10);
const timmeOf = (iso: string) => iso.slice(0, 13);
const plusDagar = (iso: string, dagar: number) => new Date(Date.parse(iso) + dagar * DAG_MS).toISOString();

const hex = (bytes: ArrayBuffer | Uint8Array) =>
  [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');

/** SHA-256, hex. Web Crypto: the same API in Node, Workers and the browser. */
async function sha256(text: string): Promise<string> {
  return hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
}

/** 32 random bytes, hex: a dialog key, a share key or a day's salt. */
function slumpnyckel(): string {
  return hex(crypto.getRandomValues(new Uint8Array(32)));
}

const dialogRef = (id: string): EntityRef => ({ entityType: 'dialog', entityId: id });
const utkastRef = (id: string): EntityRef => ({ entityType: 'utkast', entityId: id });

const conflict = (reason: string, message: string) => substratError('conflict', message, { reason });
const notFound = (what: string) => substratError('not_found', `${what} not found`);

// ── Rows and views ──────────────────────────────────────────────────────────

function dialogRow(ctx: OperationContext, id: string): DialogRow | undefined {
  // Named, not `*`: the kernel adds its own trash column to this table, and it is not ours to answer with.
  return ctx.sql.query<DialogRow>(
    'SELECT id, startad, lage, status, sprak, turer, guidat_skal, nyckel_hash FROM start_dialoger WHERE id = ?',
    [id],
  )[0];
}

function utkastForDialog(ctx: OperationContext, dialogId: string): UtkastRow {
  const row = ctx.sql.query<UtkastRow>('SELECT * FROM start_utkast WHERE dialog_id = ?', [dialogId])[0];
  if (!row) throw notFound('draft');
  return row;
}

function utkastRow(ctx: OperationContext, id: string): UtkastRow {
  const row = ctx.sql.query<UtkastRow>('SELECT * FROM start_utkast WHERE id = ?', [id])[0];
  if (!row) throw notFound('draft');
  return row;
}

function turerFor(ctx: OperationContext, dialogId: string): TurRow[] {
  return ctx.sql.query<TurRow>('SELECT * FROM start_turer WHERE dialog_id = ? ORDER BY seq', [dialogId]);
}

/** The stored sketch, parsed. A row the vertical wrote; a parse failure is a bug, not input. */
const skissOf = (row: UtkastRow): Skiss => skissSchema.parse(JSON.parse(row.skiss));

function vy(row: UtkastRow): UtkastVy {
  return {
    id: row.id,
    dialog_id: row.dialog_id,
    titel: row.titel,
    arbetssatt: row.arbetssatt,
    roller: row.roller,
    regler: row.regler,
    kopplingar: row.kopplingar,
    nasta_ar: row.nasta_ar,
    skiss: skissOf(row),
    version: row.version,
    gar_ut: row.gar_ut,
    uppdaterad: row.uppdaterad,
    delad: row.dela_hash !== null,
    overtagen: row.overtagen_av !== null,
  };
}

function agar(row: UtkastRow): AgarVy {
  if (row.overtagen_at === null) throw notFound('draft');
  return { ...vy(row), overtagen_at: row.overtagen_at };
}

const dialogVy = ({ nyckel_hash: _, ...rest }: DialogRow) => rest;

const delarAv = (row: UtkastRow): Record<Del, string> => ({
  arbetssatt: row.arbetssatt,
  roller: row.roller,
  regler: row.regler,
  kopplingar: row.kopplingar,
  nasta_ar: row.nasta_ar,
});

// ── Writes ──────────────────────────────────────────────────────────────────

function skrivTur(ctx: OperationContext, dialogId: string, sida: TurRow['sida'], text: string): TurRow {
  const seq =
    (ctx.sql.query<{ n: number }>('SELECT COALESCE(MAX(seq), 0) AS n FROM start_turer WHERE dialog_id = ?', [dialogId])[0]?.n ??
      0) + 1;
  const tur: TurRow = { dialog_id: dialogId, seq, sida, text, skapad: ctx.now() };
  ctx.sql.exec('INSERT INTO start_turer (dialog_id, seq, sida, text, skapad) VALUES (?, ?, ?, ?, ?)', [
    tur.dialog_id,
    tur.seq,
    tur.sida,
    tur.text,
    tur.skapad,
  ]);
  return tur;
}

/** The draft's writable columns. A change names some of them; every change is one new version. */
type Andringar = Partial<Pick<UtkastRow, 'titel' | Del>> & { skiss?: Skiss };

function skrivUtkast(ctx: OperationContext, row: UtkastRow, andringar: Andringar): UtkastRow {
  const cols = (Object.keys(andringar) as (keyof Andringar)[]).filter((c) => andringar[c] !== undefined);
  if (cols.length === 0) return row;
  const values = cols.map((c) => (c === 'skiss' ? JSON.stringify(andringar.skiss) : (andringar[c] as string | null)));
  ctx.sql.exec(
    `UPDATE start_utkast SET ${cols.map((c) => `${c} = ?`).join(', ')}, version = version + 1, uppdaterad = ? WHERE id = ?`,
    [...values, ctx.now(), row.id],
  );
  return utkastRow(ctx, row.id);
}

/** What one edit from a person changes. A title is clipped to what the sketch shows. */
function andringarAv(andring: z.infer<(typeof startOperations)['start/redigera-utkast']['input']>['andring']): Andringar {
  if (andring.del === 'skiss') return { skiss: andring.skiss };
  if (andring.del === 'titel') return { titel: andring.text.trim().slice(0, 80) || null };
  return { [andring.del]: andring.text };
}

// ── The dialog key ──────────────────────────────────────────────────────────

/**
 * The visitor's own dialog: the key's hash must be the one stored, and the dialog must not have
 * expired. Anything else is `not_found`, identical whether the dialog is someone else's, gone,
 * or never existed.
 */
async function egenDialog(ctx: OperationContext, dialogId: string, nyckel: string): Promise<DialogRow> {
  const row = dialogRow(ctx, dialogId);
  if (!row || row.status === 'utgangen' || (await sha256(nyckel)) !== row.nyckel_hash) throw substratError('not_found', INGEN_DIALOG);
  return row;
}

/** A dialog's rows, for good: its turns, its draft, then the dialog. The expiry purge and forgetting share it. */
function raderaRader(ctx: OperationContext, dialogId: string): void {
  ctx.sql.exec('DELETE FROM start_turer WHERE dialog_id = ?', [dialogId]);
  ctx.sql.exec('DELETE FROM start_utkast WHERE dialog_id = ?', [dialogId]);
  ctx.sql.exec('DELETE FROM start_dialoger WHERE id = ?', [dialogId]);
}

/** A visitor's write: refused once the draft is claimed, which hands it to the person who claimed it. */
function inteOvertagen(dialog: DialogRow): void {
  if (dialog.status === 'overtagen') throw conflict('overtagen', 'this draft has been claimed; its owner edits it now');
}

// ── The limits ──────────────────────────────────────────────────────────────

function dygnskostnadSek(ctx: OperationContext, dag: string): string {
  return ctx.sql.query<{ kostnad_sek: string }>('SELECT kostnad_sek FROM start_dygnskostnad WHERE dag = ?', [dag])[0]
    ?.kostnad_sek ?? '0';
}

/** One priced model call toward the day's cost, in USD as priced and in kronor against the cap. */
function raknaAnrop(ctx: OperationContext, usd: string, usdTillSek: string): void {
  const dag = dagOf(ctx.now());
  const foreUsd =
    ctx.sql.query<{ kostnad_usd: string }>('SELECT kostnad_usd FROM start_dygnskostnad WHERE dag = ?', [dag])[0]
      ?.kostnad_usd ?? '0';
  ctx.sql.exec(
    `INSERT INTO start_dygnskostnad (dag, kostnad_usd, kostnad_sek, anrop) VALUES (?, ?, ?, 1)
     ON CONFLICT (dag) DO UPDATE SET kostnad_usd = excluded.kostnad_usd, kostnad_sek = excluded.kostnad_sek, anrop = anrop + 1`,
    [dag, addDecimal(foreUsd, usd), addDecimal(dygnskostnadSek(ctx, dag), mulDecimal(usd, usdTillSek))],
  );
}

/**
 * Hands the model host's line for one call to the platform, in this operation's transaction, so a
 * call is reported exactly when it is counted here. The platform holds a bounded number of waiting
 * requests per scope; when there is no room the line is left out with a warning, because a visitor's
 * answer must not be refused for it.
 */
async function rapporteraAnrop(ctx: OperationContext, usage: ModelUsageLine | undefined): Promise<void> {
  if (!usage) return;
  try {
    await ctx.atomic(() => ctx.requestPlatform({ kind: MODEL_USAGE_KIND, payload: usage }));
  } catch {
    ctx.log.warn('the usage line of a model call was left out: the platform took no more requests', {});
  }
}

/** The day's salt, made on the day's first dialog. A visitor's hash is not comparable across days. */
function dygnssalt(ctx: OperationContext, dag: string): string {
  const salt = ctx.sql.query<{ salt: string }>('SELECT salt FROM start_dygnssalt WHERE dag = ?', [dag])[0]?.salt;
  if (salt) return salt;
  const ny = slumpnyckel();
  ctx.sql.exec('INSERT INTO start_dygnssalt (dag, salt) VALUES (?, ?)', [dag, ny]);
  return ny;
}

// ── The module ──────────────────────────────────────────────────────────────

export function createStartModule(limits: StartLimits = DEFAULT_LIMITS): ModuleRegistration {
  /** When the expiry pass deletes `dag`'s visitor counts and salt: the first instant whose `kvotDagar` back is a later day. */
  const kvotenRensas = (dag: string) => plusDagar(`${dag}T00:00:00.000Z`, limits.kvotDagar + 1);
  const tackAtt = (ctx: OperationContext) => compareDecimal(dygnskostnadSek(ctx, dagOf(ctx.now())), limits.dygnstakSek) >= 0;

  /**
   * The guided step after a visitor's answer: fill the part the last question asked about, then
   * ask the next one, or close the draft. The part asked is the first one still empty, because
   * that is the part the previous question was about.
   */
  function guidatSteg(ctx: OperationContext, dialog: DialogRow, utkast: UtkastRow, svar: string | null) {
    let row = utkast;
    if (svar !== null) {
      const del = nastaDel(delarAv(row));
      if (del === null) throw conflict('utkast_klart', 'the draft is complete; change it directly instead');
      const fore = skissOf(row);
      const efter = skissEfter(fore, del, svar);
      row = skrivUtkast(ctx, row, {
        [del]: svar,
        ...(del === 'arbetssatt' && row.titel === null ? { titel: titelAv(svar) } : {}),
        ...(efter !== fore ? { skiss: efter } : {}),
      });
    }
    const nasta = nastaDel(delarAv(row));
    let status = dialog.status;
    if (nasta === null && status === 'oppen') {
      status = 'utkast-klart';
      ctx.sql.exec(`UPDATE start_dialoger SET status = 'utkast-klart' WHERE id = ?`, [dialog.id]);
    }
    const tur = skrivTur(ctx, dialog.id, 'guide', nasta === null ? SLUT[dialog.sprak] : fragaFor(dialog.sprak, nasta));
    return { row, status, tur };
  }

  const starta: Op<'start/starta'> = async (ctx, input) => {
    assertAllowed(await ctx.check(START_PERM.starta));
    const now = ctx.now();
    const dag = dagOf(now);
    const timme = timmeOf(now);

    // The visitor's daily hash. The address it came from is never written.
    const besokareHash = await sha256(`${dag}:${dygnssalt(ctx, dag)}:${input.besokare}`);
    const egna =
      ctx.sql.query<{ antal: number }>('SELECT antal FROM start_besokarkvot WHERE besokare_hash = ? AND dag = ?', [
        besokareHash,
        dag,
      ])[0]?.antal ?? 0;
    const timmensAi = ctx.sql.query<{ ai: number }>('SELECT ai FROM start_timkvot WHERE timme = ?', [timme])[0]?.ai ?? 0;

    // The limits, in the concept's order. The scope runs one call at a time, so the count read
    // here and the count written below cannot be raced past.
    const skal =
      egna >= limits.perBesokareOchDygn
        ? ('besokargrans' as const)
        : timmensAi >= limits.aiPerTimme
          ? ('timkvot' as const)
          : tackAtt(ctx)
            ? ('dygnstak' as const)
            : null;
    const lage = skal === null ? 'ai' : 'guidad';

    ctx.sql.exec(
      `INSERT INTO start_timkvot (timme, ai, guidade) VALUES (?, ?, ?)
       ON CONFLICT (timme) DO UPDATE SET ai = ai + excluded.ai, guidade = guidade + excluded.guidade`,
      [timme, lage === 'ai' ? 1 : 0, lage === 'ai' ? 0 : 1],
    );
    if (lage === 'ai') {
      ctx.sql.exec(
        `INSERT INTO start_besokarkvot (besokare_hash, dag, antal) VALUES (?, ?, 1)
         ON CONFLICT (besokare_hash, dag) DO UPDATE SET antal = antal + 1`,
        [besokareHash, dag],
      );
    }

    const id = ulid();
    const nyckel = slumpnyckel();
    ctx.sql.exec(
      `INSERT INTO start_dialoger (id, startad, lage, status, sprak, turer, guidat_skal, nyckel_hash)
       VALUES (?, ?, ?, 'oppen', ?, 0, ?, ?)`,
      [id, now, lage, input.sprak, skal, await sha256(nyckel)],
    );
    const utkastId = ulid();
    ctx.sql.exec(`INSERT INTO start_utkast (id, dialog_id, gar_ut, uppdaterad) VALUES (?, ?, ?, ?)`, [
      utkastId,
      id,
      plusDagar(now, limits.dagarTillUtgang),
      now,
    ]);
    // What the expiry pass has to do for this dialog: its draft's date, and its day's counts and salt.
    ctx.scheduleDue?.(UTGANG, instant.parse(plusDagar(now, limits.dagarTillUtgang)));
    ctx.scheduleDue?.(UTGANG, instant.parse(kvotenRensas(dag)));
    // Both modes open with the homepage's own question.
    const fraga = skrivTur(ctx, id, 'guide', fragaFor(input.sprak, 'arbetssatt'));

    const dialog = dialogVy(dialogRow(ctx, id)!);
    ctx.emit({
      type: 'start.dialog-startad',
      schemaVersion: 1,
      entity: dialogRef(id),
      piiClass: 'none',
      payload: { id, lage: dialog.lage, sprak: dialog.sprak, guidat_skal: dialog.guidat_skal },
    });
    return { ...dialog, nyckel, utkast_id: utkastId, fraga };
  };

  const dialog: Op<'start/dialog'> = async (ctx, input) => {
    assertAllowed(await ctx.check(START_PERM.svara));
    const row = await egenDialog(ctx, input.dialogId, input.nyckel);
    // Claimed: the draft is its owner's, and the key still sits in a cookie, perhaps on a shared
    // computer. It learns that the draft was claimed and where it went, never what the owner writes
    // into it from then on, nor the conversation that made it.
    if (row.status === 'overtagen') {
      const { id } = utkastForDialog(ctx, row.id);
      return { dialog: dialogVy(row), turer: [], utkast: { id, overtagen: true as const } };
    }
    return { dialog: dialogVy(row), turer: turerFor(ctx, row.id), utkast: vy(utkastForDialog(ctx, row.id)) };
  };

  const svara: Op<'start/svara'> = async (ctx, input) => {
    assertAllowed(await ctx.check(START_PERM.svara));
    const row = await egenDialog(ctx, input.dialogId, input.nyckel);
    inteOvertagen(row);
    const utkast = utkastForDialog(ctx, row.id);
    // In guided mode the visitor's answer is checked against the draft BEFORE it is written, so a
    // refused answer leaves no turn behind.
    if (row.lage === 'guidad' && nastaDel(delarAv(utkast)) === null) {
      throw conflict('utkast_klart', 'the draft is complete; change it directly instead');
    }
    const tur = skrivTur(ctx, row.id, 'besokare', input.text);

    let status = row.status;
    let nasta: TurRow | null = null;
    let efter = utkast;
    if (row.lage === 'guidad') {
      const steg = guidatSteg(ctx, row, utkast, input.text);
      ({ status, row: efter } = steg);
      nasta = steg.tur;
    }
    ctx.emit({
      type: 'start.besokare-svarade',
      schemaVersion: 1,
      entity: dialogRef(row.id),
      piiClass: 'none',
      payload: { dialog_id: row.id, seq: tur.seq, lage: row.lage, status },
    });
    return { dialog_id: row.id, seq: tur.seq, lage: row.lage, status, nasta, utkast: vy(efter) };
  };

  const redigeraUtkast: Op<'start/redigera-utkast'> = async (ctx, input) => {
    assertAllowed(await ctx.check(START_PERM.redigera));
    const row = await egenDialog(ctx, input.dialogId, input.nyckel);
    inteOvertagen(row);
    const utkast = skrivUtkast(ctx, utkastForDialog(ctx, row.id), andringarAv(input.andring));
    ctx.emit({
      type: 'start.utkast-andrat',
      schemaVersion: 1,
      entity: utkastRef(utkast.id),
      piiClass: 'none',
      payload: { id: utkast.id, dialog_id: utkast.dialog_id, version: utkast.version },
    });
    return vy(utkast);
  };

  const dela: Op<'start/dela'> = async (ctx, input) => {
    assertAllowed(await ctx.check(START_PERM.dela));
    const row = await egenDialog(ctx, input.dialogId, input.nyckel);
    inteOvertagen(row);
    const utkast = utkastForDialog(ctx, row.id);
    // A new key replaces the old one: sharing again is how a visitor takes a link back.
    const delnyckel = slumpnyckel();
    ctx.sql.exec('UPDATE start_utkast SET dela_hash = ? WHERE id = ?', [await sha256(delnyckel), utkast.id]);
    ctx.emit({
      type: 'start.utkast-delat',
      schemaVersion: 1,
      entity: utkastRef(utkast.id),
      piiClass: 'none',
      payload: { utkast_id: utkast.id },
    });
    return { utkast_id: utkast.id, delnyckel };
  };

  const lasDelat: Op<'start/las-delat'> = async (ctx, input) => {
    assertAllowed(await ctx.check(START_PERM.lasDelat));
    const row = ctx.sql.query<UtkastRow>(
      `SELECT u.* FROM start_utkast u JOIN start_dialoger d ON d.id = u.dialog_id
        WHERE u.dela_hash = ? AND d.status != 'utgangen'`,
      [await sha256(input.delnyckel)],
    )[0];
    if (!row) throw notFound('draft');
    return vy(row);
  };

  /** The dialog an assistant call is about: AI mode, not ended, and a visitor's turn waiting. */
  function assistentDialog(ctx: OperationContext, dialogId: string): DialogRow {
    const row = dialogRow(ctx, dialogId);
    if (!row || row.status === 'utgangen') throw notFound('dialog');
    if (row.status === 'overtagen') throw conflict('overtagen', 'this draft has been claimed');
    if (row.lage !== 'ai') throw conflict('guidad', 'this dialog runs guided; no model answers it');
    const sista = ctx.sql.query<{ sida: string }>(
      'SELECT sida FROM start_turer WHERE dialog_id = ? ORDER BY seq DESC LIMIT 1',
      [dialogId],
    )[0];
    // The assistant writes only inside a turn the visitor opened.
    if (sista?.sida !== 'besokare') throw conflict('no_turn_open', 'no visitor turn is waiting for an answer');
    return row;
  }

  const forberedSvar: Op<'start/forbered-svar'> = async (ctx, input) => {
    assertAllowed(await ctx.check(START_PERM.assistera));
    const row = assistentDialog(ctx, input.dialogId);
    const skal = row.turer >= limits.maxTurer ? ('turer' as const) : tackAtt(ctx) ? ('dygnstak' as const) : null;
    return {
      tillat: skal === null,
      skal,
      sprak: row.sprak,
      turer: turerFor(ctx, row.id),
      utkast: vy(utkastForDialog(ctx, row.id)),
    };
  };

  const assistentSvar: Op<'start/assistent-svar'> = async (ctx, input) => {
    assertAllowed(await ctx.check(START_PERM.assistera));
    const row = assistentDialog(ctx, input.dialogId);
    if (row.turer >= limits.maxTurer) throw conflict('turer_slut', 'this dialog has used its answers; it goes guided');

    const tur = skrivTur(ctx, row.id, 'assistent', input.text);
    const { titel, skiss, ...delar } = input.utkast;
    const utkast = skrivUtkast(ctx, utkastForDialog(ctx, row.id), {
      ...delar,
      ...(titel !== undefined ? { titel: titel.trim() || null } : {}),
      ...(skiss !== undefined ? { skiss } : {}),
    });
    const status = input.klar && row.status === 'oppen' ? 'utkast-klart' : row.status;
    ctx.sql.exec('UPDATE start_dialoger SET turer = turer + 1, status = ? WHERE id = ?', [status, row.id]);

    // What the call cost, toward the day's cap. The input requires a price: a call without one is
    // refused before it gets here, never counted as 0 kr.
    raknaAnrop(ctx, input.kostnadUsd, limits.usdTillSek);
    await rapporteraAnrop(ctx, input.usage);

    ctx.emit({
      type: 'start.assistent-svarade',
      schemaVersion: 1,
      entity: dialogRef(row.id),
      piiClass: 'none',
      payload: { dialog_id: row.id, seq: tur.seq, version: utkast.version, status },
    });
    return { dialog_id: row.id, seq: tur.seq, version: utkast.version, status };
  };

  const gaOverTillGuidat: Op<'start/ga-over-till-guidat'> = async (ctx, input) => {
    assertAllowed(await ctx.check(START_PERM.assistera));
    const row = dialogRow(ctx, input.dialogId);
    if (!row || row.status === 'utgangen') throw notFound('dialog');
    if (row.status === 'overtagen') throw conflict('overtagen', 'this draft has been claimed');
    if (row.lage !== 'ai') throw conflict('guidad', 'this dialog already runs guided');
    ctx.sql.exec(`UPDATE start_dialoger SET lage = 'guidad', guidat_skal = ? WHERE id = ?`, [input.skal, row.id]);
    // A visitor turn still waiting for the model is taken as guided mode takes every answer: as the
    // first part nobody has written yet. Asking that part again would ask what they just answered.
    const sista = ctx.sql.query<{ sida: string; text: string }>(
      'SELECT sida, text FROM start_turer WHERE dialog_id = ? ORDER BY seq DESC LIMIT 1',
      [row.id],
    )[0];
    const utkast = utkastForDialog(ctx, row.id);
    const vantande = sista?.sida === 'besokare' && nastaDel(delarAv(utkast)) !== null ? sista.text : null;
    const { status, tur } = guidatSteg(ctx, { ...row, lage: 'guidad' }, utkast, vantande);
    await rapporteraAnrop(ctx, input.usage);
    ctx.emit({
      type: 'start.dialog-guidad',
      schemaVersion: 1,
      entity: dialogRef(row.id),
      piiClass: 'none',
      payload: { dialog_id: row.id, guidat_skal: input.skal, status },
    });
    return { dialog_id: row.id, guidat_skal: input.skal, status, nasta: tur };
  };

  // A call that was made and priced but gave no answer to write: a reply that did not parse, or an
  // `assistent-svar` that was refused and so rolled back the cost it would have counted. The money
  // was spent either way, so it counts toward the day's cap here, in its own transaction, which no
  // later change to the dialog can roll back.
  const raknaAnropOp: Op<'start/rakna-anrop'> = async (ctx, input) => {
    assertAllowed(await ctx.check(START_PERM.assistera));
    raknaAnrop(ctx, input.kostnadUsd, limits.usdTillSek);
    await rapporteraAnrop(ctx, input.usage);
    ctx.emit({
      type: 'start.anrop-utan-svar',
      schemaVersion: 1,
      entity: dialogRef(input.dialogId),
      piiClass: 'none',
      payload: { dialog_id: input.dialogId, kostnad_usd: input.kostnadUsd },
    });
    return { dialog_id: input.dialogId, kostnad_usd: input.kostnadUsd };
  };

  const dygnstak: Op<'start/dygnstak'> = async (ctx) => {
    assertAllowed(await ctx.check(START_PERM.assistera));
    const dag = dagOf(ctx.now());
    const kostnad = dygnskostnadSek(ctx, dag);
    return { dag, kostnad_sek: kostnad, tak_sek: limits.dygnstakSek, natt: compareDecimal(kostnad, limits.dygnstakSek) >= 0 };
  };

  const taOver: Op<'start/ta-over'> = async (ctx, input) => {
    assertAllowed(await ctx.check(START_PERM.taOver));
    const row = await egenDialog(ctx, input.dialogId, input.nyckel);
    const utkast = utkastForDialog(ctx, row.id);
    if (utkast.overtagen_av !== null) {
      // The same person asking again is answered, not refused: their login came back twice.
      if (utkast.overtagen_av === String(ctx.principal)) return agar(utkast);
      throw conflict('already_claimed', 'this draft has already been claimed');
    }
    const now = ctx.now();
    // The claim closes the share link (owner decision 2026-12-09): what the person writes into
    // their draft from now on is theirs, and a link handed out before the claim must not show it.
    ctx.sql.exec('UPDATE start_utkast SET overtagen_av = ?, overtagen_at = ?, dela_hash = NULL WHERE id = ?', [
      String(ctx.principal),
      now,
      utkast.id,
    ]);
    ctx.sql.exec(`UPDATE start_dialoger SET status = 'overtagen' WHERE id = ?`, [row.id]);
    ctx.emit({
      type: 'start.utkast-overtaget',
      schemaVersion: 1,
      entity: utkastRef(utkast.id),
      piiClass: 'none',
      payload: { id: utkast.id, dialog_id: row.id },
    });
    return agar(utkastRow(ctx, utkast.id));
  };

  /**
   * The drafts the caller claimed: a proof walk over every claimed draft, one `utkast:las` check
   * each, never a WHERE on who claimed it. `pageVisible` reads on past refused rows and seals the
   * continuation so a refused row's position never reaches the caller.
   */
  const minaUtkast: Op<'start/mina-utkast'> = async (ctx, input) =>
    pageVisible(
      (p) => {
        const limit = listLimitOf(p.limit);
        const rows = ctx.sql.query<UtkastRow>(
          `SELECT * FROM start_utkast WHERE overtagen_av IS NOT NULL ${p.cursor ? 'AND id > ?' : ''} ORDER BY id LIMIT ?`,
          p.cursor ? [p.cursor, limit] : [limit],
        );
        return pageOf(rows.map(agar), limit, (r) => r.id);
      },
      input,
      async (row) => (await ctx.check(START_PERM.las, utkastRef(row.id))).allowed,
      { continuation: ctx.pageContinuation('start:mina-utkast', input) },
    );

  const utkast: Op<'start/utkast'> = async (ctx, input) => {
    assertAllowed(await ctx.check(START_PERM.las, utkastRef(input.utkastId)));
    return agar(utkastRow(ctx, input.utkastId));
  };

  const andraMittUtkast: Op<'start/andra-mitt-utkast'> = async (ctx, input) => {
    assertAllowed(await ctx.check(START_PERM.andra, utkastRef(input.utkastId)));
    const row = skrivUtkast(ctx, utkastRow(ctx, input.utkastId), andringarAv(input.andring));
    ctx.emit({
      type: 'start.overtaget-utkast-andrat',
      schemaVersion: 1,
      entity: utkastRef(row.id),
      piiClass: 'none',
      payload: { id: row.id, version: row.version },
    });
    return agar(row);
  };

  const raknare: Op<'start/raknare'> = async (ctx, input) => {
    assertAllowed(await ctx.check(START_PERM.raknare));
    const fran = dagOf(plusDagar(ctx.now(), -(input.dagar - 1)));
    const timmar = ctx.sql.query<{ dag: string; ai: number; guidade: number; topp: number }>(
      `SELECT substr(timme, 1, 10) AS dag, SUM(ai) AS ai, SUM(guidade) AS guidade, MAX(ai) AS topp
         FROM start_timkvot WHERE timme >= ? GROUP BY dag ORDER BY dag`,
      [fran],
    );
    const kostnad = new Map(
      ctx.sql
        .query<{ dag: string; kostnad_sek: string; anrop: number }>(
          'SELECT dag, kostnad_sek, anrop FROM start_dygnskostnad WHERE dag >= ?',
          [fran],
        )
        .map((r) => [r.dag, r]),
    );
    const dagar = [...new Set([...timmar.map((t) => t.dag), ...kostnad.keys()])].sort().map((dag) => {
      const t = timmar.find((r) => r.dag === dag);
      return {
        dag,
        ai: t?.ai ?? 0,
        guidade: t?.guidade ?? 0,
        kostnad_sek: kostnad.get(dag)?.kostnad_sek ?? '0',
        anrop: kostnad.get(dag)?.anrop ?? 0,
      };
    });
    const overtagna =
      ctx.sql.query<{ n: number }>('SELECT COUNT(*) AS n FROM start_utkast WHERE overtagen_av IS NOT NULL')[0]?.n ?? 0;
    return { dagar, mest_ai_pa_en_timme: Math.max(0, ...timmar.map((t) => t.topp)), overtagna };
  };

  /**
   * The expiry pass. A dialog whose draft nobody claimed is trashed when its draft runs out; the
   * derived purge deletes it a day later (`start/radera-dialog`). The per-visitor counts and the
   * salts they were hashed with go after two days, so no visitor's hash outlives its use.
   */
  const utga: Op<'start/utga'> = async (ctx) => {
    assertAllowed(await ctx.check(START_PERM.rensa));
    const now = ctx.now();
    const ids = ctx.sql
      .query<{ dialog_id: string }>(
        `SELECT u.dialog_id FROM start_utkast u JOIN start_dialoger d ON d.id = u.dialog_id
          WHERE u.overtagen_av IS NULL AND u.gar_ut <= ? AND d.status != 'utgangen'
          ORDER BY u.gar_ut LIMIT ?`,
        [now, limits.utgangPerPass],
      )
      .map((r) => r.dialog_id);
    for (const id of ids) {
      ctx.sql.exec(`UPDATE start_dialoger SET status = 'utgangen' WHERE id = ?`, [id]);
      await ctx.trash(dialogRef(id));
    }
    const grans = dagOf(plusDagar(now, -limits.kvotDagar));
    const fore = ctx.sql.query<{ n: number }>('SELECT COUNT(*) AS n FROM start_besokarkvot WHERE dag < ?', [grans])[0]?.n ?? 0;
    ctx.sql.exec('DELETE FROM start_besokarkvot WHERE dag < ?', [grans]);
    ctx.sql.exec('DELETE FROM start_dygnssalt WHERE dag < ?', [grans]);
    // The run cleared its date: the earliest draft and the earliest day left write the next, which is
    // now when the run was full and drafts past their date remain.
    const utkast = ctx.sql.query<{ at: string | null }>(
      `SELECT MIN(u.gar_ut) AS at FROM start_utkast u JOIN start_dialoger d ON d.id = u.dialog_id
        WHERE u.overtagen_av IS NULL AND d.status != 'utgangen'`,
    )[0]?.at;
    const salt = ctx.sql.query<{ dag: string | null }>('SELECT MIN(dag) AS dag FROM start_dygnssalt')[0]?.dag;
    if (utkast) ctx.scheduleDue?.(UTGANG, instant.parse(utkast < now ? now : utkast));
    if (salt) ctx.scheduleDue?.(UTGANG, instant.parse(kvotenRensas(salt)));
    return { utgangna: ids.length, rensade_kvoter: fore };
  };

  const raderaDialog: Op<'start/radera-dialog'> = async (ctx, input) => {
    assertAllowed(await ctx.check(START_PERM.rensa, dialogRef(input.dialogId)));
    const row = dialogRow(ctx, input.dialogId);
    if (!row) return { id: input.dialogId, deleted: false };
    // A claimed draft is never trashed, so this is unreachable for one; refused rather than assumed.
    const agd = ctx.sql.query<{ n: number }>(
      'SELECT COUNT(*) AS n FROM start_utkast WHERE dialog_id = ? AND overtagen_av IS NOT NULL',
      [row.id],
    )[0]!.n;
    if (agd > 0) throw conflict('overtagen', 'a claimed draft is not deleted with its dialog');
    raderaRader(ctx, row.id);
    ctx.emit({
      type: 'start.dialog-raderad',
      schemaVersion: 1,
      entity: dialogRef(row.id),
      piiClass: 'none',
      payload: { id: row.id },
    });
    return { id: row.id, deleted: true };
  };

  /**
   * Forget, at the visitor's word. An unclaimed dialog goes the way an expired one does, now rather
   * than after 30 days: its turns, its draft (and with it the share key's hash), and the dialog row.
   * A claimed draft is its owner's and stays, with the conversation that made it; the dialog key is
   * retired instead, by a hash nobody holds the key to, so no copy of the cookie opens it again.
   * The event names the id and nothing the visitor wrote.
   */
  const glom: Op<'start/glom'> = async (ctx, input) => {
    assertAllowed(await ctx.check(START_PERM.glomma));
    const row = await egenDialog(ctx, input.dialogId, input.nyckel);
    const glomd = row.status !== 'overtagen';
    if (glomd) raderaRader(ctx, row.id);
    else ctx.sql.exec('UPDATE start_dialoger SET nyckel_hash = ? WHERE id = ?', [await sha256(slumpnyckel()), row.id]);
    ctx.emit({
      type: 'start.dialog-glomd',
      schemaVersion: 1,
      entity: dialogRef(row.id),
      piiClass: 'none',
      payload: { id: row.id, glomd },
    });
    return { id: row.id, glomd };
  };

  const bound = operationsFor(startOperations)({
    'start/starta': starta,
    'start/dialog': dialog,
    'start/svara': svara,
    'start/redigera-utkast': redigeraUtkast,
    'start/dela': dela,
    'start/las-delat': lasDelat,
    'start/forbered-svar': forberedSvar,
    'start/assistent-svar': assistentSvar,
    'start/ga-over-till-guidat': gaOverTillGuidat,
    'start/rakna-anrop': raknaAnropOp,
    'start/dygnstak': dygnstak,
    'start/ta-over': taOver,
    'start/mina-utkast': minaUtkast,
    'start/utkast': utkast,
    'start/andra-mitt-utkast': andraMittUtkast,
    'start/raknare': raknare,
    'start/utga': utga,
    'start/radera-dialog': raderaDialog,
    'start/glom': glom,
  });

  return { manifest: startManifest, migrations: startMigrations, ...bound };
}

/** The module every host registers, at the decided limits. */
export const startModule: ModuleRegistration = createStartModule();

/** The order the five parts are written in, for the harness's prompt. */
export { DELAR };
