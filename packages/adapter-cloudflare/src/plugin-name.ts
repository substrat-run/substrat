/**
 * #3535: how a plugin is named on its scopes. Apart from `plugin-scope.ts`, which the host takes types from and
 * never loads: that one brings the plugin's class, and a host runs where there is no Durable Object class too.
 */
import { substratError } from '@substrat-run/contracts';

/** A plugin and its major: an app's registry name, its owner's slug before it where it has one. */
const PLUGIN_NAME = /^[a-z0-9][a-z0-9-]*(?:\/[a-z0-9][a-z0-9-]*)?@(?:0|[1-9][0-9]*)$/;

export function assertPluginName(plugin: string): void {
  if (!PLUGIN_NAME.test(plugin)) throw substratError('validation_failed', `'${plugin}' is not a plugin and its major (<app>@<major>)`);
}
