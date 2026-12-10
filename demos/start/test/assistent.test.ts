import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { addDecimal, mulDecimal } from '@substrat-run/contracts';
import type { ScopeStub } from '@substrat-run/kernel';
import type { SqliteScopeHost } from '@substrat-run/adapter-sqlite';
import type { ModelAttribution, ModelHost } from '@substrat-run/vertical-host/model';
import { buildStartHost, seedStart } from '../src/seed.js';
import { assistentTur, DygnstakNatt, harPris, MODEL_SPEC, tolka } from '../src/assistent.js';
import { fragaFor } from '../src/guide.js';
import { DEFAULT_LIMITS } from '../src/limits.js';

// ============================================================================
// The assistant's turn against a fake model host: what the model answered is
// written back under the assistant's key, and every way it can fail ends with
// the visitor on the next fixed question rather than an error.
// ============================================================================

type Run = { text: string; listUsd: string | null } | Error;

/** A model host that answers each run with the next scripted result, and is configured unless told otherwise. */
function fakeHost(runs: Run[], configured = true): ModelHost & { calls: number } {
  const host = {
    calls: 0,
    status: () => ({ configured }),
    run: async () => {
      host.calls++;
      const next = runs.shift();
      if (!next) throw new Error('fake host: no run scripted');
      if (next instanceof Error) throw next;
      return { text: next.text, line: { listUsd: next.listUsd } };
    },
  };
  return host as unknown as ModelHost & { calls: number };
}

const attribution = {} as ModelAttribution;

