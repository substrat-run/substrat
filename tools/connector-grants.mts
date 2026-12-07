/**
 * The connector-wiring checkpoint (#726 gap 3, #1326), made mechanical.
 *
 * Three lists used to describe one fact and nothing checked that they agreed: the
 * connector declared what it needed in prose (a README line, a CHANGELOG entry), the
 * dashboard's provider catalog hardcoded what it would grant, and a vertical passed a
 * third list with its own upsert. The dashboard's Scrive entry still read
 * `['protocol:record-signature', 'protocol:attach']` after connector-scrive 0.9.0
 * shipped needing more — so the door could not grant what the connector required, for
 * any tenant, and the way that surfaced was a legal document failing to reach a
 * counterparty (#841).
 *
 * A connector now declares its standing grants as an exported constant, and this is
 * what makes that declaration load-bearing: a requirement no dashboard door carries is
 * a red here rather than a dispatch that dead-letters months later.
 *
 * ## The two halves this checks
 *
 * **The grants floor.** Every standing grant a registered connector declares must be
 * carried by the dashboard door that connects it. The catalog may carry MORE (a second
 * connector for the same provider, a key held for a path not modelled here); it may
 * never carry less. Only the shortfall is a failure — a floor, not an equality — so
 * tightening a connector's needs never reds the repo on the strength of a stale extra.
 *
 * **The pairing** (#1326). A door in the dashboard catalog and a registration in
 * `CONNECTORS` are the two ends of one connector, and neither is useful alone. A door
 * with no registration behind it is the worse direction and the reason this half
 * exists: `connector-planima` shipped with a catalog entry, a working sweep and both
 * probes exported — and no entry in `CONNECTORS`. So a tenant could paste a token, the
 * platform stored it, nothing ever polled it, and **Test connection** answered `501 no
 * probe registered for provider 'planima'`, which reads to the person pressing the
 * button as the provider being down. Every one of those is a silent no-op when the
 * registration is forgotten, which is exactly the failure mode `CONNECTORS` was
 * introduced to end.
 *
 * The probe itself is required by the type — `RegisteredConnectionInspector` in
 * `apps/control-plane/src/connectors.ts` — so a registration without one is a compile
 * error rather than a line here. This asserts it anyway, because `tsx` does not
 * typecheck and a gate that trusts a compiler it never runs is a gate in name only.
 *
 * **Standing grants only, deliberately.** Since #726 a connector's per-dispatch reads
 * are authorized by the delivery itself — the host admits the attachments of the entity
 * the delivered event names — so they need no grant and must not appear in either list.
 * What remains is the return path, which runs top-level with no delivered event behind
 * it and therefore genuinely needs standing authority.
 *
 * **No key reserved to a system principal** (#2430). A connection acts for the external
 * provider that holds its token, so a key a module declares `holder: 'system'` is never one
 * it holds: neither a connector's standing grants nor the door's may name one. The host's
 * `grantToConnection` refuses it at run time too; this makes the declaration red first. The
 * reservations are read off every engine's manifest, whose keys are the ones connectors are
 * granted.
 *
 * Exit codes follow boundary-lint's: 0 = fine, 1 = drift (the checkpoint firing),
 * 2 = the tool could not do its job. A checkpoint that checked nothing must never
 * print a green light.
 */
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { CONNECTORS } from '../apps/control-plane/src/connectors.js';
import { PROVIDERS } from '../apps/dashboard/src/integrations.js';
import { repoRoot } from './repo-path.mjs';
import { reservedKeysOf } from './reserved-keys.mts';

const fail = (message: string, code: 1 | 2): never => {
  console.error(message);
  process.exit(code);
};

if (CONNECTORS.length === 0) {
  fail('connector wiring: no connector registrations to check — refusing to report green', 2);
}

type Catalog = Record<string, { grants?: readonly string[]; fields?: readonly { key: string; secret: boolean }[]; sendsMail?: true; accountRefField?: string; accountFromProbe?: true; takesPayments?: true } | undefined>;
type Connector = Pick<(typeof CONNECTORS)[number], 'provider' | 'grants' | 'mail' | 'inspector' | 'minted' | 'testOnly' | 'checkout' | 'credentialHosts'>;
type EngineModule = { manifest: { id: string; permissions: readonly { key: string; description: string; holder?: 'system' }[] } };

/**
 * Everything this checkpoint refuses, for the registrations, the doors and the engine modules it is
 * given. One function for the real run and the self-test below, so the self-test holds the path the
 * real run takes and not only a piece of it.
 */
