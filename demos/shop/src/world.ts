/**
 * Kallkälla Kaffe's sample world (#3108, #3378): the shop's cast and what it starts with.
 * Node-free, because it is not only the local run's: the kernel's `seatWorld` runs it under
 * `substrat serve` and in a hosted seeded preview alike, and does the platform's half itself (a
 * principal per persona, its role, the identity link its `sub` signs in by).
 *
 * One scope, so one storefront. The node harness (`seed.ts`, which the scenarios drive) seats a
 * second roastery beside it for the cross-tenant beat; its admin is in no persona list.
 *
 * Nobody here is the anonymous visitor: that is the `public` service account the door mints at
 * provision (`SERVICE_ROLES`), which `src/entry-routes.ts` acts as for whoever is not signed in.
 */
import type { SeedWorld, WorldPersona } from '@substrat-run/kernel';
import { PERSONAS } from './personas.js';
import { portalPerms } from './provision.js';

/** Each persona's role, as `seed.ts` assigns it. Elin and Otto also get their customer record's shape. */
const SEATING: Record<string, Pick<WorldPersona, 'role' | 'invited'>> = {
  'dev|astrid': { role: 'shop-admin' },
  'dev|gustav': { role: 'warehouse' },
  'dev|elin': { role: 'shopper' },
  'dev|otto': { role: 'shopper' },
};

/** What `stockTheShop` made, for a caller that keeps the ids. */
export interface Stocked {
  microLotVariantId: string;
  chelbesaVariantId: string;
  elinCustomerId: string;
  ottoCustomerId: string;
}

/**
 * The shop's starting stock, made through the operations as its admin: two coffees (the
 * single-bag micro-lot is the oversell beat, Chelbesa the TTL-release one), a discount code and
 * two business customers. The world and the node seed both call it, so the story is told once.
 */
export async function stockTheShop(invoke: <O>(operation: string, input?: unknown) => Promise<O>): Promise<Stocked> {
  const gichichi = await invoke<{ id: string }>('shop/create-product', {
    slug: 'gichichi-aa', name: 'Gichichi AA', origin: 'Kenya · Nyeri',
    notes: 'Svarta vinbär, blodgrapefrukt, rabarber.', roast: 1,
  });
  const microLot = await invoke<{ id: string }>('shop/add-variant', {
    productId: gichichi.id, sku: 'GICH-250-HB', grind: 'Hela bönor', sizeLabel: '250 g', priceAmount: '189',
  });
  await invoke('shop/set-stock', { variantId: microLot.id, onHand: 1 }); // the micro-lot
  await invoke('shop/publish-product', { productId: gichichi.id });

  const chelbesa = await invoke<{ id: string }>('shop/create-product', {
    slug: 'chelbesa', name: 'Chelbesa', origin: 'Etiopien · Gedeb',
    notes: 'Jasmin, persika, bergamott.', roast: 1,
  });
  const chelbesaVariant = await invoke<{ id: string }>('shop/add-variant', {
    productId: chelbesa.id, sku: 'CHEL-250-HB', grind: 'Hela bönor', sizeLabel: '250 g', priceAmount: '165',
  });
  await invoke('shop/set-stock', { variantId: chelbesaVariant.id, onHand: 20 });
  await invoke('shop/publish-product', { productId: chelbesa.id });

  await invoke('shop/create-discount', { code: 'KALLKALLA10', kind: 'pct', value: '10', uses: 100 });

  const elinCustomer = await invoke<{ id: string }>('shop/create-customer', {
    number: 'K-100', name: 'Café Pascal', orgRef: 'org:cafe-pascal',
  });
  const ottoCustomer = await invoke<{ id: string }>('shop/create-customer', { number: 'K-101', name: 'Kontoret Otto AB' });

  return {
    microLotVariantId: microLot.id,
    chelbesaVariantId: chelbesaVariant.id,
    elinCustomerId: elinCustomer.id,
    ottoCustomerId: ottoCustomer.id,
  };
}

export const WORLD: SeedWorld = {
  personas: PERSONAS.filter((p) => SEATING[p.sub]).map((p): WorldPersona => ({ ...p, ...SEATING[p.sub] })),
  async build(world) {
    const astrid = world.as('dev|astrid');
    const stocked = await stockTheShop((operation, input) => astrid.invoke(operation, input));
    // The portal: the declared `customer` shape on each person's own customer record.
    for (const [sub, customerId] of [
      ['dev|elin', stocked.elinCustomerId],
      ['dev|otto', stocked.ottoCustomerId],
    ] as const) {
      await world.grantShape({ to: sub, entity: { entityType: 'customer', entityId: customerId }, permissions: portalPerms, grantedBy: 'dev|astrid' });
    }
  },
};
