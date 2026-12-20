import { describe, expect, it } from 'vitest';
import { MODEL_CATALOG } from '@substrat-run/model-providers';
import { modelPurposes, modelPurposesOf, modelSettingKeysOf, refuseUnlistedModels } from '../src/model-setting.js';

const BGE_M3 = 'cloudflare:@cf/baai/bge-m3';
const CHAT = MODEL_CATALOG.find((entry) => entry.purpose === 'chat' && entry.status === 'active')!.id;
const nothingStored = () => undefined;
const purposes = (chat: string[], embeddings: string[]) => modelPurposes([...chat, ...embeddings], new Set(embeddings));
const refusal = (fn: () => void) => {
  try {
    fn();
    return null;
  } catch (err) {
    return (err as Error).message;
  }
};

describe('refuseUnlistedModels (D-102)', () => {
  it('holds an embedding setting to embedding models: bge-m3 passes, a chat model is refused', () => {
    const keys = purposes([], ['EMBEDDING_MODEL']);
    expect(refusal(() => refuseUnlistedModels([{ key: 'EMBEDDING_MODEL', value: BGE_M3 }], keys, nothingStored))).toBeNull();
    expect(refusal(() => refuseUnlistedModels([{ key: 'EMBEDDING_MODEL', value: CHAT }], keys, nothingStored))).toBe('EMBEDDING_MODEL must be a listed embedding model');
  });

  it('holds a chat setting to chat models: bge-m3 is refused', () => {
    const keys = purposes(['MODEL'], []);
    expect(refusal(() => refuseUnlistedModels([{ key: 'MODEL', value: CHAT }], keys, nothingStored))).toBeNull();
    expect(refusal(() => refuseUnlistedModels([{ key: 'MODEL', value: BGE_M3 }], keys, nothingStored))).toBe('MODEL must be a listed chat model');
  });

  it('lets an already stored value pass unchanged', () => {
    const legacy = 'cloudflare:@cf/meta/llama-3.1-8b-instruct-fast';
    expect(refusal(() => refuseUnlistedModels([{ key: 'MODEL', value: legacy }], purposes(['MODEL'], []), () => legacy))).toBeNull();
    expect(refusal(() => refuseUnlistedModels([{ key: 'MODEL', value: legacy }], purposes(['MODEL'], []), nothingStored))).not.toBeNull();
  });

  it('never lets a stored model of another purpose pass unchanged', () => {
    expect(refusal(() => refuseUnlistedModels([{ key: 'MODEL', value: CHAT }], purposes([], ['MODEL']), () => CHAT))).toBe('MODEL must be a listed embedding model');
    expect(refusal(() => refuseUnlistedModels([{ key: 'MODEL', value: BGE_M3 }], purposes(['MODEL'], []), () => BGE_M3))).toBe('MODEL must be a listed chat model');
  });

  it('refuses every value for a model setting whose purpose this dashboard does not know', () => {
    const keys = modelPurposesOf([{ key: 'MODEL', kind: 'model', purpose: 'images' }]);
    for (const value of [CHAT, BGE_M3]) {
      expect(refusal(() => refuseUnlistedModels([{ key: 'MODEL', value }], keys, () => value)))
        .toBe("MODEL is a model setting for 'images', which this dashboard does not know, so it takes no value");
    }
  });

  it('leaves an empty value and a key that is not a model setting alone, and refuses a secret model setting', () => {
    const keys = purposes(['MODEL'], []);
    expect(refusal(() => refuseUnlistedModels([{ key: 'MODEL', value: '' }, { key: 'OTHER', value: 'anything' }], keys, nothingStored))).toBeNull();
    expect(refusal(() => refuseUnlistedModels([{ key: 'MODEL', value: CHAT, secret: true }], keys, nothingStored))).not.toBeNull();
  });
});

describe('modelSettingKeysOf', () => {
  it('lists every model key and, apart, the embedding ones; absent purpose is chat', () => {
    expect(modelSettingKeysOf([
      { key: 'A', kind: 'model' },
      { key: 'B', kind: 'model', purpose: 'embeddings' },
      { key: 'C', kind: 'model', purpose: 'chat' },
      { key: 'D' },
    ])).toEqual({ modelKeys: ['A', 'B', 'C'], embeddingKeys: ['B'] });
  });

  it('leaves out a model setting whose purpose this dashboard does not know, so it is never remembered as chat', () => {
    const spec = [{ key: 'A', kind: 'model' }, { key: 'X', kind: 'model', purpose: 'images' }];
    expect(modelSettingKeysOf(spec)).toEqual({ modelKeys: ['A'], embeddingKeys: [] });
    expect(modelPurposesOf(spec)).toEqual(new Map([['A', 'chat'], ['X', 'images']]));
  });
});
