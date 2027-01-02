import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { errorCodeOf, platformActorId, type ModuleId, type Page } from '@substrat-run/contracts';
import { manualClock, ulid, type ManualClock, type ScopeStub } from '@substrat-run/kernel';
import type { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import { buildStartHost, seedStart, type Install, type StartWorld } from '../src/seed.js';
import { createStartModule } from '../src/module.js';
import { DEFAULT_LIMITS, type StartLimits } from '../src/limits.js';
import { fragaFor } from '../src/guide.js';
import { INGEN_DIALOG } from '../src/operations.js';
import { UTKAST_SHAPE } from '../src/provision.js';

// ============================================================================
// The start dialog, replayed headlessly from the concept (§8): a visitor talks
// their way to a draft without signing in, the assistant fills it, a link reader
// reads it, a signed-in person claims it, and staff see only counters. Then the
// doors that must stay shut: another visitor's key, the link reader's reach, a
// second claimant, the visitor posing as the assistant, the other tenant. Every
// refusal is pinned to its code and message and sits beside an open neighbour.
// ============================================================================

const START = '@substrat-run/demo-start' as ModuleId;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

interface Dialog {
  id: string;
  lage: 'ai' | 'guidad';
  status: string;
  guidat_skal: string | null;
  nyckel: string;
  utkast_id: string;
  fraga: { seq: number; sida: string; text: string };
}
interface Utkast {
  id: string;
  titel: string | null;
  arbetssatt: string;
  roller: string;
  regler: string;
  kopplingar: string;
  nasta_ar: string;
  skiss: { steg: string[]; roller: string[] };
  version: number;
  delad: boolean;
  overtagen: boolean;
}
interface Svar {
  seq: number;
  lage: string;
  status: string;
  nasta: { sida: string; text: string } | null;
  utkast: Utkast;
}

/** A refusal's code and message, or `null` when the call went through. */
async function refusal(p: Promise<unknown>): Promise<{ code: string | undefined; message: string } | null> {
  return p.then(
    () => null,
    (e: Error) => ({ code: errorCodeOf(e), message: e.message }),
  );
}

async function world(limits: Partial<StartLimits>, clock: ManualClock, options: { purgeDue?: 'cadence' | 'event' } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'start-scenario-'));
  const host = buildStartHost(dir, [createStartModule({ ...DEFAULT_LIMITS, ...limits })], clock.read, options);
  const w = await seedStart(host);
  const as = (principal: string, at: Install = w.substrat) =>
    host.getScope(principal as never, at.tenantId, at.scopeId);
  const svc = async (at: Install = w.substrat) => ({
    besokare: await as(at.services.besokare, at),
    lanklasare: await as(at.services.lanklasare, at),
    assistent: await as(at.services.assistent, at),
  });
  const rows = (sql: string, args: unknown[] = []) => {
    const db = new Database(join(dir, `${w.substrat.tenantId}__${w.substrat.scopeId}.sqlite`), { readonly: true });
    try {
      return db.prepare(sql).all(...args) as Record<string, unknown>[];
    } finally {
      db.close();
    }
  };
  return { dir, host, w, as, svc, rows };
}

