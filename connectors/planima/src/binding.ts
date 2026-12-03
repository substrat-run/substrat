/**
 * Where a Planima binding lives in its connection's state. Shared by the binding verbs and the
 * `sweep-connection` call (#3377), which carries each binding's row in as the call's state and
 * writes its cursor back under the same key. Not exported from the package.
 */
export const BINDING_PREFIX = 'planima:binding:';
export const bindingKey = (scope: string): string => `${BINDING_PREFIX}${scope}`;
