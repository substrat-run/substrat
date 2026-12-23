import { substratError, type ManifestConnectors, type SubstratError, type UnboundConnectorVersion, type VerticalConnectorDeclaration } from '@substrat-run/contracts';

/**
 * D-81 (#3640): the reads that say where credentials go and which running code does not say.
 *
 * A push refuses a vertical-defined connector whose secret field names no host (`sentTo`) since
 * #3633. A version pushed before that keeps running, its unbound fields unwatched. This names each
 * such version where it runs, so its owner can be asked to push again, and a serve of one is refused
 * where the control plane is set to ({@link unboundCredentialRefusal}); the platform's own connectors
 * declare theirs in the control plane's registrations.
 */

/** The secret fields of a declaration that name no host. */
export function unboundSecretFields(declaration: Pick<VerticalConnectorDeclaration, 'fields'>): string[] {
  return (declaration.fields ?? []).filter((f) => f.secret && !f.sentTo).map((f) => f.key);
}

/** The `reason` a serve's refusal of a version with an unbound credential carries (D-81). */
export const CREDENTIAL_UNBOUND_REASON = 'credential_unbound';

/**
 * D-81: a serve's refusal of a version whose stored connectors hold a secret field naming no host,
 * or null. Such a version was pushed before a push refused one (#3633); a serve puts it back into
 * service, so the serve is where it is refused (always, since the switch that once held it was
 * removed once both environments had run with it on), naming each connector and field, and the way through: push again with `sentTo`.
 * `hosts: []` is a binding (the value is sent nowhere) and is never refused here.
 */
export function unboundCredentialRefusal(
  versionId: string,
  manifest: { readonly connectors?: readonly Pick<VerticalConnectorDeclaration, 'provider' | 'fields'>[] },
): SubstratError | null {
  const unbound = (manifest.connectors ?? [])
    .map((d) => ({ provider: d.provider, fields: unboundSecretFields(d) }))
    .filter((c) => c.fields.length > 0);
  if (unbound.length === 0) return null;
  const named = unbound.map((c) => `${c.provider} (${c.fields.join(', ')})`).join('; ');
  return substratError(
    'conflict',
    `version ${versionId} declares a connector whose secret field names no host it may be sent to: ${named}. ` +
      'It was pushed before a push refused one; nothing was moved or uploaded. Name the hosts on each field ' +
      '(sentTo) and push again',
    { reason: CREDENTIAL_UNBOUND_REASON },
  );
}

export interface UnboundConnectorReads {
  /** The vertical's serving script's version, and its earlier majors' (K-65). */
  serving(vertical: string): Promise<{ versionId: string; earlier?: readonly { versionId: string }[] } | null>;
  /** Every channel's pointer. */
  channels(vertical: string): Promise<readonly { channel: string; versionId: string }[]>;
  /** The connectors the version's stored manifest declares. */
  connectors(vertical: string, versionId: string): Promise<ManifestConnectors>;
}

/**
 * For each vertical, the versions that run — its serving script's, its earlier majors', every
 * channel's — whose connectors hold a secret field naming no host, or whose stored connectors
 * cannot be read. A version reached several ways is read once and names each.
 */
export async function unboundConnectorVersions(reads: UnboundConnectorReads, verticals: readonly string[]): Promise<UnboundConnectorVersion[]> {
  const out: UnboundConnectorVersion[] = [];
  for (const vertical of verticals) {
    const runs = new Map<string, string[]>();
    const at = (versionId: string, where: string) => runs.set(versionId, [...(runs.get(versionId) ?? []), where]);
    const serving = await reads.serving(vertical);
    if (serving) {
      at(serving.versionId, 'serving');
      for (const e of serving.earlier ?? []) at(e.versionId, 'serving (earlier major)');
    }
    for (const c of await reads.channels(vertical)) at(c.versionId, c.channel);
    for (const [versionId, where] of runs) {
      const fact = await reads.connectors(vertical, versionId);
      if (fact.kind === 'unreadable') {
        out.push({ vertical, versionId, runs: where, connectors: [], unreadable: fact.reason });
        continue;
      }
      if (fact.kind !== 'connectors') continue;
      const connectors = fact.rows.map((d) => ({ provider: d.provider, fields: unboundSecretFields(d) })).filter((c) => c.fields.length > 0);
      if (connectors.length > 0) out.push({ vertical, versionId, runs: where, connectors });
    }
  }
  return out;
}
