import { describe, expect, it } from 'vitest';
import { isPlatformModelCaller } from '@substrat-run/control-plane-api';
import { dashboardManifest } from '../src/module.js';
import { VERTICAL } from '../src/provision.js';

// #3322: the dashboard's AI explanations and Ask run with the team's tenant and the team's dashboard
// scope, and are settled in the dashboard's own records. The gateway backstop must never bill them, by
// the label its model host sends and by the slug the directory files its scope under. A rename of
// either is a change the backstop's list has to make too.
describe('the dashboard is never billed by the gateway backstop', () => {
  it('names both of its identities in the platform callers list', () => {
    expect([isPlatformModelCaller(dashboardManifest.id), isPlatformModelCaller(VERTICAL)]).toEqual([true, true]);
  });
});