describe('start: a visitor talks their way to a draft, and the doors around it hold', () => {
  const clock = manualClock('2026-12-09T10:05:00.000Z');
  let dir: string;
  let host: SqliteScopeHost;
  let w: StartWorld;
  let besokare: ScopeStub;
  let lanklasare: ScopeStub;
  let assistent: ScopeStub;
  let ada: ScopeStub;
  let bo: ScopeStub;
  let stina: ScopeStub;
  let a: Dialog; // visitor A's dialog, AI
  let b: Dialog; // visitor B's dialog, AI
  let delnyckel: string;

  beforeAll(async () => {
    const x = await world({ aiPerTimme: 2 }, clock);
    ({ dir, host, w } = x);
    ({ besokare, lanklasare, assistent } = await x.svc());
    ada = await x.as(w.ada);
    bo = await x.as(w.bo);
    stina = await x.as(w.stina);
  });

  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('a visitor starts an AI dialog and gets its key and the opening question', async () => {
    a = await besokare.invoke<Dialog>('start/starta', { sprak: 'sv', besokare: '203.0.113.1' });
    expect(a).toMatchObject({ lage: 'ai', status: 'oppen', guidat_skal: null, sprak: 'sv', turer: 0 });
    expect(a.nyckel).toMatch(/^[0-9a-f]{64}$/);
    // What the visitor gets is the declared view: no key hash, and none of the kernel's own columns.
    expect(Object.keys(a).sort()).toEqual(
      ['fraga', 'guidat_skal', 'id', 'lage', 'nyckel', 'sprak', 'startad', 'status', 'turer', 'utkast_id'],
    );
    expect(a.fraga).toMatchObject({ seq: 1, sida: 'guide', text: fragaFor('sv', 'arbetssatt') });
  });

  it('the visitor answers, and the assistant fills the draft from it', async () => {
    const svar = await besokare.invoke<Svar>('start/svara', {
      dialogId: a.id,
      nyckel: a.nyckel,
      text: 'Vi lagar cyklar. Kunden lämnar in, vi felsöker, lagar och fakturerar.',
    });
    // AI mode: no fixed question comes back; the assistant answers next.
    expect(svar).toMatchObject({ seq: 2, lage: 'ai', status: 'oppen', nasta: null });

    const forberedd = await assistent.invoke<{ tillat: boolean; skal: null; turer: unknown[] }>('start/forbered-svar', {
      dialogId: a.id,
    });
    expect(forberedd).toMatchObject({ tillat: true, skal: null });
    expect(forberedd.turer).toHaveLength(2);

    const skrivet = await assistent.invoke<{ seq: number; version: number; status: string }>('start/assistent-svar', {
      dialogId: a.id,
      text: 'Tack! Vilka är det som jobbar med ärendena?',
      utkast: {
        titel: 'Cykelverkstaden',
        arbetssatt: 'Inlämning, felsökning, lagning, faktura.',
        skiss: { steg: ['Inlämning', 'Felsökning', 'Lagning', 'Faktura'], roller: [] },
      },
      kostnadUsd: '0.002',
    });
    expect(skrivet).toEqual({ dialog_id: a.id, seq: 3, version: 2, status: 'oppen' });
  });

  it('the assistant answers only a waiting visitor turn, and the visitor cannot pose as it', async () => {
    expect(
      await refusal(assistent.invoke('start/assistent-svar', { dialogId: a.id, text: 'Igen', kostnadUsd: '0.001' })),
    ).toEqual({ code: 'conflict', message: expect.stringMatching(/no visitor turn is waiting/) });

    await besokare.invoke('start/svara', { dialogId: a.id, nyckel: a.nyckel, text: 'Verkstadschef och mekaniker.' });
    // The visitor holds the key, but not the assistant's permission.
    expect(
      await refusal(besokare.invoke('start/assistent-svar', { dialogId: a.id, text: 'Klart!', klar: true, kostnadUsd: '0.001' })),
    ).toEqual({ code: 'permission_denied', message: 'permission denied: dialog:assistera' });
    // An answer without a price is refused, never counted as 0 kr toward the daily cap.
    expect(
      await refusal(assistent.invoke('start/assistent-svar', { dialogId: a.id, text: 'Klart!', klar: true, kostnadUsd: null })),
    ).toEqual({ code: 'validation_failed', message: expect.stringMatching(/kostnadUsd/) });

    // The control: the assistant's door is open for the same turn, and it can finish the draft.
    const klar = await assistent.invoke<{ status: string; version: number }>('start/assistent-svar', {
      dialogId: a.id,
      text: 'Då har vi ett första utkast.',
      utkast: {
        roller: 'Verkstadschef, mekaniker.',
        regler: 'En skickad faktura är låst.',
        kopplingar: 'Fortnox.',
        nasta_ar: 'Bokning på nätet.',
        skiss: { steg: ['Inlämning', 'Felsökning', 'Lagning', 'Faktura'], roller: ['Verkstadschef', 'Mekaniker'] },
      },
      klar: true,
      kostnadUsd: '0.003',
    });
    expect(klar).toMatchObject({ status: 'utkast-klart', version: 3 });
  });

  it('the visitor renames a step in the sketch, and the version moves', async () => {
    const utkast = await besokare.invoke<Utkast>('start/redigera-utkast', {
      dialogId: a.id,
      nyckel: a.nyckel,
      andring: { del: 'skiss', skiss: { steg: ['Inlämning', 'Diagnos', 'Lagning', 'Faktura'], roller: ['Verkstadschef', 'Mekaniker'] } },
    });
    expect(utkast.version).toBe(4);
    expect(utkast.skiss.steg).toEqual(['Inlämning', 'Diagnos', 'Lagning', 'Faktura']);
    expect(utkast).toMatchObject({ titel: 'Cykelverkstaden', regler: 'En skickad faktura är låst.', delad: false });
  });

  it("another visitor's key opens nothing of A's dialog", async () => {
    b = await besokare.invoke<Dialog>('start/starta', { sprak: 'en', besokare: '198.51.100.7' });
    expect(b).toMatchObject({ lage: 'ai', sprak: 'en' });
    expect(b.fraga.text).toBe(fragaFor('en', 'arbetssatt'));

    for (const [op, extra] of [
      ['start/dialog', {}],
      ['start/svara', { text: 'Hej' }],
      ['start/redigera-utkast', { andring: { del: 'regler', text: 'x' } }],
      ['start/dela', {}],
      ['start/ta-over', {}],
    ] as const) {
      const stub = op === 'start/ta-over' ? ada : besokare;
      expect(await refusal(stub.invoke(op, { dialogId: a.id, nyckel: b.nyckel, ...extra })), op).toEqual({
        code: 'not_found',
        message: 'dialog not found',
      });
    }
    // The control: A's own key still opens it.
    const egen = await besokare.invoke<{ dialog: { id: string }; turer: unknown[] }>('start/dialog', {
      dialogId: a.id,
      nyckel: a.nyckel,
    });
    expect(egen.dialog.id).toBe(a.id);
    expect(egen.turer).toHaveLength(5);
  });

  it('the homepage reads the same refusal: any other 404 would hide a dialog that is still there', () => {
    expect(INGEN_DIALOG).toBe('dialog not found');
    const page = readFileSync(new URL('../site/assets/start.js', import.meta.url), 'utf8');
    expect(page).toContain(`e.message === '${INGEN_DIALOG}'`);
  });

  it('a share key reads the draft, and nothing else', async () => {
    ({ delnyckel } = await besokare.invoke<{ delnyckel: string }>('start/dela', { dialogId: a.id, nyckel: a.nyckel }));
    const delat = await lanklasare.invoke<Utkast>('start/las-delat', { delnyckel });
    expect(delat).toMatchObject({ id: a.utkast_id, titel: 'Cykelverkstaden', delad: true, overtagen: false });

    expect(await refusal(lanklasare.invoke('start/las-delat', { delnyckel: 'f'.repeat(64) }))).toEqual({
      code: 'not_found',
      message: 'draft not found',
    });
    // The share key is not the dialog key, and the link reader holds no visitor door anyway.
    expect(await refusal(besokare.invoke('start/dialog', { dialogId: a.id, nyckel: delnyckel }))).toEqual({
      code: 'not_found',
      message: 'dialog not found',
    });
    expect(await refusal(lanklasare.invoke('start/svara', { dialogId: a.id, nyckel: a.nyckel, text: 'Hej' }))).toEqual({
      code: 'permission_denied',
      message: 'permission denied: dialog:svara',
    });
    expect(
      await refusal(lanklasare.invoke('start/redigera-utkast', { dialogId: a.id, nyckel: a.nyckel, andring: { del: 'titel', text: 'x' } })),
    ).toEqual({ code: 'permission_denied', message: 'permission denied: utkast:redigera' });
  });

  it('past the hourly limit a new dialog runs guided, and completes on the fixed questions', async () => {
    const c = await besokare.invoke<Dialog>('start/starta', { sprak: 'sv', besokare: '192.0.2.9' });
    expect(c).toMatchObject({ lage: 'guidad', guidat_skal: 'timkvot' });

    const svar = [
      'Kunden ringer, vi bokar och åker ut.',
      'Ägaren och två montörer.',
      'Ett jobb får inte faktureras två gånger.',
      'Fortnox och Google Kalender.',
      'Kunderna ska kunna boka själva.',
    ];
    const nasta: (string | undefined)[] = [];
    let sista!: Svar;
    for (const text of svar) {
      sista = await besokare.invoke<Svar>('start/svara', { dialogId: c.id, nyckel: c.nyckel, text });
      nasta.push(sista.nasta?.text);
    }
    expect(nasta.slice(0, 4)).toEqual([
      fragaFor('sv', 'roller'),
      fragaFor('sv', 'regler'),
      fragaFor('sv', 'kopplingar'),
      fragaFor('sv', 'nasta_ar'),
    ]);
    expect(sista.status).toBe('utkast-klart');
    expect(sista.utkast).toMatchObject({
      titel: 'Kunden ringer, vi bokar och åker ut.',
      arbetssatt: svar[0],
      roller: svar[1],
      nasta_ar: svar[4],
      skiss: { steg: ['Kunden ringer', 'vi bokar', 'åker ut'], roller: ['Ägaren', 'två montörer'] },
    });

    expect(await refusal(besokare.invoke('start/svara', { dialogId: c.id, nyckel: c.nyckel, text: 'En sak till' }))).toEqual({
      code: 'conflict',
      message: expect.stringMatching(/the draft is complete/),
    });
    // No model answers a guided dialog.
    expect(await refusal(assistent.invoke('start/forbered-svar', { dialogId: c.id }))).toEqual({
      code: 'conflict',
      message: expect.stringMatching(/runs guided/),
    });
  });

  it('a visitor past three AI dialogs a day runs guided, even in a fresh hour', async () => {
    clock.advance(HOUR);
    for (let i = 0; i < 2; i++) {
      const d = await besokare.invoke<Dialog>('start/starta', { sprak: 'sv', besokare: '203.0.113.1' });
      expect(d.lage).toBe('ai');
    }
    clock.advance(HOUR);
    const fjarde = await besokare.invoke<Dialog>('start/starta', { sprak: 'sv', besokare: '203.0.113.1' });
    expect(fjarde).toMatchObject({ lage: 'guidad', guidat_skal: 'besokargrans' });
    // The control: another visitor in the same hour still gets the model.
    const annan = await besokare.invoke<Dialog>('start/starta', { sprak: 'sv', besokare: '198.51.100.99' });
    expect(annan.lage).toBe('ai');
  });

  it('a signed-in person claims the draft with the key, once, and reads it as theirs', async () => {
    const agd = await ada.invoke<Utkast & { overtagen_at: string }>('start/ta-over', { dialogId: a.id, nyckel: a.nyckel });
    expect(agd).toMatchObject({ id: a.utkast_id, titel: 'Cykelverkstaden', overtagen: true, delad: false });
    expect(agd.overtagen_at).toBe(clock.now());
    // What the claim route does next: the declared shape on the claimed draft.
    await host.admin.grantEntityShape(platformActorId.parse(ulid()), {
      principalId: w.ada,
      node: { tenantId: w.substrat.tenantId, scopeId: w.substrat.scopeId },
      entity: { entityType: 'utkast', entityId: a.utkast_id },
      permissions: UTKAST_SHAPE,
      grantedBy: w.ada,
    });

    // Asking again is the same answer, not a second claim.
    const igen = await ada.invoke<{ overtagen_at: string }>('start/ta-over', { dialogId: a.id, nyckel: a.nyckel });
    expect(igen.overtagen_at).toBe(agd.overtagen_at);

    const mitt = await ada.invoke<Utkast>('start/utkast', { utkastId: a.utkast_id });
    expect(mitt.skiss.steg).toEqual(['Inlämning', 'Diagnos', 'Lagning', 'Faktura']);
    const mina = await ada.invoke<Page<{ id: string }>>('start/mina-utkast', {});
    expect(mina.entries.map((u) => u.id)).toEqual([a.utkast_id]);

    const andrat = await ada.invoke<Utkast>('start/andra-mitt-utkast', {
      utkastId: a.utkast_id,
      andring: { del: 'nasta_ar', text: 'Bokning på nätet och SMS när cykeln är klar.' },
    });
    expect(andrat.version).toBe(5);
  });

  it('after the claim, nobody else gets the draft: not Bo, not the visitor, not the link', async () => {
    // Bo holds the same role and the dialog key, and still cannot claim it.
    expect(await refusal(bo.invoke('start/ta-over', { dialogId: a.id, nyckel: a.nyckel }))).toEqual({
      code: 'conflict',
      message: 'this draft has already been claimed',
    });
    expect(await refusal(bo.invoke('start/utkast', { utkastId: a.utkast_id }))).toEqual({
      code: 'permission_denied',
      message: 'permission denied: utkast:las',
    });
    expect(await refusal(bo.invoke('start/andra-mitt-utkast', { utkastId: a.utkast_id, andring: { del: 'titel', text: 'Mitt' } }))).toEqual({
      code: 'permission_denied',
      message: 'permission denied: utkast:andra',
    });
    expect((await bo.invoke<Page<unknown>>('start/mina-utkast', {})).entries).toEqual([]);

    // The dialog key, which may sit in a cookie on a shared computer, learns that the draft was
    // claimed and its id: neither the owner's edit above nor the conversation behind it.
    const efter = await besokare.invoke<{ dialog: { status: string }; turer: unknown[]; utkast: unknown }>(
      'start/dialog',
      { dialogId: a.id, nyckel: a.nyckel },
    );
    expect(efter).toEqual({
      dialog: expect.objectContaining({ id: a.id, status: 'overtagen' }),
      turer: [],
      utkast: { id: a.utkast_id, overtagen: true },
    });
    // The control: the owner reads the edit through her own door.
    expect((await ada.invoke<Utkast>('start/utkast', { utkastId: a.utkast_id })).nasta_ar).toBe(
      'Bokning på nätet och SMS när cykeln är klar.',
    );

    // The visitor hands the draft over by claiming it: their writes stop there.
    expect(await refusal(besokare.invoke('start/svara', { dialogId: a.id, nyckel: a.nyckel, text: 'En sak till' }))).toEqual({
      code: 'conflict',
      message: expect.stringMatching(/has been claimed/),
    });
    expect(
      await refusal(besokare.invoke('start/redigera-utkast', { dialogId: a.id, nyckel: a.nyckel, andring: { del: 'titel', text: 'x' } })),
    ).toEqual({ code: 'conflict', message: expect.stringMatching(/has been claimed/) });

    // The claim closed the share link: the key that read the draft before reads nothing now,
    // and the visitor cannot hand out a new one.
    expect(await refusal(lanklasare.invoke('start/las-delat', { delnyckel }))).toEqual({
      code: 'not_found',
      message: 'draft not found',
    });
    expect(await refusal(besokare.invoke('start/dela', { dialogId: a.id, nyckel: a.nyckel }))).toEqual({
      code: 'conflict',
      message: expect.stringMatching(/has been claimed/),
    });

    // B's own unclaimed draft is still B's to claim: the control that ta-over is open.
    const bs = await bo.invoke<{ id: string }>('start/ta-over', { dialogId: b.id, nyckel: b.nyckel });
    expect(bs.id).toBe(b.utkast_id);
  });

  it('staff see counters and never content; nobody else sees the counters', async () => {
    const r = await stina.invoke<{
      dagar: { dag: string; ai: number; guidade: number; kostnad_sek: string; anrop: number }[];
      mest_ai_pa_en_timme: number;
      overtagna: number;
    }>('start/raknare', { dagar: 7 });
    // Five AI dialogs and two guided ones; two model calls at 0.005 USD × 11 = 0.055 kr.
    expect(r.dagar).toEqual([{ dag: '2026-12-09', ai: 5, guidade: 2, kostnad_sek: '0.055', anrop: 2 }]);
    expect(r.mest_ai_pa_en_timme).toBe(2);
    expect(r.overtagna).toBe(2);
    expect(JSON.stringify(r)).not.toMatch(/Cykelverkstaden|faktura/i);

    expect(await refusal(ada.invoke('start/raknare', {}))).toEqual({
      code: 'permission_denied',
      message: 'permission denied: start:raknare',
    });
    // And staff hold no door into a draft.
    expect(await refusal(stina.invoke('start/utkast', { utkastId: a.utkast_id }))).toEqual({
      code: 'permission_denied',
      message: 'permission denied: utkast:las',
    });
  });

  it('the other tenant reaches nothing here: its person, and its service accounts', async () => {
    const rut = await host.getScope(w.rut, w.substrat.tenantId, w.substrat.scopeId);
    expect(await refusal(rut.invoke('start/raknare', {}))).toMatchObject({ code: 'permission_denied' });
    expect((await rut.invoke<Page<unknown>>('start/mina-utkast', {})).entries).toEqual([]);

    const acmeBesokare = await host.getScope(w.acme.services.besokare, w.substrat.tenantId, w.substrat.scopeId);
    expect(await refusal(acmeBesokare.invoke('start/starta', { sprak: 'sv', besokare: '203.0.113.50' }))).toEqual({
      code: 'permission_denied',
      message: 'permission denied: dialog:starta',
    });
    const acmeAssistent = await host.getScope(w.acme.services.assistent, w.substrat.tenantId, w.substrat.scopeId);
    expect(await refusal(acmeAssistent.invoke('start/forbered-svar', { dialogId: b.id }))).toEqual({
      code: 'permission_denied',
      message: 'permission denied: dialog:assistera',
    });
    // The control: Rut's own staff door at home is open.
    const hemma = await host.getScope(w.rut, w.acme.tenantId, w.acme.scopeId);
    expect((await hemma.invoke<{ dagar: unknown[] }>('start/raknare', {})).dagar).toEqual([]);
  });
});

