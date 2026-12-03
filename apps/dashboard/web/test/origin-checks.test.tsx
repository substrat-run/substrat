import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { DeploymentVersion } from '../src/lib/api';
import { OriginTag } from '../src/components/ui';

/**
 * A version's own checks as the platform build ran them (#2956), beside its origin. Opt-in, so
 * a version without a verdict draws nothing, and the push gate's flag (#955) is untouched.
 */

type Origin = NonNullable<DeploymentVersion['origin']>;
const git: Origin = { source: 'git', gitRepo: 'acme/helpdesk', gitCommit: '3e7b91c0d5a4f6289173645aabbccdd001122ff', gitRef: 'main', gate: 'passed' };

function drawn(origin: Origin | null) {
  const host = document.createElement('div');
  host.innerHTML = renderToStaticMarkup(<OriginTag origin={origin} />);
  return host;
}

describe('the checks verdict on a version (#2956)', () => {
  const verdicts: Array<[status: string, origin: Origin, text: string, title: string, colour: string]> = [
    ['passed', { ...git, checks: { status: 'passed', ran: ['typecheck', 'test'] } }, 'checks', 'ran typecheck, test before releasing this version, and they passed', 'var(--status-success-fg)'],
    ['skipped', { ...git, checks: { status: 'skipped', reason: 'the tests need a database' } }, 'checks skipped', 'skips its checks in the platform build: the tests need a database', 'var(--surface-inset)'],
    ['none', { source: 'cli', gate: 'passed', checks: { status: 'none' } }, 'no checks', 'declares none of typecheck, test or lint:boundaries', 'var(--status-warning-bg)'],
  ];
  it.each(verdicts)('draws %s with what it means on hover', (status, origin, text, title, colour) => {
    const chip = drawn(origin).querySelector(`[data-checks="${status}"]`);
    expect(chip?.textContent).toBe(text);
    expect(chip?.getAttribute('title')).toContain(title);
    expect(chip?.getAttribute('style')).toContain(colour);
  });

  it('draws nothing for a version the platform ran no checks for, and keeps the gate flag', () => {
    expect(drawn(git).querySelector('[data-checks]')).toBeNull();
    expect(drawn(null).querySelector('[data-checks]')).toBeNull();
    const ungated = drawn({ source: 'cli', gate: 'skipped', checks: { status: 'passed', ran: ['test'] } });
    expect(ungated.textContent).toContain('ungated');
    expect(ungated.querySelector('[data-checks="passed"]')).not.toBeNull();
  });
});
