/**
 * Manyfold's sample world (#3108): the café's cast and what it starts with. Node-free, because
 * it is not only the local run's: the kernel's `seatWorld` runs it under `substrat serve` and in a
 * hosted seeded preview alike, and does the platform's half itself (a principal per persona, its
 * role, the identity link its `sub` signs in by).
 *
 * One scope, so one site. The node harness (`seed.ts`, which the scenarios drive) seats three
 * sites of one tenant, and Emil holds a different role in each; here everyone holds their café
 * role, and the site picker lists the one site the run provisioned. A second site is a second
 * scope, which a local run does not provision.
 */
import type { SeedWorld, WorldPersona } from '@substrat-run/kernel';
import { PERSONAS } from './personas.js';

/** Each persona's role at the café, as `seedDemo` assigns it there. */
const CAFE_ROLES: Record<string, string> = {
  'dev|maja': 'admin',
  'dev|emil': 'publisher',
  'dev|sofia': 'author',
};

export const WORLD: SeedWorld = {
  personas: PERSONAS.map((p): WorldPersona => {
    const role = CAFE_ROLES[p.sub];
    return role ? { ...p, role } : p;
  }),
  async build(world) {
    // A little starting content, so the app has something to show: the café's, as `seedDemo` writes it.
    const maja = world.as('dev|maja');
    await maja.invoke('manyfold/create-entry', {
      typeKey: 'author',
      body: { name: 'Sofia Ruiz', bio: 'Barista and writer at Café Nordlys.' },
    });
    const cta = await maja.invoke<{ id: string }>('manyfold/create-entry', {
      typeKey: 'snippet',
      body: { name: 'Newsletter CTA', kind: 'cta', body: 'Sign up for the roast of the month.' },
    });
    // A DRAFT snippet, deliberately left unpublished: the delivery's unresolved-reference beat.
    await maja.invoke('manyfold/create-entry', {
      typeKey: 'snippet',
      body: { name: 'Summer banner', kind: 'banner', body: 'Iced coffee season is here.' },
    });
    await maja.invoke('manyfold/create-entry', {
      typeKey: 'page',
      body: { title: 'About', slug: 'about', body: 'A neighbourhood café in the north light.', blocks: [cta.id] },
    });
  },
};