describe('start: the daily cap moves a running dialog to guided, and lifts the next day', () => {
  const clock = manualClock('2026-12-09T08:00:00.000Z');
  let x: Awaited<ReturnType<typeof world>>;
  let s: Awaited<ReturnType<Awaited<ReturnType<typeof world>>['svc']>>;

  beforeAll(async () => {
    // 0.1 kr a day: one 0.01 USD call (0.11 kr at 11 kr/USD) reaches it.
    x = await world({ dygnstakSek: '0.1' }, clock);
    s = await x.svc();
  });
  afterAll(async () => {
    await x.host.close();
    rmSync(x.dir, { recursive: true, force: true });
  });

  it('reaching the cap mid-dialog sends that dialog guided, and the draft still completes', async () => {
    const d = await s.besokare.invoke<Dialog>('start/starta', { sprak: 'sv', besokare: '203.0.113.1' });
    expect(d.lage).toBe('ai');
    await s.besokare.invoke('start/svara', { dialogId: d.id, nyckel: d.nyckel, text: 'Vi städar kontor.' });
    expect(await s.assistent.invoke<{ natt: boolean }>('start/dygnstak', {})).toEqual({
      dag: '2026-12-09',
      kostnad_sek: '0',
      tak_sek: '0.1',
      natt: false,
    });
    await s.assistent.invoke('start/assistent-svar', {
      dialogId: d.id,
      text: 'Vilka jobbar hos er?',
      utkast: { arbetssatt: 'Kontorsstädning.' },
      kostnadUsd: '0.01',
    });
    expect(await s.assistent.invoke('start/dygnstak', {})).toEqual({
      dag: '2026-12-09',
      kostnad_sek: '0.11',
      tak_sek: '0.1',
      natt: true,
    });

    await s.besokare.invoke('start/svara', { dialogId: d.id, nyckel: d.nyckel, text: 'Fem städare och en arbetsledare.' });
    expect(await s.assistent.invoke('start/forbered-svar', { dialogId: d.id })).toMatchObject({
      tillat: false,
      skal: 'dygnstak',
    });
    const guidad = await s.assistent.invoke<{ guidat_skal: string; nasta: { text: string } }>('start/ga-over-till-guidat', {
      dialogId: d.id,
      skal: 'dygnstak',
    });
    // The visitor's waiting answer is taken for `roller`, the first empty part, so `regler` is next.
    expect(guidad).toMatchObject({ guidat_skal: 'dygnstak', status: 'oppen', nasta: { text: fragaFor('sv', 'regler') } });
    expect(await refusal(s.assistent.invoke('start/ga-over-till-guidat', { dialogId: d.id, skal: 'dygnstak' }))).toEqual({
      code: 'conflict',
      message: expect.stringMatching(/already runs guided/),
    });

    let sista!: Svar;
    for (const text of ['Nycklar lämnas aldrig ut.', 'Fortnox.', 'Fler kunder.']) {
      sista = await s.besokare.invoke<Svar>('start/svara', { dialogId: d.id, nyckel: d.nyckel, text });
    }
    expect(sista.status).toBe('utkast-klart');
    expect(sista.utkast).toMatchObject({ arbetssatt: 'Kontorsstädning.', roller: 'Fem städare och en arbetsledare.' });
  });

  it('a new dialog the same day starts guided; the next day the model is back', async () => {
    const samma = await s.besokare.invoke<Dialog>('start/starta', { sprak: 'en', besokare: '198.51.100.7' });
    expect(samma).toMatchObject({ lage: 'guidad', guidat_skal: 'dygnstak' });
    clock.advance(DAY);
    const nasta = await s.besokare.invoke<Dialog>('start/starta', { sprak: 'en', besokare: '198.51.100.7' });
    expect(nasta).toMatchObject({ lage: 'ai', guidat_skal: null });
  });
});

