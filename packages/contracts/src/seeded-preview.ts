import { z } from 'zod';
import { scopeId, tenantId } from './ids.js';

/**
 * A SEEDED preview (#3108): a clean-room preview holding the vertical's own sample world, whose
 * people sign in by picking a persona. This is the vocabulary between the control plane, which
 * creates the preview and runs the picker, and the vertical's deployment, which seats the world.
 *
 *   - `POST /internal/seed-world` — seat the world's personas in one scope: a principal each, its
 *     role, and the link its `sub` signs in by; and, when `build` is set, the records they start
 *     with. Safe to repeat without `build`. Refused for any scope that is not a clean-room preview: a persona link
 *     on a production scope, or on a fork of one, would be a way in that nobody was invited by.
 *   - `POST /internal/personas` — the personas that scope offers, for the picker. Read-only.
 *
 * A deployment that declares no world answers both 501.
 */
export const SEED_WORLD_PATH = '/internal/seed-world';
/**
 * The `reason` of the 409 `conflict` a deployment answers `/internal/seed-world` with when a build
 * it was asked for, or decided on, did not finish: it threw, it ran past its bound, or an earlier
 * seating of the same scope got as far as seating the world's people, so whatever that one built
 * is unknown. The scope may hold part of the world, and a build is not idempotent, so it is never
 * built again over it: the platform discards the preview, and the next push starts from an empty one.
 */
export const WORLD_BUILD_FAILED = 'world_build_failed';
/**
 * The `reason` of the 409 `conflict` a deployment answers `/internal/seed-world` with when a world
 * build is open in the scope and began less than its bound ago: another seating, a push racing this
 * one, is still building it. Nothing is wrong with the preview, so the platform discards nothing and
 * the push is made again once that build has finished. Past the bound, an open build reads as one that
 * never finished (`WORLD_BUILD_FAILED`).
 */
export const WORLD_BUILD_RUNNING = 'world_build_running';
/**
 * The `reason` of the 409 `conflict` a deployment answers `/internal/seed-world` with when the seating
 * asks to keep the world (`keepWorld`) of a scope that is not new and no build is left open in it: there
 * is nothing to keep, so nothing is seated, built or changed. The push says so, and is made without it.
 */
export const WORLD_BUILD_NONE = 'world_build_none';
/**
 * Where the control plane's persona issuer lives: one issuer per preview, at
 * `<control plane origin>/persona/<preview scope id>`, so a token minted for one preview names an
 * issuer no other preview trusts.
 */
export const PERSONA_ISSUER_PATH = '/persona';
export const personaIssuerUrl = (controlPlaneOrigin: string, previewScopeId: string): string =>
  `${controlPlaneOrigin.replace(/\/+$/, '')}${PERSONA_ISSUER_PATH}/${previewScopeId}`;
/**
 * Whether an issuer URL is a persona issuer's (#3145): its path is exactly
 * `${PERSONA_ISSUER_PATH}/<scope id>`. Only a seeded preview is delivered one, and the studio shows
 * it in a cross-site frame, so its deployment's cookies have to work there.
 */
export function isPersonaIssuer(issuer: string): boolean {
  let path: string;
  try {
    path = new URL(issuer).pathname.replace(/\/+$/, '');
  } catch {
    return false;
  }
  const prefix = `${PERSONA_ISSUER_PATH}/`;
  return path.startsWith(prefix) && scopeId.safeParse(path.slice(prefix.length)).success;
}
export const PERSONAS_PATH = '/internal/personas';

export const seedWorldBody = z
  .object({
    tenantId,
    scopeId,
    /**
     * The platform's word that the scope is new, so the world's records are built too. A deployment
     * also builds a reused scope whose data holds none of the world's people yet; a build is not
     * idempotent, so it never builds where they are already seated. Asked to build where they are, a
     * deployment whose scope keeps the world-build marker (25d A) only seats them, since a build that
     * recorded its end ran there; one without it refuses with `WORLD_BUILD_FAILED` rather than build
     * twice or skip a half-built world.
     */
    build: z.boolean(),
    /**
     * Keep the world as it stands (25d A): a build left open in the scope (one that never recorded its
     * end, `WORLD_BUILD_FAILED`) is closed without building, and the people are seated again. Every
     * record stays. The way forward for a named environment, which is never discarded. It keeps only what
     * a build left: with no build open in a scope that is not new it is refused (`WORLD_BUILD_NONE`) and
     * nothing is seated, built or changed; on a new scope (`build`) it is ignored; and a build open with
     * nobody seated never built (people are seated first), so the world is built. Sent only when asked for, and never for a fresh
     * scope, so a deployment from before it, whose parse refuses an unknown field, is sent it only by a
     * person asking for it, and the platform says which release takes it.
     */
    keepWorld: z.literal(true).optional(),
  })
  .strict();
export type SeedWorldBody = z.infer<typeof seedWorldBody>;

export const personasBody = z.object({ tenantId, scopeId }).strict();
export type PersonasBody = z.infer<typeof personasBody>;

/** A persona as the picker shows it. Its `sub` is what the persona issuer signs. */
export const seededPersona = z.object({
  sub: z.string().min(1).max(200),
  name: z.string().min(1).max(200),
  email: z.string().email().max(320),
  role: z.string().min(1).max(200).optional(),
  note: z.string().max(500).optional(),
});
export type SeededPersona = z.infer<typeof seededPersona>;

export const seededPersonas = z.object({ personas: z.array(seededPersona).max(100) });
export type SeededPersonas = z.infer<typeof seededPersonas>;
