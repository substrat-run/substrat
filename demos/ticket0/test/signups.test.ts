/**
 * The waiting list and the newsletter list — double opt-in, from the open internet.
 *
 * Every test here drives an OPERATION as the principal that would really make the
 * call: the desk's signup service for the public door, `desk-admin` for the list.
 * Nothing reads the table directly except the one place that has to stand in for a
 * mail client, and that is called out where it happens.
 *
 * Time moves on purpose, through a `manualClock`, because two of the rules this file
 * exists to hold are about elapsed time: the resend throttle, and the hour the new-
 * address ceiling counts over. Shrinking either window to zero to get a pass would
 * leave both untested, which is the state this suite was written to end.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CLEARED_EMAIL_MARKER, manualClock, type ManualClock, type ScopeHost, type ScopeStub } from '@substrat-run/kernel';
import {
  EMAIL_SENT,
  SEND_EMAIL_KIND,
  isPlatformRequest,
  type CountedPage,
  type PlatformRequest,
  type SendEmailRequest,
} from '@substrat-run/contracts';
import { SIGNUP_HOURLY_MAX, SIGNUP_RESEND_SECONDS } from '../spec/model.js';
import { buildHost, seed, type Desk, type World } from '../src/seed.js';

let dir: string;
let host: ScopeHost;
let world: World;
let clock: ManualClock;

/** The origin the seeded Substrat desk actually lists. Anything else is refused. */
let origin = '';

/** Where the host says the desk's links point. The operation builds the mail from it. */
const PUBLIC_ORIGIN = 'https://desk.example';

interface Submitted {
  id: string;
  kind: 'waitlist' | 'newsletter';
  state: 'pending' | 'confirmed' | 'unsubscribed';
}
interface SignupRow {
  id: string;
  kind: string;
  email: string;
  unsubscribe_token: string;
  note: string | null;
  state: string;
  origin: string;
  requested_at: string;
  confirmed_at: string | null;
  unsubscribed_at: string | null;
}

/** The public door: the desk's signup service, which is what the host acts as. */
async function door(desk: Desk): Promise<ScopeStub> {
  return host.getScope(desk.signup.principal, desk.tenant, desk.scope);
}

/** The list, as the one role that may read it. */
async function admin(desk: Desk): Promise<ScopeStub> {
  return host.getScope(desk.admin.principal, desk.tenant, desk.scope);
}

async function submit(
  desk: Desk,
  input: { kind: 'waitlist' | 'newsletter'; email: string; note?: string | null; origin?: string },
): Promise<Submitted> {
  return (await (await door(desk)).invoke('ticket0/submit-signup', {
    kind: input.kind,
    email: input.email,
    note: input.note ?? null,
    origin: input.origin ?? origin,
    publicOrigin: PUBLIC_ORIGIN,
  })) as Submitted;
}

/**
 * The confirmation mails a signup queued (#3374 B1), oldest first: the email intents about that
 * signup in the desk's journal. This is the one place that stands in for a mail client — the
 * token is read out of the link in the message, which is the only place it goes.
 */
async function mailsFor(desk: Desk, signupId: string): Promise<PlatformRequest[]> {
  return (await host.listPlatformRequestHistory(desk.tenant, desk.scope, { kind: SEND_EMAIL_KIND, limit: 200 }))
    .filter(isPlatformRequest)
    .filter((r) => (r.payload as Partial<SendEmailRequest>).about?.entityId === signupId)
    .reverse();
}

/** The `t=` of a link in a mail's text part. */
function tokenIn(mail: PlatformRequest, path: '/confirm' | '/unsubscribe'): string {
  const text = (mail.payload as SendEmailRequest).text;
  const url = text.split('\n').find((line) => line.startsWith(`${PUBLIC_ORIGIN}${path}?t=`));
  expect(url).toBeDefined();
  return new URL(url!).searchParams.get('t')!;
}

/** The confirm token in the newest mail a signup queued. */
async function confirmTokenOf(desk: Desk, signupId: string): Promise<string> {
  return tokenIn((await mailsFor(desk, signupId)).at(-1)!, '/confirm');
}

