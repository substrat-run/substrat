/** The shell: theme, the sign-in gate, the app frame (header, navigation, user menu) and hash routing. Screens live in `screens.ts`. */
import { connect, start } from '@substrat-run/app-client';
import { queryStore } from '@substrat-run/app-client/query';
import { html, render } from 'lit';
import '@substrat-run/elements';
import '@substrat-run/elements/app-shell';
import '@substrat-run/elements/controls';
import '@substrat-run/elements/themes/base.css';
import '@substrat-run/elements/themes/native.css';
import '@substrat-run/elements/themes/ledger.css';
import './style.css';
import { api } from './api.js';
import { screens } from './screens.js';

// Before the first screen is drawn: every read a screen shows goes through this one store.
start(queryStore(connect(api)));

const root = document.getElementById('root')!;

/** What the frame's navigation lists: every screen not reached from another. */
const items = screens.filter((s) => s.nav !== false).map((s) => ({ id: s.path, label: s.label, href: `#/${s.path}` }));

function draw(): void {
  const path = location.hash.replace(/^#\/?/, '').split('?')[0];
  const current = screens.find((s) => s.path === path) ?? screens[0]!;
  // The gate reads `/api/me` and shows the frame only to someone signed in with access here; it
  // draws signed out, and signed in without access (another account, sign out), itself. `landing`:
  // a signed-out visitor clicks "Sign in" rather than being sent to the issuer at once.
  // The frame is told which screen is current (the home screen is shown at an empty path), and narrows into a menu button on a small screen.
  render(
    html`<sub-auth-gate mode="landing"><sub-app-shell layout="top" brand=${document.title} current=${current.path} .items=${items}><div class="page">${current.render()}</div></sub-app-shell></sub-auth-gate>`,
    root,
  );
}

addEventListener('hashchange', draw);
draw();
