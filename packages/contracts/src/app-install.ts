import { z } from 'zod';
import { bindAcknowledgement } from './registry.js';

/**
 * #4599: a person installing an app their workspace owns, and moving an install to the app's current
 * prod version, from the command line (`substrat install`, `substrat update`) rather than the
 * dashboard. The control plane runs the dashboard's own sequence for both
 * (`@substrat-run/control-plane-api/app-install`), as the signed-in person.
 *
 * Every choice the dashboard's install form offers is one field here, and an install that needs a
 * choice it was not given is refused with the candidates, never guessed.
 */
export const appInstallRequest = z
  .object({
    /** The app: its registry id, or its name under the workspace (`todo` for `<workspace>/todo`). */
    vertical: z.string().min(1),
    /** What the install is called in the team's Apps list; the app's own name when absent. */
    name: z.string().trim().min(1).max(120).optional(),
    /** The install's settings, by the key its environment spec declares. An undeclared key is refused. */
    config: z.record(z.string(), z.string()).optional(),
    /** K-63: the install this one takes its people from, when the workspace has several. */
    peopleMaster: z.string().min(1).optional(),
    /** App-contracts §6: a plugin's host, when several installs could host it. */
    host: z.string().min(1).optional(),
    /** App-contracts §6: the install each contract use binds to, by contract, where several fit. */
    uses: z.record(z.string(), z.string().min(1)).optional(),
  })
  .strict();
export type AppInstallRequest = z.infer<typeof appInstallRequest>;

/** The install made, as the team's Apps list shows its row. */
export const appInstallAnswer = z.object({
  app_scope_id: z.string(),
  name: z.string(),
  vertical: z.string(),
  hostname: z.string().nullable(),
  status: z.literal('active'),
  /** Whether the owner seat waits for the person's verified address (#3723), so they sign in straight away. */
  ownerSeat: z.enum(['reserved', 'none', 'unknown']),
  /** What the install could not finish and left for the team to choose, as the dashboard records it on the install. */
  problems: z.array(z.string()),
});
export type AppInstallAnswer = z.infer<typeof appInstallAnswer>;

export const appUpdateRequest = z
  .object({
    /** Fork-before-promote: snapshot the install's data before a move that migrates it. */
    snapshot: z.boolean().optional(),
    /** #1756: move even though the new version drops an event another install here imports. */
    acknowledge: bindAcknowledgement.optional(),
  })
  .strict();
export type AppUpdateRequest = z.infer<typeof appUpdateRequest>;

export const appUpdateAnswer = z.object({
  app_scope_id: z.string(),
  /** False when the install already ran the prod version: nothing moved. */
  updated: z.boolean(),
  version: z.string().nullable(),
  previousVersion: z.string().nullable(),
  hostname: z.string().nullable(),
});
export type AppUpdateAnswer = z.infer<typeof appUpdateAnswer>;

/**
 * The `reason` on an install refused for a choice it was not given (`choice_needed`, a 409): which
 * flag names it, and the installs it may name. Read by the CLI to say what to pass.
 */
export const APP_INSTALL_CHOICE_REASON = 'choice_needed';
export const appInstallChoiceNeeded = z.object({
  reason: z.literal(APP_INSTALL_CHOICE_REASON),
  /** The request field that makes the choice: `peopleMaster`, `host`, or `uses.<contract>`. */
  field: z.string(),
  candidates: z.array(z.object({ scopeId: z.string(), name: z.string() })),
});
export type AppInstallChoiceNeeded = z.infer<typeof appInstallChoiceNeeded>;
