import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connectorRecording, scrubRecording } from '@substrat-run/contracts';
import type { ConnectorResponse, FetchLike } from '@substrat-run/kernel';
import { DEV_RECORDING_FILE, devConnectorNetwork } from '../src/index.js';

/** The network a local connector run reaches (#3379): recorded once, then answered from. */
describe('devConnectorNetwork', () => {
  const dirs: string[] = [];
  const temp = () => {
    const dir = mkdtempSync(join(tmpdir(), 'dev-connector-network-'));
    dirs.push(dir);
    return dir;
  };
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  const PDF = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x00, 0xff]);
  /** The provider: two answers for the same page in turn, a file, and a 404. */
  const provider = (): FetchLike => {
    let page = 0;
    return async (url) => {
      const res =
        url === 'https://box.example/items?token=s3cret'
          ? new Response(JSON.stringify({ page: ++page, owner: 'ada@example.com' }), { status: 200, headers: { 'content-type': 'application/json' } })
          : url === 'https://box.example/file'
            ? new Response(PDF, { status: 200, headers: { 'content-type': 'application/pdf' } })
            : new Response('nope', { status: 404 });
      return res as unknown as ConnectorResponse;
    };
  };
  const exercise = async (fetch: FetchLike) => {
    const a = await (await fetch('https://box.example/items?token=s3cret', { headers: { authorization: 'Bearer s3cret' } })).json();
    const b = await (await fetch('https://box.example/items?token=s3cret')).json();
    const c = await (await fetch('https://box.example/items?token=s3cret')).json();
    const file = new Uint8Array(await (await fetch('https://box.example/file')).arrayBuffer());
    const missing = (await fetch('https://box.example/missing', { method: 'POST', body: '{"q":1}' })).status;
    return { a, b, c, file, missing };
  };

  it('answers a replay with what the provider answered, in the order it answered, with no provider', async () => {
    const dataDir = temp();
    const live = await exercise(devConnectorNetwork({ dataDir, mode: 'record', fetch: provider() }).fetch);
    expect(live).toEqual({ a: { page: 1, owner: 'ada@example.com' }, b: { page: 2, owner: 'ada@example.com' }, c: { page: 3, owner: 'ada@example.com' }, file: PDF, missing: 404 });

    const unreachable: FetchLike = async () => {
      throw new Error('the provider was reached');
    };
    const replay = devConnectorNetwork({ dataDir, mode: 'replay', fetch: unreachable });
    expect(await exercise(replay.fetch)).toEqual(live);
    // Once a request's calls run out, its last answer stands.
    expect(await (await replay.fetch('https://box.example/items?token=s3cret')).json()).toEqual({ page: 3, owner: 'ada@example.com' });
    await expect(replay.fetch('https://box.example/never')).rejects.toThrow(/no recorded answer for GET https:\/\/box\.example\/never/);
  });

  it('replays from outside the data directory only a scrubbed recording, which still finds its calls', async () => {
    const dataDir = temp();
    await exercise(devConnectorNetwork({ dataDir, mode: 'record', fetch: provider() }).fetch);
    const raw = connectorRecording.parse(JSON.parse(readFileSync(join(dataDir, DEV_RECORDING_FILE), 'utf8')));
    const kept = join(temp(), 'box.json');

    writeFileSync(kept, JSON.stringify(raw));
    expect(() => devConnectorNetwork({ dataDir, mode: 'replay', file: kept })).toThrow(/outside the data directory and was not scrubbed/);

    writeFileSync(kept, JSON.stringify(scrubRecording(raw, { secrets: ['s3cret'] })));
    const replay = devConnectorNetwork({ dataDir, mode: 'replay', file: kept });
    // The live URL carries the token; the scrubbed recording keys it redacted, and the replay finds it.
    expect(await (await replay.fetch('https://box.example/items?token=s3cret')).json()).toEqual({ page: 1, owner: 'redacted@example.invalid' });
    expect(readFileSync(kept, 'utf8')).not.toContain('s3cret');
  });
});
