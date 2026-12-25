import { describe, expect, it } from 'vitest';
import type { PlatformActorId } from '@substrat-run/contracts';
import { verticalConnectorDepsFor } from '../src/vertical-connectors.js';

/**
 * #4315 §18: uploads are gated by `SOURCE_ITEM_UPLOAD` alone. The typed-host sender they leave by is
 * built for either switch, and only `SOURCE_ITEM_PRESIGN` also runs the header check at a bind or a test.
 */
const depsFor = (env: { SOURCE_ITEM_PRESIGN?: string; SOURCE_ITEM_UPLOAD?: string }) =>
  verticalConnectorDepsFor({ SUBSTRAT_PLATFORM_DOMAINS: 'substrat.test', ...env }, {} as never, 'actor' as PlatformActorId);

describe('the sender a source item upload leaves by', () => {
  it.each([
    ['neither switch', {}, false, false],
    ['uploads on, presign off', { SOURCE_ITEM_UPLOAD: 'on' }, true, false],
    ['presign on, uploads off', { SOURCE_ITEM_PRESIGN: 'on' }, true, true],
  ])('%s', (_name, env, sender, check) => {
    const deps = depsFor(env);
    expect(deps.typedHostSender !== undefined).toBe(sender);
    expect(deps.sourceHeaderCheck !== undefined).toBe(check);
  });
});
