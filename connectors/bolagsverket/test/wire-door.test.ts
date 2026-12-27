import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { generateScopeStoreKeyPair } from '@substrat-run/contracts/scope-store-envelope';
import { CONNECTOR_PROBE_PATH, CONNECTOR_SCRIPT_SIGNED_ROLES, CONNECTOR_SCRIPT_WIRE_STATE_HEADER } from '@substrat-run/contracts';
import { WIRE_ENVELOPE_HEADER, WIRE_SIGNATURE_HEADER, signWireEnvelope, wireSigningKeyOf } from '@substrat-run/contracts/wire-signing';
import { BOLAGSVERKET_SCRIPT, SIGNED_DOOR_ROLES, WIRE_STATE_HEADER, scriptWireDoor } from '../src/wire-door.js';

const serve = vi.hoisted(() => vi.fn(async () => ({ status: 200, body: { ok: true } })));
vi.mock('../src/remote.js', () => ({ serveBolagsverketCall: serve }));

/**
 * The script's half of the signed door (docs/rfc/connector-scripts.md §3.5): what the script's own
 * configuration says it is, and what it lets through before anything runs.
 */

const URL_OF = `https://connector${CONNECTOR_PROBE_PATH}`;
const PROBE = JSON.stringify({ role: 'probe-candidate', provider: 'bolagsverket', secret: { clientId: 'c', clientSecret: 's' } });
const LOOKUP = JSON.stringify({ role: 'dispatch', provider: 'bolagsverket' });

let key: { privateKey: string; publicKey: string };
let other: { privateKey: string; publicKey: string };
beforeAll(async () => {
  key = await generateScopeStoreKeyPair();
  other = await generateScopeStoreKeyPair();
});
afterEach(() => {
  vi.restoreAllMocks();
  serve.mockClear();
});

const now = () => Math.floor(Date.now() / 1000);
const env = (state?: string, keys: string = key.publicKey) => ({ SUBSTRAT_WIRE_ROUTER_KEYS: keys, ...(state ? { SUBSTRAT_WIRE_STATE: state } : {}) });

/** The router's envelope over `body`, as `connector-script-wire.ts` signs it, with any claim changed. */
async function signed(body: string, over: { aud?: string; tenantId?: string; scopeId?: string; signWith?: string; exp?: number } = {}) {
  const issued = await signWireEnvelope(await wireSigningKeyOf(over.signWith ?? key.privateKey), {
    iss: 'router',
    kind: 'call',
    aud: over.aud ?? BOLAGSVERKET_SCRIPT,
    actor: 'platform',
    ...(over.tenantId ? { tenantId: over.tenantId, scopeId: over.scopeId } : {}),
    method: 'POST',
    target: CONNECTOR_PROBE_PATH,
    body,
    ...(over.exp !== undefined ? { iat: over.exp - 60, exp: over.exp } : {}),
  });
  return new Headers({ [WIRE_ENVELOPE_HEADER]: issued.header, [WIRE_SIGNATURE_HEADER]: issued.signature });
}

const door = (e: unknown, text: string, headers: Headers = new Headers(), method = 'POST') =>
  scriptWireDoor({ env: e, request: { method, url: URL_OF, headers }, text: method === 'POST' ? text : null, role: (JSON.parse(text) as { role: string }).role, nowSeconds: now() });

