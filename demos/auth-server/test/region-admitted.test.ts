/**
 * The platform's own sign-in app must be placeable in a region: what a push of it uploads is
 * judged by the same rule the control plane judges a release by before a region serves it.
 * The manifest is the one `buildRelease` makes, read back as the push route reads it, so a
 * field the app starts declaring that regions do not support yet fails here, not on a placement.
 *
 * Built output (the CLI and the packages the app imports): build first.
 */
import { expect, it } from 'vitest';
import { regionUnsupportedOf } from '@substrat-run/contracts';
import { buildRelease, readVerticalMeta } from '@substrat-run/cli/dist/push.js';

const DIR = new URL('..', import.meta.url).pathname;

it('is admitted to a region: its pushed manifest declares nothing regions do not support yet', async () => {
  const { form } = await buildRelease({
    ...readVerticalMeta(DIR),
    dir: DIR,
    slug: 'auth-server',
    version: '0.0.0-region',
    controlPlaneUrl: 'https://build.invalid',
    authHeader: {},
    tenant: undefined,
    allowUnservedUi: true,
  });
  expect(regionUnsupportedOf(String(form.get('manifest')))).toEqual([]);
}, 120_000);