function wiringProblems(connectors: readonly Connector[], catalog: Catalog, engineModules: readonly EngineModule[]): string[] {
  const problems: string[] = [];
  // vertical-connectors.md §4: a dot marks a vertical-defined provider, whose connections the
  // platform routes to the vertical's own code. A first-party slug carrying one would take them.
  const dotted = (where: string, provider: string) =>
    `${provider}: ${where} names a dotted provider — a dot marks a vertical-defined provider; a first-party slug never carries one`;
  for (const c of connectors) if (c.provider.includes('.')) problems.push(dotted('the connector registration', c.provider));
  for (const provider of Object.keys(catalog)) if (provider.includes('.')) problems.push(dotted('the dashboard door', provider));
  // #2430: a key an engine reserves to a system principal, on a registration or on a door.
  const reserved = reservedKeysOf(engineModules);
  const reservedLine = (where: string, key: string) =>
    `${where} grants ${key}, which ${reserved.get(key)!.declaredBy.join(', ')} declares \`holder: 'system'\` — ` +
    `a connection acts for the external provider holding its token, and a key reserved to a system principal is never its`;
  for (const c of connectors) {
    for (const g of c.grants.filter((k) => reserved.has(k))) problems.push(reservedLine(`${c.provider}: the connector registration`, g));
  }
  for (const [provider, door] of Object.entries(catalog)) {
    for (const g of (door?.grants ?? []).filter((k) => reserved.has(k))) problems.push(reservedLine(`${provider}: the dashboard door`, g));
  }

  for (const connector of connectors) {
    const { provider } = connector;
    const entry = catalog[provider];
    // #2611: a provider whose connections the platform mints has no door by design, and must not
    // grow one — a door is a paste form, and there is nothing to paste.
    // #3530 step 6: a test-only fixture (loopback mail) has no door either, and must not grow one: a
    // door would offer every tenant a connector that exists to gather evidence on a test deployment.
    if (connector.minted || connector.testOnly) {
      if (entry) {
        problems.push(
          connector.minted
            ? `${provider}: the platform mints this provider's connections, but the dashboard catalog offers a door to paste one`
            : `${provider}: this connector is a test-only fixture, but the dashboard catalog offers a door to connect it`,
        );
      }
      for (const half of ['probe', 'probeCandidate'] as const) {
        if (typeof connector.inspector({})[half] !== 'function') {
          problems.push(`${provider}: the registration has no \`${half}\` — a connected tenant pressing Test connection gets a 501`);
        }
      }
      continue;
    }
    if (!entry) {
      problems.push(
        `${provider}: the control plane operates this connector but the dashboard catalog has ` +
          `no entry for it — no door can connect this provider at all`,
      );
      continue;
    }
    // D-81: every secret field the door renders names where its value may be sent. Read with no
    // configuration and no credential, so a binding that depends on either still has its key.
    const bound = connector.credentialHosts({}, {});
    for (const f of (entry.fields ?? []).filter((f) => f.secret && !(f.key in bound))) {
      problems.push(
        `${provider}: the dashboard door's secret field \`${f.key}\` names no host in the registration's ` +
          `\`credentialHosts\` — a credential is bound to the host its connector declares (D-81)`,
      );
    }
    const carried = new Set(entry.grants ?? []);
    const missing = connector.grants.filter((g) => !carried.has(g));
    if (missing.length > 0) {
      problems.push(
        `${provider}: the connector requires ${missing.map((m) => `\`${m}\``).join(', ')}, which ` +
          `the dashboard catalog cannot grant (it carries ${
            entry.grants?.length ? entry.grants.map((g) => `\`${g}\``).join(', ') : 'nothing'
          }). A tenant connecting through the dashboard would hold a credential that works ` +
          `and a return path that cannot write.`,
      );
    }
    // #2098: whether the connection sends mail as the tenant is said twice — on the door, where
    // the tenant reads it, and on the registration, where the relay acts on it. Either alone is
    // a door that hides what connecting authorizes, or one that promises mail nothing sends.
    const registersMail = typeof connector.mail === 'function';
    if (registersMail !== (entry.sendsMail === true)) {
      problems.push(
        registersMail
          ? `${provider}: the connector registers a mail sender, but the dashboard door does not ` +
              `say \`sendsMail: true\` — a tenant connecting it would not be told it sends mail as them`
          : `${provider}: the dashboard door says \`sendsMail: true\`, but the connector registers ` +
              `no mail sender — the relay would refuse every message sent as its addresses`,
      );
    }
    // #3221: a payment provider lands each install through one connection, and the app's door is
    // where the tenant chooses which. Without the door's flag, the door would hide which account an
    // app is paid into; without the registration's checkout, it offers a choice nothing acts on.
    const registersCheckout = typeof connector.checkout === 'function';
    if (registersCheckout !== (entry.takesPayments === true)) {
      problems.push(
        registersCheckout
          ? `${provider}: the connector registers a checkout, but the dashboard door does not say ` +
              `\`takesPayments: true\` — a tenant could not see or choose which account an app is paid into`
          : `${provider}: the dashboard door says \`takesPayments: true\`, but the connector registers ` +
              `no checkout — the door would offer an account choice nothing acts on`,
      );
    }
    // Belt to the type's braces — see the header.
    const inspector = connector.inspector({});
    // #3211: a provider keyed on the account its probe names is keyed so by the plane, on every door;
    // the door says it too, because that is what makes it list a fleet and offer another account.
    // Either alone is a door showing one connection where the plane made two, or offering "another
    // account" where every paste rotates the one.
    const keyedByProbe = inspector.accountFromProbe === true;
    if (keyedByProbe !== (entry.accountFromProbe === true)) {
      problems.push(
        keyedByProbe
          ? `${provider}: the registration keys connections on the account its probe names (\`accountFromProbe\`), ` +
              `but the dashboard door does not say \`accountFromProbe: true\` — it would show one of the tenant's accounts`
          : `${provider}: the dashboard door says \`accountFromProbe: true\`, but the registration does not key ` +
              `connections on its probe — every paste would rotate the one connection`,
      );
    }
    if (entry.accountFromProbe && entry.accountRefField !== undefined) {
      problems.push(`${provider}: the dashboard door names both \`accountRefField\` and \`accountFromProbe\` — the account comes from one`);
    }
    for (const half of ['probe', 'probeCandidate'] as const) {
      if (typeof inspector[half] !== 'function') {
        problems.push(
          `${provider}: the registration has no \`${half}\` — a connected tenant pressing ` +
            `Test connection gets a 501 that reads as the provider being unreachable`,
        );
      }
    }
  }

  const registered = new Set(connectors.map((c) => c.provider));
  for (const provider of Object.keys(catalog)) {
    if (registered.has(provider)) continue;
    problems.push(
      `${provider}: the dashboard offers a door for this provider but \`CONNECTORS\` in ` +
        `apps/control-plane/src/connectors.ts has no registration behind it — a tenant can ` +
        `paste a credential that is never probed, never swept and never dispatched`,
    );
  }
  return problems;
}

