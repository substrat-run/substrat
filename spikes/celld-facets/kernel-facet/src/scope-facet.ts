// The facet: kernel + the app's modules + the scope's data. Bundled inert, loaded by the supervisor.
import { defineScopeDO } from '@substrat-run/adapter-cloudflare';
import { workorderModule } from '@substrat-run/engine-workorder';
import { notesModule } from './notes.js';

const Base = defineScopeDO([workorderModule, notesModule], {});

interface CpBridge {
  tenantTuples(...a: unknown[]): Promise<unknown>;
  getRole(...a: unknown[]): Promise<unknown>;
  listEntitlements(...a: unknown[]): Promise<unknown>;
}

export class ScopeFacet extends (Base as any) {
  constructor(ctx: unknown, env: { CP: CpBridge }) {
    // The facet has no bindings: its control-plane reads go through the one capability
    // the supervisor hands it, shaped like the namespace the kernel expects.
    const cp = env.CP;
    const ns = {
      idFromName: (n: string) => n,
      get: () => ({
        tenantTuples: (...a: unknown[]) => cp.tenantTuples(...a),
        getRole: (...a: unknown[]) => cp.getRole(...a),
        listEntitlements: (...a: unknown[]) => cp.listEntitlements(...a),
      }),
    };
    super(ctx, { CONTROL_PLANE: ns });
  }
}
