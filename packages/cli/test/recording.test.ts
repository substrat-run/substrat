import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connectorRecording } from '@substrat-run/contracts';
import { scrubRecordingFile } from '../src/recording.js';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('substrat recording scrub (#3379)', () => {
  it('writes a scrubbed copy with the named secrets gone, and refuses a secret it cannot read', () => {
    const dir = mkdtempSync(join(tmpdir(), 'recording-scrub-'));
    dirs.push(dir);
    const input = join(dir, 'raw.json');
    const output = join(dir, 'kept.json');
    writeFileSync(input, JSON.stringify({
      version: 1,
      scrubbed: false,
      calls: [{
        request: { method: 'GET', url: 'https://box.example/me', headers: { 'x-account': 'acct-hunter7' }, body: null },
        response: { status: 200, headers: {}, body: { encoding: 'utf8', data: '{"name":"hunter7 box"}' } },
      }],
    }));

    expect(scrubRecordingFile(input, output, { secretEnv: ['BOX_TOKEN'], env: { BOX_TOKEN: 'hunter7' } })).toMatch(/^scrubbed 1 call\(s\) into /);
    const kept = readFileSync(output, 'utf8');
    expect(kept).not.toContain('hunter7');
    expect(connectorRecording.parse(JSON.parse(kept)).scrubbed).toBe(true);
    expect(() => scrubRecordingFile(input, output, { secretEnv: ['UNSET'], env: {} })).toThrow(/--secret-env UNSET: the variable is not set/);
  });
});
