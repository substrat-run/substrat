import { describe, expect, it } from 'vitest';
import type { AppEnvironmentView } from '@substrat-run/contracts';
import { deleteDataLines } from '../src/preview.js';

describe('environment rm --delete-data says what it deletes', () => {
  const env = { name: 'staging', production: false, url: 'https://x--staging.example.test', serving: { ref: 'app-staging' }, earlierMajors: [{ ref: 'app-staging-v1' }] } as unknown as AppEnvironmentView;
  it('names the preview and its data, no copy, and each script that goes', () => {
    const text = deleteDataLines('acme-app', env).join('\n');
    expect(text).toContain("environment 'staging' of acme-app");
    expect(text).toContain('every row of data');
    expect(text).toContain('no copy is taken');
    expect(text).toContain('app-staging');
    expect(text).toContain('1 script it left for a newer major');
    expect(text).toContain('Production is not touched');
  });
});