describe('the assistant turn', () => {
  let dir: string;
  let host: SqliteScopeHost;
  let besokare: ScopeStub;
  let assistent: ScopeStub;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'start-assistent-'));
    host = buildStartHost(dir);
    const w = await seedStart(host);
    besokare = await host.getScope(w.substrat.services.besokare, w.substrat.tenantId, w.substrat.scopeId);
    assistent = await host.getScope(w.substrat.services.assistent, w.substrat.tenantId, w.substrat.scopeId);
  });
  afterAll(async () => {
    await host.close();
    rmSync(dir, { recursive: true, force: true });
  });

  /** A fresh AI dialog with one visitor answer waiting. */
  async function vantande(besok: string) {
    const d = await besokare.invoke<{ id: string; nyckel: string }>('start/starta', { sprak: 'sv', besokare: besok });
    await besokare.invoke('start/svara', { dialogId: d.id, nyckel: d.nyckel, text: 'Vi bygger altaner.' });
    const las = () =>
      besokare.invoke<{
        dialog: { lage: string; guidat_skal: string | null };
        turer: { sida: string; text: string }[];
        utkast: { titel: string | null; arbetssatt: string };
      }>('start/dialog', { dialogId: d.id, nyckel: d.nyckel });
    return { id: d.id, las };
  }

  it('writes what the model answered, wrapped in prose or not, and counts its price', async () => {
    const d = await vantande('203.0.113.1');
    const fake = fakeHost([
      {
        text: 'Här är mitt svar:\n{"svar":"Vilka jobbar hos er?","utkast":{"titel":"Altanbygget","arbetssatt":"Mätning, offert, bygge."},"klar":false}',
        listUsd: '0.000004',
      },
    ]);
    expect(await assistentTur({ assistent, host: fake, dialogId: d.id, attribution })).toBe('svarat');
    const efter = await d.las();
    expect(efter.dialog.lage).toBe('ai');
    expect(efter.turer.at(-1)).toMatchObject({ sida: 'assistent', text: 'Vilka jobbar hos er?' });
    expect(efter.utkast).toMatchObject({ titel: 'Altanbygget', arbetssatt: 'Mätning, offert, bygge.' });
    expect(await assistent.invoke('start/dygnstak', {})).toMatchObject({ kostnad_sek: '0.000044' });
  });

  const giltigt = '{"svar":"Vilka jobbar hos er?","utkast":{"titel":"Altanbygget"},"klar":false}';

  it.each([
    ['a model call that fails', [new Error('upstream 503')], true, true, 'modellfel'],
    ['the cap guard refusing the call', [new DygnstakNatt('cap')], true, true, 'dygnstak'],
    ['no model configured', [], false, true, 'modellfel'],
    // Fail closed on price (owner decision 2026-12-09): a valid answer whose call came back unpriced is not used.
    ['a call that came back without a price', [{ text: giltigt, listUsd: null }], true, true, 'modellfel'],
    // ...and a model the rate card does not know is never called at all.
    ['a model the rate card has no price for', [{ text: giltigt, listUsd: '0.001' }], true, false, 'modellfel'],
  ] as const)('%s sends the dialog guided, the waiting answer kept', async (namn, runs, configured, prissatt, skal) => {
    const d = await vantande(`198.51.100.${namn.length}`);
    const fake = fakeHost([...runs], configured);
    const fore = await assistent.invoke<{ kostnad_sek: string }>('start/dygnstak', {});
    expect(await assistentTur({ assistent, host: fake, dialogId: d.id, attribution, prissatt: () => prissatt })).toBe('guidat');
    expect(fake.calls).toBe(configured && prissatt ? 1 : 0);
    const efter = await d.las();
    expect(efter.dialog).toMatchObject({ lage: 'guidad', guidat_skal: skal });
    // Nothing the model said was written, and no call was counted: none was priced.
    expect(efter.utkast.titel).not.toBe('Altanbygget');
    expect(await assistent.invoke('start/dygnstak', {})).toMatchObject({ kostnad_sek: fore.kostnad_sek });
    // The waiting answer filled `arbetssatt`, so the visitor is asked the next part, not the same one.
    expect(efter.utkast.arbetssatt).toBe('Vi bygger altaner.');
    expect(efter.turer.at(-1)).toEqual(expect.objectContaining({ sida: 'guide', text: fragaFor('sv', 'roller') }));
  });

  // A call that was made and priced costs money whether or not its answer is used. Both ways it can
  // go unused count it toward the day's cap before the dialog goes guided.
  it.each([
    ['an answer that is not the JSON asked for', false],
    // Another turn answered the waiting visitor first, so this one's `assistent-svar` is refused and
    // its transaction rolls back the cost it would have counted.
    ['an answer the dialog no longer takes', true],
  ] as const)('%s still counts its price, and sends the dialog guided', async (namn, forst) => {
    const d = await vantande(`192.0.2.${namn.length}`);
    const fore = await assistent.invoke<{ kostnad_sek: string }>('start/dygnstak', {});
    const fake = fakeHost([{ text: forst ? giltigt : 'Jag förstår inte.', listUsd: '0.001' }]);
    if (forst) {
      const run = fake.run.bind(fake);
      fake.run = async (...args: Parameters<ModelHost['run']>) => {
        await assistent.invoke('start/assistent-svar', { dialogId: d.id, text: 'Hann före', kostnadUsd: '0.002' });
        return run(...args);
      };
    }
    expect(await assistentTur({ assistent, host: fake, dialogId: d.id, attribution, prissatt: () => true })).toBe('guidat');
    const efter = await d.las();
    expect(efter.dialog).toMatchObject({ lage: 'guidad', guidat_skal: 'modellfel' });
    expect(efter.utkast.titel).not.toBe('Altanbygget');
    const sek = (usd: string) => mulDecimal(usd, DEFAULT_LIMITS.usdTillSek);
    const vantat = forst ? addDecimal(addDecimal(fore.kostnad_sek, sek('0.002')), sek('0.001')) : addDecimal(fore.kostnad_sek, sek('0.001'));
    expect(await assistent.invoke('start/dygnstak', {})).toMatchObject({ kostnad_sek: vantat });
  });

  it('asks the real rate card: the chosen model is priced, an unknown one is not', () => {
    expect(harPris(MODEL_SPEC)).toBe(true);
    expect(harPris('cloudflare:@cf/nobody/unpriced-model')).toBe(false);
  });

  it('reads only the outermost JSON object, and refuses one off the declared shape', () => {
    expect(tolka('```json\n{"svar":"Hej","klar":true}\n```')).toEqual({ svar: 'Hej', utkast: {}, klar: true });
    expect(tolka('{"svar":"","klar":false}')).toBeNull();
    expect(tolka('{"svar":"Hej","utkast":{"skiss":{"steg":"inte en lista","roller":[]}},"klar":false}')).toBeNull();
    expect(tolka('inget här')).toBeNull();
  });

});
