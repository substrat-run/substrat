import { describe, expect, it, vi } from 'vitest';
import type { OpsFailureEntry, PlatformActorId, Scope, ScopeId, TenantId } from '@substrat-run/contracts';
import { opsFailureFingerprint } from '@substrat-run/contracts';
import { ScopeNotHeld, unknownScopeRefusal, type OpsFailureInput, type OpsFailureFilter } from '@substrat-run/kernel';
import { ControlPlaneError } from '@substrat-run/control-plane-api';
import { drainedOrNotHeld } from '../src/event-drain-not-held.js';
import {
  UNRECORDED_ASK_SLOTS,
  UNRECORDED_REFILE_MS,
  passSlotOf,
  unrecordedAskSlot,
  unrecordedPassOf,
} from '../src/platform-request-unrecorded.js';

/**
 * #4319 — a scope whose deployment refuses the intent drain as unknown for its tenant (#2035) was
 * asked on every 15-minute pass, for ever. The pass now files it once, says so in one line, and
 * asks it again only in its own slot of the day. Nothing is written into the scope.
 */

const ACTOR = 'actor' as PlatformActorId;
const DAY = '2026-12-26';
const at = (slot: number, plusDays = 0) =>
  new Date(Date.parse(`${DAY}T00:00:00.000Z`) + plusDays * 86_400_000 + slot * 15 * 60_000 + 60_000);

/** The directory's failure ledger, honouring the filter the pass reads it with. */
function ledger(opts: { failReads?: boolean } = {}) {
  const rows: (OpsFailureEntry & { fingerprint: string })[] = [];
  let seq = 0;
  let clock = new Date(0);
  const admin = {
    listOpsFailures: vi.fn(async (_a: PlatformActorId, f: OpsFailureFilter = {}) => {
      if (opts.failReads) throw new Error('directory down');
      const hit = rows
        .filter((r) => (!f.fingerprint || r.fingerprint === f.fingerprint) && (!f.since || r.at >= f.since))
        .filter((r) => !f.cursor || r.id < f.cursor)
        .sort((a, b) => b.id.localeCompare(a.id));
      return hit.slice(0, f.limit ?? hit.length);
    }),
    recordOpsFailure: vi.fn(async (r: OpsFailureInput) => {
      seq += 1;
      rows.push({
        id: String(seq).padStart(26, '0'),
        at: clock.toISOString(),
        fingerprint: opsFailureFingerprint(r),
        version: null, status: null, origin: null, reference: null, vertical: null,
        stage: r.stage ?? null, code: r.code ?? null, tenantId: r.tenantId ?? null, scopeId: r.scopeId ?? null,
        operation: r.operation, actor: r.actor, message: r.message,
      } as unknown as OpsFailureEntry & { fingerprint: string });
    }),
  };
  return { admin, rows, setClock: (d: Date) => { clock = d; } };
}

const T = 'tenant-a' as TenantId;
const scopeIds = (n: number, prefix = '01JUNRECORDEDSCOPE') =>
  Array.from({ length: n }, (_, i) => `${prefix}${String(i).padStart(26 - prefix.length, '0')}` as ScopeId);
const active = (id: ScopeId, over: Partial<Scope> = {}) => ({ id, tenantId: T, status: 'active', kind: 'install', ...over }) as Scope;
const refusal = (s: ScopeId) => new ControlPlaneError(404, `GET /internal/platform-requests (404): ${unknownScopeRefusal(T, s)}`);

/** A deployment that refuses the scopes in `refusing`, counting every call it is made. */
function deployment(refusing: ReadonlySet<string>) {
  const calls = { total: 0, refused: 0 };
  const drainOf = (s: ScopeId) => async () => {
    calls.total += 1;
    if (refusing.has(s)) {
      calls.refused += 1;
      throw refusal(s);
    }
    return { drained: 0 };
  };
  return { calls, drainOf };
}

