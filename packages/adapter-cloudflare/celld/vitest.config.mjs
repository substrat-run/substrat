import { workerdTestTimeout } from '../../../tools/vitest/timeout-policy.mjs';

export default {
  // The stale-scope sweep provisions several real DOs in one case (~8s on CI).
  test: { ...workerdTestTimeout, globalSetup: ['celld/setup.mjs'], include: ['celld/contract.test.mjs'] },
};