describe("a connector script's signed door: the script (§3.5)", () => {
  it("mirrors contracts' covered roles and state header, which are newer than this package's floor", () => {
    expect(SIGNED_DOOR_ROLES).toEqual([...CONNECTOR_SCRIPT_SIGNED_ROLES]);
    expect(WIRE_STATE_HEADER).toBe(CONNECTOR_SCRIPT_WIRE_STATE_HEADER);
  });

  it('with no key list is legacy-only and lets everything through, whatever the setting says', async () => {
    expect(await door({ SUBSTRAT_WIRE_STATE: 'signed-only' }, PROBE)).toEqual({ state: 'legacy-only', refused: false });
    expect(await door(undefined, LOOKUP)).toEqual({ state: 'legacy-only', refused: false });
  });

  it('signed-only serves a covered role the router signed for it', async () => {
    expect(await door(env('signed-only'), PROBE, await signed(PROBE))).toEqual({ state: 'signed-only', refused: false });
  });

  it.each([
    ['no envelope', async () => new Headers()],
    ['an envelope over another body', async () => signed(PROBE.replace('"c"', '"x"'))],
    ['another audience', async () => signed(PROBE, { aud: 'substrat-connector-fortnox' })],
    ['a tenant and scope named', async () => signed(PROBE, { tenantId: '01JZ0000000000000000TENANT', scopeId: '01JZ0000000000000000SC0PE0' })],
    ['a key the script does not list', async () => signed(PROBE, { signWith: other.privateKey })],
    ['an expired envelope', async () => signed(PROBE, { exp: now() - 120 })],
  ])('signed-only refuses a covered role with %s (401), before anything runs', async (_, headers) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const h = await headers();
    expect(await door(env('signed-only'), PROBE, h)).toMatchObject({ state: 'signed-only', refused: true, status: 401 });
    // Its line names the refusal, never the envelope or the signature.
    const lines = warn.mock.calls.map((c) => String(c[0]));
    expect(lines).toEqual([expect.stringContaining('"outcome":"refused"')]);
    for (const value of [h.get(WIRE_ENVELOPE_HEADER), h.get(WIRE_SIGNATURE_HEADER)].filter(Boolean)) expect(lines[0]).not.toContain(value!);
  });

  it('signed-only refuses a role the door does not cover (403), even signed', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await door(env('signed-only'), LOOKUP, await signed(LOOKUP))).toMatchObject({ state: 'signed-only', refused: true, status: 403 });
  });

  it('dual refuses nothing new: a covered role unsigned and an uncovered role are served and logged', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await door(env(), PROBE)).toEqual({ state: 'dual', refused: false });
    expect(await door(env('dual'), LOOKUP)).toEqual({ state: 'dual', refused: false });
    expect(warn.mock.calls.map((c) => JSON.parse(String(c[0])) as Record<string, unknown>)).toEqual([
      { connector: 'script-wire', provider: 'bolagsverket', state: 'dual', role: 'probe-candidate', outcome: 'served', reason: 'missing' },
      { connector: 'script-wire', provider: 'bolagsverket', state: 'dual', role: 'dispatch', outcome: 'served', reason: 'uncovered' },
    ]);
  });

  it('admits what the script declares (a GET) in every state', async () => {
    expect(await door(env('signed-only'), PROBE, new Headers(), 'GET')).toEqual({ state: 'signed-only', refused: false });
  });
});

describe("a connector script's signed door: through the script's own fetch", () => {
  // tsconfig.test.json leaves the Worker entry out (its Request and Response are workerd's, not node's), so it is
  // loaded through a specifier the compiler does not follow; vitest runs it, with remote.js mocked as above.
  const entry = '../src/script.js';
  type Answer = { status: number; headers: { get(name: string): string | null } };
  const call = async (e: unknown): Promise<Answer> => {
    const script = ((await import(entry)) as { default: { fetch(request: unknown, env?: unknown): Promise<Answer> } }).default;
    return script.fetch(new Request(URL_OF, { method: 'POST', body: PROBE }), e);
  };

  it('signed-only answers an unsigned probe 401 with its state header, and calls nothing', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const answer = await call(env('signed-only'));
    expect(answer.status).toBe(401);
    expect(answer.headers.get(WIRE_STATE_HEADER)).toBe('signed-only');
    expect(serve).not.toHaveBeenCalled();
  });

  it('legacy-only serves the call and answers with its state header', async () => {
    const answer = await call(undefined);
    expect(answer.status).toBe(200);
    expect(answer.headers.get(WIRE_STATE_HEADER)).toBe('legacy-only');
    expect(serve).toHaveBeenCalledOnce();
  });
});