// #2430: the whole check, held on every run before it judges anything (as `lint:host-permissions`
// holds its predicate): a registration and a door that grant a key a synthetic engine reserves are
// each refused, through the same function the real run calls, and their unreserved twin is clean.
{
  const engine: EngineModule = { manifest: { id: '@t/engine', permissions: [{ key: 'x:use', description: 'use' }, { key: 'x:run', description: 'run', holder: 'system' }] } };
  const connector = (grants: string[]): Connector => ({ provider: 'p', grants, credentialHosts: () => ({}), inspector: () => ({ probe: async () => ({ ok: true }), probeCandidate: async () => ({ ok: true }) }) }) as unknown as Connector;
  const found = wiringProblems([connector(['x:run'])], { p: { grants: ['x:run'] } }, [engine]);
  const twin = wiringProblems([connector(['x:use'])], { p: { grants: ['x:use'] } }, [engine]);
  if (
    found.length !== 2 ||
    !found[0]!.startsWith('p: the connector registration grants x:run, which @t/engine declares') ||
    !found[1]!.startsWith('p: the dashboard door grants x:run, which @t/engine declares') ||
    twin.length !== 0
  ) {
    fail(`connector wiring: the reserved-key check does not report what it must (self-test): ${JSON.stringify({ found, twin })}`, 2);
  }
  // A registration and a door under a dotted slug are each refused; the same pair undotted is clean.
  const named = (provider: string): Connector => ({ ...connector(['x:use']), provider }) as Connector;
  const dottedFound = wiringProblems([named('acme.box')], { 'acme.box': { grants: ['x:use'] } }, [engine]);
  const dottedTwin = wiringProblems([named('acme-box')], { 'acme-box': { grants: ['x:use'] } }, [engine]);
  if (
    dottedFound.length !== 2 ||
    !dottedFound[0]!.startsWith('acme.box: the connector registration names a dotted provider') ||
    !dottedFound[1]!.startsWith('acme.box: the dashboard door names a dotted provider') ||
    dottedTwin.length !== 0
  ) {
    fail(`connector wiring: the dotted-provider check does not report what it must (self-test): ${JSON.stringify({ dottedFound, dottedTwin })}`, 2);
  }
  // D-81: a door's secret field the registration binds nowhere is refused; bound, the pair is clean.
  const door = { p: { grants: ['x:use'], fields: [{ key: 'id', secret: false }, { key: 'key', secret: true }] } };
  const unbound = wiringProblems([connector(['x:use'])], door, [engine]);
  const boundTwin = wiringProblems([{ ...connector(['x:use']), credentialHosts: () => ({ key: { hosts: ['api.p.example'] } }) } as Connector], door, [engine]);
  if (unbound.length !== 1 || !unbound[0]!.startsWith("p: the dashboard door's secret field `key` names no host") || boundTwin.length !== 0) {
    fail(`connector wiring: the credential-host check does not report what it must (self-test): ${JSON.stringify({ unbound, boundTwin })}`, 2);
  }
  // #3530 step 6: a test-only fixture needs no door and is refused one; a regular connector without one is refused.
  const fixture = { ...connector(['x:use']), testOnly: true } as Connector;
  const fixtureDoored = wiringProblems([fixture], { p: { grants: ['x:use'] } }, [engine]);
  const fixtureClean = wiringProblems([fixture], {}, [engine]);
  if (fixtureDoored.length !== 1 || !fixtureDoored[0]!.startsWith('p: this connector is a test-only fixture') || fixtureClean.length !== 0) {
    fail(`connector wiring: the test-only check does not report what it must (self-test): ${JSON.stringify({ fixtureDoored, fixtureClean })}`, 2);
  }
}

