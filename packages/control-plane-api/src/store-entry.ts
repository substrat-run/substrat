import { classifyPythonStoreModule, scopeStorePublicKeysFrom, type DeclaredBinding, type PythonStoreModuleClass } from '@substrat-run/contracts';
import type { VerticalBundle } from './deploy.js';
import {
  STORE_CALLER_KEYS_VAR,
  STORE_CLASS_PLACEHOLDER,
  STORE_ENTRY_MODULE,
  STORE_ENTRY_PYTHON_MODULE,
  STORE_ENTRY_PYTHON_SOURCE,
  STORE_ENTRY_PYTHON_VERIFIER_SOURCE,
  STORE_ENTRY_SOURCE,
  STORE_DRIVER_PLACEHOLDER,
  STORE_OBJECT_BINDING,
  STORE_OBJECT_CLASS,
  STORE_PLATFORM_KEYS_VAR,
  STORE_PYTHON_COMPATIBILITY_DATE,
  STORE_PYTHON_COMPATIBILITY_FLAGS,
  STORE_RESERVED_BINDING_PREFIX,
  STORE_RESERVED_MODULES,
  STORE_SCRIPT_VAR,
  STORE_VERIFIER_MODULE,
  STORE_DRIVER_CODE_MODULE,
  STORE_DRIVER_CODE_PLACEHOLDER,
  STORE_ISOLATION_BINDING,
  STORE_ISOLATION_LOADED,
  STORE_LOADER_BINDING,
  STORE_SUPERVISOR_MODULE,
  STORE_SUPERVISOR_SOURCE,
} from './store-entry.generated.js';

export {
  STORE_DRIVER_CODE_MODULE,
  STORE_ISOLATION_BINDING,
  STORE_ISOLATION_LOADED,
  STORE_LOADER_BINDING,
  STORE_SUPERVISED_KEY,
  STORE_SUPERVISOR_MODULE,
  STORE_SUPERVISOR_SOURCE,
  STORE_CLASS_PLACEHOLDER,
  STORE_ENTRY_MODULE,
  STORE_ENTRY_PYTHON_MODULE,
  STORE_ENTRY_PYTHON_SOURCE,
  STORE_ENTRY_PYTHON_VERIFIER_SOURCE,
  STORE_ENTRY_SOURCE,
  STORE_DRIVER_PLACEHOLDER,
  STORE_OBJECT_BINDING,
  STORE_OBJECT_CLASS,
  STORE_PYTHON_COMPATIBILITY_DATE,
  STORE_RESERVED_MODULES,
  STORE_VERIFIER_MODULE,
} from './store-entry.generated.js';

export interface StoreEntryOptions {
  /** The driver class's export name. Replaces the placeholder in the entry. */
  readonly className: string;
  /**
   * This store script's name, as the signers write it into the envelope's `script` line
   * (`scopeStoreScriptName`). Compared as an opaque string; nothing here parses it.
   */
  readonly script: string;
  /** Raw Ed25519 public keys, base64url, audience `caller`. A list, so a key can rotate. */
  readonly callerPublicKeys: readonly string[];
  /** Raw Ed25519 public keys, base64url, audience `platform`. Never one of the caller's. */
  readonly platformPublicKeys: readonly string[];
}

/** A module name the uploader can write and the entry can import: relative, no `..`, JavaScript. */
const MODULE_NAME = /^(?!.*\.\.)[A-Za-z0-9_][A-Za-z0-9_./-]*\.m?js$/;

/**
 * The compatibility flag that empties `import { env } from 'cloudflare:workers'`. Without it a
 * driver module reads every binding of the script that way, the entry's own included, whatever
 * env its class is constructed with. The entry itself reads only the env its handlers are given.
 */
export const STORE_DISALLOW_IMPORTABLE_ENV = 'disallow_importable_env';

/**
 * The compatibility flag that keeps `ctx.exports` off. From compatibility date 2025-11-17 it is
 * on by default, and the driver, which is constructed with the object's `ctx`, would get a
 * loopback to the entry's own object class and default export: the namespace its env was
 * stripped of, by another name. Every call through it would still meet the entry's checks, but
 * the driver has no use for it, so the upload turns it off.
 */