describe('start: an unclaimed dialog expires after 30 days and is deleted a day later', () => {
  const clock = manualClock('2026-12-09T08:00:00.000Z');
  let x: Awaited<ReturnType<typeof world>>;
  let s: Awaited<ReturnType<Awaited<ReturnType<typeof world>>['svc']>>;
  let glomd: Dialog;
  let agd: Dialog;

  beforeAll(async () => {
    x = await world({}, clock);
    s = await x.svc();
    glomd = await s.besokare.invoke<Dialog>('start/starta', { sprak: 'sv', besokare: '203.0.113.1' });
    await s.besokare.invoke('start/svara', { dialogId: glomd.id, nyckel: glomd.nyckel, text: 'Vi säljer blommor.' });
    agd = await s.besokare.invoke<Dialog>('start/starta', { sprak: 'sv', besokare: '203.0.113.2' });
    const ada = await x.as(x.w.ada);
    await ada.invoke('start/ta-over', { dialogId: agd.id, nyckel: agd.nyckel });
  });
  afterAll(async () => {
    await x.host.close();
    rmSync(x.dir, { recursive: true, force: true });
  });

  it('nothing expires inside the 30 days', async () => {
    clock.advance(29 * DAY);
    await x.host.runDueSchedules(START, x.w.substrat.tenantId, x.w.substrat.scopeId);
    const egen = await s.besokare.invoke<{ dialog: { status: string } }>('start/dialog', {
      dialogId: glomd.id,
      nyckel: glomd.nyckel,
    });
    expect(egen.dialog.status).toBe('oppen');
  });

  it('past 30 days the unclaimed dialog is gone to its key, and the claimed one is kept', async () => {
    clock.advance(2 * DAY);
    await x.host.runDueSchedules(START, x.w.substrat.tenantId, x.w.substrat.scopeId);
    expect(await refusal(s.besokare.invoke('start/dialog', { dialogId: glomd.id, nyckel: glomd.nyckel }))).toEqual({
      code: 'not_found',
      message: 'dialog not found',
    });
    expect(x.rows('SELECT id, status FROM start_dialoger ORDER BY id')).toEqual(
      [
        { id: glomd.id, status: 'utgangen' },
        { id: agd.id, status: 'overtagen' },
      ].sort((p, q) => p.id.localeCompare(q.id)),
    );
    // The per-visitor counts and the day salts older than two days are gone with it.
    expect(x.rows('SELECT COUNT(*) AS n FROM start_besokarkvot')).toEqual([{ n: 0 }]);
    expect(x.rows('SELECT COUNT(*) AS n FROM start_dygnssalt')).toEqual([{ n: 0 }]);
  });

  it('a day after expiry the dialog, its turns and its draft are deleted; the claimed one stays whole', async () => {
    clock.advance(DAY + HOUR);
    await x.host.runDueSchedules(START, x.w.substrat.tenantId, x.w.substrat.scopeId);
    expect(x.rows('SELECT id FROM start_dialoger')).toEqual([{ id: agd.id }]);
    expect(x.rows('SELECT DISTINCT dialog_id FROM start_turer')).toEqual([{ dialog_id: agd.id }]);
    expect(x.rows('SELECT dialog_id FROM start_utkast')).toEqual([{ dialog_id: agd.id }]);
  });
});

