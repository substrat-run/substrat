import { CONNECTOR_PROBE_PATH, CONNECTOR_SCRIPT_SIGNED_ROLES, CONNECTOR_SCRIPT_WIRE_STATE_HEADER } from '@substrat-run/contracts';
import { generateScopeStoreKeyPair } from '@substrat-run/contracts/scope-store-envelope';
import { WIRE_ENVELOPE_HEADER, WIRE_SIGNATURE_HEADER, signWireEnvelope, wireSigningKeyOf } from '@substrat-run/contracts/wire-signing';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { ICS_SCRIPT, SIGNED_DOOR_ROLES, WIRE_STATE_HEADER, scriptWireDoor } from '../src/wire-door.js';
import { ADDRESS } from './world.js';

/** The script's half of the signed door (docs/rfc/connector-scripts.md §3.5), as the other connector scripts hold it. */

const TOKEN = 'private-0f1e2d3c4b5a69788796a5b4c3d2e1f0';
const URL_OF = `https://connector${CONNECTOR_PROBE_PATH}`;
const PROBE = JSON.stringify({ role: 'probe-candidate', provider: 'ics', secret: { url: ADDRESS } });
const SWEEP = JSON.stringify({ role: 'sweep', provider: 'ics', secret: { url: ADDRESS } });
const now = () => Math.floor(Date.now() / 1000);

let key: { privateKey: string; publicKey: string };
beforeAll(async () => {
  key = await generateScopeStoreKeyPair();
});

async function signed(body: string, aud = ICS_SCRIPT) {
  const issued = await signWireEnvelope(await wireSigningKeyOf(key.privateKey), { iss: 'router', kind: 'call', aud, actor: 'platform', method: 'POST', target: CONNECTOR_PROBE_PATH, body });
  return new Headers({ [WIRE_ENVELOPE_HEADER]: issued.header, [WIRE_SIGNATURE_HEADER]: issued.signature });
}

const door = (env: unknown, text: string, headers: Headers = new Headers()) =>
  scriptWireDoor({ env, request: { method: 'POST', url: URL_OF, headers }, text, role: (JSON.parse(text) as { role: string }).role, nowSeconds: now() });

describe("the iCal script's signed door", () => {
  it('names the same roles and header as contracts, and its own script as the audience', () => {
    expect([...SIGNED_DOOR_ROLES]).toEqual([...CONNECTOR_SCRIPT_SIGNED_ROLES]);
    expect(WIRE_STATE_HEADER).toBe(CONNECTOR_SCRIPT_WIRE_STATE_HEADER);
    expect(ICS_SCRIPT).toBe('substrat-connector-ics');
  });

  it('lets everything through with no key list, and under signed-only refuses an unsigned probe and every uncovered role, saying nothing of the address', async () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await door({}, PROBE)).toEqual({ state: 'legacy-only', refused: false });
    const env = { SUBSTRAT_WIRE_ROUTER_KEYS: key.publicKey, SUBSTRAT_WIRE_STATE: 'signed-only' };
    const verdicts = [
      await door(env, PROBE),
      await door(env, SWEEP, await signed(SWEEP)),
      await door(env, PROBE, await signed(PROBE, 'substrat-connector-other')),
    ];
    expect(verdicts.map((v) => (v.refused ? v.status : 200))).toEqual([401, 403, 401]);
    expect(await door(env, PROBE, await signed(PROBE))).toEqual({ state: 'signed-only', refused: false });
    expect(JSON.stringify([verdicts, warned.mock.calls])).not.toContain(TOKEN);
    vi.restoreAllMocks();
  });
});