export const STORE_DISABLE_CTX_EXPORTS = 'disable_ctx_exports';

/** The flags a driver release may not set, because each would undo one of the two above. */
const REFUSED_DRIVER_FLAGS = ['allow_importable_env', 'enable_ctx_exports'];

/** An inline config value. The shared binding schema does not carry `text`, so it is cast once here. */
const plainText = (name: string, text: string) => ({ type: 'plain_text', name, text }) as DeclaredBinding;

const encode = (text: string) => new TextEncoder().encode(text);

/** A driver class name the entry can import: an identifier, and not the entry's own class. */
function assertDriverClass(className: string, identifier: RegExp): void {
  if (!identifier.test(className)) throw new Error(`store driver class '${className}' is not an identifier`);
  if (className === STORE_OBJECT_CLASS) {
    throw new Error(`store driver class '${className}' is the entry's own object class`);
  }
}

/**
 * The bindings every store entry, JavaScript or Python, is uploaded with: the object namespace,
 * the script's own name and both audiences' public keys. Throws on an empty script name and on keys
 * `scopeStorePublicKeysFrom` refuses, one key for both audiences included.
 */
function storeEntryBindings(options: StoreEntryOptions): DeclaredBinding[] {
  if (options.script.length === 0 || options.script.includes('\n')) {
    throw new Error('a store script name is empty or contains a newline');
  }
  const keys = scopeStorePublicKeysFrom({
    caller: options.callerPublicKeys.join(','),
    platform: options.platformPublicKeys.join(','),
  });
  return [
    { type: 'durable_object_namespace', name: STORE_OBJECT_BINDING, class_name: STORE_OBJECT_CLASS },
    plainText(STORE_SCRIPT_VAR, options.script),
    plainText(STORE_CALLER_KEYS_VAR, keys.caller.join(',')),
    plainText(STORE_PLATFORM_KEYS_VAR, keys.platform.join(',')),
  ];
}

/**
 * The store script as uploaded (#2289). The entry becomes the main module and imports the
 * driver module that was the bundle's entry. The object class is added to the SQLite migration,
 * and the script name and both audiences' public keys are bound for the entry, which checks
 * every call before the driver's class is constructed.
 *
 * Refused, before anything is built: a class name that is not an identifier or is the entry's
 * own object class; a bundle entry that is not a plain module name; a bundle that ships a
 * module under one of the platform entries' names (`STORE_RESERVED_MODULES`), declares the
 * entry's class, or declares a binding in the entry's reserved `SUBSTRAT_STORE*` space (D-63);
 * keys `scopeStorePublicKeysFrom` refuses, one key for both audiences included; an empty script
 * name; a compatibility flag that would undo one of the upload's own (`allow_importable_env`,
 * `enable_ctx_exports`).
 *
 * The upload carries `disallow_importable_env` and `disable_ctx_exports`, so the driver reaches
 * the entry's bindings neither through `cloudflare:workers` nor through `ctx.exports`.
 */
export function withStoreEntry<
  B extends Pick<VerticalBundle, 'entry' | 'modules'> &
    Partial<Pick<VerticalBundle, 'doClasses' | 'bindings' | 'compatibilityFlags'>>,
