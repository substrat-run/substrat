import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AppEnvironmentRow, AppRow } from '../src/lib/api';
import { MOCK_APP_ENV } from '../src/lib/demo';
import { AppDetail, EnvironmentSettings, EnvVars } from '../src/views/AppDetail';
import { button, type } from './wa';
import { goLive } from '../src/lib/live';

/**
 * A named environment's own settings (#3530) on its Settings tab: each declared, non-secret setting
 * with production's value beside it, saved to the environment alone, and a secret one as set or not,
 * never its value. A refusal from the plane is shown in its words.
 */

const client = vi.hoisted(() => ({ getAppEnv: vi.fn(), setAppEnvironmentSetting: vi.fn(), deleteAppEnvironmentSetting: vi.fn(), setAppEnv: vi.fn(), deleteAppEnv: vi.fn() }));
const teamApiStub = vi.hoisted(() => vi.fn());
vi.mock('../src/lib/api', async (original) => ({
  ...(await original<typeof import('../src/lib/api')>()), teamApi: teamApiStub,
}));

const staging = {
  name: 'staging', production: false, scopeId: 'staging-scope', versionId: 'v2', hostname: null, url: null,
  effects: 'none', ownScript: false, settings: { PUBLIC_ORIGIN: 'https://staging.acme.com' }, secrets: [], createdAt: null,
} satisfies AppEnvironmentRow;

let container: HTMLDivElement, root: Root;
beforeEach(() => {
  goLive({} as never, { retryAfterMs: 1 });
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  client.getAppEnv.mockResolvedValue(MOCK_APP_ENV);
  teamApiStub.mockReturnValue(client);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.resetAllMocks();
});

/** The page's part: it holds the row, and applies each write the tab reports to it. */
function Harness({ kept }: { kept: (key: string, value: string | null) => void }) {
  const [env, setEnv] = useState<AppEnvironmentRow>(staging);
  const onSetting = (key: string, value: string | null) => {
    kept(key, value);
    setEnv((e) => {
      const { [key]: _was, ...rest } = e.settings;
      return { ...e, settings: value === null ? rest : { ...rest, [key]: value } };
    });
  };
  return <EnvironmentSettings teamId="team" app={{ app_scope_id: 'prod-scope', name: 'HR' } as AppRow} env={env} onProduction={() => undefined} onSetting={onSetting} />;
}

const row = (key: string) => container.querySelector<HTMLElement>(`[data-environment-setting="${key}"]`)!;

it('saves an environment’s own value, and follows production again', async () => {
  // Each write is reported to the page key by key, and the tab shows what the page's row holds (review on #4209).
  const kept = vi.fn();
  // EMAIL_FROM is declared with a default and has no stored value in production: production runs with the default.
  client.getAppEnv.mockResolvedValue({ ...MOCK_APP_ENV, spec: MOCK_APP_ENV.spec.map((s) => (s.key === 'EMAIL_FROM' ? { ...s, default: 'mail@hr.acme.com' } : s)) });
  await act(async () => root.render(<Harness kept={kept} />));
  expect(client.getAppEnv).toHaveBeenCalledWith({ scopeId: 'prod-scope' });
  expect(row('PUBLIC_ORIGIN').textContent).toContain('own value');
  expect(row('PUBLIC_ORIGIN').textContent).toContain('Production: https://hr.acme.com');
  expect(row('PUBLIC_ORIGIN').textContent).not.toContain('(default)');
  expect(row('EMAIL_FROM').textContent).toContain('follows production');
  expect(row('EMAIL_FROM').textContent).toContain('Production: mail@hr.acme.com (default)');
  // Each input is named after its setting, for a screen reader (#4209 review).
  const named = (key: string) => {
    const input = row(key).querySelector('wa-input') as (HTMLElement & { label?: string }) | null;
    return input?.label ?? input?.getAttribute('label');
  };
  expect(named('EMAIL_FROM')).toBe('Sender address');
  expect(named('PUBLIC_ORIGIN')).toBe('Public origin');

  client.setAppEnvironmentSetting.mockResolvedValue({ key: 'EMAIL_FROM', changed: true, delivered: true });
  await act(async () => type(row('EMAIL_FROM').querySelector('wa-input')!, 'staging@acme.com'));
  await act(async () => button('Save', row('EMAIL_FROM'))!.click());
  expect(client.setAppEnvironmentSetting).toHaveBeenCalledWith({ scopeId: 'prod-scope', name: 'staging', key: 'EMAIL_FROM', value: 'staging@acme.com' });
  expect(row('EMAIL_FROM').textContent).toContain('own value');
  expect(kept).toHaveBeenLastCalledWith('EMAIL_FROM', 'staging@acme.com');

  client.deleteAppEnvironmentSetting.mockResolvedValue({ key: 'PUBLIC_ORIGIN', changed: true, removedFromApp: true, fromProduction: true });
  await act(async () => button('Follow production', row('PUBLIC_ORIGIN'))!.click());
  expect(client.deleteAppEnvironmentSetting).toHaveBeenCalledWith({ scopeId: 'prod-scope', name: 'staging', key: 'PUBLIC_ORIGIN' });
  expect(row('PUBLIC_ORIGIN').textContent).toContain('follows production');
  expect(kept).toHaveBeenLastCalledWith('PUBLIC_ORIGIN', null);
  // Removal stops the delivery; a key carried from production gets production's value in the running app at once.
  expect(container.textContent).toContain('own PUBLIC_ORIGIN; the running app now has production’s value.');

  client.setAppEnvironmentSetting.mockRejectedValue(new Error('PUBLIC_ORIGIN is not declared by the version staging serves'));
  await act(async () => type(row('PUBLIC_ORIGIN').querySelector('wa-input')!, 'https://x.acme.com'));
  await act(async () => button('Save', row('PUBLIC_ORIGIN'))!.click());
  expect(container.textContent).toContain('is not declared by the version staging serves');
  expect(row('PUBLIC_ORIGIN').textContent).toContain('follows production');
  expect(kept).toHaveBeenCalledTimes(2);
});

