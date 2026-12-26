/**
 * The fixture's register of the person's other apps (`substrat.entry.mcpApps`, #4532): the master
 * half of the MCP chain, as a vertical declares it beside a generated entry. One app, named here.
 *
 * Typed against vertical-host's `McpAppRoute` rather than anything the entry exports: the entry is
 * rendered when the suite starts, so this file compiles without it.
 */
import type { McpAppRoute } from '@substrat-run/vertical-host';

/** The app the fixture's register names, and its MCP resource. */
export const CRM_ROUTE: McpAppRoute = { app: 'crm', resource: 'https://crm.test/api/mcp' };

export function mcpAppRoutes(): readonly McpAppRoute[] {
  return [CRM_ROUTE];
}