>(bundle: B, options: StoreEntryOptions): B {
  assertDriverClass(options.className, /^[A-Za-z_$][A-Za-z0-9_$]*$/);
  if (!MODULE_NAME.test(bundle.entry) || STORE_RESERVED_MODULES.includes(bundle.entry)) {
    throw new Error(`store driver entry '${bundle.entry}' is not a module name the store entry can import`);
  }
  const reservedModule = bundle.modules.find((module) => STORE_RESERVED_MODULES.includes(module.name));
  if (reservedModule) {
    throw new Error(`a store driver release may not ship a module named '${reservedModule.name}'`);
  }
  if ((bundle.doClasses ?? []).includes(STORE_OBJECT_CLASS)) {
    throw new Error(`a store driver release may not declare the class '${STORE_OBJECT_CLASS}'`);
  }
  const reserved = (bundle.bindings ?? []).find((binding) => binding.name.startsWith(STORE_RESERVED_BINDING_PREFIX));
  if (reserved) {
    throw new Error(`a store driver release may not declare the binding '${reserved.name}'`);
  }
  const refusedFlag = (bundle.compatibilityFlags ?? []).find((flag) => REFUSED_DRIVER_FLAGS.includes(flag));
  if (refusedFlag) {
    throw new Error(`a store driver release may not set '${refusedFlag}'`);
  }
  const entryBindings = storeEntryBindings(options);
  const source = STORE_ENTRY_SOURCE.split(STORE_DRIVER_PLACEHOLDER)
    .join(`./${bundle.entry}`)
    .split(STORE_CLASS_PLACEHOLDER)
    .join(options.className);
  const driver = 'application/javascript+module';
  const bindings: DeclaredBinding[] = [...(bundle.bindings ?? []), ...entryBindings];
  return {
    ...bundle,
    entry: STORE_ENTRY_MODULE,
    modules: [{ name: STORE_ENTRY_MODULE, content: encode(source), contentType: driver }, ...bundle.modules],
    doClasses: [...(bundle.doClasses ?? []), STORE_OBJECT_CLASS],
    compatibilityFlags: [
      ...new Set([...(bundle.compatibilityFlags ?? []), STORE_DISALLOW_IMPORTABLE_ENV, STORE_DISABLE_CTX_EXPORTS]),
    ],
    bindings,
  };
}

/** One release of a Python driver, as the publish flow hands it to the upload. */
export interface PythonStoreDriverRelease {
  /** The module that exports the registered class, for example `driver_graph/store.py`. */
  readonly entry: string;
  readonly modules: readonly { readonly name: string; readonly content: Uint8Array }[];
}

/** The store script for a Python driver, ready to upload: the main module first. */
export interface PythonStoreScript {
  readonly mainModule: string;
  readonly modules: readonly { readonly name: string; readonly content: Uint8Array; readonly contentType: string }[];
  readonly compatibilityDate: string;
  readonly compatibilityFlags: readonly string[];
  readonly bindings: readonly DeclaredBinding[];
}

/**
 * Workers' Data module type. Vendored `python_modules/` files, `.py` included, upload as this:
 * that is the multipart type a Data module uses, and it is what the upload already sends for
 * opaque bytes. The driver's own `.py` modules stay `text/x-python`.
 */
export const STORE_PYTHON_DATA_CONTENT_TYPE = 'application/octet-stream';

/**
 * The store script as uploaded for a Python driver (#2290, #2210). The Python entry is the main
 * module, with the driver's module and class in place of its two placeholders, and the verifier
 * it imports is shipped beside it, so it runs the JavaScript entry's check. The driver's modules
 * follow, byte for byte, and so do its vendored `python_modules/` (#2390), as Data modules. The
 * bindings and the two flags are the JavaScript entry's (`withStoreEntry`), with `python_workers`.
 *
 * The script imports `workers` from the Python workers runtime those flags and
 * {@link STORE_PYTHON_COMPATIBILITY_DATE} select. The release does not ship that SDK.
 *
 * Refused, before anything is built (D-63): a class name that is not a Python identifier or is
 * the entry's own class; a module {@link classifyPythonStoreModule} refuses; modules under more
 * than one `driver_` package; a module named twice; an entry that is not one of the modules, or
 * not a driver module; and whatever `withStoreEntry` refuses of the script name and the keys. A
 * reserved module name is refused again by name.
 */
