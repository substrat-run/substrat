import type { CloudflareScopeHost } from '@substrat-run/adapter-cloudflare';
import type { PlatformActorId } from '@substrat-run/contracts';
import { deploymentCredentialDigest, mintDeploymentCredential } from '@substrat-run/contracts/wire-auth';

/**
 * Give one script a platform value of its own, as an upload does: the capability record keeps the digest,
 * and the value answered is what the script's calls up present.
 */
export async function givenOwnValue(
  host: CloudflareScopeHost,
  staff: PlatformActorId,
  script: { vertical: string; versionId: string; deploymentRef: string },
): Promise<string> {
  const value = mintDeploymentCredential();
  await host.admin.recordWireAuth!(staff, {
    deploymentRef: script.deploymentRef, verticalSlug: script.vertical, versionId: script.versionId, recordedAt: new Date().toISOString(),
    record: {
      envelope: 2, entrySkipped: null, state: 'dual', audience: script.deploymentRef, routerKids: ['r1', 'r2'], platformKids: ['p1', 'p2'], withheld: null,
      upCalls: ['email-relay'], perDeployment: { routerDigest: 'a'.repeat(64), platformDigest: await deploymentCredentialDigest(value) },
    },
  });
  return value;
}
