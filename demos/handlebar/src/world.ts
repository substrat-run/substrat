/**
 * Handlebar's sample world (#3108, #3378): the workshop's cast and what it starts with. Node-free,
 * because it is not only the local run's: the kernel's `seatWorld` runs it under `substrat serve`
 * and in a hosted seeded preview alike, and does the platform's half itself (a principal per
 * persona, its role, the identity link its `sub` signs in by).
 *
 * One scope, so one workshop: Kedja & Kugghjul. Rutger belongs to another workshop
 * (`elsewhere`), so a one-scope run does not seat him, and signing in he is a stranger to this
 * scope: the first stranger takes its unclaimed owner seat, as on a new install, and anyone after
 * is turned away. The node harness (`seed.ts`, which the scenarios drive) seats his workshop as a
 * tenant of its own, for the cross-tenant beat.
 *
 * The price list and the condition-report template are exported because `seed.ts` writes the
 * same ones: one copy of the story, two places it is told.
 */
import type { SeedWorld, WorldPersona } from '@substrat-run/kernel';
import { PERSONAS } from './personas.js';
import { portalPerms } from './provision.js';

/** Each persona's place in the story: a workshop role, a portal customer, or another workshop's. */
const SEATING: Record<string, Pick<WorldPersona, 'role' | 'elsewhere'>> = {
  'dev|greta': { role: 'workshop-admin' },
  'dev|mans': { role: 'mechanic' },
  // Portal customers hold no role: their access is the `customer` shape on their own record.
  'dev|lisbeth': {},
  'dev|otto': {},
  'dev|rutger': { role: 'workshop-admin', elsewhere: true },
};

/** The workshop's price list, as `bike-shop/upsert-price` takes it. */
export const PRICE_LIST = [
  { article: 'labor', description: 'Mekanikertid', unit: 'tim', priceAmount: '495', minQty: '0.5' },
  { article: 'verkstadsmtrl', description: 'Verkstadsmaterial', unit: 'st', priceAmount: '15', internal: true },
  { article: 'sb:innerslang-28', description: 'Innerslang 28"', unit: 'st', priceAmount: '89' },
  { article: 'sb:kedja-9v', description: 'Kedja 9-växlad', unit: 'st', priceAmount: '249' },
] as const;

/**
 * The tillståndsrapport template, as `protocol/define-template` takes it: per-bike condition
 * report, filled at intake and during the repair, signed by the workshop, counter-signed by the
 * customer at pickup. 100% Handlebar content; only the invariants are protocol machinery.
 */
export const TILLSTANDSRAPPORT = {
  key: 'tillstandsrapport',
  title: 'Tillståndsrapport — cykel',
  content: {
    sections: [
      {
        title: 'Vid inlämning',
        items: [
          { key: 'ramskador', label: 'Ramskador / lackskador noterade', type: 'text' },
          { key: 'dack-monsterdjup', label: 'Däck: skick och mönster', type: 'text' },
          { key: 'belysning-fungerar', label: 'Belysning fungerar', type: 'check' },
          { key: 'tillbehor', label: 'Medföljande tillbehör (lås, korg, …)', type: 'text' },
        ],
      },
      {
        title: 'Efter reparation',
        items: [
          { key: 'bromsar-ok', label: 'Bromsar kontrollerade fram och bak', type: 'check' },
          { key: 'vaxlar-ok', label: 'Växlar justerade och testade', type: 'check' },
          { key: 'ekerspanning', label: 'Ekerspänning bakhjul', type: 'value', unit: 'Nm' },
          { key: 'provkord', label: 'Provkörd efter reparation', type: 'check' },
          { key: 'anmarkningar', label: 'Anmärkningar till kunden', type: 'text' },
        ],
      },
    ],
  },
};

export const WORLD: SeedWorld = {
  personas: PERSONAS.map((p): WorldPersona => ({ ...p, ...SEATING[p.sub] })),
  async build(world) {
    // A one-scope world built for the other workshop has nothing of Kedja & Kugghjul's to make.
    if (!world.personas.some((p) => p.sub === 'dev|greta')) return;
    const greta = world.as('dev|greta');

    const lisbeth = await greta.invoke<{ id: string }>('bike-shop/create-customer', {
      number: '2001',
      name: 'Lisbeth Sandell',
      phone: '070-123 45 67',
    });
    const otto = await greta.invoke<{ id: string }>('bike-shop/create-customer', { number: '2002', name: 'Otto Vinge' });
    await greta.invoke('bike-shop/register-bike', { customerId: lisbeth.id, label: 'Crescent Elina 3-vxl', frameNo: 'CR-88412' });
    await greta.invoke('bike-shop/register-bike', { customerId: otto.id, label: 'Bianchi Oltre XR3' });
    for (const price of PRICE_LIST) await greta.invoke('bike-shop/upsert-price', price);
    await greta.invoke('protocol/define-template', TILLSTANDSRAPPORT);

    // The portal: the declared `customer` shape on each person's own customer record.
    for (const [sub, customerId] of [
      ['dev|lisbeth', lisbeth.id],
      ['dev|otto', otto.id],
    ] as const) {
      await world.grantShape({ to: sub, entity: { entityType: 'customer', entityId: customerId }, permissions: portalPerms, grantedBy: 'dev|greta' });
    }

    // Where the workshop's staff hear about their repairs: each person's own persona address, set
    // as that person, since a notification address is a preference nobody else may set.
    for (const sub of ['dev|greta', 'dev|mans']) {
      const persona = world.personas.find((p) => p.sub === sub);
      if (persona) await world.as(sub).invoke('notifications/set-my-address', { email: persona.email });
    }
  },
};