export function withPythonStoreEntry(release: PythonStoreDriverRelease, options: StoreEntryOptions): PythonStoreScript {
  assertDriverClass(options.className, /^[A-Za-z_][A-Za-z0-9_]*$/);
  const classes = assertPythonDriverModules(release);
  const bindings = storeEntryBindings(options);
  const driverModule = release.entry.replace(/\.py$/, '').replaceAll('/', '.');
  const source = STORE_ENTRY_PYTHON_SOURCE.split(STORE_DRIVER_PLACEHOLDER)
    .join(driverModule)
    .split(STORE_CLASS_PLACEHOLDER)
    .join(options.className);
  return {
    mainModule: STORE_ENTRY_PYTHON_MODULE,
    modules: [
      { name: STORE_ENTRY_PYTHON_MODULE, content: encode(source), contentType: 'text/x-python' },
      {
        name: STORE_VERIFIER_MODULE,
        content: encode(STORE_ENTRY_PYTHON_VERIFIER_SOURCE),
        contentType: 'application/javascript+module',
      },
      // The canary fixture is the canary's input (#2814), not something the script loads.
      ...release.modules.filter((module) => classes.get(module.name)!.kind !== 'canaryFixture').map((module) => ({
        name: module.name,
        content: module.content,
        contentType: classes.get(module.name)!.kind === 'vendored' ? STORE_PYTHON_DATA_CONTENT_TYPE : 'text/x-python',
      })),
    ],
    compatibilityDate: STORE_PYTHON_COMPATIBILITY_DATE,
    compatibilityFlags: [...STORE_PYTHON_COMPATIBILITY_FLAGS, STORE_DISALLOW_IMPORTABLE_ENV, STORE_DISABLE_CTX_EXPORTS],
    bindings,
  };
}

/**
 * The module rule of a Python driver's release (D-63, #2390): one `driver_<package>` of `.py`
 * modules, optionally `python_modules/<path>` beside it, none twice, and the entry one of the
 * driver modules. The upload applies it when a release arrives (#2300), and `withPythonStoreEntry`
 * again before every script it builds. Returns each module's class, so nothing classifies twice.
 */
export function assertPythonDriverModules(release: PythonStoreDriverRelease): ReadonlyMap<string, PythonStoreModuleClass> {
  const packages = new Set<string>();
  const classes = new Map<string, PythonStoreModuleClass>();
  for (const module of release.modules) {
    if (STORE_RESERVED_MODULES.includes(module.name)) {
      throw new Error(
        `a store driver release may not ship a module named '${module.name}': a driver module is driver_<package>/…/<module>.py, or a dependency is python_modules/<path>`,
      );
    }
    const classified = classifyPythonStoreModule(module.name);
    if (classes.has(module.name)) throw new Error(`a store driver release ships '${module.name}' twice`);
    classes.set(module.name, classified);
    if (classified.kind !== 'vendored') packages.add(classified.packageName);
  }
  if (packages.size > 1) {
    throw new Error(`a store driver release ships more than one package (${[...packages].sort().join(', ')})`);
  }
  if (packages.size === 0) throw new Error('a store driver release ships no driver_ package');
  const entry = classes.get(release.entry);
  if (!entry) throw new Error(`store driver entry '${release.entry}' is not one of the release's modules`);
  if (entry.kind !== 'driver') throw new Error(`store driver entry '${release.entry}' is not a driver module`);
  return classes;
}

/**
 * D-70: the compatibility date of the supervised entry's own script, the one facets and the Worker
 * Loader were tested at (the delivery broker's supervisor runs on it). The driver's isolate takes the
 * release's own date and flags, which the supervisor hands the loader.
 */
export const STORE_SUPERVISOR_COMPATIBILITY_DATE = '2026-07-01';

/** A driver release as the supervised upload takes it: either runtime, its modules by name. */
export interface StoreDriverReleaseCode {
  readonly language: 'js' | 'py';
  /** The module that exports the approved class: the entry the release digest names. */
  readonly entry: string;
  readonly modules: readonly { readonly name: string; readonly content: Uint8Array }[];
  /** A JavaScript release's own runtime; a Python release runs at the Python entry's. */
  readonly compatibilityDate?: string;
  readonly compatibilityFlags?: readonly string[];
}

/** The supervised store script, ready to upload: the shape `withPythonStoreEntry` builds. */
export type SupervisedStoreScript = PythonStoreScript;

/**
 * D-70, part 1 (#4596): the store script whose driver runs in a loaded isolate of its own. The main
 * module is the supervised entry (`store-entry/supervisor.ts`), which never imports the driver. Every
 * module of the release is shipped as a Data module under its own name, byte for byte (the canary
 * fixture too, since the release digest covers it and the supervisor re-hashes all of it), and
 * `substrat-store-driver-code.js` imports those bytes and names the entry, class and runtime. The
 * bindings are `withStoreEntry`'s, a Worker Loader, and the isolation setting the uploader reads back.
 * The release's sha256 is bound by the caller, as every store upload binds it (`STORE_RELEASE_VAR`).
 *
 * Refused, before anything is built: what `withStoreEntry` and `withPythonStoreEntry` refuse of the
 * class, the modules, the script name and the keys, and a JavaScript release flag that would give its
 * isolate back what the upload takes away.
 */