/** One pass over `scopes`, as the scheduled handler runs it; `false` runs it as it ran before #4319. */
async function pass(
  scopes: readonly ScopeId[],
  dep: ReturnType<typeof deployment>,
  led: ReturnType<typeof ledger>,
  now: Date,
  backOff: boolean,
  log: (line: unknown) => void = () => {},
) {
  led.setClock(now);
  const unrecorded = backOff ? await unrecordedPassOf({ admin: led.admin, actor: ACTOR, now, log }) : undefined;
  let recordReads = 0;
  const outcomes = { ok: 0, standing: 0, failed: 0 };
  for (const s of scopes) {
    try {
      await drainedOrNotHeld({
        tenantId: T,
        scopeId: s,
        drain: dep.drainOf(s),
        record: async () => { recordReads += 1; return active(s); },
        ...(unrecorded ? { unrecorded } : {}),
      });
      outcomes.ok += 1;
    } catch (err) {
      if (err instanceof ScopeNotHeld) outcomes.standing += 1;
      else outcomes.failed += 1;
    }
  }
  await unrecorded?.file();
  return { recordReads, outcomes, unrecorded };
}

describe('the unrecorded back-off (#4319)', () => {
  it('spreads the ask slots over the day and maps a pass time onto one', () => {
    const slots = new Set(scopeIds(2000).map(unrecordedAskSlot));
    expect(slots.size).toBeGreaterThan(UNRECORDED_ASK_SLOTS * 0.9);
    for (const slot of slots) expect(slot).toBeGreaterThanOrEqual(0), expect(slot).toBeLessThan(UNRECORDED_ASK_SLOTS);
    expect(passSlotOf(new Date('2026-12-26T00:00:30.000Z'))).toBe(0);
    expect(passSlotOf(new Date('2026-12-26T00:16:00.000Z'))).toBe(1);
    expect(passSlotOf(new Date('2026-12-26T23:59:00.000Z'))).toBe(UNRECORDED_ASK_SLOTS - 1);
  });

  it('files a refused scope once, in one line, and holds it as standing instead of failing the pass', async () => {
    const [s] = scopeIds(1);
    const led = ledger();
    const dep = deployment(new Set([s!]));
    const lines: unknown[] = [];
    const first = await pass([s!], dep, led, at(0), true, (l) => lines.push(l));
    expect(first.outcomes).toEqual({ ok: 0, standing: 1, failed: 0 });
    expect(led.rows).toHaveLength(1);
    // Staff's row: no tenant (#2540), and the refusal's own code.
    expect(led.rows[0]).toMatchObject({ operation: 'sweep.platform-request', stage: 'unrecorded', code: 'not_found', tenantId: null, scopeId: s });
    expect(lines).toEqual([expect.objectContaining({ substrat: 'platform-request-unrecorded', scopeId: s })]);
    // A later pass, in a fresh isolate, that is not the scope's slot: no call, no read of the record, no row, no line.
    const later = (unrecordedAskSlot(s!) + 1) % UNRECORDED_ASK_SLOTS || 1;
    const second = await pass([s!], dep, led, at(later), true, (l) => lines.push(l));
    expect(dep.calls.total).toBe(1);
    expect(second.recordReads).toBe(0);
    expect(second.outcomes.standing).toBe(1);
    expect(led.rows).toHaveLength(1);
    expect(lines).toHaveLength(1);
  });

  it('asks a filed scope again in its own slot, and lets it drain once it converged', async () => {
    const [s] = scopeIds(1);
    const led = ledger();
    const refusing = new Set<string>([s!]);
    const dep = deployment(refusing);
    await pass([s!], dep, led, at(0), true);
    const slot = unrecordedAskSlot(s!) || 1;
    // Still refused in its slot: asked, standing, not filed again.
    const asked = await pass([s!], dep, led, at(slot), true);
    expect(dep.calls.refused).toBe(2);
    expect(asked.outcomes.standing).toBe(1);
    expect(led.rows).toHaveLength(1);
    // A push recorded its tenant: the next day's slot drains it.
    refusing.clear();
    const converged = await pass([s!], dep, led, at(slot, 1), true);
    expect(converged.outcomes.ok).toBe(1);
  });

  it('files a scope again once its row is a week old, so a lasting refusal is said weekly', async () => {
    const [s] = scopeIds(1);
    const led = ledger();
    const dep = deployment(new Set([s!]));
    await pass([s!], dep, led, at(0), true);
    const notSlot = unrecordedAskSlot(s!) === 2 ? 3 : 2;
    await pass([s!], dep, led, at(notSlot, UNRECORDED_REFILE_MS / 86_400_000 + 1), true);
    expect(led.rows).toHaveLength(2);
  });

  it('keeps an expiring snapshot fork on its own path (#4140), apart from the unrecorded', async () => {
    const [s] = scopeIds(1);
    const led = ledger();
    const unrecorded = await unrecordedPassOf({ admin: led.admin, actor: ACTOR, now: at(0), log: () => {} });
    const fork = active(s!, { kind: 'archive', forkedFrom: 'x' as ScopeId, expiresAt: '2027-01-01T00:00:00.000Z' } as Partial<Scope>);
    await expect(
      drainedOrNotHeld({ tenantId: T, scopeId: s!, drain: async () => { throw refusal(s!); }, record: async () => fork, unrecorded }),
    ).rejects.toBeInstanceOf(ScopeNotHeld);
    expect(unrecorded.standing(s!)).toBe(false);
    await unrecorded.file();
    expect(led.rows).toEqual([]);
  });

  it('asks every scope and files nothing when the ledger cannot be read', async () => {
    const [s] = scopeIds(1);
    const led = ledger({ failReads: true });
    const dep = deployment(new Set([s!]));
    const lines: unknown[] = [];
    await pass([s!], dep, led, at(1), true, (l) => lines.push(l));
    await pass([s!], dep, led, at(2), true, (l) => lines.push(l));
    expect(dep.calls.refused).toBe(2);
    expect(led.admin.recordOpsFailure).not.toHaveBeenCalled();
    expect(lines).toEqual([
      expect.objectContaining({ substrat: 'platform-request-unrecorded-unread' }),
      expect.objectContaining({ substrat: 'platform-request-unrecorded-unread' }),
    ]);
  });

  it('counts calls and writes over one day of passes at 2,000 scopes, before and after', async () => {
    const scopes = scopeIds(2000);
    const refused = scopes.filter((_, i) => i % 57 === 0).slice(0, 35);
    const refusing = new Set<string>(refused);
    const day = async (backOff: boolean) => {
      const led = ledger();
      const dep = deployment(refusing);
      let recordReads = 0;
      let lines = 0;
      for (let slot = 0; slot < UNRECORDED_ASK_SLOTS; slot += 1) {
        recordReads += (await pass(scopes, dep, led, at(slot), backOff, () => { lines += 1; })).recordReads;
      }
      return {
        deploymentCalls: dep.calls.total,
        refusals: dep.calls.refused,
        recordReads,
        ledgerReads: led.admin.listOpsFailures.mock.calls.length,
        ledgerWrites: led.admin.recordOpsFailure.mock.calls.length,
        lines,
      };
    };
    const before = await day(false);
    const after = await day(true);
    // Each refusal is two lines in the app's logs (the warn line and its error line).
    expect(before).toEqual({ deploymentCalls: 192_000, refusals: 3_360, recordReads: 3_360, ledgerReads: 0, ledgerWrites: 0, lines: 0 });
    const reasked = refused.filter((s) => unrecordedAskSlot(s) !== 0).length;
    expect(after).toEqual({
      deploymentCalls: 192_000 - 3_360 + 35 + reasked,
      refusals: 35 + reasked,
      recordReads: 35 + reasked,
      ledgerReads: UNRECORDED_ASK_SLOTS,
      ledgerWrites: 35,
      lines: 35,
    });
  }, 10_000);
});
