/**
 * A declared env var cannot name the platform's injected namespace (#1331): a vertical
 * whose settings form could set a `SUBSTRAT_` value would be speaking for the platform.
 */
import { describe, expect, it } from 'vitest';
import { envVarSpec, PLATFORM_BINDING_PREFIX } from '../src/index.js';

describe('envVarSpec keys', () => {
  it('refuses a key in the platform namespace', () => {
    for (const key of ['SUBSTRAT_FIELD_COVERAGE', 'SUBSTRAT_VERSION_ID', `${PLATFORM_BINDING_PREFIX}ANYTHING`]) {
      const parsed = envVarSpec.safeParse({ key, description: 'x' });
      expect(parsed.success, key).toBe(false);
      expect(JSON.stringify(parsed.error?.issues)).toContain('platform');
    }
  });

  it('accepts an ordinary key, and one that merely contains the word', () => {
    for (const key of ['ADMIN_PASSWORD', 'MY_SUBSTRAT_TOKEN', 'SUBSTRATE']) {
      expect(envVarSpec.safeParse({ key, description: 'x' }).success, key).toBe(true);
    }
  });
});

it('refuses preview carryover for a secret setting', () => {
  const result = envVarSpec.safeParse({ key: 'API_KEY', description: 'Credential', secret: true, previewCarry: true });
  expect(result.success).toBe(false);
  expect(result.error?.issues[0]?.path).toEqual(['previewCarry']);
});

it('does not carry a model setting into a preview', () => {
  const result = envVarSpec.safeParse({ key: 'MODEL', description: 'Model', kind: 'model', previewCarry: true });
  expect(result.success).toBe(false);
  expect(result.error?.issues[0]?.path).toEqual(['previewCarry']);
});

describe('a model setting’s purpose (D-102)', () => {
  const model = { key: 'MODEL', description: 'Model', kind: 'model' } as const;

  it('reads as chat when absent, and keeps what a setting names', () => {
    expect(envVarSpec.parse(model).purpose).toBeUndefined();
    expect(envVarSpec.parse({ ...model, purpose: 'chat' }).purpose).toBe('chat');
    expect(envVarSpec.parse({ ...model, purpose: 'embeddings' }).purpose).toBe('embeddings');
  });

  it('refuses a purpose this contract does not know', () => {
    expect(envVarSpec.safeParse({ ...model, purpose: 'images' }).success).toBe(false);
  });

  it('refuses a purpose on a setting that is not a model setting', () => {
    const result = envVarSpec.safeParse({ key: 'GREETING', description: 'Words', purpose: 'embeddings' });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(['purpose']);
  });
});