/** Settle every queued mail of a desk as the platform's drain would on a send, which clears it. */
async function deliverAll(desk: Desk): Promise<void> {
  for (const r of (await host.listPlatformRequests(desk.tenant, desk.scope)).filter(isPlatformRequest)) {
    if (r.kind !== SEND_EMAIL_KIND) continue;
    await host.settlePlatformRequest(desk.tenant, desk.scope, r.id, {
      status: 'done',
      event: {
        type: EMAIL_SENT,
        entity: { entityType: 'signup', entityId: (r.payload as SendEmailRequest).about!.entityId },
        payload: { request: r.id, about: (r.payload as SendEmailRequest).about!, sender: 'platform', messageId: null, attempts: 1, code: null, status: null },
      },
    });
  }
}

/** Every row on a list, read the way the screen reads it. */
async function list(desk: Desk, filters: Record<string, string> = {}): Promise<SignupRow[]> {
  const page = (await (await admin(desk)).invoke('ticket0/list-signups', {
    ...filters,
    limit: 100,
  })) as CountedPage<SignupRow>;
  return page.entries;
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'ticket0-signups-'));
  clock = manualClock('2026-03-02T09:00:00.000Z');
  host = buildHost(dir, clock.read);
  world = await seed(host);
  const declared = (await (await door(world.substrat)).invoke('ticket0/signup-origins', {})) as {
    origins: string[];
  };
  origin = declared.origins[0] as string;
  expect(origin).toBeTruthy();
}, 60_000);

afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('the door', () => {
  it('refuses a page the desk has not listed', async () => {
    await expect(
      submit(world.substrat, {
        kind: 'waitlist',
        email: 'nowhere@example.com',
        origin: 'https://not-listed.example',
      }),
    ).rejects.toThrow(/takes no signups/);
  });

  /**
   * The two lists are separate doors into one table, and this is what says so: the
   * same address on both is two rows, and neither knows about the other.
   */
  it('lets one address be on both lists', async () => {
    const both = 'both@customer.example';
    const a = await submit(world.substrat, { kind: 'waitlist', email: both });
    const b = await submit(world.substrat, { kind: 'newsletter', email: both });
    expect(a.id).not.toBe(b.id);
    expect(await mailsFor(world.substrat, a.id)).toHaveLength(1);
    expect(await mailsFor(world.substrat, b.id)).toHaveLength(1);
  });

  /**
   * One desk cannot see another's list. Not a permission check — `desk-admin` on the
   * Substrat desk genuinely holds `signup:read` — but a SCOPE boundary, which is the
   * thing that would still hold if the permission were misconfigured.
   */
  it('keeps one desk’s list out of another desk’s reach', async () => {
    const kestrelRows = await list(world.kestrel);
    expect(kestrelRows.map((r) => r.email)).not.toContain('both@customer.example');
  });
});

describe('nobody is on a list until they click', () => {
  const address = 'quiet@customer.example';
  let token = '';

  it('starts pending, and says so', async () => {
    const result = await submit(world.substrat, {
      kind: 'waitlist',
      email: address,
      note: 'A field-service app for lift inspections.',
    });
    expect(result.state).toBe('pending');
    expect(result).not.toHaveProperty('confirmToken');
    token = await confirmTokenOf(world.substrat, result.id);
    expect(token).toBeTruthy();

    const row = (await list(world.substrat, { kind: 'waitlist', state: 'pending' })).find(
      (r) => r.email === address,
    );
    expect(row).toBeDefined();
    expect(row?.note).toBe('A field-service app for lift inspections.');
  });

  /**
   * The read is what a screen and an export both go through. It must not hand back the
   * capability that MANUFACTURES a consent record — and it must hand back the one that
   * only removes, because the Monday send needs a way out for every recipient and a
   * sender that cannot see the token cannot put one in the mail.
   */
  it('withholds the confirm hash and returns the unsubscribe token', async () => {
    const row = (await list(world.substrat, { kind: 'waitlist', state: 'pending' })).find(
      (r) => r.email === address,
    );
    expect(row).toBeDefined();
    expect(row).not.toHaveProperty('confirm_token_hash');
    expect(row?.unsubscribe_token).toBeTruthy();
  });

  it('confirms when the link is clicked', async () => {
    const confirmed = (await (await door(world.substrat)).invoke('ticket0/confirm-signup', {
      token,
    })) as SignupRow;
    expect(confirmed.state).toBe('confirmed');
    expect(confirmed.confirmed_at).not.toBeNull();
  });

  /**
   * The link works ONCE. The hash is nulled when it is spent, so a second click finds
   * nothing — which is also why a spent link and a forged one are the same answer.
   */
  it('refuses the same link a second time', async () => {
    await expect(
      (await door(world.substrat)).invoke('ticket0/confirm-signup', { token }),
    ).rejects.toThrow(/not valid/);
  });

  it('refuses a token nobody ever issued', async () => {
    await expect(
      (await door(world.substrat)).invoke('ticket0/confirm-signup', { token: 'not-a-real-token' }),
    ).rejects.toThrow(/not valid/);
  });
});

