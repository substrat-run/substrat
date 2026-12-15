import { describe, expect, it } from 'vitest';
import { parseContractName } from '../src/app-contracts.js';
import { contractOperationFits } from '../src/contract-shape.js';
import { appContractsOf } from '../src/operations.js';
import {
  STUDIO_BUILDER_CONTRACT,
  STUDIO_BUILDER_MEMBER,
  studioBuilderContract,
  studioBuilderInput,
  studioBuilderOutput,
} from '../src/studio-builder.js';

describe('@substrat/studio.builder@1 — who may build for a scope (D-94)', () => {
  it('is a platform contract an app can offer, and its definition is inside the comparable subset', () => {
    expect(parseContractName(STUDIO_BUILDER_CONTRACT)?.canonical).toBe(STUDIO_BUILDER_CONTRACT);
    const ops = { 'shop/may-build': { input: studioBuilderInput, output: studioBuilderOutput } } as const;
    const { offers, contracts } = appContractsOf(ops, {
      offers: { [STUDIO_BUILDER_CONTRACT]: { operations: { [STUDIO_BUILDER_MEMBER]: 'shop/may-build' } } },
      contracts: {},
    });
    expect(contracts).toBeUndefined();
    const offered = offers?.[STUDIO_BUILDER_CONTRACT]?.operations?.[STUDIO_BUILDER_MEMBER];
    expect(offered?.operation).toBe('shop/may-build');
    // The platform's own use, written from the definition, fits the offer an app renders from it.
    const { uses } = appContractsOf({}, { uses: { [STUDIO_BUILDER_CONTRACT]: studioBuilderContract } });
    const used = uses![STUDIO_BUILDER_CONTRACT]!.operations![STUDIO_BUILDER_MEMBER]!;
    expect(contractOperationFits(used, offered!)).toEqual([]);
  });

  it('answers allowed only as a boolean; anything else does not parse', () => {
    expect(studioBuilderOutput.safeParse({ allowed: 'yes' }).success).toBe(false);
    expect(studioBuilderOutput.safeParse({}).success).toBe(false);
  });
});
