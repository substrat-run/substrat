/**
 * The KV namespace a `kv_namespaces` entry of a committed wrangler config means: its title, and the
 * environment key its id is read from. The config carries only a `${CF_KV_<NAME>_ID[_<ENV>]}`
 * placeholder, so the title is the rule `env-provision.mjs` and a person creating one by hand both
 * follow: `substrat-<name>[-<env>]`.
 *
 * The name comes from the placeholder, not the binding. Two workers may bind different namespaces
 * under one binding name (the router's ROUTES and the dashboard's), and each namespace has one writer.
 */
export function kvNamespaceOf({ binding, id }, env) {
  const key = /^\$\{(\w+)\}$/.exec(id ?? '')?.[1];
  const name = /^CF_KV_(\w+?)_ID(?:_[A-Z]+)?$/.exec(key ?? '')?.[1] ?? binding;
  return { key, title: `substrat-${name.toLowerCase().replace(/_/g, '-')}${env === 'prod' ? '' : `-${env}`}` };
}