// Every engine's module registrations, read off its entry: an export carrying a manifest.
const root = repoRoot(import.meta.url);
const engineModules: EngineModule[] = [];
for (const engine of readdirSync(join(root, 'engines'), { withFileTypes: true }).filter((d) => d.isDirectory())) {
  const entry = join(root, 'engines', engine.name, 'src', 'index.ts');
  const exported: Record<string, unknown> = await import(pathToFileURL(entry).href);
  const modules = Object.values(exported).filter(
    (v): v is EngineModule =>
      typeof v === 'object' && v !== null && 'manifest' in v && Array.isArray((v as { manifest?: { permissions?: unknown } }).manifest?.permissions),
  );
  if (modules.length === 0) fail(`connector wiring: engines/${engine.name} exports no module registration to read reservations from`, 2);
  engineModules.push(...modules);
}
// A read that finds no reservation at all checks nothing (engines mark keys today, assistant:run
// among them), so it is the tool failing, never a green line.
if (reservedKeysOf(engineModules).size === 0) {
  fail('connector wiring: no engine manifest reserves a key to a system principal — the reservation read found nothing to check against', 2);
}

const problems = wiringProblems(CONNECTORS, PROVIDERS as Catalog, engineModules);

if (problems.length > 0) {
  console.error('connector wiring: a door and the connector behind it disagree\n');
  for (const p of problems) console.error(`  - ${p}`);
  console.error(
    `\nAdd the key to the provider's \`grants\` in apps/dashboard/src/integrations.ts, drop it ` +
      `from the connector's declaration if the authority now rides the dispatch (#726), or add ` +
      `the missing entry to \`CONNECTORS\` in apps/control-plane/src/connectors.ts. For mail, make ` +
      `the door's \`sendsMail\` and the registration's \`mail\` agree; for the account, the ` +
      `door's \`accountFromProbe\` and its inspector's; for payments, the door's \`takesPayments\` and the ` +
      `registration's \`checkout\`. A key reserved to a system ` +
      `principal comes off both lists: no connection may hold one. A secret field the door renders ` +
      `needs an entry in the connector's credential hosts, exported by its package (D-81).`,
  );
  process.exit(1);
}

console.log(
  `connector wiring: ${CONNECTORS.length} connector${CONNECTORS.length === 1 ? '' : 's'} checked ` +
    `— each has a door, a probe, every declared grant the door carries, the same answer on mail, on payments and on keying by the probed account, ` +
    `no key reserved to a system principal, no dotted (vertical-defined) slug, and a credential host for every secret field (D-81)`,
);
