/**
 * ticket0's sample world (#3108): Substrat's desk, its staff, and what the desk starts with.
 * Node-free, because it is not only the local run's: the kernel's `seatWorld` runs it under
 * `substrat serve` and in a hosted seeded preview alike, and does the platform's half itself (a
 * principal per persona, its role, the identity link its `sub` signs in by).
 *
 * One scope, so one desk. The node harness (`seed.ts`, which the scenarios drive) seats Kestrel's
 * desk beside Substrat's to prove the two cannot reach each other; here Dana and Omar are
 * `elsewhere`. And it is built as the desk's admin, through operations a person may call: the
 * harness also fills the inbox, opens a widget session and binds Priya to her contact, which take
 * the desk's service accounts (`relay`, `widget`) and a capability the world does not hold. So the
 * inbox starts empty, and a conversation arrives the way it does hosted: through the widget, or a
 * mail. Priya and Nils get in by an invite, as anyone does. Until somebody claims it, the desk's
 * owner seat is open, as on a new install: the first unseated person to sign in takes it.
 *
 * The articles and saved replies are here rather than in `seed.ts` so both read one copy.
 */
import type { SeedWorld, WorldPersona } from '@substrat-run/kernel';
import { PERSONAS } from './personas.js';

export const SUBSTRAT_SAVED_REPLIES = [
  {
    title: 'Cert still issuing',
    body:
      'The certificate for your custom domain is still issuing — that usually completes ' +
      'within fifteen minutes of the CNAME resolving. I’ll keep an eye on it and write ' +
      'back the moment it goes live.',
  },
  {
    title: 'Ask for a request id',
    body:
      'Could you send the request id from the response headers (x-substrat-ray)? That ' +
      'lets me find the exact request rather than guessing from the timestamp.',
  },
];

/** A few real pages, so the assistant has something true to cite. */
export const SUBSTRAT_ARTICLES = [
  {
    url: 'https://substrat.net/concepts/model',
    title: 'The model',
    headingPath: 'Concepts > The model',
    body:
      "A vertical's model is one TypeScript module declaring what exists: its entities, " +
      'the operations over them, and the permissions those operations check. It is not a ' +
      'schema language. It is TypeScript, because the compiler is what checks the joins ' +
      'between those three things, and those joins are where the defects live.',
  },
  {
    // `concepts/migrations` does not exist — migrations are a section of the modules
    // page. An invented URL in a citation is worse than no citation: it is a 404 with
    // our name on it, handed to a customer as an answer.
    url: 'https://substrat.net/concepts/modules#migrations',
    title: 'Migrations against a live scope',
    headingPath: 'Modules & the manifest > Migrations',
    body:
      'Migrations are an append-only ordered list, journaled per module and applied lazily ' +
      'per scope. A shipped migration is never edited: its old text has already run against ' +
      'every scope that applied it. To change a table, append a new migration. Version ' +
      'updates deploy in place and data carries forward.',
  },
  {
    url: 'https://substrat.net/concepts/permissions',
    title: 'Permissions and the proof path',
    headingPath: 'Concepts > Permissions',
    body:
      'Every permission decision carries a proof path recording why it was allowed and ' +
      'which grant allowed it. Grants can be narrowed to a single entity, and the walk ' +
      'follows declared parent edges, so access to a child is decided by a grant on its ' +
      'parent rather than by a WHERE clause somebody remembered to write.',
  },
];

/** Where each persona stands in this world: a role at Substrat's desk, another desk, or not yet anywhere. */
const SUBSTRAT_DESK: Record<string, Pick<WorldPersona, 'role' | 'elsewhere' | 'invited'>> = {
  'dev|markus': { role: 'desk-admin' },
  'dev|anna': { role: 'agent' },
  // A customer reaches the portal through an invite that binds them to their contact (#1686).
  'dev|priya': { invited: true },
  // Kestrel's desk, a different tenant: a world with one scope leaves them out.
  'dev|dana': { elsewhere: true },
  'dev|omar': { elsewhere: true },
  // Works at no desk until an invite is accepted, which is what he is for (#1149).
  'dev|nils': { invited: true },
};

export const WORLD: SeedWorld = {
  personas: PERSONAS.map((p): WorldPersona => ({ ...p, ...SUBSTRAT_DESK[p.sub] })),
  async build(world) {
    const markus = world.as('dev|markus');
    const anna = world.as('dev|anna');

    await markus.invoke('ticket0/rotate-verification-secret', {});
    await markus.invoke('ticket0/configure-desk', {
      fromAddress: 'support@substrat.net',
      greeting: 'Hi - Substrat support here. What can we help with?',
      /**
       * The canonical site, and the two pages a widget is embedded on in development: the real
       * docs site (`TICKET0_WIDGET=1 pnpm --filter @substrat-run/docs dev`, :5173) and the demo's
       * stand-in customer page (`pnpm run site`, :5279). A preview desk lists them too; they admit
       * only a page on the developer's own machine.
       */
      allowedOrigins: ['https://substrat.net', 'http://localhost:5173', 'http://localhost:5279'],
      // This desk lets the assistant answer.
      assistantAutonomous: true,
    });

    // Prices, so the cost view has something to render. Per token, so decimal strings.
    await markus.invoke('ticket0/set-usage-rate', {
      meterKey: 'ai.tokens.input',
      unitPrice: '0.000003',
      currency: 'EUR',
      effectiveFrom: '2026-01-01T00:00:00.000Z',
    });
    await markus.invoke('ticket0/set-usage-rate', {
      meterKey: 'ai.tokens.output',
      unitPrice: '0.000015',
      currency: 'EUR',
      effectiveFrom: '2026-01-01T00:00:00.000Z',
    });

    // The knowledge base: the real corpus as its source, and a few of its pages recorded, so the
    // assistant has something true to cite before anybody presses Re-read.
    const source = await markus.invoke<{ id: string }>('ticket0/add-kb-source', {
      kind: 'llms-txt',
      url: 'https://substrat.net/llms-full.txt',
      label: 'Substrat documentation',
    });
    await markus.invoke('ticket0/ingest-kb-source', { sourceId: source.id });
    await markus.invoke('ticket0/record-kb-articles', { sourceId: source.id, articles: SUBSTRAT_ARTICLES });

    // Staff profiles: every name on outbound mail, and the desk's directory (#1079).
    for (const [seat, name] of [[markus, 'Markus'], [anna, 'Anna']] as const) {
      await seat.invoke('ticket0/set-agent-profile', { displayName: name, avatarUrl: null, signature: `${name}\nSubstrat Support` });
    }
    for (const reply of SUBSTRAT_SAVED_REPLIES) await anna.invoke('ticket0/create-saved-reply', reply);
  },
};