describe('start: a visitor forgets their dialog, and it is gone', () => {
  const clock = manualClock('2026-12-10T09:00:00.000Z');
  let x: Awaited<ReturnType<typeof world>>;
  let s: Awaited<ReturnType<Awaited<ReturnType<typeof world>>['svc']>>;
  let a: Dialog;
  let b: Dialog;
  let delnyckel: string;

  beforeAll(async () => {
    x = await world({}, clock);
    s = await x.svc();
    a = await s.besokare.invoke<Dialog>('start/starta', { sprak: 'sv', besokare: '203.0.113.1' });
    await s.besokare.invoke('start/svara', { dialogId: a.id, nyckel: a.nyckel, text: 'Vi lagar cyklar i Malmö.' });
    ({ delnyckel } = await s.besokare.invoke<{ delnyckel: string }>('start/dela', { dialogId: a.id, nyckel: a.nyckel }));
    b = await s.besokare.invoke<Dialog>('start/starta', { sprak: 'sv', besokare: '203.0.113.2' });
    await s.besokare.invoke('start/svara', { dialogId: b.id, nyckel: b.nyckel, text: 'Vi städar kontor.' });
  });
  afterAll(async () => {
    await x.host.close();
    rmSync(x.dir, { recursive: true, force: true });
  });

  it("another visitor's key cannot forget A's dialog", async () => {
    expect(await refusal(s.besokare.invoke('start/glom', { dialogId: a.id, nyckel: b.nyckel }))).toEqual({
      code: 'not_found',
      message: 'dialog not found',
    });
    const egen = await s.besokare.invoke<{ turer: unknown[] }>('start/dialog', { dialogId: a.id, nyckel: a.nyckel });
    expect(egen.turer.length).toBeGreaterThan(0);
  });

  it('forgetting deletes the turns, the draft and the share link, and a new dialog starts empty', async () => {
    expect(await s.besokare.invoke('start/glom', { dialogId: a.id, nyckel: a.nyckel })).toEqual({ id: a.id, glomd: true });

    expect(x.rows('SELECT id FROM start_dialoger WHERE id = ?', [a.id])).toEqual([]);
    expect(x.rows('SELECT seq FROM start_turer WHERE dialog_id = ?', [a.id])).toEqual([]);
    expect(x.rows('SELECT id FROM start_utkast WHERE dialog_id = ?', [a.id])).toEqual([]);
    expect(await refusal(s.besokare.invoke('start/dialog', { dialogId: a.id, nyckel: a.nyckel }))).toEqual({
      code: 'not_found',
      message: 'dialog not found',
    });
    expect((await refusal(s.lanklasare.invoke('start/las-delat', { delnyckel })))?.code).toBe('not_found');
    // Forgetting twice finds nothing to forget.
    expect((await refusal(s.besokare.invoke('start/glom', { dialogId: a.id, nyckel: a.nyckel })))?.code).toBe('not_found');

    // The event says which dialog was forgotten, and nothing the visitor wrote.
    const [ev] = x.rows("SELECT payload FROM _substrat_outbox WHERE type = 'start.dialog-glomd'");
    expect(JSON.parse(String(ev!.payload))).toEqual({ id: a.id, glomd: true });
    expect(x.rows('SELECT COUNT(*) AS n FROM _substrat_outbox WHERE payload LIKE ?', ['%cyklar%'])).toEqual([{ n: 0 }]);

    // The neighbour: B's dialog is untouched.
    const bs = await s.besokare.invoke<{ turer: { text: string }[] }>('start/dialog', { dialogId: b.id, nyckel: b.nyckel });
    expect(bs.turer.map((t) => t.text)).toContain('Vi städar kontor.');

    // Starting over: a new dialog holds the opening question and an empty draft, nothing of A's.
    const ny = await s.besokare.invoke<Dialog>('start/starta', { sprak: 'sv', besokare: '203.0.113.1' });
    const nyVy = await s.besokare.invoke<{ turer: { sida: string }[]; utkast: Utkast }>('start/dialog', {
      dialogId: ny.id,
      nyckel: ny.nyckel,
    });
    expect(nyVy.turer.map((t) => t.sida)).toEqual(['guide']);
    expect(nyVy.utkast).toMatchObject({ titel: null, arbetssatt: '', delad: false, version: 1 });
  });

  it("forgetting a claimed dialog retires the key and leaves the owner's draft", async () => {
    const ada = await x.as(x.w.ada);
    await ada.invoke('start/ta-over', { dialogId: b.id, nyckel: b.nyckel });
    expect(await s.besokare.invoke('start/glom', { dialogId: b.id, nyckel: b.nyckel })).toEqual({ id: b.id, glomd: false });
    expect(await refusal(s.besokare.invoke('start/dialog', { dialogId: b.id, nyckel: b.nyckel }))).toEqual({
      code: 'not_found',
      message: 'dialog not found',
    });
    expect(x.rows('SELECT status FROM start_dialoger WHERE id = ?', [b.id])).toEqual([{ status: 'overtagen' }]);
    expect(x.rows('SELECT COUNT(*) AS n FROM start_utkast WHERE dialog_id = ?', [b.id])).toEqual([{ n: 1 }]);
  });
});