describe('a second submission', () => {
  const address = 'again@customer.example';

  it('re-issues nothing inside the throttle', async () => {
    const first = await submit(world.substrat, { kind: 'newsletter', email: address });
    expect(await mailsFor(world.substrat, first.id)).toHaveLength(1);

    // Same person, same minute — a double click, a back button, an impatient reload.
    const second = await submit(world.substrat, { kind: 'newsletter', email: address });
    expect(second.id).toBe(first.id);
    expect(await mailsFor(world.substrat, first.id)).toHaveLength(1);

    // And still one row, not two.
    const rows = await list(world.substrat, { kind: 'newsletter' });
    expect(rows.filter((r) => r.email === address)).toHaveLength(1);
  });

  it('re-issues once the throttle has lapsed — the mail never arrived', async () => {
    clock.advance((SIGNUP_RESEND_SECONDS + 1) * 1000);
    const third = await submit(world.substrat, { kind: 'newsletter', email: address });
    expect(await mailsFor(world.substrat, third.id)).toHaveLength(2);
  });

  /**
   * The membership oracle, closed. An address already confirmed gets the same shaped
   * answer as a first-time one — no error, no token, nothing a stranger could use to
   * ask this form who is on the list one address at a time.
   */
  it('says nothing about an address that is already confirmed', async () => {
    const confirmed = 'known@customer.example';
    const first = await submit(world.substrat, { kind: 'newsletter', email: confirmed });
    await (await door(world.substrat)).invoke('ticket0/confirm-signup', {
      token: await confirmTokenOf(world.substrat, first.id),
    });

    const again = await submit(world.substrat, { kind: 'newsletter', email: confirmed });
    expect(again.state).toBe('confirmed');
    expect(await mailsFor(world.substrat, first.id)).toHaveLength(1);
  });
});

describe('leaving, and coming back', () => {
  const address = 'left@customer.example';
  let unsubscribe = '';

  it('takes the address off the list', async () => {
    const joined = await submit(world.substrat, { kind: 'newsletter', email: address });
    const [mail] = await mailsFor(world.substrat, joined.id);
    await (await door(world.substrat)).invoke('ticket0/confirm-signup', { token: tokenIn(mail!, '/confirm') });

    // Out of the very first mail, which is where the person gets it. It used to be
    // hashed and dropped, which made the unsubscribe link unbuildable in production and
    // forced this test to write a known hash into the row to have anything to click.
    unsubscribe = tokenIn(mail!, '/unsubscribe');
    expect(unsubscribe).toBeTruthy();

    const gone = (await (await door(world.substrat)).invoke('ticket0/unsubscribe-signup', {
      token: unsubscribe,
    })) as SignupRow;
    expect(gone.state).toBe('unsubscribed');
    expect(gone.unsubscribed_at).not.toBeNull();
  });

  /**
   * The property an unsubscribe link must have: it is read out of a mail archive by
   * somebody who is annoyed, and clicking it twice must not greet them with an error.
   */
  it('is safe to click twice', async () => {
    const again = (await (await door(world.substrat)).invoke('ticket0/unsubscribe-signup', {
      token: unsubscribe,
    })) as SignupRow;
    expect(again.state).toBe('unsubscribed');
  });

  /**
   * `unsubscribed` is not terminal, and this is why. Somebody who left and typed
   * their address in again is asking a second time — and the honest way to honour it
   * is a fresh confirmation rather than a silent re-add.
   */
  it('lets somebody sign up again, with a fresh confirmation', async () => {
    clock.advance((SIGNUP_RESEND_SECONDS + 1) * 1000);
    const back = await submit(world.substrat, { kind: 'newsletter', email: address });
    expect(back.state).toBe('pending');
    expect(await mailsFor(world.substrat, back.id)).toHaveLength(2);

    const rows = await list(world.substrat, { kind: 'newsletter' });
    const row = rows.find((r) => r.email === address);
    // The contradiction that must not survive the way back in: a row reading `pending`
    // while a date beside it says the person left.
    expect(row?.state).toBe('pending');
    expect(row?.unsubscribed_at).toBeNull();
  });
});

