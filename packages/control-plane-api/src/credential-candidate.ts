import { CREDENTIAL_CANDIDATE_MAX_LENGTH, instant, tenantId, verticalConnectorProvider, verticalSlug, z } from '@substrat-run/contracts';
import type { SealedSecret, SecretBox } from '@substrat-run/kernel';

/**
 * A credential a person typed, sealed for the one call that tries it (broker RFC §8, D-91, #3476).
 *
 * A field whose version declares `injectAs` is not handed to the connector's code, typed or stored: its
 * `probeCandidate` names it by reference and the fence injects it, as for a stored one. But
 * nothing is stored yet, and storing it first would put an untried credential in a live connection, or
 * overwrite the working one a rotation must leave alone until the provider has accepted the new. So the
 * control plane seals it here, the router carries the token on the dispatch's egress policy (out of the
 * app's reach), and the resolver opens it when the fence asks. Nothing is written anywhere.
 *
 * The token names its tenant, app and provider, which the resolver holds to the dispatch's own, and its
 * end: {@link CREDENTIAL_CANDIDATE_TTL_MS} after it was made. `purpose` keeps it apart from everything
 * else the same box seals: a stored credential's blob does not open as one, nor one as a credential.
 */

/** How long a trial may take: a probe's own calls are bounded at 30 seconds each. */
export const CREDENTIAL_CANDIDATE_TTL_MS = 120_000;

const credentialCandidate = z
  .object({
    purpose: z.literal('credential-candidate'),
    tenantId,
    vertical: verticalSlug,
    provider: verticalConnectorProvider,
    secret: z.record(z.string(), z.string()),
    until: instant,
  })
  .strict();
export type CredentialCandidate = z.infer<typeof credentialCandidate>;

const sealed = z.object({ keyId: z.string(), ciphertext: z.string() }).strict() satisfies z.ZodType<SealedSecret>;

/** Seal one typed credential for its trial. Throws, naming no value, when it would not fit on a dispatch. */
export async function sealCredentialCandidate(
  box: SecretBox,
  candidate: Pick<CredentialCandidate, 'tenantId' | 'vertical' | 'provider' | 'secret'>,
  now: string,
): Promise<string> {
  const body = credentialCandidate.parse({
    purpose: 'credential-candidate',
    tenantId: candidate.tenantId,
    vertical: candidate.vertical,
    provider: candidate.provider,
    secret: candidate.secret,
    until: new Date(Date.parse(now) + CREDENTIAL_CANDIDATE_TTL_MS).toISOString(),
  });
  const token = JSON.stringify(await box.seal(JSON.stringify(body)));
  if (token.length > CREDENTIAL_CANDIDATE_MAX_LENGTH) throw new Error('this credential is too long to be tried without handing it to the app');
  return token;
}

/** The credential a token holds, or null for anything that is not a live one of this control plane's. */
export async function openCredentialCandidate(box: SecretBox, token: string, now: string): Promise<CredentialCandidate | null> {
  try {
    const parsed = credentialCandidate.safeParse(JSON.parse(await box.open(sealed.parse(JSON.parse(token)))));
    return parsed.success && Date.parse(parsed.data.until) > Date.parse(now) ? parsed.data : null;
  } catch {
    // Not passed on: what failed to open or parse may be in the message.
    return null;
  }
}
