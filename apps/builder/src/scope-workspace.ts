/**
 * The `BuilderAgent` holding a tenant's projects, or, for a scope of it, those of the people an app
 * lets build for that scope alone (D-94). They are two objects: a person let in for one scope reaches
 * no project of the tenant's, so a build of theirs can replace no source the team has.
 */
export const studioAgentName = (tenantId: string, scopeId?: string): string =>
	scopeId ? `scope:${tenantId}:${scopeId}` : tenantId;