describe('the ceiling on new addresses', () => {
  /**
   * The flood this guards against is not one address hammered — that is the throttle —
   * but a script naming ten thousand DIFFERENT people, every one of whom would get a
   * confirmation email from the platform's own sending domain.
   */
  it('refuses new addresses once the hour’s allowance is spent', async () => {
    const desk = world.kestrel;
    const kestrelOrigin = (
      (await (await door(desk)).invoke('ticket0/signup-origins', {})) as { origins: string[] }
    ).origins[0] as string;

    const existing = (await list(desk)).length;
    for (let i = existing; i < SIGNUP_HOURLY_MAX; i += 1) {
      await submit(desk, { kind: 'newsletter', email: `flood${i}@example.com`, origin: kestrelOrigin });
      // The platform drains as it goes; without it the scope's pending-intent cap binds first.
      if (i % 20 === 0) await deliverAll(desk);
    }
    await deliverAll(desk);

    await expect(
      submit(desk, { kind: 'newsletter', email: 'one-too-many@example.com', origin: kestrelOrigin }),
    ).rejects.toThrow(/as many new signups this hour as it will/);
  });

  /**
   * And it is a ceiling on NEW addresses only. Somebody already on the list must still
   * be able to ask for their confirmation again while the desk is full — otherwise a
   * flood locks out the very people it did not affect.
   */
  it('still re-issues for an address already on the list', async () => {
    const desk = world.kestrel;
    clock.advance((SIGNUP_RESEND_SECONDS + 1) * 1000);
    const kestrelOrigin = (
      (await (await door(desk)).invoke('ticket0/signup-origins', {})) as { origins: string[] }
    ).origins[0] as string;
    const again = await submit(desk, {
      kind: 'newsletter',
      email: 'flood0@example.com',
      origin: kestrelOrigin,
    });
    // A fresh mail, queued now: the hour's flood is past the journal's newest 200, so not counted.
    expect((await mailsFor(desk, again.id)).at(-1)?.status).toBe('pending');
  });

  it('lets new addresses in again once the hour has passed', async () => {
    const desk = world.kestrel;
    clock.advance(61 * 60 * 1000);
    const kestrelOrigin = (
      (await (await door(desk)).invoke('ticket0/signup-origins', {})) as { origins: string[] }
    ).origins[0] as string;
    const fresh = await submit(desk, {
      kind: 'newsletter',
      email: 'after-the-hour@example.com',
      origin: kestrelOrigin,
    });
    expect(fresh.state).toBe('pending');
  });
});

describe('the things a review found', () => {
  /**
   * Casing. `z.string().email()` accepts any, so `Markus@Example.com` and
   * `markus@example.com` used to become two rows — two confirmation emails to one
   * person, and a resend throttle that applied to neither of them.
   */
  it('treats one address as one person whatever they capitalised', async () => {
    const first = await submit(world.substrat, { kind: 'waitlist', email: 'Mixed.Case@Customer.Example' });
    const second = await submit(world.substrat, { kind: 'waitlist', email: 'mixed.case@customer.example' });
    expect(second.id).toBe(first.id);
    // Inside the throttle, so no second mail either — which is the consequence that
    // matters and the one the two-row bug silently removed.
    expect(await mailsFor(world.substrat, first.id)).toHaveLength(1);

    const rows = (await list(world.substrat, { kind: 'waitlist' })).filter(
      (r) => r.email.toLowerCase() === 'mixed.case@customer.example',
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.email).toBe('mixed.case@customer.example');
  });

  /**
   * And it must be STABLE. Re-minting it on a re-submission would silently break every
   * copy of the link the person still has in their mail archive.
   */
  it('keeps the same unsubscribe token across a re-issued confirmation', async () => {
    const address = 'stable@customer.example';
    const first = await submit(world.substrat, { kind: 'waitlist', email: address });
    clock.advance((SIGNUP_RESEND_SECONDS + 1) * 1000);
    await submit(world.substrat, { kind: 'waitlist', email: address });

    const [one, two] = await mailsFor(world.substrat, first.id);
    expect(tokenIn(two!, '/confirm')).not.toBe(tokenIn(one!, '/confirm'));
    expect(tokenIn(two!, '/unsubscribe')).toBe(tokenIn(one!, '/unsubscribe'));
  });
});