export function withSupervisedStoreEntry(release: StoreDriverReleaseCode, options: StoreEntryOptions): SupervisedStoreScript {
  let loaded: { compatibilityDate: string; compatibilityFlags: readonly string[] };
  if (release.language === 'py') {
    assertDriverClass(options.className, /^[A-Za-z_][A-Za-z0-9_]*$/);
    assertPythonDriverModules(release);
    loaded = { compatibilityDate: STORE_PYTHON_COMPATIBILITY_DATE, compatibilityFlags: STORE_PYTHON_COMPATIBILITY_FLAGS };
  } else {
    assertDriverClass(options.className, /^[A-Za-z_$][A-Za-z0-9_$]*$/);
    if (!MODULE_NAME.test(release.entry) || !release.modules.some((module) => module.name === release.entry)) {
      throw new Error(`store driver entry '${release.entry}' is not one of the release's JavaScript modules`);
    }
    const reservedModule = release.modules.find((module) => STORE_RESERVED_MODULES.includes(module.name));
    if (reservedModule) throw new Error(`a store driver release may not ship a module named '${reservedModule.name}'`);
    const refusedFlag = (release.compatibilityFlags ?? []).find((flag) => REFUSED_DRIVER_FLAGS.includes(flag));
    if (refusedFlag) throw new Error(`a store driver release may not set '${refusedFlag}'`);
    loaded = { compatibilityDate: release.compatibilityDate ?? STORE_SUPERVISOR_COMPATIBILITY_DATE, compatibilityFlags: release.compatibilityFlags ?? [] };
  }
  const names = new Set<string>();
  for (const module of release.modules) {
    if (names.has(module.name)) throw new Error(`a store driver release ships '${module.name}' twice`);
    if (module.name.startsWith('/') || module.name.split('/').includes('..')) {
      throw new Error(`a store driver module name may not climb or be absolute: '${module.name}'`);
    }
    names.add(module.name);
  }
  const bindings = storeEntryBindings(options);
  const imports = release.modules.map((module, i) => `import m${i} from ${JSON.stringify(`./${module.name}`)};`);
  const manifest = [
    '// The driver release, inert: each module is a Data module, imported as bytes and never evaluated here (D-70).',
    ...imports,
    `export default Object.freeze({`,
    `  language: ${JSON.stringify(release.language)},`,
    `  entry: ${JSON.stringify(release.entry)},`,
    `  className: ${JSON.stringify(options.className)},`,
    `  compatibilityDate: ${JSON.stringify(loaded.compatibilityDate)},`,
    `  compatibilityFlags: ${JSON.stringify(loaded.compatibilityFlags)},`,
    `  modules: [${release.modules.map((module, i) => `[${JSON.stringify(module.name)}, m${i}]`).join(', ')}],`,
    `});`,
    '',
  ].join('\n');
  const source = STORE_SUPERVISOR_SOURCE.split(STORE_DRIVER_CODE_PLACEHOLDER).join(`./${STORE_DRIVER_CODE_MODULE}`);
  return {
    mainModule: STORE_SUPERVISOR_MODULE,
    modules: [
      { name: STORE_SUPERVISOR_MODULE, content: encode(source), contentType: 'application/javascript+module' },
      { name: STORE_DRIVER_CODE_MODULE, content: encode(manifest), contentType: 'application/javascript+module' },
      ...release.modules.map((module) => ({ name: module.name, content: module.content, contentType: STORE_PYTHON_DATA_CONTENT_TYPE })),
    ],
    compatibilityDate: STORE_SUPERVISOR_COMPATIBILITY_DATE,
    compatibilityFlags: [STORE_DISALLOW_IMPORTABLE_ENV, STORE_DISABLE_CTX_EXPORTS],
    bindings: [
      ...bindings,
      { type: 'worker_loader', name: STORE_LOADER_BINDING } as DeclaredBinding,
      plainText(STORE_ISOLATION_BINDING, STORE_ISOLATION_LOADED),
    ],
  };
}
