# @substrat-run/engine-absence

## 0.9.0

### Minor Changes

- dc649c5: Each event the engine emits states its payload schema in `emittedPayloads`, so a composing vertical's generated `asyncapi.json` carries it as JSON Schema; emission and delivery are unchanged. The `@substrat-run/kernel` peer floor rises to 0.223.0.

## 0.8.0

### Minor Changes

- ec83610: `absence/expire-stale` is due by an event (#3540): a request makes the expiry due on the day after its start, and each run makes it due again for the earliest pending request, so a scope with no pending request has nothing to wake for. The daily cadence still runs it on a host that does not run due work from the scope's alarm, so the peer floor is unchanged.

## 0.7.0

### Minor Changes

- 5fd00d8: Engines and connectors take `@substrat-run/kernel` and `@substrat-run/contracts` as peer dependencies (`>=0.213.0 <1.0.0`) instead of their own `^0.x` copy: the vertical installs the one kernel they run in, and a kernel release no longer republishes every engine. A project scaffolded by `create-substrat` already declares both; the scaffold now pins `contracts` on its own version line.

## 0.6.98

### Patch Changes

- Updated dependencies [fdfcc48]
- Updated dependencies [d419e56]
- Updated dependencies [72300c5]
  - @substrat-run/contracts@0.214.0
  - @substrat-run/kernel@0.214.0

## 0.6.97

### Patch Changes

- Updated dependencies [b6ac54e]
- Updated dependencies [86b1995]
  - @substrat-run/contracts@0.213.0
  - @substrat-run/kernel@0.213.0

## 0.6.96

### Patch Changes

- Updated dependencies [7506838]
- Updated dependencies [f7dae19]
  - @substrat-run/kernel@0.212.0
  - @substrat-run/contracts@0.212.0

## 0.6.95

### Patch Changes

- Updated dependencies [48f81c6]
- Updated dependencies [f2df1c8]
- Updated dependencies [d909214]
- Updated dependencies [ae9dfd2]
- Updated dependencies [e50545c]
- Updated dependencies [d4b2c07]
  - @substrat-run/contracts@0.211.0
  - @substrat-run/kernel@0.211.0

## 0.6.94

### Patch Changes

- Updated dependencies [5c87d2a]
- Updated dependencies [9287e1d]
  - @substrat-run/contracts@0.210.0
  - @substrat-run/kernel@0.210.0

## 0.6.93

### Patch Changes

- Updated dependencies [fa85e62]
  - @substrat-run/contracts@0.209.0
  - @substrat-run/kernel@0.209.0

## 0.6.92

### Patch Changes

- Updated dependencies [188d7a2]
  - @substrat-run/contracts@0.208.0
  - @substrat-run/kernel@0.208.0

## 0.6.91

### Patch Changes

- Updated dependencies [ef699c1]
- Updated dependencies [ef699c1]
- Updated dependencies [98e8423]
  - @substrat-run/contracts@0.207.0
  - @substrat-run/kernel@0.207.0

## 0.6.90

### Patch Changes

- Updated dependencies [ec6c0ee]
- Updated dependencies [5244ed9]
- Updated dependencies [ff7fc65]
- Updated dependencies [03d8f69]
- Updated dependencies [866be58]
- Updated dependencies [a23e0a1]
- Updated dependencies [a6146fc]
  - @substrat-run/kernel@0.206.0
  - @substrat-run/contracts@0.206.0

## 0.6.89

### Patch Changes

- Updated dependencies [dccd345]
- Updated dependencies [d7a79e5]
- Updated dependencies [af44e9e]
- Updated dependencies [3b8ba29]
- Updated dependencies [b83cf97]
- Updated dependencies [95a6184]
  - @substrat-run/contracts@0.205.0
  - @substrat-run/kernel@0.205.0

## 0.6.88

### Patch Changes

- Updated dependencies [dd3c1ad]
- Updated dependencies [0e9e717]
  - @substrat-run/contracts@0.204.0
  - @substrat-run/kernel@0.204.0

## 0.6.87

### Patch Changes

- Updated dependencies [f1f01b0]
  - @substrat-run/contracts@0.203.0
  - @substrat-run/kernel@0.203.0

## 0.6.86

### Patch Changes

- Updated dependencies [7892b6b]
- Updated dependencies [ef4631e]
- Updated dependencies [d8530ae]
- Updated dependencies [44ce6fd]
- Updated dependencies [b59a4af]
- Updated dependencies [f642a08]
  - @substrat-run/contracts@0.202.0
  - @substrat-run/kernel@0.202.0

## 0.6.85

### Patch Changes

- Updated dependencies [1f564fe]
- Updated dependencies [e210618]
  - @substrat-run/contracts@0.201.0
  - @substrat-run/kernel@0.201.0

## 0.6.84

### Patch Changes

- Updated dependencies [53679f8]
- Updated dependencies [5f0276e]
- Updated dependencies [d08db0d]
- Updated dependencies [2c4a11d]
- Updated dependencies [20cdb03]
- Updated dependencies [d62a936]
- Updated dependencies [eb34bb2]
- Updated dependencies [f648aa8]
  - @substrat-run/contracts@0.200.0
  - @substrat-run/kernel@0.200.0

## 0.6.83

### Patch Changes

- Updated dependencies [cdd061a]
- Updated dependencies [1227128]
  - @substrat-run/contracts@0.199.0
  - @substrat-run/kernel@0.199.0

## 0.6.82

### Patch Changes

- Updated dependencies [e52951e]
- Updated dependencies [a7d4147]
- Updated dependencies [f57381d]
- Updated dependencies [f57381d]
- Updated dependencies [db1b0df]
- Updated dependencies [70d8dc5]
- Updated dependencies [f57381d]
- Updated dependencies [e52951e]
  - @substrat-run/contracts@0.198.0
  - @substrat-run/kernel@0.198.0

## 0.6.81

### Patch Changes

- Updated dependencies [7b93798]
- Updated dependencies [2fd76c2]
  - @substrat-run/kernel@0.197.0
  - @substrat-run/contracts@0.197.0

## 0.6.80

### Patch Changes

- Updated dependencies [12933eb]
- Updated dependencies [8757b2c]
- Updated dependencies [77ce7f0]
  - @substrat-run/contracts@0.196.0
  - @substrat-run/kernel@0.196.0

## 0.6.79

### Patch Changes

- Updated dependencies [7ce7202]
  - @substrat-run/contracts@0.195.0
  - @substrat-run/kernel@0.195.0

## 0.6.78

### Patch Changes

- Updated dependencies [7d95a78]
- Updated dependencies [0dab770]
  - @substrat-run/kernel@0.194.0
  - @substrat-run/contracts@0.194.0

## 0.6.77

### Patch Changes

- Updated dependencies [0ed73dd]
- Updated dependencies [15e97c6]
  - @substrat-run/contracts@0.193.0
  - @substrat-run/kernel@0.193.0

## 0.6.76

### Patch Changes

- Updated dependencies [d272d9b]
  - @substrat-run/kernel@0.192.0
  - @substrat-run/contracts@0.192.0

## 0.6.75

### Patch Changes

- Updated dependencies [5464d57]
- Updated dependencies [ca94c35]
- Updated dependencies [86e51bd]
  - @substrat-run/kernel@0.191.0
  - @substrat-run/contracts@0.191.0

## 0.6.74

### Patch Changes

- Updated dependencies [de51bee]
  - @substrat-run/contracts@0.190.0
  - @substrat-run/kernel@0.190.0

## 0.6.73

### Patch Changes

- Updated dependencies [4e3086b]
- Updated dependencies [3632ef6]
- Updated dependencies [1da4079]
  - @substrat-run/contracts@0.189.0
  - @substrat-run/kernel@0.189.0

## 0.6.72

### Patch Changes

- Updated dependencies [8bbd127]
- Updated dependencies [da48705]
  - @substrat-run/kernel@0.188.0
  - @substrat-run/contracts@0.188.0

## 0.6.71

### Patch Changes

- Updated dependencies [c31c3d6]
  - @substrat-run/contracts@0.187.0
  - @substrat-run/kernel@0.187.0

## 0.6.70

### Patch Changes

- Updated dependencies [589ae99]
- Updated dependencies [179b4ae]
- Updated dependencies [aba7e34]
- Updated dependencies [6a3b322]
  - @substrat-run/contracts@0.186.0
  - @substrat-run/kernel@0.186.0

## 0.6.69

### Patch Changes

- Updated dependencies [cffd8d7]
- Updated dependencies [7c04a4e]
  - @substrat-run/contracts@0.185.0
  - @substrat-run/kernel@0.185.0

## 0.6.68

### Patch Changes

- Updated dependencies [f1bd46f]
  - @substrat-run/contracts@0.184.0
  - @substrat-run/kernel@0.184.0

## 0.6.67

### Patch Changes

- Updated dependencies [6a85238]
- Updated dependencies [c17ba1a]
- Updated dependencies [aa567d3]
  - @substrat-run/kernel@0.183.0
  - @substrat-run/contracts@0.183.0

## 0.6.66

### Patch Changes

- Updated dependencies [ab2cbdd]
  - @substrat-run/contracts@0.182.0
  - @substrat-run/kernel@0.182.0

## 0.6.65

### Patch Changes

- Updated dependencies [4808495]
  - @substrat-run/contracts@0.181.0
  - @substrat-run/kernel@0.181.0

## 0.6.64

### Patch Changes

- Updated dependencies [fd7be61]
  - @substrat-run/contracts@0.180.0
  - @substrat-run/kernel@0.180.0

## 0.6.63

### Patch Changes

- Updated dependencies [f45974b]
- Updated dependencies [1784e1c]
- Updated dependencies [994a35f]
  - @substrat-run/contracts@0.179.0
  - @substrat-run/kernel@0.179.0

## 0.6.62

### Patch Changes

- Updated dependencies [5c62ade]
- Updated dependencies [578b967]
- Updated dependencies [251a62b]
- Updated dependencies [6984d2a]
- Updated dependencies [251a62b]
- Updated dependencies [251a62b]
  - @substrat-run/contracts@0.178.0
  - @substrat-run/kernel@0.178.0

## 0.6.61

### Patch Changes

- Updated dependencies [8ccf734]
- Updated dependencies [1b2892a]
- Updated dependencies [e3f681a]
- Updated dependencies [90ca456]
- Updated dependencies [90ca456]
- Updated dependencies [3c97959]
- Updated dependencies [fafa51e]
- Updated dependencies [0afb860]
- Updated dependencies [90ca456]
- Updated dependencies [90ca456]
- Updated dependencies [de5ea61]
  - @substrat-run/contracts@0.177.0
  - @substrat-run/kernel@0.177.0

## 0.6.60

### Patch Changes

- Updated dependencies [74b0e7a]
- Updated dependencies [1e8abe0]
- Updated dependencies [3630807]
- Updated dependencies [e1ce6d8]
- Updated dependencies [ab8f9c2]
- Updated dependencies [8d5d1a2]
- Updated dependencies [be155c1]
  - @substrat-run/contracts@0.176.0
  - @substrat-run/kernel@0.176.0

## 0.6.59

### Patch Changes

- Updated dependencies [37e3153]
- Updated dependencies [ac9be30]
  - @substrat-run/contracts@0.175.0
  - @substrat-run/kernel@0.175.0

## 0.6.58

### Patch Changes

- Updated dependencies [b8b837b]
  - @substrat-run/contracts@0.174.0
  - @substrat-run/kernel@0.174.0

## 0.6.57

### Patch Changes

- Updated dependencies [77318c1]
  - @substrat-run/kernel@0.173.0
  - @substrat-run/contracts@0.173.0

## 0.6.56

### Patch Changes

- Updated dependencies [e8e51ba]
- Updated dependencies [279c6f3]
- Updated dependencies [06c306f]
  - @substrat-run/contracts@0.172.0
  - @substrat-run/kernel@0.172.0

## 0.6.55

### Patch Changes

- Updated dependencies [2c7b3a7]
- Updated dependencies [e3f11a8]
  - @substrat-run/contracts@0.171.0
  - @substrat-run/kernel@0.171.0

## 0.6.54

### Patch Changes

- Updated dependencies [f0e000d]
- Updated dependencies [0bc0f4a]
  - @substrat-run/contracts@0.170.0
  - @substrat-run/kernel@0.170.0

## 0.6.53

### Patch Changes

- Updated dependencies [9e6412c]
- Updated dependencies [77d504f]
- Updated dependencies [fb2de85]
  - @substrat-run/contracts@0.169.0
  - @substrat-run/kernel@0.169.0

## 0.6.52

### Patch Changes

- Updated dependencies [e34da92]
  - @substrat-run/contracts@0.168.0
  - @substrat-run/kernel@0.168.0

## 0.6.51

### Patch Changes

- Updated dependencies [280f175]
  - @substrat-run/contracts@0.167.0
  - @substrat-run/kernel@0.167.0

## 0.6.50

### Patch Changes

- Updated dependencies [9499b29]
  - @substrat-run/contracts@0.166.0
  - @substrat-run/kernel@0.166.0

## 0.6.49

### Patch Changes

- Updated dependencies [7df34ee]
  - @substrat-run/contracts@0.165.0
  - @substrat-run/kernel@0.165.0

## 0.6.48

### Patch Changes

- Updated dependencies [170078f]
- Updated dependencies [3225234]
- Updated dependencies [0e2bc1c]
- Updated dependencies [0b19237]
- Updated dependencies [2ade7ea]
- Updated dependencies [af79679]
- Updated dependencies [1e5a5af]
  - @substrat-run/contracts@0.164.0
  - @substrat-run/kernel@0.164.0

## 0.6.47

### Patch Changes

- Updated dependencies [ad35e20]
- Updated dependencies [60eb041]
- Updated dependencies [2eedfee]
  - @substrat-run/kernel@0.163.0
  - @substrat-run/contracts@0.163.0

## 0.6.46

### Patch Changes

- Updated dependencies [3310b4d]
- Updated dependencies [7d71f13]
  - @substrat-run/kernel@0.162.0
  - @substrat-run/contracts@0.162.0

## 0.6.45

### Patch Changes

- Updated dependencies [d52ad61]
- Updated dependencies [7d34c2c]
- Updated dependencies [1e7e16e]
- Updated dependencies [8bb7be5]
- Updated dependencies [2dfc19b]
- Updated dependencies [5279112]
- Updated dependencies [91a5ea1]
- Updated dependencies [81a07aa]
- Updated dependencies [14ce171]
  - @substrat-run/kernel@0.161.0
  - @substrat-run/contracts@0.161.0

## 0.6.44

### Patch Changes

- Updated dependencies [8e8af88]
- Updated dependencies [f0b5904]
- Updated dependencies [763957c]
- Updated dependencies [361136b]
- Updated dependencies [581a697]
- Updated dependencies [dc3b911]
- Updated dependencies [a283098]
- Updated dependencies [95bdb79]
- Updated dependencies [26db572]
- Updated dependencies [5554dad]
- Updated dependencies [279f8e8]
- Updated dependencies [c304fbd]
- Updated dependencies [69868f3]
- Updated dependencies [5147141]
- Updated dependencies [a06e284]
- Updated dependencies [ee05879]
- Updated dependencies [9112dd6]
- Updated dependencies [78a0c96]
- Updated dependencies [09c081a]
- Updated dependencies [ecbed6e]
- Updated dependencies [d5f2f9a]
- Updated dependencies [bc36021]
- Updated dependencies [286f3b4]
- Updated dependencies [5f75359]
- Updated dependencies [bc629db]
  - @substrat-run/contracts@0.160.0
  - @substrat-run/kernel@0.160.0

## 0.6.43

### Patch Changes

- Updated dependencies [6aad0fb]
  - @substrat-run/contracts@0.159.0
  - @substrat-run/kernel@0.159.0

## 0.6.42

### Patch Changes

- @substrat-run/contracts@0.158.0
- @substrat-run/kernel@0.158.0

## 0.6.41

### Patch Changes

- Updated dependencies [d0af665]
- Updated dependencies [156febd]
  - @substrat-run/contracts@0.157.0
  - @substrat-run/kernel@0.157.0

## 0.6.40

### Patch Changes

- Updated dependencies [8bbf7e9]
- Updated dependencies [c5052f9]
- Updated dependencies [55a4dae]
- Updated dependencies [1344288]
  - @substrat-run/kernel@0.156.0
  - @substrat-run/contracts@0.156.0

## 0.6.39

### Patch Changes

- Updated dependencies [6933146]
- Updated dependencies [35bdba2]
- Updated dependencies [10b7e03]
  - @substrat-run/contracts@0.155.0
  - @substrat-run/kernel@0.155.0

## 0.6.38

### Patch Changes

- Updated dependencies [bf18880]
- Updated dependencies [34c4455]
- Updated dependencies [34c4455]
- Updated dependencies [1872bb7]
  - @substrat-run/contracts@0.154.0
  - @substrat-run/kernel@0.154.0

## 0.6.37

### Patch Changes

- Updated dependencies [1a064a0]
  - @substrat-run/kernel@0.153.0
  - @substrat-run/contracts@0.153.0

## 0.6.36

### Patch Changes

- Updated dependencies [482e9b7]
  - @substrat-run/contracts@0.152.0
  - @substrat-run/kernel@0.152.0

## 0.6.35

### Patch Changes

- Updated dependencies [8273013]
- Updated dependencies [4efc88d]
- Updated dependencies [a667881]
- Updated dependencies [f614b00]
- Updated dependencies [a00c87a]
  - @substrat-run/contracts@0.151.0
  - @substrat-run/kernel@0.151.0

## 0.6.34

### Patch Changes

- Updated dependencies [57700ea]
- Updated dependencies [52cc41f]
- Updated dependencies [9024575]
- Updated dependencies [5f77e74]
  - @substrat-run/kernel@0.150.0
  - @substrat-run/contracts@0.150.0

## 0.6.33

### Patch Changes

- Updated dependencies [98f09fe]
- Updated dependencies [0292dc0]
- Updated dependencies [b190e40]
- Updated dependencies [eda31d1]
- Updated dependencies [af096c6]
- Updated dependencies [39ccfea]
- Updated dependencies [6f5f12b]
- Updated dependencies [754fc62]
- Updated dependencies [c7eb5fa]
- Updated dependencies [1df1b93]
- Updated dependencies [6c1e359]
- Updated dependencies [439efc1]
- Updated dependencies [e550dec]
- Updated dependencies [4574ab8]
- Updated dependencies [3025154]
- Updated dependencies [9ae6644]
- Updated dependencies [d6ba289]
- Updated dependencies [2e503da]
- Updated dependencies [3608db6]
- Updated dependencies [9ceb545]
  - @substrat-run/kernel@0.149.0
  - @substrat-run/contracts@0.149.0

## 0.6.32

### Patch Changes

- Updated dependencies [ad3ca19]
- Updated dependencies [c4a0352]
- Updated dependencies [f855218]
- Updated dependencies [a8b0842]
- Updated dependencies [00253e0]
- Updated dependencies [a9cbb6d]
- Updated dependencies [7f8c6bf]
- Updated dependencies [d175d87]
- Updated dependencies [1bf5425]
  - @substrat-run/contracts@0.148.0
  - @substrat-run/kernel@0.148.0

## 0.6.31

### Patch Changes

- Updated dependencies [9926c53]
- Updated dependencies [8ff761c]
- Updated dependencies [cb957bc]
- Updated dependencies [cb957bc]
- Updated dependencies [4d14a81]
- Updated dependencies [5b1c20f]
- Updated dependencies [1ce756e]
- Updated dependencies [b854efd]
- Updated dependencies [23840a7]
- Updated dependencies [1ad1426]
- Updated dependencies [b4bb938]
- Updated dependencies [cb957bc]
  - @substrat-run/contracts@0.147.0
  - @substrat-run/kernel@0.147.0

## 0.6.30

### Patch Changes

- Updated dependencies [381f120]
- Updated dependencies [a55d75e]
- Updated dependencies [56b0af0]
  - @substrat-run/contracts@0.146.0
  - @substrat-run/kernel@0.146.0

## 0.6.29

### Patch Changes

- Updated dependencies [e786ff0]
- Updated dependencies [f49cc49]
- Updated dependencies [6aaf822]
- Updated dependencies [bb4f18d]
- Updated dependencies [2c75a0d]
- Updated dependencies [48e9503]
- Updated dependencies [5554b23]
- Updated dependencies [3782c4c]
- Updated dependencies [fac4f0a]
  - @substrat-run/contracts@0.145.0
  - @substrat-run/kernel@0.145.0

## 0.6.28

### Patch Changes

- Updated dependencies [835409e]
- Updated dependencies [f84eb3a]
- Updated dependencies [e286f87]
- Updated dependencies [f6d671b]
- Updated dependencies [134e6c2]
- Updated dependencies [6dc8097]
  - @substrat-run/contracts@0.144.0
  - @substrat-run/kernel@0.144.0

## 0.6.27

### Patch Changes

- e55e06c: **Breaking:** an operation whose handler the model describes completely must say who writes that handler (#1773). After upgrading, `defineOperations` refuses at module load any operation of a derivable shape that declares neither, and the error names the operation, the shape and the remedy:

  - Declare `derive: '<shape>'` and delete the handler. `operationsFor` no longer asks for it and supplies the platform's.
  - Or keep the handler and declare `authored: '<what the derived handler would get wrong here>'`.

  The derivable shapes, each matched exactly:

  - `get` is served as `GET`, its input is the id alone, its output is the entity's own `fields`, and it emits nothing.
  - `list` is a `paged.over` page of the entity's own `fields`, served as `GET` and emitting nothing. Every input is a declared `filterable` column of the same type. A check narrowed to a parent scopes the page through the link to that parent: the `<parent>_id` column, named by an `idFrom` of `<parent>Id`.
  - `update` is a `PATCH` narrowed to the row, with `concurrency` over it, emitting about it and answering with its `fields`. Absent fields are left alone and `null` clears.
  - `delete` is a `DELETE` narrowed to the row, emitting about it and answering `{ id, deleted }`, on an entity that no other entity declares as parent.

  What changes:

  - `@substrat-run/contracts` adds `derive` and `authored` to an operation declaration. They are mutually exclusive, in the type and at load. It exports `derivationOf(declaration, entities)`, which says what shape an operation could be derived as, and the `DerivedKind` type. `defineOperations` also refuses a `derive` that does not match its shape (naming the clause that fails), a blank `authored`, and an `authored` on an operation nothing could derive. `emitModel(entities, { operations })` renders a `handlers` map into `model.json`, so a handler changing hands, or an exception and its reason, shows in the reviewed diff.
  - `@substrat-run/kernel`: `operationsFor` leaves derived operations out of the handler map it requires, and handing one a handler is a compile error. A handler that arrives for one through a cast is refused at load. A derived handler checks the declared key first, reads and writes only the entity's declared columns through `ctx.sql`, answers `not_found` for a missing row, and emits the declared event once per write. An update that sends no fields writes nothing and emits nothing.
  - `@substrat-run/contract-tests` exports `derivedHandlersContractSuite`. Both adapters run it.
  - The engines declare no derivable operation, so they are unchanged apart from passing their operations to `emitModel`. The `create-substrat` template's `AGENTS.md` documents the rule.

  A later release that learns a new derivable shape (`create` is next) will refuse operations that pass today. That is deliberate: each one gets the same choice.

- e55e06c: **Breaking:** a module registration's handlers are bound to its declared operations by a type (#1835). Migrate in two lines:

  - Replace `operationInputs: operationInputsOf(ops), operations: { … } satisfies OperationImpl<typeof ops, OperationContext>` (and any `operationConcurrency` / `operationIdempotencyOptOuts` line) with `...operationsFor(ops)({ … })`, imported from `@substrat-run/kernel`.
  - A module with no declared operations wraps its map as `...undeclaredOperations('why it has none', { … })`. Code that reads a registration's handlers reads `registration.operations?.handlers`.

  What changes:

  - `ModuleRegistration.operations` is now a `BoundOperations`, one value holding the `handlers` and the three maps derived from their declaration: `inputs`, `concurrency` and `idempotencyOptOuts`. The `operationInputs`, `operationConcurrency` and `operationIdempotencyOptOuts` fields are gone, so a registration can neither forget a map nor pair its handlers with another declaration's. Only `operationsFor` and `undeclaredOperations` produce the value. It is a class with an ES-private brand, so a hand-written `operations: { … }`, a spread of a bound value or a copy with one map swapped does not compile. Both adapters also refuse such a value at registration (`assertBoundOperations`). Apart from that new refusal, what the host parses, compares and refuses is unchanged.
  - `operationsFor(ops)(handlers)` holds the handlers exactly to the declaration. A missing, extra or mistyped handler is a compile error at that entry, and so is one whose type was erased: cast `as never` or `as any`, or typed with `any` parameters or an `any` return. From the same declaration it returns the input schemas the host parses with, the `If-Match` concurrency map and the idempotency opt-outs.
  - `@substrat-run/boundary-lint` adds **R11**, for the casts no type can see. It refuses:

    - an `as` or `<T>` on the whole map, at an `operations:` key, the shorthand `operations`, a binder's handler argument, or the initializer of the local name handed over there;
    - a cast on any entry of the handlers a binder is given;
    - a cast to `BoundOperations` or `ModuleRegistration['operations']` anywhere in module code.

    A deliberate cast goes in a `boundary-lint-allow R11` … `boundary-lint-end R11` block. **R2** also refuses module code importing a test seam: `@substrat-run/kernel/testing`, `@substrat-run/contract-tests` or `@substrat-run/engine-test-kit`.

  - `@substrat-run/contract-tests` exports `testOperations(handlers, derived?)`. With handlers only, it is the `undeclaredOperations` shorthand its fixtures use. With `derived`, it is the test seam the refusal suites use to hand the host maps that no binder made, built through the kernel's new `@substrat-run/kernel/testing` subpath.
  - The engines and the `create-substrat` template now bind through `operationsFor`. Their behaviour is unchanged.

- Updated dependencies [e55e06c]
- Updated dependencies [7eb1b3c]
- Updated dependencies [7eb1b3c]
- Updated dependencies [e55e06c]
- Updated dependencies [dfb653b]
- Updated dependencies [f1c6c9a]
- Updated dependencies [6c44d57]
- Updated dependencies [9454e61]
  - @substrat-run/contracts@0.143.0
  - @substrat-run/kernel@0.143.0

## 0.6.26

### Patch Changes

- Updated dependencies [6a81de3]
- Updated dependencies [c78098a]
- Updated dependencies [65305a1]
- Updated dependencies [c56bb34]
  - @substrat-run/contracts@0.142.0
  - @substrat-run/kernel@0.142.0

## 0.6.25

### Patch Changes

- Updated dependencies [48be1e6]
- Updated dependencies [51bb25b]
- Updated dependencies [6a05977]
  - @substrat-run/contracts@0.141.0
  - @substrat-run/kernel@0.141.0

## 0.6.24

### Patch Changes

- Updated dependencies [35dc72e]
- Updated dependencies [32df62b]
- Updated dependencies [6154fd9]
- Updated dependencies [6d49012]
- Updated dependencies [55e6241]
- Updated dependencies [13a2067]
- Updated dependencies [7b15101]
- Updated dependencies [72f8e92]
- Updated dependencies [100b47c]
- Updated dependencies [d42bb2b]
- Updated dependencies [e5bd928]
- Updated dependencies [b180d3e]
- Updated dependencies [07388df]
- Updated dependencies [ae80b0d]
- Updated dependencies [a1f40e5]
- Updated dependencies [0e3d406]
- Updated dependencies [fed1f3c]
- Updated dependencies [5405401]
- Updated dependencies [655141a]
- Updated dependencies [f1290ea]
- Updated dependencies [ced5130]
  - @substrat-run/kernel@0.140.0
  - @substrat-run/contracts@0.140.0

## 0.6.23

### Patch Changes

- Updated dependencies [d62f6fb]
- Updated dependencies [98492af]
- Updated dependencies [2a505df]
- Updated dependencies [ec25a00]
- Updated dependencies [4a14c92]
- Updated dependencies [d55b4cd]
- Updated dependencies [48bf765]
  - @substrat-run/kernel@0.139.0
  - @substrat-run/contracts@0.139.0

## 0.6.22

### Patch Changes

- Updated dependencies [d5739ca]
- Updated dependencies [50ce5e0]
- Updated dependencies [59972cb]
- Updated dependencies [6476e71]
- Updated dependencies [d08b9b1]
- Updated dependencies [f33b1c3]
- Updated dependencies [bc6cc57]
- Updated dependencies [921dfa3]
  - @substrat-run/kernel@0.138.0
  - @substrat-run/contracts@0.138.0

## 0.6.21

### Patch Changes

- Updated dependencies [7559e1a]
- Updated dependencies [21055d5]
- Updated dependencies [b641075]
- Updated dependencies [7adf5c7]
- Updated dependencies [1c411fc]
- Updated dependencies [fcb587d]
  - @substrat-run/contracts@0.137.0
  - @substrat-run/kernel@0.137.0

## 0.6.20

### Patch Changes

- Updated dependencies [1af2d47]
- Updated dependencies [fb1f624]
- Updated dependencies [4fdad69]
- Updated dependencies [4964eb8]
- Updated dependencies [30c2cda]
- Updated dependencies [b9b3b82]
- Updated dependencies [3ed9e9d]
- Updated dependencies [cdf32ab]
- Updated dependencies [7a28aea]
- Updated dependencies [7418e7e]
- Updated dependencies [18069f9]
  - @substrat-run/kernel@0.136.0
  - @substrat-run/contracts@0.136.0

## 0.6.19

### Patch Changes

- Updated dependencies [8267b83]
- Updated dependencies [1dca2da]
- Updated dependencies [3328549]
- Updated dependencies [8c64633]
- Updated dependencies [5d41454]
  - @substrat-run/kernel@0.135.0
  - @substrat-run/contracts@0.135.0

## 0.6.18

### Patch Changes

- Updated dependencies [176fe60]
- Updated dependencies [4347933]
- Updated dependencies [4347933]
- Updated dependencies [1addd27]
- Updated dependencies [560eec4]
  - @substrat-run/kernel@0.134.0
  - @substrat-run/contracts@0.134.0

## 0.6.17

### Patch Changes

- Updated dependencies [8a32578]
- Updated dependencies [c74c091]
- Updated dependencies [a08c42e]
- Updated dependencies [a128e65]
  - @substrat-run/kernel@0.133.0
  - @substrat-run/contracts@0.133.0

## 0.6.16

### Patch Changes

- @substrat-run/contracts@0.132.0
- @substrat-run/kernel@0.132.0

## 0.6.15

### Patch Changes

- Updated dependencies [012b2c8]
- Updated dependencies [56091f8]
- Updated dependencies [e5c21fc]
  - @substrat-run/contracts@0.131.0
  - @substrat-run/kernel@0.131.0

## 0.6.14

### Patch Changes

- Updated dependencies [65a0690]
- Updated dependencies [b53ecff]
- Updated dependencies [8236531]
  - @substrat-run/kernel@0.130.0
  - @substrat-run/contracts@0.130.0

## 0.6.13

### Patch Changes

- Updated dependencies [b213bfc]
  - @substrat-run/contracts@0.129.0
  - @substrat-run/kernel@0.129.0

## 0.6.12

### Patch Changes

- Updated dependencies [260fb5a]
- Updated dependencies [4a53af7]
- Updated dependencies [4ba2a52]
- Updated dependencies [f79e8ba]
- Updated dependencies [ba75c81]
  - @substrat-run/contracts@0.128.0
  - @substrat-run/kernel@0.128.0

## 0.6.11

### Patch Changes

- Updated dependencies [2f1e5f5]
- Updated dependencies [b6248b0]
  - @substrat-run/kernel@0.127.0
  - @substrat-run/contracts@0.127.0

## 0.6.10

### Patch Changes

- Updated dependencies [6d57761]
- Updated dependencies [c78e713]
- Updated dependencies [e1526a0]
  - @substrat-run/contracts@0.126.0
  - @substrat-run/kernel@0.126.0

## 0.6.9

### Patch Changes

- Updated dependencies [e8d4860]
- Updated dependencies [9ebacee]
  - @substrat-run/contracts@0.125.0
  - @substrat-run/kernel@0.125.0

## 0.6.8

### Patch Changes

- Updated dependencies [90d0f02]
- Updated dependencies [02942e0]
- Updated dependencies [931b8d6]
- Updated dependencies [558f103]
- Updated dependencies [45421e8]
  - @substrat-run/kernel@0.124.0
  - @substrat-run/contracts@0.124.0

## 0.6.7

### Patch Changes

- e46057e: Each event's `schemaVersion` now has one home per engine: a `…EventVersions` map that the emit helper stamps and the manifest's `emits` is read from. Emitted versions and manifests are unchanged; an emit site can no longer name a version.
- 5dd5b3a: Every engine's handler map is now bound to its declared operations with `satisfies OperationImpl<typeof ops, OperationContext>` instead of cast, so a handler that returns something other than its declared output, or needs more input than the host parses, no longer compiles. Runtime behaviour, manifests and the published operation surfaces are unchanged.
- Updated dependencies [f56e9eb]
- Updated dependencies [6b3cb45]
- Updated dependencies [ae19d01]
- Updated dependencies [30b09c6]
- Updated dependencies [d423d10]
- Updated dependencies [bd8f408]
  - @substrat-run/contracts@0.123.0
  - @substrat-run/kernel@0.123.0

## 0.6.6

### Patch Changes

- Updated dependencies [0803833]
- Updated dependencies [1e326dd]
- Updated dependencies [3a3338d]
  - @substrat-run/contracts@0.122.0
  - @substrat-run/kernel@0.122.0

## 0.6.5

### Patch Changes

- Updated dependencies [a235648]
- Updated dependencies [6fc9950]
- Updated dependencies [48fea30]
- Updated dependencies [a6f4db1]
- Updated dependencies [45b927e]
  - @substrat-run/contracts@0.121.0
  - @substrat-run/kernel@0.121.0

## 0.6.4

### Patch Changes

- Updated dependencies [1de077d]
  - @substrat-run/kernel@0.120.0
  - @substrat-run/contracts@0.120.0

## 0.6.3

### Patch Changes

- Updated dependencies [bc6a6bb]
- Updated dependencies [bb10d6d]
- Updated dependencies [84b5fe2]
- Updated dependencies [929ec09]
- Updated dependencies [a9cfc4a]
- Updated dependencies [2c65b67]
- Updated dependencies [8009cd1]
- Updated dependencies [b080e0f]
- Updated dependencies [e7113ea]
  - @substrat-run/kernel@0.119.0
  - @substrat-run/contracts@0.119.0

## 0.6.2

### Patch Changes

- Updated dependencies [030fafd]
- Updated dependencies [56a931b]
- Updated dependencies [429cc84]
  - @substrat-run/contracts@0.118.0
  - @substrat-run/kernel@0.118.0

## 0.6.1

### Patch Changes

- Updated dependencies [6504a99]
- Updated dependencies [aabc227]
- Updated dependencies [fb37a3e]
- Updated dependencies [44299a1]
- Updated dependencies [4ef164c]
- Updated dependencies [d7eb089]
- Updated dependencies [269fa7a]
- Updated dependencies [105a4c3]
- Updated dependencies [a8c2c64]
- Updated dependencies [02c181a]
- Updated dependencies [2fa5147]
- Updated dependencies [1f223f5]
  - @substrat-run/contracts@0.117.0
  - @substrat-run/kernel@0.117.0

## 0.6.0

### Minor Changes

- 2b5d215: Every engine now publishes its event map, and its own emit sites are checked
  against it.

  The kernel half of this shipped in 0.0.1 of the typed consumer seam —
  `EventContract`, `ConsumersOf`, `consumersFor` and the `completionGroups`
  machinery that makes a half-handled completion group a compile error naming the
  event that was missed. It had **zero implementors**: no engine exported a
  contract, so the mechanism existed and was switched off everywhere. A vertical
  writing `consumersFor<[…]>()` had nothing to put in the brackets.

  All seven engines now export one, covering all 46 emit sites:

  ```ts
  import { type ProtocolEvents } from '@substrat-run/engine-protocol';

  consumers: consumersFor<[ProtocolEvents]>()({
    'protocol.signed': async (ctx, event) => { … },        // payload typed
    'protocol.countersigned': async (ctx, event) => { … }, // omit and it does not compile
  })
  ```

  **The emit side is welded to the map, which is the part that keeps it honest.**
  `ctx.emit` takes `payload: unknown`, so an event map declared beside the emit
  sites would be checked by nobody and could rot silently into a lie a vertical
  compiles against. Each engine exports an `emit<Engine>Event` helper that pairs
  the event type with its declared payload, and every emit site in that engine goes
  through it. Three things are now compile errors inside the engine: an event type
  the map does not declare, a payload field the map does not declare, and a
  declared field the emit drops.

  **`protocol.signed` and `protocol.countersigned` are two payload types, not
  one.** They share a named `ProtocolSignatureBase`, and `signedBy` genuinely
  differs — on the countersignature it is re-pointed at the primary signatory and
  is nullable, while the party who just signed arrives in `countersignedBy`. A
  shared type would hide exactly the confusion the split exists to prevent.

  **engine-absence turned out to have the same defect shape, unfiled.**
  `cancelAbsence` and `expireStaleRequests` both write `status = 'cancelled'` and
  emit _different_ event types — `absence.cancelled` and `absence.expired`. One
  fact, two routes. It is the more dangerous of the two, because the second route
  has no caller: a date-triggered sweep. A consumer handling `absence.cancelled`
  looks correct in every hand-written test and strands every auto-expired request
  in production, where the sweep is the only thing that emits. That pair is now a
  declared completion group.

  The other five engines declare **no** completion group, and each says why in its
  `events.ts`. A group is for events reporting one fact by different routes;
  booking's four terminal transitions share a consequence but are four different
  facts, and grouping them would force three no-op handlers on every reader to buy
  nothing. The absence is a decision, not an omission.

  **Additive, and vertical-facing only.** Nothing existing had to move: an engine
  consuming a sibling's event keeps `ConsumerHandler` and its own Zod view, because
  R1 (star topology) forbids the import and the defensive parse is what lets it
  ride out #128's dual-emit window. `engine-invoicing` consuming
  `workorder.completed` is unchanged, and its suite is what says that must keep
  compiling. The asymmetry is the point — the same event is typed for a vertical
  and parsed by an engine.

  **Types only, no runtime change.** `emit<Engine>Event` forwards to `ctx.emit`
  unchanged; the runtime contract is still the fat payload and the consumer's own
  Zod parse.

  Each engine gains a `test/events.test.ts` that is the feature rather than a test
  of it. A type-level constraint fails _permissively_, so a decorative constraint
  is indistinguishable from a working one if you only compile the happy path: every
  `@ts-expect-error` is load-bearing in the inverted direction, and each negative
  has a positive twin through the same path, because "wrong shape is rejected" and
  "right shape is accepted" both pass against a deleted mechanism.

### Patch Changes

- Updated dependencies [e22db55]
- Updated dependencies [a67c59b]
- Updated dependencies [45d2f15]
- Updated dependencies [e99332e]
- Updated dependencies [1c55458]
- Updated dependencies [0b993ff]
  - @substrat-run/contracts@0.116.0
  - @substrat-run/kernel@0.116.0

## 0.5.27

### Patch Changes

- Updated dependencies [1a6fe4d]
  - @substrat-run/contracts@0.115.0
  - @substrat-run/kernel@0.115.0

## 0.5.26

### Patch Changes

- Updated dependencies [f58aa74]
  - @substrat-run/contracts@0.114.0
  - @substrat-run/kernel@0.114.0

## 0.5.25

### Patch Changes

- Updated dependencies [c146761]
- Updated dependencies [c3c92e9]
- Updated dependencies [2fc7187]
- Updated dependencies [7e6f925]
  - @substrat-run/contracts@0.113.0
  - @substrat-run/kernel@0.113.0

## 0.5.24

### Patch Changes

- Updated dependencies [c697b15]
- Updated dependencies [db6a96f]
- Updated dependencies [221f94a]
- Updated dependencies [f4d12b7]
  - @substrat-run/contracts@0.112.0
  - @substrat-run/kernel@0.112.0

## 0.5.23

### Patch Changes

- f08bfc4: `calendarDate` joins `instant` in `@substrat-run/contracts` as the other half of the platform's time contract (#117): a `YYYY-MM-DD` day with no time and no zone, checked for a real month and day, unbranded so an engine can adopt it for a field it already exposes without changing any caller's type. engine-absence's `isoDate` is now that schema, which tightens its date inputs from a shape regex to a real date check — `2026-13-45` was accepted before and is refused now.
- Updated dependencies [f08bfc4]
- Updated dependencies [aaafae3]
- Updated dependencies [1b2506c]
  - @substrat-run/contracts@0.111.0
  - @substrat-run/kernel@0.111.0

## 0.5.22

### Patch Changes

- Updated dependencies [a195037]
- Updated dependencies [8758949]
- Updated dependencies [d05689d]
- Updated dependencies [0257dbd]
- Updated dependencies [cb88aa1]
  - @substrat-run/contracts@0.110.0
  - @substrat-run/kernel@0.110.0

## 0.5.21

### Patch Changes

- Updated dependencies [7aa3ea5]
- Updated dependencies [1e175ce]
- Updated dependencies [4fc7db2]
- Updated dependencies [62f4e87]
  - @substrat-run/contracts@0.109.0
  - @substrat-run/kernel@0.109.0

## 0.5.20

### Patch Changes

- Updated dependencies [5e80e5f]
- Updated dependencies [5cf7ae4]
- Updated dependencies [44b53e4]
  - @substrat-run/kernel@0.108.0
  - @substrat-run/contracts@0.108.0

## 0.5.19

### Patch Changes

- Updated dependencies [bf9490a]
- Updated dependencies [4a6c4c3]
  - @substrat-run/kernel@0.107.0
  - @substrat-run/contracts@0.107.0

## 0.5.18

### Patch Changes

- Updated dependencies [2956182]
  - @substrat-run/kernel@0.106.0
  - @substrat-run/contracts@0.106.0

## 0.5.17

### Patch Changes

- Updated dependencies [5201683]
  - @substrat-run/kernel@0.105.0
  - @substrat-run/contracts@0.105.0

## 0.5.16

### Patch Changes

- Updated dependencies [dd999a9]
  - @substrat-run/contracts@0.104.0
  - @substrat-run/kernel@0.104.0

## 0.5.15

### Patch Changes

- dc9995c: `emitModel` accepts an optional `version`, rendered as the top-level `version` of `model.json` when supplied and omitted otherwise, so a vertical's artifact is unchanged. Each engine passes its `manifest.version`, which gives the field its first reader: the checked-in `model.json`, gated by `lint:model --check`. The field versions the manifest shape, not the package, and is bumped only when that shape changes.
- Updated dependencies [dc9995c]
- Updated dependencies [dcde11e]
- Updated dependencies [adf6bfb]
  - @substrat-run/contracts@0.103.0
  - @substrat-run/kernel@0.103.0

## 0.5.14

### Patch Changes

- Updated dependencies [46051ee]
- Updated dependencies [e7115b2]
- Updated dependencies [3e67ebe]
  - @substrat-run/kernel@0.102.0
  - @substrat-run/contracts@0.102.0

## 0.5.13

### Patch Changes

- Updated dependencies [b61c4d5]
- Updated dependencies [306b893]
  - @substrat-run/contracts@0.101.0
  - @substrat-run/kernel@0.101.0

## 0.5.12

### Patch Changes

- Updated dependencies [0cd3055]
- Updated dependencies [4b159da]
- Updated dependencies [d1a5a58]
- Updated dependencies [8912fb8]
- Updated dependencies [6b3e466]
  - @substrat-run/contracts@0.100.0
  - @substrat-run/kernel@0.100.0

## 0.5.11

### Patch Changes

- Updated dependencies [e398034]
- Updated dependencies [28a82c0]
- Updated dependencies [d124e9a]
- Updated dependencies [8e29866]
- Updated dependencies [02793d9]
  - @substrat-run/contracts@0.99.0
  - @substrat-run/kernel@0.99.0

## 0.5.10

### Patch Changes

- Updated dependencies [05de166]
- Updated dependencies [07203fb]
- Updated dependencies [ee70af5]
  - @substrat-run/contracts@0.98.0
  - @substrat-run/kernel@0.98.0

## 0.5.9

### Patch Changes

- Updated dependencies [9fcfebc]
- Updated dependencies [59121f6]
  - @substrat-run/contracts@0.97.0
  - @substrat-run/kernel@0.97.0

## 0.5.8

### Patch Changes

- Updated dependencies [db5a3da]
  - @substrat-run/contracts@0.96.0
  - @substrat-run/kernel@0.96.0

## 0.5.7

### Patch Changes

- 301ac66: absence, invites, metering and protocol now emit a checked-in `model.json`, so
  `lint:model --check` covers all seven engines instead of three — a changed table or a
  renamed field on any of them has to appear in a PR diff. Three declarations gained a
  constraint the shipped DDL already had, so the artifact records it rather than freezing
  the omission: `absence-leave-type` and `metering-meter` declare the primary key they are
  keyed by, and `metering-entry` declares the `(meter_key, dedupe_key)` unique key its
  dedupe replay relies on. No migration, no DDL change, no runtime behaviour changes.
- Updated dependencies [f065a84]
- Updated dependencies [7bf77df]
  - @substrat-run/contracts@0.95.0
  - @substrat-run/kernel@0.95.0

## 0.5.6

### Patch Changes

- b91753e: Each engine now states in its own header whether it is composed by call or by event, and
  what follows from that — which functions a vertical imports, and why the registered
  operations are the default bindings rather than a second way in. Only invoicing said so
  before; the fact was scattered across `lifecycle.ts`, `operations.ts` and the docs, and two
  engines said it nowhere. Comments only, no behaviour change.
- 3e7445e: The workorder, absence, invoicing and protocol engines now hand the host their declared
  operation inputs, so every invocation is parsed against the engine's own schemas before
  the guards and the handler — on every path in, not only over HTTP. Unknown keys are
  dropped and a declared field arrives with its declared type, which is what the four
  engines' handlers had been assuming without checking.
- 568ba88: The engine seam helpers now have one home. `returns(schema, surface, value)` and
  `columnsOf(schema)` — the pair that parses a value on its way out of an engine and
  derives a SELECT list from the published schema — are exported from
  `@substrat-run/contracts` as `engineSeam(name)`, and an engine binds them to its own
  name in a line. Four engines carried byte-identical copies of the implementation,
  differing only in the name each put into a seam failure. Behaviour is unchanged,
  including the message a seam refusal carries.
- Updated dependencies [692cb92]
- Updated dependencies [c9f3bac]
- Updated dependencies [e6dbb7b]
- Updated dependencies [568ba88]
- Updated dependencies [1fc01d3]
- Updated dependencies [35147a9]
  - @substrat-run/contracts@0.94.0
  - @substrat-run/kernel@0.94.0

## 0.5.5

### Patch Changes

- Updated dependencies [722c2cc]
- Updated dependencies [df4ffd1]
- Updated dependencies [0a536b7]
  - @substrat-run/contracts@0.93.0
  - @substrat-run/kernel@0.93.0

## 0.5.4

### Patch Changes

- 9f1018e: engine-absence: the seam is parsed, not asserted (#771).

  Every row this engine publishes now goes through the schema it publishes — a leave
  type, a ledger entry, an absence request, and each `delta` the balance fold sums —
  and no read is `SELECT *`: the column list is derived from the row schema, so a
  column dropped upstream is a SQL error naming itself and a column added upstream is
  never read. Behaviour-preserving for a caller against a matching version; a caller
  running against a drifted table now gets an `internal` throw at the seam instead of
  wrong data on a screen.

- Updated dependencies [7843c4f]
  - @substrat-run/contracts@0.92.0
  - @substrat-run/kernel@0.92.0

## 0.5.3

### Patch Changes

- Updated dependencies [75bd27c]
  - @substrat-run/contracts@0.91.0
  - @substrat-run/kernel@0.91.0

## 0.5.2

### Patch Changes

- Updated dependencies [ec1f8e8]
- Updated dependencies [3561f7f]
  - @substrat-run/contracts@0.90.0
  - @substrat-run/kernel@0.90.0

## 0.5.1

### Patch Changes

- Updated dependencies [c601b68]
- Updated dependencies [2352a3b]
- Updated dependencies [4f612fc]
  - @substrat-run/contracts@0.89.0
  - @substrat-run/kernel@0.89.0

## 0.5.0

### Minor Changes

- d4c66ac: An engine declares a check narrowed to a ref the caller owns, and absence's are driven

  `engines/absence` narrows six checks to `subject: EntityRef`, and until now they were
  **undeclarable rather than undeclared** — two separate problems that had to be fixed in order.
  The format could not hold them: a narrowed check named `entity: '<a type from a declared
registry>'`, and absence narrows to Meridian's `employee`, which appears in no registry absence
  can see. #890's `entityFrom` did not reach it either — it changes where the type name comes
  from, not that it has to be a name someone declared.

  `refFrom` names the input field carrying the whole `EntityRef`. One field, both halves: the type
  travels with the id, so there is nothing left for `entity` or `idFrom` to say, and declaring
  either alongside is a compile error. A dotted path reaches one level in, for absence's `request`,
  where the erasure key rides beside the ref in `subject: { ref, dataSubjectId }`.

  **The kit drives these, and the harness plays the vertical.** A suite declares `refEntityType` —
  absence's names `employee`, a noun the engine has never heard of — and `createEntity` mints a bare
  ULID without writing a row anywhere, because a subject ref is exactly that: an opaque pointer the
  vertical owns. A grant resolves against a ref whether or not any table on the engine's side knows
  it, which is what makes the engine's indifference to the noun testable rather than merely stated.
  Without a `refEntityType` the operations are reported uncovered, never skipped.

  Driven rather than argued — `absence/balance` mutated to check the node:

  ```
  × absence/balance — absence:read on employee, ref from 'subject'
    → denied a principal holding absence:read on the very employee it was invoked against
      — the handler is checking the node, not the entity
  ```

  ## engines/absence declares its operation surface

  All eleven, in `src/operations.ts`, with `src/schemas.ts` carrying the shapes — the last of #891's
  five packages. Four checks declare `refFrom` and are driven (`request`, `balance`, `availability`,
  `list-entries`); all four were already honoured.

  **The other two narrowed checks declare node keys, and that is the finding worth reading.**
  `cancel` has two authorities and the narrowed one reads its ref off the STORED request, so there
  is no field to name; `list-requests` narrows only when the caller supplies a subject, and a
  `refFrom` on an optional field would claim a narrowing that a caller omitting it never gets. Both
  are stated in `operations.ts` rather than left to be inferred, and both are the shapes #892 already
  met in Meridian and Shop.

  **Breaking at the operation seam:** three list reads now answer `Page<T>` (#811). Meridian composes
  this engine by CALL — `requestAbsence`, `balanceAsOf`, `listEntries` — and those in-scope functions
  are unchanged, so no consumer moves. **No migration:** `absenceEntities` declares one entity, the
  ledger and the request book are rows rather than registry entities, and the leave-type read answers
  a projection — so `paged.over` has nothing to name and no list index is provisioned. The ledger's
  cursor is the `(effectiveDate, id)` pair, because `effective_date` is caller-supplied and an accrual
  dated last year may be written today; the walk is driven in a test rather than asserted as a string.

  ## engine-protocol says what it actually does

  `protocol/list-for-entity` declared `narrows`, which describes a per-row proof walk. It checks ONE
  parent and then queries. It now declares `entityFrom`, which is true, and the kit reports it
  **uncovered with a reason** — the type comes from an open `z.string()`, since an engine cannot
  enumerate its callers' nouns. That is a louder outcome than being out of scope, and it is the
  honest one: a real narrowed check that nothing is driving.

### Patch Changes

- Updated dependencies [e401927]
- Updated dependencies [04c61c1]
- Updated dependencies [d4c66ac]
- Updated dependencies [cabd449]
- Updated dependencies [6d71731]
- Updated dependencies [1c1f23c]
- Updated dependencies [b3c362d]
  - @substrat-run/contracts@0.88.0
  - @substrat-run/kernel@0.88.0

## 0.4.7

### Patch Changes

- Updated dependencies [b2dac1e]
  - @substrat-run/contracts@0.87.0
  - @substrat-run/kernel@0.87.0

## 0.4.6

### Patch Changes

- @substrat-run/contracts@0.86.0
- @substrat-run/kernel@0.86.0

## 0.4.5

### Patch Changes

- @substrat-run/contracts@0.85.0
- @substrat-run/kernel@0.85.0

## 0.4.4

### Patch Changes

- 892d611: Module code gets a clock, and loses the wall clock (#812).

  `OperationContext` had no way to ask what time it was, so module code reached past the
  kernel for one: 95 hand-rolled `new Date()` / `Date.now()` calls across `engines/*` and
  `demos/*`, stamping rows the host could not see. Meanwhile `contracts/ids.ts` described
  the `instant` brand as "stamped kernel-side, never caller-side" — true of events, false
  of every domain row in the repo.

  `ctx.now(): Instant` is that clock, and `boundary-lint` **R6** is what keeps it the only
  one — the same class of ban as R2's `node:*`, and shipped in `@substrat-run/boundary-lint`
  so it enforces on generated and third-party verticals too.

  **It is stable for the whole invocation.** Every call within one operation returns the
  same instant, so two rows written in one transaction cannot disagree about when they were
  written, and an event carries the same instant as the row it describes. That is a promise
  about the value, not an optimisation: it is what a frozen clock rests on. Both hosts stamp
  it once when the context is built, and route `emit`'s `occurredAt` and `requestPlatform`'s
  `requested_at` through the same value.

  **The point is what becomes testable.** The host takes a `clock` (the same seam as
  `fetch`), and `manualClock` / `frozenClock` ship from the kernel. `demos/shop` has the
  worked example: its scenario suite already "covered" hold expiry by passing
  `holdSeconds: 0`, which proves an already-expired hold is swept and nothing about expiry.
  The new `test/hold-expiry.test.ts` holds a unit for its real fifteen minutes, asserts it is
  still reserved at fourteen, and gone at sixteen — with no real time elapsed.

  R6 has a reviewable `boundary-lint-allow R6` … `boundary-lint-end R6` block, because
  unlike R5's one-time handoff there is a recurring legitimate case: a timestamp a _remote_
  clock judges. The three uses in `apps/dashboard` are a GitHub App JWT's `iat`/`exp` and
  two `capturedAt` provenance stamps in host-driving code that has no operation to borrow an
  instant from.

  Timestamps are pinned to ISO 8601 text. The issue expected drift to migrate here; on
  inspection there was none in module code — every Substrat table already stores ISO text,
  and the epoch integers are Better Auth's own schema in `demos/auth-server`, which is that
  library's storage contract rather than ours. Recorded rather than migrated.

- Updated dependencies [716a9df]
- Updated dependencies [5b7fbc0]
- Updated dependencies [892d611]
- Updated dependencies [946dd47]
  - @substrat-run/contracts@0.84.0
  - @substrat-run/kernel@0.84.0

## 0.4.3

### Patch Changes

- Updated dependencies [ca3377d]
  - @substrat-run/contracts@0.83.0
  - @substrat-run/kernel@0.83.0

## 0.4.2

### Patch Changes

- Updated dependencies [885ccf8]
- Updated dependencies [31ab573]
  - @substrat-run/contracts@0.82.0
  - @substrat-run/kernel@0.82.0

## 0.4.1

### Patch Changes

- Updated dependencies [9cfb99d]
  - @substrat-run/contracts@0.81.0
  - @substrat-run/kernel@0.81.0

## 0.4.0

### Minor Changes

- f6174fb: The error model, phase 2b: every engine refusal now says what kind of refusal it is.

  All 78 `throw new Error(…)` sites across the seven engines carry a taxonomy code —
  `not_found` for a missing entity, `conflict` for a refused state machine or a broken
  invariant, `validation_failed` for malformed input, and `internal` for the two that mean
  corrupt state rather than a caller mistake (`ledger integrity violated`, `signed protocol
has no primary signature`).

  **Not one message changed.** That is the point, and it is what let 78 sites convert
  without touching a single assertion anywhere else: the demo scenarios, the contract
  suite and every regex-matching transport still see the exact strings they saw before.
  The code rides alongside, for whoever asks.

  Why the engines went first: transports reading `code` only pays off if throws carry one,
  and before this exactly ten did. Every conflict, every not-found and every immutability
  violation in the repo was a bare `Error`, so pointing the transports at `code` would have
  found nothing and left their regex tables permanently un-deletable. Engines are also the
  highest value per edit — their throws ARE the invariants, they are the stable surface
  verticals compose against (D-28), and "the state machine refused" is exactly the class
  message-matching guesses at and frequently misses.

  Each engine also declares its own **conflict reasons** — `BOOKING_CONFLICT_REASONS`,
  `PROTOCOL_CONFLICT_REASONS`, and so on — as an `as const` union, exported alongside a
  matching type. All 45 conflict sites raise one, through a local
  `conflict(reason, message)` helper, so a mistyped slug is a compile error rather than a
  string nothing ever matches:

  ```
  conflict('resource_inactve', …)
  → error TS2345: Argument of type '"resource_inactve"' is not assignable to parameter of
    type '"already_joined" | "already_left" | … | "resource_inactive"'
  ```

  A vertical can now branch on WHY a refusal happened — `immutable_after_export` vs
  `currency_mismatch` — without importing the engine's types or matching on its prose. The
  vocabularies are deliberately coarse: thirteen reasons across protocol's twenty-three
  throw sites, one or two for the smaller engines. They are engine surface, so they evolve
  additively like everything else — new reasons may appear, existing spellings do not
  change.

  Reasons are only on `conflict`. `not_found` declares no extensions and `validation_failed`
  carries field issues instead, so neither has anywhere to put one.

  Still bare, deliberately: the ~30 kernel and adapter throws the control plane's
  `STATUS_PATTERNS` already matches (`already taken`, `illegal scope transition`, `not
active`, `unknown tenant/scope/table`). Those are next, and they are the ones that make
  those regex patterns deletable. The remaining ~237 kernel/adapter throws are genuinely
  `internal` and should stay as they are.

### Patch Changes

- Updated dependencies [83b0ca3]
  - @substrat-run/contracts@0.80.0
  - @substrat-run/kernel@0.80.0

## 0.3.6

### Patch Changes

- Updated dependencies [48ddee6]
- Updated dependencies [43d67cb]
- Updated dependencies [bb32545]
  - @substrat-run/contracts@0.79.0
  - @substrat-run/kernel@0.79.0

## 0.3.5

### Patch Changes

- Updated dependencies [d3c6d31]
  - @substrat-run/contracts@0.78.0
  - @substrat-run/kernel@0.78.0

## 0.3.4

### Patch Changes

- Updated dependencies [cbc4538]
  - @substrat-run/contracts@0.77.0
  - @substrat-run/kernel@0.77.0

## 0.3.3

### Patch Changes

- @substrat-run/contracts@0.76.0
- @substrat-run/kernel@0.76.0

## 0.3.2

### Patch Changes

- Updated dependencies [89c2113]
  - @substrat-run/kernel@0.75.0
  - @substrat-run/contracts@0.75.0

## 0.3.1

### Patch Changes

- Updated dependencies [f8bf35e]
  - @substrat-run/contracts@0.74.0
  - @substrat-run/kernel@0.74.0

## 0.3.0

### Minor Changes

- 3b8533d: **zod is now a peer dependency.** Install it alongside these packages:

  ```sh
  npm install zod@^4.4.0
  ```

  Every package here hands out zod schemas that a consumer parses with, composes
  into their own, and that `mountOperations` reads `_zod.def` off to find pinned
  literals. Two copies of zod in one tree means an object made by one is not
  recognised by the other, and the symptom — `expected a Zod schema` — points
  nowhere near the cause. A peer dependency says _use the consumer's copy_.

  The declared range is `^4.4.0` rather than the exact version this repo builds
  against: a peer range should state what the code supports, and pinning it to
  `^4.4.3` would refuse a consumer on 4.4.0 for no reason.

  **A defect this found.** `@substrat-run/contract-tests` shipped **130
  `import("zod")` references in its published `.d.ts` while declaring zod
  nowhere.** It resolved only because contracts had zod as a regular dependency,
  which hoisted a copy into view — not a dependency, a coincidence. It now declares
  it. Two more of the same class turned up when the tree shifted: packages using
  `setTimeout`/`atob`/`btoa` — globals absent from `lib: ES2023` — compiling on an
  ambient `@types/node` nobody had declared.

  That is the general rule now enforced by `pnpm lint:deps`
  (`tools/declared-deps.mjs`) in CI: **every module a package references, in its
  source or its emitted `.d.ts`, must be one it declared.** The `.d.ts` half is the
  sharp one — TypeScript writes the original specifier into declarations however
  the source imported it, so re-exporting `z` through contracts still emits
  `import("zod")` into a dependent's types.

  **Why a lint rather than pnpm's own enforcement**, measured rather than assumed:
  `autoInstallPeers` (pnpm's default) turns a peer conflict into a silent second
  copy — with contracts peer-requiring `^4.4.3` and a consumer declaring `^3.23.0`,
  pnpm reported nothing, and `zod` did not appear once in the peer report even
  under `--strict-peer-dependencies`. And pnpm's peer checking does not reach
  `workspace:` links at all. Full reasoning in `docs/architecture/dependency-policy.md`.

  Internally, shared versions now come from a pnpm `catalog:` so one version is a
  single edit. The `pnpm` settings block moved from `package.json` to
  `pnpm-workspace.yaml`, which is where pnpm 10 reads it — it had been ignored,
  with `overrides` surviving only because they were baked into the lockfile.

  Closes #742.

### Patch Changes

- Updated dependencies [3b8533d]
  - @substrat-run/contracts@0.73.0
  - @substrat-run/kernel@0.73.0

## 0.2.3

### Patch Changes

- Updated dependencies [f869541]
- Updated dependencies [f869541]
- Updated dependencies [19fb697]
- Updated dependencies [f869541]
- Updated dependencies [717600e]
- Updated dependencies [46b1cac]
- Updated dependencies [9208b4e]
  - @substrat-run/kernel@0.72.0
  - @substrat-run/contracts@0.72.0

## 0.2.2

### Patch Changes

- Updated dependencies [ce44df8]
- Updated dependencies [ce44df8]
  - @substrat-run/contracts@0.71.0
  - @substrat-run/kernel@0.71.0

## 0.2.1

### Patch Changes

- Updated dependencies [9bb7975]
  - @substrat-run/contracts@0.70.0
  - @substrat-run/kernel@0.70.0

## 0.2.0

### Minor Changes

- eddd3c5: The last three engines declare their entities. All seven now have registries.

  A vertical composing any of them can name its entity types in a checked relation
  edge, and declare an operation's `output` against a real schema instead of
  retyping the engine's shape.

  Each surfaced a different shape, which is why they were worth doing rather than
  assuming:

  **booking has TWO entities and the first parent edge INSIDE an engine.** Everywhere
  else the parent is the vertical's noun, so engine registries declare none — but a
  reservation cannot exist without the resource it reserves, and that is true in
  every vertical. `booking_participants` stays out: a join row, not an entity.

  **invites has a row-versus-published split, for privacy.** `identifier_hash` is
  stored and deliberately never published — hashing the invitee's identifier is
  pointless if the row is returned. So the registry describes the row (what the
  journal comparison checks), `invitationRow` is that, and `invitation` is the
  projection an operation may return. It is also declared `erasable`: destroying
  the hash is what unlinks an invitation from the person.

  **absence has the same split for a duller reason** — SQLite has no boolean, so the
  row stores `active` as 0/1 while `LeaveType` publishes a boolean in camelCase.
  Its ledger and requests are rows the engine owns; only the leave TYPE is
  something the platform points at.

  That is three engines in a row where the stored row and the published type differ,
  after `engine-workorder` made the same distinction. A vertical wants the published
  one for an operation's `output`, and each engine now says which is which.

### Patch Changes

- Updated dependencies [17a82ec]
  - @substrat-run/contracts@0.69.0
  - @substrat-run/kernel@0.69.0

## 0.1.3

### Patch Changes

- Updated dependencies [60789c8]
- Updated dependencies [aaf41b8]
- Updated dependencies [a05cd4d]
- Updated dependencies [b9dbda9]
- Updated dependencies [4eb532b]
  - @substrat-run/contracts@0.68.0
  - @substrat-run/kernel@0.68.0

## 0.1.2

### Patch Changes

- Updated dependencies [5601fa9]
- Updated dependencies [81a8c62]
- Updated dependencies [746a885]
- Updated dependencies [ee95fd6]
  - @substrat-run/contracts@0.67.0
  - @substrat-run/kernel@0.67.0

## 0.1.1

### Patch Changes

- Updated dependencies [954668b]
  - @substrat-run/kernel@0.66.0
  - @substrat-run/contracts@0.66.0

## 0.1.0

### Minor Changes

- 49e8ede: `engine-absence` v0 (#634): the approved-absence ledger, extracted from
  Meridian per its spec's own plan (§5/§5.1) when consumer #2 — Egeryds route
  resource planning — arrived. The engine owns the append-only entry ledger over
  an opaque subject `EntityRef` + vertical-supplied `DataSubjectId`, balance as a
  pure fold, a per-leave-type balance floor (negative floor = förskottssemester),
  the request → approve|reject → cancelled state machine as the only mint for
  `booking`/`reversal` entries, a coverage-only `availability()` read, and the
  #383 stale-request expiry schedule. Leave-type vocabulary, accrual formulas,
  weekends/red days and holiday calendars stay vertical, by design
  (`docs/engines/absence.md`; the entry ledger is deliberately
  engine-private, not a kernel primitive — D-A).

  Meridian adopts it in the same change: `0003-absence-to-engine` R5 extraction
  handoff moves `hr_absence_ledger`/`hr_leave_requests` into the engine's tables
  (subject = the `('employee', id)` ref, `data_subject_id` = the employee id the
  hr.\* spine already shreds on), the absence operations become compositions of
  the engine's in-scope exports behind the unchanged HTTP surface, and the
  `absence:*` permission keys — same strings as ever — are now declared by the
  engine. The absence events move to the engine's `absence.*` vocabulary, and
  stale-leave expiry is attributed to `{ system: '@substrat-run/engine-absence' }`.
