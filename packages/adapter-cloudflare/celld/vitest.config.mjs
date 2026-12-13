import { nodeTestTimeout } from '../../../tools/vitest/timeout-policy.mjs';

export default {
  test: { ...nodeTestTimeout, globalSetup: ['celld/setup.mjs'], include: ['celld/contract.test.mjs'] },
};
