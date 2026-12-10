import { describe, it, expect } from 'vitest';
import type { FetchLike } from '@substrat-run/kernel';
import { SITEVERIFY, turnstileGodkand } from '../src/turnstile.js';

// ============================================================================
// The bot check in front of a new dialog: it passes only on Cloudflare's yes, for
// this page's action, on a hostname this deployment serves. Everything else fails
// it, including a siteverify that is down or answers nonsense.
// ============================================================================

const CONFIG = { secret: 'test-secret', hostnames: 'www.substrat.net, preview.example' };
const BRA = { success: true, action: 'start', hostname: 'www.substrat.net' };

/** A siteverify that answers `svar` (or throws it), and records what it was sent. */
function siteverify(svar: unknown, status = 200) {
  const sent: { url: string; body: string }[] = [];
  const fetcher = (async (url: string, init?: { body?: unknown }) => {
    sent.push({ url, body: String(init?.body) });
    if (svar instanceof Error) throw svar;
    return new Response(typeof svar === 'string' ? svar : JSON.stringify(svar), { status });
  }) as unknown as FetchLike;
  return { fetcher, sent };
}

describe('the Turnstile check', () => {
  it('passes a good token for the start action on a served hostname, and sends the secret, token and address', async () => {
    const { fetcher, sent } = siteverify(BRA);
    expect(await turnstileGodkand(CONFIG, 'tok', '203.0.113.7', fetcher)).toBe(true);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toBe(SITEVERIFY);
    expect(Object.fromEntries(new URLSearchParams(sent[0]!.body))).toEqual({
      secret: 'test-secret',
      response: 'tok',
      remoteip: '203.0.113.7',
    });
  });

  it.each([
    ['Cloudflare says no', { ...BRA, success: false }, 200],
    ['a token minted for another action', { ...BRA, action: 'login' }, 200],
    ['a token minted on another hostname', { ...BRA, hostname: 'localhost' }, 200],
    ['siteverify answering 500', BRA, 500],
    ['siteverify answering something that is not JSON', '<html>', 200],
    ['siteverify unreachable', new Error('network down'), 200],
  ] as const)('fails on %s', async (_, svar, status) => {
    expect(await turnstileGodkand(CONFIG, 'tok', undefined, siteverify(svar, status).fetcher)).toBe(false);
  });

  it.each([
    ['no token', undefined],
    ['an empty token', ''],
    ['a token too long to be one', 'x'.repeat(2049)],
  ])('fails on %s without asking Cloudflare', async (_, token) => {
    const { fetcher, sent } = siteverify(BRA);
    expect(await turnstileGodkand(CONFIG, token, undefined, fetcher)).toBe(false);
    expect(sent).toHaveLength(0);
  });

  it('fails closed with a secret and no hostnames, and is skipped with no secret at all', async () => {
    const { fetcher, sent } = siteverify(BRA);
    expect(await turnstileGodkand({ secret: 'test-secret', hostnames: ' , ' }, 'tok', undefined, fetcher)).toBe(false);
    expect(await turnstileGodkand({}, undefined, undefined, fetcher)).toBe(true);
    expect(sent).toHaveLength(0);
  });
});
