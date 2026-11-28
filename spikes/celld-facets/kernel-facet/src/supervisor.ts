// Track B's supervisor: the only scope class the script executes. It loads the facet
// (kernel + modules + data) through the Worker Loader and forwards every RPC to it.
import { DurableObject, WorkerEntrypoint } from 'cloudflare:workers';
// @ts-ignore — inert Text modules
import FACET_CODE from './scope-facet.bundle.txt';

// external-vertical has one tenant; a real supervisor reads it from the envelope.
const TENANT = '01JZ0000000000000000000001';
const RELEASE = 'rel1';

interface Env { CONTROL_PLANE: DurableObjectNamespace; LOADER: any }

/** The one capability the facet gets: the control-plane reads the kernel's checker makes. */
export class CpBridge extends WorkerEntrypoint<Env> {
  private cp(): any { const ns = this.env.CONTROL_PLANE; return ns.get(ns.idFromName('control-plane')); }
  tenantTuples(...a: unknown[]) { return this.cp().tenantTuples(...a); }
  getRole(...a: unknown[]) { return this.cp().getRole(...a); }
  listEntitlements(...a: unknown[]) { return this.cp().listEntitlements(...a); }
}

export class ScopeDO extends DurableObject<Env> {
  // One forwarder per ScopeDO RPC method, written out by build.sh (the 0.113 method list).
  async admitByDelivery(...a: unknown[]) { return this.fwd("admitByDelivery", a); }
  async appliedMigrations(...a: unknown[]) { return this.fwd("appliedMigrations", a); }
  async applyPendingMigrations(...a: unknown[]) { return this.fwd("applyPendingMigrations", a); }
  async applySpineColumnAdditions(...a: unknown[]) { return this.fwd("applySpineColumnAdditions", a); }
  async attachmentAuthorize(...a: unknown[]) { return this.fwd("attachmentAuthorize", a); }
  async attachmentGate(...a: unknown[]) { return this.fwd("attachmentGate", a); }
  async attachmentList(...a: unknown[]) { return this.fwd("attachmentList", a); }
  async attachmentRemove(...a: unknown[]) { return this.fwd("attachmentRemove", a); }
  async attachmentRow(...a: unknown[]) { return this.fwd("attachmentRow", a); }
  async controlPlaneReader(...a: unknown[]) { return this.fwd("controlPlaneReader", a); }
  async defineOperation(...a: unknown[]) { return this.fwd("defineOperation", a); }
  async destroyStorage(...a: unknown[]) { return this.fwd("destroyStorage", a); }
  async dispatch(...a: unknown[]) { return this.fwd("dispatch", a); }
  async enqueueSweepRuns(...a: unknown[]) { return this.fwd("enqueueSweepRuns", a); }
  async ensureMigrations(...a: unknown[]) { return this.fwd("ensureMigrations", a); }
  async entitlementsEnforced(...a: unknown[]) { return this.fwd("entitlementsEnforced", a); }
  async entityHistory(...a: unknown[]) { return this.fwd("entityHistory", a); }
  async eventCause(...a: unknown[]) { return this.fwd("eventCause", a); }
  async eventEffects(...a: unknown[]) { return this.fwd("eventEffects", a); }
  async executorAttempts(...a: unknown[]) { return this.fwd("executorAttempts", a); }
  async executorDeadLetters(...a: unknown[]) { return this.fwd("executorDeadLetters", a); }
  async exportDump(...a: unknown[]) { return this.fwd("exportDump", a); }
  async facetEvents(...a: unknown[]) { return this.fwd("facetEvents", a); }
  async freshnessProbe(...a: unknown[]) { return this.fwd("freshnessProbe", a); }
  async hasLiveRoleGrant(...a: unknown[]) { return this.fwd("hasLiveRoleGrant", a); }
  async hasSystemGrant(...a: unknown[]) { return this.fwd("hasSystemGrant", a); }
  async importDump(...a: unknown[]) { return this.fwd("importDump", a); }
  async introspectQuery(...a: unknown[]) { return this.fwd("introspectQuery", a); }
  async introspectTable(...a: unknown[]) { return this.fwd("introspectTable", a); }
  async introspectTables(...a: unknown[]) { return this.fwd("introspectTables", a); }
  async invocationEvents(...a: unknown[]) { return this.fwd("invocationEvents", a); }
  async isReaped(...a: unknown[]) { return this.fwd("isReaped", a); }
  async listConnectionGrants(...a: unknown[]) { return this.fwd("listConnectionGrants", a); }
  async listDenials(...a: unknown[]) { return this.fwd("listDenials", a); }
  async markEventsDrained(...a: unknown[]) { return this.fwd("markEventsDrained", a); }
  async migrate(...a: unknown[]) { return this.fwd("migrate", a); }
  async migrationAttemptsOnInstance(...a: unknown[]) { return this.fwd("migrationAttemptsOnInstance", a); }
  async migrationBookmarks(...a: unknown[]) { return this.fwd("migrationBookmarks", a); }
  async migrationFailure(...a: unknown[]) { return this.fwd("migrationFailure", a); }
  async parseOutboxRow(...a: unknown[]) { return this.fwd("parseOutboxRow", a); }
  async pendingExecutorEvents(...a: unknown[]) { return this.fwd("pendingExecutorEvents", a); }
  async pendingPlatformRequests(...a: unknown[]) { return this.fwd("pendingPlatformRequests", a); }
  async permissionSource(...a: unknown[]) { return this.fwd("permissionSource", a); }
  async platformRequestHistory(...a: unknown[]) { return this.fwd("platformRequestHistory", a); }
  async projectRole(...a: unknown[]) { return this.fwd("projectRole", a); }
  async projectTenantTuple(...a: unknown[]) { return this.fwd("projectTenantTuple", a); }
  async recordDenial(...a: unknown[]) { return this.fwd("recordDenial", a); }
  async recordExecutorAttempt(...a: unknown[]) { return this.fwd("recordExecutorAttempt", a); }
  async recordScheduleRun(...a: unknown[]) { return this.fwd("recordScheduleRun", a); }
  async redactSubject(...a: unknown[]) { return this.fwd("redactSubject", a); }
  async redrainEvents(...a: unknown[]) { return this.fwd("redrainEvents", a); }
  async registerModule(...a: unknown[]) { return this.fwd("registerModule", a); }
  async resolveProjectedIdentity(...a: unknown[]) { return this.fwd("resolveProjectedIdentity", a); }
  async retryMigrations(...a: unknown[]) { return this.fwd("retryMigrations", a); }
  async revokeProjectedRole(...a: unknown[]) { return this.fwd("revokeProjectedRole", a); }
  async revokeTuple(...a: unknown[]) { return this.fwd("revokeTuple", a); }
  async rewindToBookmark(...a: unknown[]) { return this.fwd("rewindToBookmark", a); }
  async rewriteScopeTuples(...a: unknown[]) { return this.fwd("rewriteScopeTuples", a); }
  async routeExecutorEventToPlatform(...a: unknown[]) { return this.fwd("routeExecutorEventToPlatform", a); }
  async runGuards(...a: unknown[]) { return this.fwd("runGuards", a); }
  async scheduleLastRun(...a: unknown[]) { return this.fwd("scheduleLastRun", a); }
  async setPermissionSource(...a: unknown[]) { return this.fwd("setPermissionSource", a); }
  async settlePlatformRequest(...a: unknown[]) { return this.fwd("settlePlatformRequest", a); }
  async summarizeDenials(...a: unknown[]) { return this.fwd("summarizeDenials", a); }
  async undrainedEvents(...a: unknown[]) { return this.fwd("undrainedEvents", a); }
  async versionAt(...a: unknown[]) { return this.fwd("versionAt", a); }
  async writeTuple(...a: unknown[]) { return this.fwd("writeTuple", a); }
  async applyProjection(...a: unknown[]) { return this.fwd("applyProjection", a); }
  async attachmentAdd(...a: unknown[]) { return this.fwd("attachmentAdd", a); }
  async invoke(...a: unknown[]) { return this.fwd("invoke", a); }
  async invokeOrThrow(...a: unknown[]) { return this.fwd("invokeOrThrow", a); }
  async operationContext(...a: unknown[]) { return this.fwd("operationContext", a); }
  private async fwd(m: string, a: unknown[]) {
    const f = this.facet();
    try { return await f[m](...a); } catch (e: any) { throw new Error(`via facet ${m}: ${e?.message ?? e}`); }
  }

