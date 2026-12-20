/**
 * The model gate's vocabulary (D-101, D-102): what a store driver may ask the gate, and what an upload
 * and a verified object name may say about the caller.
 */
import { describe, expect, it } from 'vitest';
import {
  EMBED_MAX_TEXT_BYTES,
  EMBED_MAX_TEXTS,
  EMBED_REFUSAL_STATUS,
  embedRequest,
  MODEL_GATE_DAILY_BYTES_DEFAULT,
  modelBudgetFigure,
  modelGateClaim,
  modelGateProps,
  modelGateRecordAnswer,
  modelGateScope,
} from '../src/model-gate.js';

describe('embedRequest', () => {
  it('holds a call to 1–100 non-empty texts of at most 32 KiB of UTF-8 each, refused rather than cut', () => {
    expect(EMBED_MAX_TEXTS).toBe(100);
    expect(EMBED_MAX_TEXT_BYTES).toBe(32 * 1024);
    // 'é' is one code unit and two bytes: a limit counted in code units would take the 32 769-byte text.
    const atLimit = 'a'.repeat(EMBED_MAX_TEXT_BYTES - 2) + 'é';
    const overLimit = 'a'.repeat(EMBED_MAX_TEXT_BYTES - 1) + 'é';
    for (const [why, texts, ok] of [
      ['one text', ['a'], true],
      ['100 texts', Array.from({ length: 100 }, () => 'a'), true],
      ['a text of exactly 32 KiB', [atLimit], true],
      ['no texts', [], false],
      ['101 texts', Array.from({ length: 101 }, () => 'a'), false],
      ['an empty text', ['a', ''], false],
      ['a text of 32 KiB + 1 byte, in 32 KiB code units', [overLimit], false],
      ['a lone surrogate, which has no UTF-8 bytes to count', ['a\ud800b'], false],
      // '😀' is two code units and four bytes.
      ['an astral character ending exactly at 32 KiB', ['a'.repeat(EMBED_MAX_TEXT_BYTES - 4) + '😀'], true],
      ['an astral character one byte past 32 KiB', ['a'.repeat(EMBED_MAX_TEXT_BYTES - 3) + '😀'], false],
    ] as const) {
      expect(embedRequest.safeParse({ texts }).success, why).toBe(ok);
    }
  });

  it('reads model: null as no model named, and refuses an empty name or a field it does not take', () => {
    expect(embedRequest.parse({ texts: ['a'], model: null }).model).toBeUndefined();
    expect(embedRequest.parse({ texts: ['a'] }).model).toBeUndefined();
    expect(embedRequest.parse({ texts: ['a'], model: 'cloudflare:@cf/baai/bge-m3' }).model).toBe('cloudflare:@cf/baai/bge-m3');
    // A catalog id is `provider:model`, and a bounded one: it can be echoed in a refusal.
    for (const model of ['', '@cf/baai/bge-m3', ':bge-m3', 'cloudflare:', `cloudflare:${'x'.repeat(190)}`]) {
      expect(embedRequest.safeParse({ texts: ['a'], model }).success, model.slice(0, 30)).toBe(false);
    }
    expect(embedRequest.safeParse({ texts: ['a'], model: `cloudflare:${'x'.repeat(189)}` }).success).toBe(true);
    // The request names what to embed, never whom for: the tenant comes from the verified object.
    expect(embedRequest.safeParse({ texts: ['a'], tenantId: '01ARZ3NDEKTSV4RRFFQ69G5FAV' }).success).toBe(false);
  });
});

describe('the caller: props an upload sets, a claim from the verified object name', () => {
  const claim = { tenantId: '01ARZ3NDEKTSV4RRFFQ69G5FAV', scopeId: '01BX5ZZKBKACTAV9WEVGEMMVRZ', app: 'todo' };

  it('takes exactly the app and the driver as props, and the tenant, scope and app as a claim', () => {
    expect(modelGateProps.safeParse({ app: 'todo', driver: 'graph' }).success).toBe(true);
    expect(modelGateProps.safeParse({ app: 'todo' }).success).toBe(false);
    expect(modelGateProps.safeParse({ app: 'todo', driver: 'graph', tenantId: claim.tenantId }).success).toBe(false);
    expect(modelGateClaim.safeParse(claim).success).toBe(true);
    expect(modelGateClaim.safeParse({ ...claim, driver: 'graph' }).success).toBe(false);
  });
});

describe('what the control plane answers the exit (ModelGateCalls)', () => {
  it('says a scope is on record with its jurisdiction and hold, or why not, and nothing else', () => {
    expect(modelGateScope.safeParse({ ok: true, jurisdiction: 'global', heldUntil: null }).success).toBe(true);
    expect(modelGateScope.parse({ ok: true, jurisdiction: 'eu', heldUntil: '2027-01-01T00:00:00Z' })).toEqual({
      ok: true,
      jurisdiction: 'eu',
      heldUntil: '2027-01-01T00:00:00.000Z',
    });
    expect(modelGateScope.safeParse({ ok: false, detail: 'not a scope of todo in that tenant' }).success).toBe(true);
    expect(modelGateScope.safeParse({ ok: true, jurisdiction: 'mars', heldUntil: null }).success).toBe(false);
    expect(modelGateScope.safeParse({ ok: true, jurisdiction: 'global', heldUntil: null, vertical: 'todo' }).success).toBe(false);
  });

  it('names the standing figure beside a raise and its end, in whole bytes, null for the exit default', () => {
    expect(MODEL_GATE_DAILY_BYTES_DEFAULT).toBe(4_000_000_000);
    const raise = { bytesPerDay: 8_000_000_000, until: '2026-12-19T00:00:00Z' };
    for (const [why, figure, ok] of [
      ['the exit default', { standingBytes: null, raise: null }, true],
      ['a standing figure', { standingBytes: 1_000, raise: null }, true],
      ['a raise over the default', { standingBytes: null, raise }, true],
      ['a raise over a standing figure', { standingBytes: 1_000, raise }, true],
      ['a raise with no end', { standingBytes: null, raise: { bytesPerDay: 1_000, until: null } }, false],
      ['a raise with no figure', { standingBytes: null, raise: { bytesPerDay: null, until: raise.until } }, false],
      ['no bytes', { standingBytes: 0, raise: null }, false],
      ['part of a byte', { standingBytes: 1.5, raise: null }, false],
      ['a raise of part of a byte', { standingBytes: null, raise: { ...raise, bytesPerDay: 1.5 } }, false],
      ['the old flat shape', { bytesPerDay: null, until: null }, false],
      ['another field', { standingBytes: null, raise: null, app: 'todo' }, false],
      ['another field in the raise', { standingBytes: null, raise: { ...raise, app: 'todo' } }, false],
    ] as const) {
      expect(modelBudgetFigure.safeParse(figure).success, why).toBe(ok);
    }
  });

  it('says whether a line was recorded, or why it was refused', () => {
    expect(modelGateRecordAnswer.safeParse({ ok: true, recorded: false }).success).toBe(true);
    expect(modelGateRecordAnswer.safeParse({ ok: false, detail: 'not a usage line' }).success).toBe(true);
    expect(modelGateRecordAnswer.safeParse({ ok: true }).success).toBe(false);
  });

  it('answers a gate that could not reach what it checks with a 503 of its own, apart from the switch', () => {
    expect(EMBED_REFUSAL_STATUS.unavailable).toBe(503);
    expect(EMBED_REFUSAL_STATUS['not-offered']).toBe(503);
  });
});