it('holds a secret of the environment’s own by name: typed into a password field, never shown back, and removed with the plane’s advice (#3530)', async () => {
  pageReads();
  await act(async () => root.render(page('settings/environment')));
  const input = () => row('SMTP_PASSWORD').querySelector<HTMLElement & { value: string }>('wa-input')!;
  expect(row('SMTP_PASSWORD').textContent).toContain('not set');
  expect(input().getAttribute('type')).toBe('password');

  client.setAppEnvironmentSetting.mockResolvedValue({ key: 'SMTP_PASSWORD', changed: true, secret: true, delivered: true });
  await act(async () => type(input(), 'hunter2'));
  await act(async () => button('Save', row('SMTP_PASSWORD'))!.click());
  expect(client.setAppEnvironmentSetting).toHaveBeenCalledWith({ scopeId: 'prod-scope', name: 'staging', key: 'SMTP_PASSWORD', value: 'hunter2' });
  expect(row('SMTP_PASSWORD').textContent).toContain('own secret');
  expect(input().value).toBe('');
  expect(container.innerHTML).not.toContain('hunter2');

  client.deleteAppEnvironmentSetting.mockResolvedValue({ key: 'SMTP_PASSWORD', changed: true, removedFromApp: false, note: "removed here, but the running app still holds the 'SMTP_PASSWORD' it was last given: set a new value to replace it now, or revoke it at its provider" });
  await act(async () => button('Remove', row('SMTP_PASSWORD'))!.click());
  expect(row('SMTP_PASSWORD').textContent).toContain('not set');
  expect(container.textContent).toContain('still holds');
});

const pageApp = { app_scope_id: 'prod-scope', name: 'HR', vertical_slug: 'acme/hr', status: 'active', hostname: null } as AppRow;
const page = (tab: string) => (
  <AppDetail teamId="team" app={pageApp} tab={tab} environment="staging" onTab={() => undefined} onDeleted={() => undefined} canRestore={false} canManageApp />
);
/** Every other read the page makes stays pending: only the environment's own settings are judged here. */
function pageReads() {
  const pending = new Proxy(client, { get: (t, k) => (k in t ? t[k as keyof typeof t] : () => new Promise(() => undefined)) });
  vi.mocked(teamApiStub).mockReturnValue(pending);
  (client as Record<string, unknown>).listAppEnvironments = vi.fn().mockResolvedValue([
    { ...staging, name: 'prod', production: true, scopeId: 'prod-scope', settings: {}, secrets: [] },
    staging,
  ]);
}

