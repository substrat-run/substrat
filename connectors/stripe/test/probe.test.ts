import { describe, expect, it } from 'vitest';
import type { FetchLike } from '@substrat-run/kernel';
import { prepareStripeCandidate, probeStripeSecret, runStripeCall } from '../src/index.js';
import { StripeMock, type StripeMockOptions } from '../src/mock.js';

/**
 * The connect-time probe: a good key names the account and says whether money is real, a
 * restricted key is judged by what it may do rather than by whether it can read the account, and
 * each way a paste can be wrong is told apart — without the key ever appearing in the answer.
 */
const probe = (options: StripeMockOptions, secret?: Record<string, string>) => {
  const mock = new StripeMock(options);
  return probeStripeSecret(secret ?? mock.secret, { fetch: mock.fetch });
};

describe('stripe probe', () => {
  it('names the account and mode the connection is pinned to, and that outcomes arrive by webhook', async () => {
    expect(await probe({})).toEqual({
      ok: true,
      refused: false,
      accountRef: 'acct_1MockAccount:test',
      accountLabel: 'Acme Mugs',
      facts: [
        { label: 'Account', value: 'acct_1MockAccount' },
        { label: 'Mode', value: 'Test — no real money moves' },
        { label: 'Country', value: 'SE' },
        { label: 'Default currency', value: 'SEK' },
        { label: 'Webhooks', value: expect.stringMatching(/within seconds/) },
      ],
      error: null,
    });
  });

  it('says live mode for a live key', async () => {
    const answer = await probe({ secretKey: 'rk_live_51MockKey000000000000' });
    expect(answer).toMatchObject({ accountRef: 'acct_1MockAccount:live' });
    expect(answer.facts).toContainEqual({ label: 'Mode', value: 'Live — real payments' });
  });

  it('accepts a restricted key that may not read the account, naming the account from Stripe’s refusal', async () => {
    const answer = await probe({ accountReadable: false });
    expect(answer).toMatchObject({ ok: true, accountRef: 'acct_1MockAccount:test', accountLabel: 'acct_1MockAccount' });
    expect(answer.facts).toContainEqual({ label: 'Account name', value: expect.stringMatching(/not readable/) });
  });

  it('accepts a key that may not register a webhook, and says outcomes will be polled', async () => {
    const answer = await probe({ webhooksAllowed: false });
    expect(answer.ok).toBe(true);
    expect(answer.facts).toContainEqual({ label: 'Webhooks', value: expect.stringMatching(/polling.*Webhook Endpoints: Write/) });
  });

  it.each([
    ['a key Stripe does not accept', {}, { secretKey: 'rk_test_51Wrong000000000000' }, true, /mistyped, rolled or deleted/],
    ['a key that may not open a checkout', { checkoutAllowed: false }, undefined, true, /Checkout Sessions: Write/],
    ['a key whose account Stripe does not name', { accountReadable: false, refusalNamesAccount: false }, undefined, true, /which account.*Account: Read/],
    ['a publishable key', {}, { secretKey: 'pk_test_51Mock000000000000' }, true, /publishable key/],
    ['an empty paste', {}, { secretKey: '' }, true, /secret or restricted key/],
  ] as [string, StripeMockOptions, Record<string, string> | undefined, boolean, RegExp][])('fails on %s', async (_, options, secret, refused, error) => {
    const answer = await probe(options, secret);
    expect(answer).toMatchObject({ ok: false, refused, accountLabel: null, error: expect.stringMatching(error) });
    expect(JSON.stringify(answer)).not.toMatch(/51(Mock|Wrong)[0-9]{6}/);
  });
});

describe('stripe — the prepare call (#3377)', () => {
  const call = (body: Record<string, unknown>, fetch: FetchLike) => runStripeCall({ role: 'prepare', provider: 'stripe', ...body }, { fetch });
  const key = 'rk_live_51MadeUp00000000';
  const mock = (options: StripeMockOptions = {}) => new StripeMock({ secretKey: key, ...options });
  const candidate = { secretKey: key };
  const held = 'acct_1MockAccount:live';

  it('answers the key pinned to its account, after one read of Stripe and nothing written', async () => {
    const stripe = mock();
    const result = { secret: { secretKey: key, account: held } };
    await expect(call({ candidate }, stripe.fetch)).resolves.toEqual({ ok: true, result, state: [], uses: [] });
    await expect(call({ candidate, previous: { account: held } }, stripe.fetch)).resolves.toMatchObject({ ok: true, result });
    expect(stripe.requests).toEqual(['GET /v1/account', 'GET /v1/account']);
  });

  it.each<[string, Record<string, string>, { account?: string } | undefined, StripeMockOptions, number]>([
    ['a publishable key', { secretKey: 'pk_live_51MadeUp00000000' }, undefined, {}, 422],
    ['a key Stripe does not accept', { secretKey: 'rk_live_51MadeUpWrong000' }, undefined, {}, 422],
    ['a key whose account Stripe does not name', candidate, undefined, { accountReadable: false, refusalNamesAccount: false }, 422],
    ["another account's key", candidate, { account: 'acct_1Other:live' }, {}, 422],
    ["the account's other mode", candidate, { account: 'acct_1MockAccount:test' }, {}, 422],
    ['a replacement for a key stored without its account', candidate, {}, {}, 422],
    ['a Stripe that does not answer', candidate, undefined, { rateLimitFirst: 1 }, 503],
  ])('refuses %s as its result, in the words and with the status of the preparation itself, and no key', async (_, given, previous, options, status) => {
    const thrown = await prepareStripeCandidate({ fetch: mock(options).fetch })(given, previous).then(() => null, (e: Error & { status: number }) => ({ status: e.status, error: e.message }));
    const answer = await call({ candidate: given, ...(previous ? { previous } : {}) }, mock(options).fetch);
    expect(answer).toEqual({ ok: true, result: { refusal: thrown }, state: [], uses: [] });
    expect(thrown!.status).toBe(status);
    expect(JSON.stringify(answer)).not.toContain('MadeUp');
  });

  it('refuses a call carrying the stored key, before Stripe is asked and without quoting it', async () => {
    const stripe = mock();
    const bad = await call({ candidate, previous: { secretKey: 'rk_live_51MadeUpStored00', account: held } }, stripe.fetch).then(() => '', String);
    expect(bad).toMatch(/not a connector call: previous /);
    expect(bad).not.toContain('MadeUp');
    expect(stripe.requests).toEqual([]);
  });
});
