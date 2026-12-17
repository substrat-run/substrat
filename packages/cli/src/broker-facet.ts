/**
 * Track B (#3466): the delivery broker's facet, packaged from the vertical's own packages.
 *
 * A broker served by the platform's supervisor (`defineDeliveryBrokerSupervisorDO`) loads the broker
 * through the Worker Loader, with an empty env and no network, from text: the `SUBSTRAT_BROKER_FACET`
 * var `brokerFacetCodeFrom` in `@substrat-run/adapter-cloudflare` reads. That text is this module's
 * product: the platform's broker in facet mode (`definePlatformDeliveryBrokerFacet()`, exported as
 * `BrokerFacet`), bundled into ONE ES module, because the loader is handed that one module and
 * resolves nothing beyond it.
 *
 * ## From the versions the vertical pins
 *
 * The bundle resolves `@substrat-run/adapter-cloudflare` and the kernel from the vertical's directory,
 * never from this CLI, as `bundleScopeFacet` does. The platform's supplied broker forwards to the
 * class the vertical's own kernel registered, so a scope and its broker run one kernel; a broker
 * facet built from the vertical's packages keeps that true. Unlike the scope facet it renders
 * nothing from the vertical: the platform's broker reads no module of the app. The bundle leaves only
 * what the runtime supplies as imports: `cloudflare:*` and node's builtins (the facet runs with
 * `nodejs_compat`).
 *
 * ## Where it is called
 *
 * A local run binds it as the var (`substrat serve`, `localConfigFor`). A push carries it as a Text
 * module (`buildRelease`, `PLATFORM_BROKER_FACET_MODULE`) to a plane that says it ships one, and the
 * platform entry publishes the text where `brokerFacetCodeFrom` reads it. Todo's broker-facet workerd
 * suite loads its broker from this function's output, so the module that suite holds to a handoff
 * delivered across a facet reload is the one an upload carries (`docs/architecture/scope-facets.md` §8).
 */
import { existsSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';
import { CannotRun } from './changeset.js';

/** The facet module: the platform's broker class, from the adapter the vertical resolves. */
const SOURCE = `import { definePlatformDeliveryBrokerFacet } from '@substrat-run/adapter-cloudflare';
export const BrokerFacet = definePlatformDeliveryBrokerFacet();
`;

/**
 * Bundle the platform's broker facet from the packages of the vertical at `dir`. Returns the bundle's
 * text, what `SUBSTRAT_BROKER_FACET` holds. Throws `CannotRun`, naming the remedy, for anything the
 * author fixes.
 */
export async function bundleBrokerFacet(dirArg: string): Promise<string> {
  const dir = resolve(dirArg);
  if (!existsSync(join(dir, 'package.json'))) throw new CannotRun(`no package.json under ${dir}`);
  try {
    const result = await build({
      // Written beside the vertical's package.json, so the adapter and kernel resolve where the
      // vertical resolves them.
      stdin: { contents: SOURCE, resolveDir: dir, sourcefile: 'substrat-broker-facet.ts', loader: 'ts' },
      absWorkingDir: dir,
      bundle: true,
      minify: true,
      format: 'esm',
      platform: 'neutral',
      target: 'es2022',
      conditions: ['workerd', 'worker', 'browser'],
      mainFields: ['module', 'main'],
      external: ['cloudflare:*', 'node:*', ...builtinModules],
      write: false,
      logLevel: 'silent',
    });
    return result.outputFiles[0]!.text;
  } catch (e) {
    const first = (e as { errors?: { text?: string }[] }).errors?.[0]?.text ?? (e instanceof Error ? e.message : String(e));
    throw new CannotRun(
      `the broker facet does not bundle from ${dir}: ${first}\n` +
        '  Remedy: depend on @substrat-run/adapter-cloudflare at a release that exports definePlatformDeliveryBrokerFacet.',
    );
  }
}
