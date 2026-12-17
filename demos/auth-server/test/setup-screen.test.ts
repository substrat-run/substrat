import { expect, it } from 'vitest';
import { createRequire } from 'node:module';

it('directs visitors to the installer and shows where to complete setup', async () => {
  // Resolve React from the browser app, which owns both the component and the dependency.
  const requireApp = createRequire(new URL('../app/package.json', import.meta.url));
  const { renderToStaticMarkup } = requireApp('react-dom/server');
  const component = '../app/src/auth/Setup.tsx';
  const { Setup } = await import(component);
  const html = renderToStaticMarkup(requireApp('react').createElement(Setup));
  expect(html).toContain('Only the person who installed');
  expect(html).toContain('Settings → Environment');
  expect(html).not.toContain('<input');
});
