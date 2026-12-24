/**
 * The names the store entry (#2289) and its uploader share. `entry.ts` imports them, and
 * `tools/store-entry-emit.mts` writes them into the generated module, so the two cannot drift.
 */

/** The entry's module name in the upload. Reserved: a driver release may not ship a module by it (D-63). */
export const STORE_ENTRY_MODULE = 'substrat-store-entry.js';

/**
 * The Python entry's module name in the upload (#2290), the script's main module when the driver
 * is Python. Reserved.
 */
export const STORE_ENTRY_PYTHON_MODULE = 'substrat_store_entry.py';

/**
 * The verifier the Python entry imports: `store-entry/verify.ts`, bundled as an ES module beside
 * it, so both entries run one verifier. Reserved.
 */
export const STORE_VERIFIER_MODULE = 'substrat-store-verify.js';

/**
 * The compatibility date a Python driver's store script is uploaded with. One constant, so the
 * upload and the package's probe cannot run different runtimes.
 */
export const STORE_PYTHON_COMPATIBILITY_DATE = '2026-03-01';

/** The Python runtime's own flag. The upload adds the two that keep the entry's bindings from the driver. */
export const STORE_PYTHON_COMPATIBILITY_FLAGS = ['python_workers'];

/** Every module name the platform's entries own. A driver release may ship none of them (D-63). */
export const STORE_RESERVED_MODULES = [
  STORE_ENTRY_MODULE,
  STORE_ENTRY_PYTHON_MODULE,
  STORE_VERIFIER_MODULE,
  'substrat-store-supervisor.js',
  'substrat-store-driver-code.js',
  'substrat_store_driver_main.py',
  'substrat-store-driver-main.js',
];

/** The import specifier the uploader replaces with `./<the driver module>`. */
export const STORE_DRIVER_PLACEHOLDER = '__SUBSTRAT_STORE_DRIVER__';

/** The class name the uploader replaces, inside a property access on the driver module. */
export const STORE_CLASS_PLACEHOLDER = '__SUBSTRAT_STORE_CLASS__';

/**
 * The storage key of a fenced object's tombstone (D-71), the entry's and never a driver's. It is
 * the store's counterpart of the scope object's `_substrat_reaped`: written after the wipe as well
 * as before, since a driver's wipe may `deleteAll()`, and never cleared.
 */
export const STORE_FENCE_KEY = '_substrat_store_fence';

/** The object class the entry addresses, and the SQLite class the upload migrates. Reserved. */
export const STORE_OBJECT_CLASS = 'SubstratStoreObject';

/** The binding the entry uses to address that class. */
export const STORE_OBJECT_BINDING = 'SUBSTRAT_STORE';

/** The store script's own name, as the signer writes it into the envelope's `script` line. */
export const STORE_SCRIPT_VAR = 'SUBSTRAT_STORE_SCRIPT';

/** The `caller` audience's public keys: raw Ed25519, base64url, comma-separated. */
export const STORE_CALLER_KEYS_VAR = 'SUBSTRAT_STORE_CALLER_KEYS';

/** The `platform` audience's public keys, in the same form. */
export const STORE_PLATFORM_KEYS_VAR = 'SUBSTRAT_STORE_PLATFORM_KEYS';

/**
 * Every binding the entry owns starts with this. The driver's class is constructed with an env
 * that has none of them, and a driver bundle may not declare one.
 */
export const STORE_RESERVED_BINDING_PREFIX = 'SUBSTRAT_STORE';

/**
 * D-70: the supervised entry's module name, the script's main module when the driver runs in its own
 * loaded isolate. Reserved.
 */
export const STORE_SUPERVISOR_MODULE = 'substrat-store-supervisor.js';

/**
 * D-70: the module the uploader writes beside the supervised entry. It imports each of the driver's
 * modules as a Data module, inert, and names the release's entry, class and runtime. The supervisor
 * hashes those bytes and hands them to the Worker Loader; nothing evaluates them in the script. Reserved.
 */
