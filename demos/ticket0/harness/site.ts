/**
 * The stand-in customer page (`pnpm run site`), so the widget can be seen working without starting
 * a second project: a page on its own origin, embedding the chat bubble from the API `pnpm dev`
 * serves. Same desk, same knowledge base, same assistant; only the scenery is invented.
 *
 * Its own process since the API moved onto the generated entry under `substrat serve` (#3378),
 * which serves the vertical and nothing beside it. The desk's sample world lists this page's
 * origin among the places the widget may be embedded (`src/world.ts`), so a moved `SITE_PORT` is
 * an origin the desk refuses, until it is added in Settings.
 */
import { startDemoSites } from './demo-site.js';

const sitePort = Number(process.env.SITE_PORT ?? 5279);
const apiOrigin = process.env.PUBLIC_ORIGIN ?? `http://localhost:${process.env.PORT ?? 8874}`;

process.stdout.write('demo customer site:\n');
startDemoSites(
  [
    {
      port: sitePort,
      brand: 'Substrat',
      tagline: 'The hard parts, hosted.',
      accent: '#4f46e5',
      note:
        'A stand-in for a customer’s marketing site — the only real thing on this ' +
        'page is the chat bubble. Ask it about migrations, permissions, scopes or ' +
        'deploying: it answers out of the real Substrat documentation and cites the ' +
        'section it drew from.',
    },
  ],
  apiOrigin,
);
process.stdout.write(
  '  …and the same desk rides the REAL docs site:\n' +
    '    TICKET0_WIDGET=1 pnpm --filter @substrat-run/docs dev   → http://localhost:5173\n',
);