  /** Debug: the supervisor's OWN tables, beside the facet's. */
  async storageSplit() {
    const tryIt = async (f: () => any) => { try { return await f(); } catch (e: any) { return "threw: " + (e?.message ?? e); } };
    return {
      supervisor: await tryIt(() => this.ctx.storage.sql.exec("SELECT name FROM sqlite_master WHERE type='table'").toArray().map((r: any) => r.name)),
      facetIntrospect: await tryIt(() => this.facet().introspectTables()),
      facetCount: await tryIt(() => this.facet().introspectQuery("SELECT count(*) AS n FROM notes")),
    };
  }
  /** Debug: which method names the facet stub exposes. */
  async probeFacet(names: string[]) {
    const f = this.facet();
    const out: Record<string, string> = {};
    for (const n of names) {
      try { out[n] = typeof f[n]; } catch (e: any) { out[n] = `threw: ${e?.message}`; }
    }
    return out;
  }
  facet(): any {
    const isolateId = `${RELEASE}:${TENANT}:external-vertical`;
    const worker = this.env.LOADER.get(isolateId, () => ({
      compatibilityDate: '2025-01-01',
      compatibilityFlags: ['js_rpc'],
      mainModule: 'scope.js',
      modules: { 'scope.js': FACET_CODE },
      env: { CP: (this.ctx as any).exports.CpBridge({ props: {} }) },
      globalOutbound: null,
    }));
    return (this.ctx as any).facets.get('scope', () => ({ class: worker.getDurableObjectClass('ScopeFacet') }));
  }
}