export const STORE_DRIVER_CODE_MODULE = 'substrat-store-driver-code.js';

/**
 * D-70: the main module the supervisor writes for a Python driver's loaded isolate, which imports the
 * driver's class so the loader can name it. Never uploaded; a release may not ship it.
 */
export const STORE_DRIVER_MAIN_PYTHON_MODULE = 'substrat_store_driver_main.py';

/**
 * D-70, part 2: the main module the supervisor writes for a JavaScript driver's loaded isolate. It
 * imports the driver's class and exports it wrapped, so the driver's alarm is held by the supervisor.
 * Never uploaded; a release may not ship it.
 */
export const STORE_DRIVER_MAIN_JS_MODULE = 'substrat-store-driver-main.js';

/** D-70, part 2: the class that module exports, which the facet runs. */
export const STORE_WRAPPED_DRIVER_CLASS = 'SubstratStoreDriver';

/**
 * D-70, part 2: the key in the DRIVER's own storage where its `ctx.storage.setAlarm` records the time it
 * wants, since a facet cannot hold an alarm. Written in the driver's own commit; the supervisor holds the
 * object's one alarm and reads the time back.
 */
export const STORE_DRIVER_ALARM_KEY = '_substrat_store_alarm';

/**
 * D-70, part 2: the request header with which the supervisor, and only the supervisor, asks the wrapped
 * driver to run its alarm. A caller's headers never reach the facet: the supervisor builds the facet's
 * request from the verified envelope alone.
 */
export const STORE_DRIVER_INTERNAL_HEADER = 'x-substrat-store-supervisor';

/** D-70, part 2: the response header with which the wrapped driver tells the supervisor the time it wants woken, or none. */
export const STORE_DRIVER_ALARM_HEADER = 'x-substrat-store-alarm';

/**
 * D-70, part 2: an optional plain-text binding overriding how far ahead the supervisor arms before a call
 * (`PRE_ARM_MS`, 60 s). The uploader never sets it; a test sets it small, so it need not wait a minute.
 */
export const STORE_PRE_ARM_BINDING = 'SUBSTRAT_STORE_PRE_ARM_MS';

/** D-70, part 2: the key in the supervisor's storage naming the object it serves, which an alarm needs to load the driver. */
export const STORE_OBJECT_NAME_KEY = '_substrat_store_object';

/** D-70: the Worker Loader binding the supervised entry loads the driver through. */
export const STORE_LOADER_BINDING = 'SUBSTRAT_STORE_LOADER';

/** The release a store script runs: the sha256 of its bytes (D-63). The supervisor re-hashes the driver's modules against it. */
export const STORE_RELEASE_BINDING = 'SUBSTRAT_STORE_RELEASE';

/**
 * D-70: the setting that records how a store script runs its driver. `loaded` is the supervised
 * entry; absent is the entry that imports the driver. Read back by the uploader, so a script that
 * runs supervised stays supervised whatever the switch says.
 */
export const STORE_ISOLATION_BINDING = 'SUBSTRAT_STORE_ISOLATION';

/** D-70: the value of {@link STORE_ISOLATION_BINDING} for a script whose driver runs in a loaded isolate. */
export const STORE_ISOLATION_LOADED = 'loaded';

/**
 * D-70: the storage key the supervisor writes into an object it serves, before the object's first
 * call reaches the driver. The driver's data then lives in the facet's database, not in the object's.
 * The entry that imports the driver refuses an object carrying it, so a script moved back to that
 * entry never serves such an object an empty store. Never cleared.
 */
export const STORE_SUPERVISED_KEY = '_substrat_store_supervised';

/** D-70: the name of the facet the driver's class runs as, inside the supervisor's object. */
export const STORE_DRIVER_FACET = 'driver';

/** D-70: the import specifier in the supervised entry the uploader replaces with `./substrat-store-driver-code.js`. */
export const STORE_DRIVER_CODE_PLACEHOLDER = '__SUBSTRAT_STORE_DRIVER_CODE__';
