/**
 * The deployed desk with its schedules due by an event (#3540), under `vitest.workers-due.config.ts`:
 * the worker `src/worker.generated.ts` builds, with `SUBSTRAT_PURGE_DUE=event` bound as a push binds
 * it when the control plane sets the switch, and the deployment's own sweeper as `SWEEPER`.
 *
 * What only a Durable Object shows: an operation's commit arms the scope's one alarm for the work it
 * made due, the sweeper's pass leaves that schedule to the alarm rather than running it too, and the
 * alarm runs it once, through the host this worker registers with `mountPlatformSurface`, with no
 * sweeper in between (#3540). The node suites hold when each schedule is due
 * (`test/schedules-due.test.ts`); this holds who runs it on the platform.
 */
import { SELF, env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { principalId, scopeId, tenantId, type PrincipalId, type ScopeId } from '@substrat-run/contracts';
import { ulid } from '@substrat-run/kernel';
import { CloudflareScopeHost, SCOPE_SWEEPER_NAME, type ScopeSweepReport, type ScopeSweeperDo } from '@substrat-run/adapter-cloudflare';
import { MODULES } from '../../src/provision.js';

const t = tenantId.parse(ulid());
const owner = principalId.parse(ulid());
const desk = scopeId.parse(ulid());
const PAST = '2020-01-01T00:00:00.000Z';
const HOUR = 3_600_000;

/** The scope's record of its due alarm (`PURGE_ALARM_KEY` in adapter-cloudflare's scope object). */
const ALARM_KEY = 'substrat:purge-alarm';
type AlarmState = { tenantId: string; scopeId: string; notBefore?: number; schedules?: true };

const entitlements = (JSON.parse(env.TEST_INSTALL_ENTITLEMENTS) as string[]).map((entitlementKey) => ({
  entitlementKey,
  expiresAt: null,
  quota: null,
  plan: null,
  grantedAt: null,
  grantedBy: null,
}));

function host(): CloudflareScopeHost {
  const h = new CloudflareScopeHost({ scope: env.SCOPE });
  for (const m of MODULES) h.registerModule(m);
  return h;
}

const scopeObject = (s: ScopeId) => env.SCOPE.get(env.SCOPE.idFromName(s));
const alarmOf = (s: ScopeId) => runInDurableObject(scopeObject(s), (_i, state) => state.storage.getAlarm());
const sweeper = () => env.SWEEPER.get(env.SWEEPER.idFromName(SCOPE_SWEEPER_NAME)) as DurableObjectStub & ScopeSweeperDo;

/** Hold the scope's alarm off, as the adapter's own suite does: it still arms, never before a year out. */
const hold = (s: ScopeId) =>
  runInDurableObject(scopeObject(s), async (_i, state) => {
    await state.storage.deleteAlarm();
    const held = await state.storage.get<AlarmState>(ALARM_KEY);
    await state.storage.put(ALARM_KEY, { ...held!, notBefore: Date.now() + 365 * 24 * HOUR });
  });
/** Lift the hold and run the scope's alarm now, as the runtime would at its instant. */
const fire = async (s: ScopeId): Promise<boolean> => {
  await runInDurableObject(scopeObject(s), async (_i, state) => {
    const { notBefore: _lifted, ...held } = (await state.storage.get<AlarmState>(ALARM_KEY))!;
    await state.storage.put(ALARM_KEY, held);
  });
  return runDurableObjectAlarm(scopeObject(s));
};

async function sweep(): Promise<ScopeSweepReport> {
  const outcome = await sweeper().sweepNow();
  if ('error' in outcome) throw new Error(`the pass sank whole: ${outcome.error}`);
  return outcome;
}

async function relayOf(s: ScopeId): Promise<PrincipalId> {
  const config = await env.AUTH.get(env.AUTH.idFromName(t)).getScopeConfig(s);
  return principalId.parse((JSON.parse(config['ticket0:services']!) as { relay: string }).relay);
}

const conversation = async (id: string) =>
  (await host().getScope(owner, t, desk)).invoke<{ state: string; snoozed_until: string | null }>('ticket0/get-conversation', {
    conversationId: id,
  });

describe("ticket0 on workerd — the desk's schedules are due by an event (#3540)", () => {
  it("a snooze's commit arms the scope's alarm; the pass leaves the wake to it, and the alarm wakes it once", async () => {
    const res = await SELF.fetch('https://ticket0.test/internal/provision', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-substrat-platform': env.PLATFORM_SECRET },
      body: JSON.stringify({ tenantId: t, scopeId: desk, owner, entitlements }),
    });
    expect(res.status).toBe(201);

    // The first pass runs each of the seven once, on its cadence, which puts each on the form, and
    // tells the scope its sweeper takes the alarm's call. The saved-reply purge is due by its binned
    // rows under the same switch (#3580), and an empty bin has none.
    expect((await sweep()).schedules).toEqual({ scopes: 1, fired: 7, skipped: 1, failed: 0 });

    const relay = await host().getScope(await relayOf(desk), t, desk);
    const arrived = await relay.invoke<{ conversation_id: string }>('ticket0/ingest-message', {
      conversationId: null,
      contactEmail: 'later@customer.example',
      contactName: 'Later',
      subject: 'Something for later',
      bodyText: 'No rush on this one.',
      emailMessageId: '<due-by-event@mail.example>',
    });
    const admin = await host().getScope(owner, t, desk);
    await admin.invoke('ticket0/assign', { conversationId: arrived.conversation_id, assignee: null });
    const until = new Date(Date.now() + HOUR).toISOString();
    await admin.invoke('ticket0/snooze', { conversationId: arrived.conversation_id, until });
    // The snooze's own commit armed the scope's alarm, for the instant the snooze ends.
    expect(await alarmOf(desk)).toBe(Date.parse(until));

    // The hour passes. The alarm is held first: workerd fires an alarm set in the past at once, which
    // would race what follows. Then every schedule's last run is aged past its cadence, so a pass that
    // still ran on the cadence would run all seven. It runs none: the wake is the alarm's.
    await hold(desk);
    await runInDurableObject(scopeObject(desk), (_i, state) => {
      state.storage.sql.exec(`UPDATE ticket0_conversations SET snoozed_until = ? WHERE id = ?`, PAST, arrived.conversation_id);
      state.storage.sql.exec(`UPDATE _substrat_schedule_state SET due_at = ? WHERE schedule_op = 'ticket0/wake-snoozed'`, PAST);
      state.storage.sql.exec(`UPDATE _substrat_schedule_state SET last_run_at = ? WHERE kind = 'schedule'`, PAST);
    });
    const pass = await sweep();
    expect(pass.errors).toEqual([]);
    expect(pass.schedules?.fired).toBe(0);
    expect(await conversation(arrived.conversation_id)).toMatchObject({ state: 'snoozed' });

    // The alarm, lifted, runs what is due for this scope through the worker's own host, and the wake runs.
    expect(await fire(desk)).toBe(true);
    expect(await conversation(arrived.conversation_id)).toMatchObject({ state: 'open', snoozed_until: null });

    // Once: neither another pass nor the re-armed alarm runs it again.
    expect((await sweep()).schedules?.fired).toBe(0);
  });
});