/**
 * #3374 B1 + #3568: the confirm link is a capability the row keeps only as a hash, so the mail
 * that carries it asks to be cleared. Queued, it holds the link — the platform reads it to send;
 * once the send is over, the journal says a mail went to this address and how it ended, and the
 * link is gone from it.
 */
describe('the confirmation mail', () => {
  it('is queued with the signup, to the address typed, about the signup, and cleared once sent', async () => {
    const desk = world.substrat;
    const { id } = await submit(desk, { kind: 'waitlist', email: 'Mail.Me@Customer.Example' });
    const [queued] = await mailsFor(desk, id);
    expect(queued).toMatchObject({
      status: 'pending',
      payload: {
        to: 'Mail.Me@Customer.Example',
        fromName: 'Substrat',
        subject: 'Confirm your place on the Substrat beta list',
        about: { entityType: 'signup', entityId: id },
        subjectId: id,
        clearOnSettle: true,
      },
    });
    const token = tokenIn(queued!, '/confirm');

    await deliverAll(desk);
    const [sent] = await mailsFor(desk, id);
    expect(sent!.status).toBe('done');
    expect(JSON.stringify(sent!.payload)).not.toContain(token);
    expect(sent!.payload).toMatchObject({ to: 'Mail.Me@Customer.Example', [CLEARED_EMAIL_MARKER]: { reason: 'settled' } });

    // The link still works: clearing the mail is not spending the token.
    const confirmed = (await (await door(desk)).invoke('ticket0/confirm-signup', { token })) as SignupRow;
    expect(confirmed.state).toBe('confirmed');
  });
});

describe('who may read the list', () => {
  it('is not the service that writes to it', async () => {
    await expect((await door(world.substrat)).invoke('ticket0/list-signups', {})).rejects.toThrow();
  });

  it('is not an agent working the inbox', async () => {
    const desk = world.substrat;
    const agent = await host.getScope(desk.agent.principal, desk.tenant, desk.scope);
    await expect(agent.invoke('ticket0/list-signups', {})).rejects.toThrow();
  });

  it('is desk-admin, who also gets the counts the screen needs', async () => {
    const { counts } = (await (await admin(world.substrat)).invoke(
      'ticket0/signup-counts',
      {},
    )) as { counts: { kind: string; state: string; count: number }[] };
    const confirmed = counts.filter((c) => c.state === 'confirmed');
    expect(confirmed.length).toBeGreaterThan(0);
    // The counts and the rows are the same table asked two ways, so they agree.
    const rows = await list(world.substrat, { state: 'confirmed' });
    const total = confirmed.reduce((sum, c) => sum + c.count, 0);
    expect(total).toBe(rows.length);
  });
});

// #2001: the declared `order: 'desc'` is what a caller naming no order gets, every page of it.
describe('the list a screen opens on', () => {
  it('is newest first when no order is named, and pages on in that order', async () => {
    const desk = world.substrat;
    const fresh: string[] = [];
    for (const email of ['order-a@customer.example', 'order-b@customer.example', 'order-c@customer.example']) {
      clock.advance(1000);
      fresh.push((await submit(desk, { kind: 'newsletter', email })).id);
    }

    const walked: (SignupRow & { created_at: string })[] = [];
    let cursor: string | null = null;
    let total = 0;
    do {
      const page: CountedPage<SignupRow & { created_at: string }> = (await (
        await admin(desk)
      ).invoke('ticket0/list-signups', { limit: 2, ...(cursor ? { cursor } : {}) })) as CountedPage<
        SignupRow & { created_at: string }
      >;
      walked.push(...page.entries);
      total = page.total;
      cursor = page.nextCursor;
    } while (cursor !== null);

    expect(walked.slice(0, 3).map((r) => r.id)).toEqual([...fresh].reverse());
    const stamps = walked.map((r) => r.created_at);
    expect(stamps).toEqual([...stamps].sort().reverse());
    expect(new Set(walked.map((r) => r.id)).size).toBe(walked.length);
    expect(walked.length).toBe(total);

    const asc = (await (await admin(desk)).invoke('ticket0/list-signups', {
      order: 'asc',
      limit: 100,
    })) as CountedPage<SignupRow>;
    expect(asc.entries.map((r) => r.id).slice(-3)).toEqual(fresh);
  });
});