it('the page keeps a saved setting, so the tab opened again after another tab shows it (review on #4209)', async () => {
  pageReads();
  client.setAppEnvironmentSetting.mockResolvedValue({ key: 'EMAIL_FROM', changed: true, delivered: true });

  await act(async () => root.render(page('settings/environment')));
  await act(async () => type(row('EMAIL_FROM').querySelector('wa-input')!, 'staging@acme.com'));
  await act(async () => button('Save', row('EMAIL_FROM'))!.click());
  await act(async () => root.render(page('overview')));
  expect(row('EMAIL_FROM')).toBeNull();
  await act(async () => root.render(page('settings/environment')));
  expect(row('EMAIL_FROM').textContent).toContain('own value');
  expect(row('EMAIL_FROM').querySelector<HTMLElement & { value: string }>('wa-input')!.value).toBe('staging@acme.com');
});

it('a save that lands after the tab was opened again is kept, and a later save does not drop it (review on #4209)', async () => {
  pageReads();
  let land!: (r: unknown) => void;
  client.setAppEnvironmentSetting.mockReturnValueOnce(new Promise((r) => (land = r)));

  await act(async () => root.render(page('settings/environment')));
  await act(async () => type(row('EMAIL_FROM').querySelector('wa-input')!, 'staging@acme.com'));
  await act(async () => button('Save', row('EMAIL_FROM'))!.click());
  await act(async () => root.render(page('overview')));
  await act(async () => root.render(page('settings/environment')));
  expect(row('EMAIL_FROM').textContent).toContain('follows production');
  await act(async () => land({ key: 'EMAIL_FROM', changed: true, delivered: true }));
  expect(row('EMAIL_FROM').textContent).toContain('own value');
  // The reopened tab's untouched input follows the landed write, so Save offers nothing to write back (#4215 review).
  expect(row('EMAIL_FROM').querySelector<HTMLElement & { value: string }>('wa-input')!.value).toBe('staging@acme.com');
  expect(button('Save', row('EMAIL_FROM'))!.hasAttribute('disabled')).toBe(true);

  client.setAppEnvironmentSetting.mockResolvedValue({ key: 'PUBLIC_ORIGIN', changed: true, delivered: true });
  await act(async () => type(row('PUBLIC_ORIGIN').querySelector('wa-input')!, 'https://next.acme.com'));
  await act(async () => button('Save', row('PUBLIC_ORIGIN'))!.click());
  await act(async () => root.render(page('overview')));
  await act(async () => root.render(page('settings/environment')));
  expect(row('EMAIL_FROM').textContent).toContain('own value');
  expect(row('PUBLIC_ORIGIN').textContent).toContain('own value');
  expect(button('Follow production', row('EMAIL_FROM'))).toBeTruthy();
});

it('shows on the Env tab when the running app did not confirm a save or a removal, in the answer’s words', async () => {
  await act(async () => root.render(<EnvVars teamId="team" app={pageApp} />));
  const fieldOf = (key: string) => [...container.querySelectorAll<HTMLElement>('div')].reverse().find((d) => d.querySelector('wa-input') && d.textContent?.includes(key))!;

  client.setAppEnv.mockResolvedValue({ saved: 1, delivered: false, note: 'PUBLIC_ORIGIN was removed while it was being saved, and the running app may still hold it: not confirmed.' });
  await act(async () => type(fieldOf('PUBLIC_ORIGIN').querySelector('wa-input')!, 'https://new.acme.com'));
  await act(async () => button('Save configuration', container)!.click());
  expect(client.setAppEnv).toHaveBeenCalledWith({ scopeId: 'prod-scope', entries: [{ key: 'PUBLIC_ORIGIN', value: 'https://new.acme.com', secret: false }] });
  expect(container.textContent).toContain('the running app may still hold it: not confirmed');
  expect(container.textContent).not.toContain('Saved and applied');

  client.deleteAppEnv.mockResolvedValue({ deleted: 'SMTP_PASSWORD', removedFromApp: false, note: 'Removed here, but the running app still holds the value it was last given.' });
  const remove = fieldOf('SMTP_PASSWORD').querySelector<HTMLElement>('[label="Remove"], [aria-label="Remove"]')!;
  await act(async () => remove.click());
  expect(client.deleteAppEnv).toHaveBeenCalledWith({ scopeId: 'prod-scope', key: 'SMTP_PASSWORD' });
  expect(container.textContent).toContain('the running app still holds the value it was last given');
});
