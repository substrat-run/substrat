import { z } from 'zod';
import { principalId, scopeId, tenantId } from './ids.js';

/**
 * An app's service accounts on a copy of its data (#4322). The app records which principal acts as
 * which service role in its deployment's own directory, so a preview, whose version is a new
 * deployment, holds the principals' roles in its copied data and no record of whose they are.
 *
 *   - `POST /internal/service-accounts` — the accounts recorded for one scope. Read-only, and
 *     principals alone: no setting of the scope is answered.
 *   - `POST /internal/service-accounts/carry` — record a source's accounts in a copy of it. Safe to
 *     repeat. Refused for any scope that is not a copy.
 */
export const SERVICE_ACCOUNTS_PATH = '/internal/service-accounts';
export const SERVICE_ACCOUNTS_CARRY_PATH = '/internal/service-accounts/carry';

/** Service role → the principal acting as it. */
export const serviceAccounts = z.record(z.string().min(1).max(200), principalId);
export type ServiceAccounts = z.infer<typeof serviceAccounts>;

export const serviceAccountsBody = z.object({ tenantId, scopeId }).strict();
export type ServiceAccountsBody = z.infer<typeof serviceAccountsBody>;
export const serviceAccountsAnswer = z.object({ accounts: serviceAccounts });

/** `accounts` null: the source could not say which it has, so none is made up for the copy. */
export const carryServiceAccountsBody = z.object({ tenantId, scopeId, accounts: serviceAccounts.nullable() }).strict();
export type CarryServiceAccountsBody = z.infer<typeof carryServiceAccountsBody>;

/** The service roles the copy still has no account for. */
export const carriedServiceAccounts = z.object({ missing: z.array(z.string()) });
export type CarriedServiceAccounts = z.infer<typeof carriedServiceAccounts>;