describe('start: the expiry is due by event, so a scope nobody talks to is not woken (K-69)', () => {
  it('wakes for the day\'s counts, then for the draft, then for nothing', async () => {
    const clock = manualClock('2026-12-09T08:00:00.000Z');
    const x = await world({ utgangPerPass: 1 }, clock, { purgeDue: 'event' });
    const { tenantId, scopeId } = x.w.substrat;
    const alarm = () => x.host.dueAlarmAt(tenantId, scopeId);
    const pass = async () => (await x.host.runDueSchedules(START, tenantId, scopeId)).fired;
    try {
      // The first run, on the cadence, puts the schedules on the form; with no dialog nothing is due.
      await pass();
      expect(await alarm()).toBeNull();

      const s = await x.svc();
      for (const besokare of ['203.0.113.1', '203.0.113.2']) await s.besokare.invoke('start/starta', { sprak: 'sv', besokare });
      // The 9th's counts are kept on the 10th and the 11th, and go when the 12th starts.
      expect(await alarm()).toBe('2026-12-12T00:00:00.000Z');
      clock.set('2026-12-12T00:00:00.000Z');
      expect(await pass()).toBe(1);
      expect(x.rows('SELECT COUNT(*) AS n FROM start_dygnssalt')).toEqual([{ n: 0 }]);

      expect(await alarm()).toBe('2027-01-08T08:00:00.000Z');
      clock.set('2027-01-08T08:00:00.000Z');
      await pass();
      // One a run here: the second draft is past its date, so the schedule is due again at once.
      expect(x.rows(`SELECT status FROM start_dialoger ORDER BY status`).map((r) => r.status)).toEqual(['oppen', 'utgangen']);
      expect(await alarm()).toBe('2027-01-08T08:00:00.000Z');
      await pass();
      expect(x.rows(`SELECT COUNT(*) AS n FROM start_dialoger WHERE status = 'utgangen'`)).toEqual([{ n: 2 }]);

      // What is left is the purge a day later, and after it the scope rests.
      clock.advance(DAY + HOUR);
      await pass();
      await pass();
      expect(x.rows('SELECT COUNT(*) AS n FROM start_dialoger')).toEqual([{ n: 0 }]);
      expect(await alarm()).toBeNull();
    } finally {
      await x.host.close();
      rmSync(x.dir, { recursive: true, force: true });
    }
  });
});
