import { describe, expect, it } from 'vitest';
import { renderToString } from 'react-dom/server';
import { requestFailed, requestLoading, requestOk } from '@substrat-run/ui';
import type { Tenant, Vertical } from '@substrat-run/contracts';
import { AssistantModel, scriptedSource } from '@substrat-run/elements/assistant-model';
import { CommandPalette } from '../src/patterns/CommandPalette';
import type { CommandPaletteProps } from '../src/patterns/CommandPalette';
import type { Fleet } from '../src/lib/fleet';

const fleet: Fleet = { tenants: [{ id: 'T1', slug: 'acme', name: 'Acme Industries', status: 'active' } as unknown as Tenant], scopes: [], hostnames: [], entitlements: new Map() };
const props = (over: Partial<CommandPaletteProps> = {}): CommandPaletteProps => ({
  fleet: requestOk(fleet),
  apps: requestOk<Vertical[]>([]),
  recents: [{ kind: 'tenant', id: 'T1', name: 'Acme Industries' }],
  search: '',
  onRetryFleet: () => {},
  onRetryApps: () => {},
  onGo: () => {},
  onClose: () => {},
  ...over,
});
// React's server render marks text node boundaries with comments; the words are what is asserted.
const html = (over?: Partial<CommandPaletteProps>) => renderToString(<CommandPalette {...props(over)} />).replaceAll('<!-- -->', '');

describe('the search palette, drawn', () => {
  it('is a modal dialog with a combobox that owns a listbox of options in labelled groups', () => {
    const out = html();
    expect(out).toMatch(/role="dialog"[^>]*aria-modal="true"/);
    expect(out).toMatch(/role="combobox"[^>]*aria-controls="([^"]+)-list"/);
    expect(out).toMatch(/role="listbox"/);
    expect(out).toMatch(/role="group" aria-labelledby="[^"]+-group-Recent"/);
    expect(out).toContain('Common pages');
    expect(out.match(/role="option"/g)!.length).toBeGreaterThan(1);
    // The first row is the one the combobox points at.
    expect(out).toMatch(/aria-activedescendant="([^"]+-option-0)"/);
    expect(out).toMatch(/id="[^"]+-option-0"[^>]*aria-selected="true"|aria-selected="true"[^>]*id="[^"]+-option-0"/);
  });

  it('says a failed read, with Retry, instead of drawing an empty fleet', () => {
    const out = html({ fleet: requestFailed(new Error('control plane unreachable')), recents: [] });
    expect(out).toMatch(/role="alert"[^>]*>.*Could not read the fleet directory: control plane unreachable/s);
    expect(out).toContain('Retry');
    expect(out).not.toContain('Nothing matches');
    expect(html({ apps: requestFailed(new Error('boom')) })).toContain('Could not read the apps: boom');
  });

  it('says when a refresh failed and the answer shown is the last one', () => {
    expect(html({ fleetStale: 'HTTP 502' })).toContain('results may be out of date');
    // Cached apps are kept and the failed refresh is said beside them, with a Retry.
    const stale = html({ appsStale: 'HTTP 503' });
    expect(stale).toContain('The apps could not be refreshed');
    expect(stale).toContain('Retry');
  });

  it('says it is reading while the directory loads, and offers the pages meanwhile', () => {
    const out = html({ fleet: requestLoading(), apps: requestLoading(), recents: [] });
    expect(out).toContain('Reading the directory');
    expect(out).toContain('Tenants');
  });

  it('offers the assistant last, and only where the plane has one', () => {
    expect(html()).not.toContain('AI, reads only');
    const ask = { model: new AssistantModel({ source: scriptedSource([{ t: 'turn-finish', reason: 'done' }]) }), onOpen: () => {} };
    // Nothing typed and nothing asked yet: there is nothing to ask and nothing to go back to.
    expect(html({ ask })).not.toContain('AI, reads only');
    ask.model.send('Who is suspended?');
    const out = html({ ask });
    expect(out).toContain('Back to your questions');
    expect(out.lastIndexOf('role="option"')).toBe(out.lastIndexOf('role="option"', out.indexOf('Back to your questions')));
  });
});
