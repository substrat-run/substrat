# create-substrat

## 0.22.7

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.313.0`
  - `@substrat-run/contracts`: `^0.301.0`
  - `@substrat-run/dev-issuer`: `^0.18.17`
  - `@substrat-run/attachment-extractors`: `^0.2.174`
  - `@substrat-run/model-emit`: `^0.44.0`
  - `@substrat-run/cli`: `^0.115.1`

## 0.22.6

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.312.0`
  - `@substrat-run/contracts`: `^0.300.0`
  - `@substrat-run/dev-issuer`: `^0.18.16`
  - `@substrat-run/attachment-extractors`: `^0.2.173`
  - `@substrat-run/model-emit`: `^0.43.0`
  - `@substrat-run/cli`: `^0.115.0`

## 0.22.5

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.311.0`
  - `@substrat-run/contracts`: `^0.299.0`
  - `@substrat-run/dev-issuer`: `^0.18.15`
  - `@substrat-run/attachment-extractors`: `^0.2.172`
  - `@substrat-run/model-emit`: `^0.42.2`
  - `@substrat-run/cli`: `^0.114.2`

## 0.22.4

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.310.0`
  - `@substrat-run/contracts`: `^0.298.0`
  - `@substrat-run/dev-issuer`: `^0.18.14`
  - `@substrat-run/attachment-extractors`: `^0.2.171`
  - `@substrat-run/model-emit`: `^0.42.1`
  - `@substrat-run/cli`: `^0.114.1`

## 0.22.3

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.309.0`
  - `@substrat-run/contracts`: `^0.297.0`
  - `@substrat-run/boundary-lint`: `^0.12.0`
  - `@substrat-run/dev-issuer`: `^0.18.13`
  - `@substrat-run/attachment-extractors`: `^0.2.170`
  - `@substrat-run/model-emit`: `^0.42.0`
  - `@substrat-run/cli`: `^0.114.0`

## 0.22.2

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.308.0`
  - `@substrat-run/contracts`: `^0.296.0`
  - `@substrat-run/dev-issuer`: `^0.18.12`
  - `@substrat-run/attachment-extractors`: `^0.2.169`
  - `@substrat-run/model-emit`: `^0.41.7`
  - `@substrat-run/cli`: `^0.113.0`

## 0.22.1

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.307.0`
  - `@substrat-run/contracts`: `^0.295.0`
  - `@substrat-run/dev-issuer`: `^0.18.11`
  - `@substrat-run/attachment-extractors`: `^0.2.168`
  - `@substrat-run/model-emit`: `^0.41.6`
  - `@substrat-run/cli`: `^0.112.4`

## 0.22.0

### Minor Changes

- a04f543: `npm create substrat <dir> -- --template blank` writes the app with no sample: one module named after the project, one permission, one role, one entity with its table and two operations, and no engine. The default scaffold is unchanged.
- 721fb23: A sign-in that gives someone no access here ends on the host's own page (who they are signed in as, what to do) instead of back on an app page that still says "sign in"; `noAccessPage: false` opts out.
  With `unbound`, `/api/me` answers `no-access` (with `ownerSeatUnclaimed`, `ownerAddressReserved`) to a signed-in person an unclaimed owner seat did not seat, instead of `needs-setup`.
  `<sub-auth-gate>` says when the owner seat is reserved for the address the app was installed with, without naming it.
  A scaffolded project opts in to `unbound` through `src/door.ts`.

## 0.21.48

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.305.0`
  - `@substrat-run/contracts`: `^0.293.0`
  - `@substrat-run/dev-issuer`: `^0.18.9`
  - `@substrat-run/attachment-extractors`: `^0.2.166`
  - `@substrat-run/model-emit`: `^0.41.4`
  - `@substrat-run/cli`: `^0.112.2`

## 0.21.47

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.304.0`
  - `@substrat-run/contracts`: `^0.292.0`
  - `@substrat-run/dev-issuer`: `^0.18.8`
  - `@substrat-run/attachment-extractors`: `^0.2.165`
  - `@substrat-run/model-emit`: `^0.41.3`
  - `@substrat-run/cli`: `^0.112.1`

## 0.21.46

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.303.0`
  - `@substrat-run/attachment-extractors`: `^0.2.164`

## 0.21.45

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.302.0`
  - `@substrat-run/contracts`: `^0.291.0`
  - `@substrat-run/dev-issuer`: `^0.18.7`
  - `@substrat-run/attachment-extractors`: `^0.2.163`
  - `@substrat-run/model-emit`: `^0.41.2`
  - `@substrat-run/cli`: `^0.112.0`

## 0.21.44

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.301.0`
  - `@substrat-run/contracts`: `^0.290.0`
  - `@substrat-run/dev-issuer`: `^0.18.6`
  - `@substrat-run/attachment-extractors`: `^0.2.162`
  - `@substrat-run/model-emit`: `^0.41.1`
  - `@substrat-run/cli`: `^0.111.0`

## 0.21.43

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.300.0`
  - `@substrat-run/contracts`: `^0.289.0`
  - `@substrat-run/dev-issuer`: `^0.18.5`
  - `@substrat-run/attachment-extractors`: `^0.2.161`
  - `@substrat-run/model-emit`: `^0.41.0`
  - `@substrat-run/cli`: `^0.110.0`

## 0.21.42

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.299.0`
  - `@substrat-run/contracts`: `^0.288.1`
  - `@substrat-run/attachment-extractors`: `^0.2.160`
  - `@substrat-run/model-emit`: `^0.40.2`
  - `@substrat-run/cli`: `^0.109.0`

## 0.21.41

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.298.0`
  - `@substrat-run/contracts`: `^0.288.0`
  - `@substrat-run/dev-issuer`: `^0.18.4`
  - `@substrat-run/attachment-extractors`: `^0.2.159`
  - `@substrat-run/model-emit`: `^0.40.1`
  - `@substrat-run/cli`: `^0.108.1`

## 0.21.40

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.297.0`
  - `@substrat-run/contracts`: `^0.287.0`
  - `@substrat-run/dev-issuer`: `^0.18.3`
  - `@substrat-run/attachment-extractors`: `^0.2.158`
  - `@substrat-run/model-emit`: `^0.40.0`
  - `@substrat-run/cli`: `^0.108.0`

## 0.21.39

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.296.1`

## 0.21.38

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.296.0`
  - `@substrat-run/contracts`: `^0.286.0`
  - `@substrat-run/dev-issuer`: `^0.18.2`
  - `@substrat-run/attachment-extractors`: `^0.2.157`
  - `@substrat-run/model-emit`: `^0.39.4`
  - `@substrat-run/cli`: `^0.107.2`

## 0.21.37

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.295.1`

## 0.21.36

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.295.0`
  - `@substrat-run/contracts`: `^0.285.0`
  - `@substrat-run/dev-issuer`: `^0.18.1`
  - `@substrat-run/attachment-extractors`: `^0.2.156`
  - `@substrat-run/model-emit`: `^0.39.3`
  - `@substrat-run/cli`: `^0.107.1`

## 0.21.35

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.294.0`
  - `@substrat-run/attachment-extractors`: `^0.2.155`

## 0.21.34

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.293.0`
  - `@substrat-run/contracts`: `^0.284.0`
  - `@substrat-run/dev-issuer`: `^0.18.0`
  - `@substrat-run/attachment-extractors`: `^0.2.154`
  - `@substrat-run/model-emit`: `^0.39.2`
  - `@substrat-run/cli`: `^0.107.0`

## 0.21.33

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.292.0`
  - `@substrat-run/contracts`: `^0.283.0`
  - `@substrat-run/dev-issuer`: `^0.17.17`
  - `@substrat-run/attachment-extractors`: `^0.2.153`
  - `@substrat-run/model-emit`: `^0.39.1`
  - `@substrat-run/cli`: `^0.106.3`

## 0.21.32

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.291.0`
  - `@substrat-run/contracts`: `^0.282.0`
  - `@substrat-run/dev-issuer`: `^0.17.16`
  - `@substrat-run/attachment-extractors`: `^0.2.152`
  - `@substrat-run/model-emit`: `^0.39.0`
  - `@substrat-run/cli`: `^0.106.2`

## 0.21.31

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.290.0`
  - `@substrat-run/contracts`: `^0.281.0`
  - `@substrat-run/dev-issuer`: `^0.17.15`
  - `@substrat-run/attachment-extractors`: `^0.2.151`
  - `@substrat-run/model-emit`: `^0.38.1`
  - `@substrat-run/cli`: `^0.106.1`

## 0.21.30

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.289.0`
  - `@substrat-run/contracts`: `^0.280.0`
  - `@substrat-run/dev-issuer`: `^0.17.14`
  - `@substrat-run/attachment-extractors`: `^0.2.150`
  - `@substrat-run/model-emit`: `^0.38.0`
  - `@substrat-run/cli`: `^0.106.0`

## 0.21.29

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.288.0`
  - `@substrat-run/contracts`: `^0.279.0`
  - `@substrat-run/dev-issuer`: `^0.17.13`
  - `@substrat-run/attachment-extractors`: `^0.2.149`
  - `@substrat-run/model-emit`: `^0.37.0`
  - `@substrat-run/cli`: `^0.105.0`

## 0.21.28

### Patch Changes

- 8e80dec: `substrat push` and `push --check` warn about a lockfile below the app's root (an `app/package-lock.json` makes `app/` a project the root `pnpm install` never installs); a later version refuses it, and the hint for an undeclared UI now shows `"build": "vite build app"` instead of an `npm --prefix app` build.

## 0.21.27

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.286.0`
  - `@substrat-run/contracts`: `^0.277.0`
  - `@substrat-run/dev-issuer`: `^0.17.11`
  - `@substrat-run/attachment-extractors`: `^0.2.147`
  - `@substrat-run/model-emit`: `^0.35.0`
  - `@substrat-run/cli`: `^0.103.0`

## 0.21.26

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.285.0`
  - `@substrat-run/contracts`: `^0.276.0`
  - `@substrat-run/dev-issuer`: `^0.17.10`
  - `@substrat-run/attachment-extractors`: `^0.2.146`
  - `@substrat-run/model-emit`: `^0.34.12`
  - `@substrat-run/cli`: `^0.102.3`

## 0.21.25

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.284.0`
  - `@substrat-run/contracts`: `^0.275.0`
  - `@substrat-run/dev-issuer`: `^0.17.9`
  - `@substrat-run/attachment-extractors`: `^0.2.145`
  - `@substrat-run/model-emit`: `^0.34.11`
  - `@substrat-run/cli`: `^0.102.2`

## 0.21.24

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.283.1`
  - `@substrat-run/contracts`: `^0.274.2`
  - `@substrat-run/dev-issuer`: `^0.17.8`
  - `@substrat-run/model-emit`: `^0.34.10`
  - `@substrat-run/cli`: `^0.102.1`

## 0.21.23

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.283.0`
  - `@substrat-run/contracts`: `^0.274.1`
  - `@substrat-run/attachment-extractors`: `^0.2.144`
  - `@substrat-run/model-emit`: `^0.34.9`

## 0.21.22

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.282.0`
  - `@substrat-run/contracts`: `^0.274.0`
  - `@substrat-run/dev-issuer`: `^0.17.7`
  - `@substrat-run/attachment-extractors`: `^0.2.143`
  - `@substrat-run/model-emit`: `^0.34.8`
  - `@substrat-run/cli`: `^0.102.0`

## 0.21.21

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.281.0`
  - `@substrat-run/contracts`: `^0.273.1`
  - `@substrat-run/attachment-extractors`: `^0.2.142`
  - `@substrat-run/model-emit`: `^0.34.7`

## 0.21.20

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.280.0`
  - `@substrat-run/contracts`: `^0.273.0`
  - `@substrat-run/dev-issuer`: `^0.17.6`
  - `@substrat-run/attachment-extractors`: `^0.2.141`
  - `@substrat-run/model-emit`: `^0.34.6`
  - `@substrat-run/cli`: `^0.101.0`

## 0.21.19

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.279.0`
  - `@substrat-run/contracts`: `^0.272.1`
  - `@substrat-run/dev-issuer`: `^0.17.5`
  - `@substrat-run/attachment-extractors`: `^0.2.140`
  - `@substrat-run/model-emit`: `^0.34.5`

## 0.21.18

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.278.0`
  - `@substrat-run/contracts`: `^0.272.0`
  - `@substrat-run/dev-issuer`: `^0.17.4`
  - `@substrat-run/attachment-extractors`: `^0.2.139`
  - `@substrat-run/model-emit`: `^0.34.4`
  - `@substrat-run/cli`: `^0.100.4`

## 0.21.17

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.277.0`
  - `@substrat-run/contracts`: `^0.271.0`
  - `@substrat-run/dev-issuer`: `^0.17.3`
  - `@substrat-run/attachment-extractors`: `^0.2.138`
  - `@substrat-run/model-emit`: `^0.34.3`
  - `@substrat-run/cli`: `^0.100.3`

## 0.21.16

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.276.0`
  - `@substrat-run/contracts`: `^0.270.0`
  - `@substrat-run/dev-issuer`: `^0.17.2`
  - `@substrat-run/attachment-extractors`: `^0.2.137`
  - `@substrat-run/model-emit`: `^0.34.2`
  - `@substrat-run/cli`: `^0.100.2`

## 0.21.15

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.275.0`
  - `@substrat-run/contracts`: `^0.269.0`
  - `@substrat-run/dev-issuer`: `^0.17.1`
  - `@substrat-run/attachment-extractors`: `^0.2.136`
  - `@substrat-run/model-emit`: `^0.34.1`
  - `@substrat-run/cli`: `^0.100.1`

## 0.21.14

### Patch Changes

- d162fac: A new project's playbook and AGENTS.md now point an app's pages at the generated `reads` and `@substrat-run/app-client` (`useLive`, `act`), so a page stays current without polling or cache code of its own.

## 0.21.13

### Patch Changes

- a7c7fcf: The scaffold's `AGENTS.md` says that an app sends each model call's usage line to the platform in the same transaction as the answer, with an example.

## 0.21.12

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.272.0`
  - `@substrat-run/contracts`: `^0.266.0`
  - `@substrat-run/dev-issuer`: `^0.16.1`
  - `@substrat-run/attachment-extractors`: `^0.2.133`
  - `@substrat-run/model-emit`: `^0.33.1`
  - `@substrat-run/cli`: `^0.98.1`

## 0.21.11

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.271.0`
  - `@substrat-run/contracts`: `^0.265.0`
  - `@substrat-run/dev-issuer`: `^0.16.0`
  - `@substrat-run/attachment-extractors`: `^0.2.132`
  - `@substrat-run/model-emit`: `^0.33.0`
  - `@substrat-run/cli`: `^0.98.0`

## 0.21.10

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.270.0`
  - `@substrat-run/contracts`: `^0.264.0`
  - `@substrat-run/dev-issuer`: `^0.15.8`
  - `@substrat-run/attachment-extractors`: `^0.2.131`
  - `@substrat-run/model-emit`: `^0.32.0`
  - `@substrat-run/cli`: `^0.97.0`

## 0.21.9

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.269.0`
  - `@substrat-run/contracts`: `^0.263.0`
  - `@substrat-run/dev-issuer`: `^0.15.7`
  - `@substrat-run/attachment-extractors`: `^0.2.130`
  - `@substrat-run/model-emit`: `^0.31.0`
  - `@substrat-run/cli`: `^0.96.0`

## 0.21.8

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.268.0`
  - `@substrat-run/contracts`: `^0.262.0`
  - `@substrat-run/dev-issuer`: `^0.15.6`
  - `@substrat-run/attachment-extractors`: `^0.2.129`
  - `@substrat-run/model-emit`: `^0.30.4`
  - `@substrat-run/cli`: `^0.95.0`

## 0.21.7

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.267.0`
  - `@substrat-run/contracts`: `^0.261.0`
  - `@substrat-run/dev-issuer`: `^0.15.5`
  - `@substrat-run/attachment-extractors`: `^0.2.128`
  - `@substrat-run/model-emit`: `^0.30.3`
  - `@substrat-run/cli`: `^0.94.1`

## 0.21.6

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.266.0`
  - `@substrat-run/contracts`: `^0.260.0`
  - `@substrat-run/dev-issuer`: `^0.15.4`
  - `@substrat-run/attachment-extractors`: `^0.2.127`
  - `@substrat-run/model-emit`: `^0.30.2`
  - `@substrat-run/cli`: `^0.94.0`

## 0.21.5

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.265.0`
  - `@substrat-run/contracts`: `^0.259.0`
  - `@substrat-run/dev-issuer`: `^0.15.3`
  - `@substrat-run/attachment-extractors`: `^0.2.126`
  - `@substrat-run/model-emit`: `^0.30.1`
  - `@substrat-run/cli`: `^0.93.0`

## 0.21.4

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.264.0`
  - `@substrat-run/contracts`: `^0.258.0`
  - `@substrat-run/dev-issuer`: `^0.15.2`
  - `@substrat-run/attachment-extractors`: `^0.2.125`
  - `@substrat-run/model-emit`: `^0.30.0`
  - `@substrat-run/cli`: `^0.92.0`

## 0.21.3

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.263.0`
  - `@substrat-run/contracts`: `^0.257.0`
  - `@substrat-run/boundary-lint`: `^0.11.0`
  - `@substrat-run/dev-issuer`: `^0.15.1`
  - `@substrat-run/attachment-extractors`: `^0.2.124`
  - `@substrat-run/model-emit`: `^0.29.0`
  - `@substrat-run/cli`: `^0.91.0`

## 0.21.2

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.262.0`
  - `@substrat-run/contracts`: `^0.256.0`
  - `@substrat-run/dev-issuer`: `^0.15.0`
  - `@substrat-run/attachment-extractors`: `^0.2.123`
  - `@substrat-run/model-emit`: `^0.28.1`
  - `@substrat-run/cli`: `^0.90.1`

## 0.21.1

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.261.0`
  - `@substrat-run/contracts`: `^0.255.0`
  - `@substrat-run/dev-issuer`: `^0.14.11`
  - `@substrat-run/attachment-extractors`: `^0.2.122`
  - `@substrat-run/model-emit`: `^0.28.0`
  - `@substrat-run/cli`: `^0.90.0`

## 0.21.0

### Minor Changes

- d7003e9: The generated entry serves `POST /api/reads`, many of the app's own declared reads in one request. An app with a route of its own at that path moves it.

## 0.20.38

### Patch Changes

- 9cf4f3c: The playbook and AGENTS.md of a new project say to call the API through the client `substrat client` generates, instead of wrappers written by hand.

## 0.20.37

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.258.0`
  - `@substrat-run/contracts`: `^0.252.0`
  - `@substrat-run/dev-issuer`: `^0.14.8`
  - `@substrat-run/attachment-extractors`: `^0.2.119`
  - `@substrat-run/model-emit`: `^0.25.0`
  - `@substrat-run/cli`: `^0.87.1`

## 0.20.36

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.257.0`
  - `@substrat-run/contracts`: `^0.251.0`
  - `@substrat-run/dev-issuer`: `^0.14.7`
  - `@substrat-run/attachment-extractors`: `^0.2.118`
  - `@substrat-run/model-emit`: `^0.24.7`
  - `@substrat-run/cli`: `^0.87.0`

## 0.20.35

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.256.0`
  - `@substrat-run/contracts`: `^0.250.0`
  - `@substrat-run/dev-issuer`: `^0.14.6`
  - `@substrat-run/attachment-extractors`: `^0.2.117`
  - `@substrat-run/model-emit`: `^0.24.6`
  - `@substrat-run/cli`: `^0.86.3`

## 0.20.34

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.255.0`
  - `@substrat-run/contracts`: `^0.249.0`
  - `@substrat-run/dev-issuer`: `^0.14.5`
  - `@substrat-run/attachment-extractors`: `^0.2.116`
  - `@substrat-run/model-emit`: `^0.24.5`
  - `@substrat-run/cli`: `^0.86.2`

## 0.20.33

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.254.0`
  - `@substrat-run/contracts`: `^0.248.0`
  - `@substrat-run/dev-issuer`: `^0.14.4`
  - `@substrat-run/attachment-extractors`: `^0.2.115`
  - `@substrat-run/model-emit`: `^0.24.4`
  - `@substrat-run/cli`: `^0.86.1`

## 0.20.32

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.253.0`
  - `@substrat-run/contracts`: `^0.247.0`
  - `@substrat-run/dev-issuer`: `^0.14.3`
  - `@substrat-run/attachment-extractors`: `^0.2.114`
  - `@substrat-run/model-emit`: `^0.24.3`
  - `@substrat-run/cli`: `^0.86.0`

## 0.20.31

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.252.1`
  - `@substrat-run/contracts`: `^0.246.0`
  - `@substrat-run/dev-issuer`: `^0.14.2`
  - `@substrat-run/model-emit`: `^0.24.2`
  - `@substrat-run/cli`: `^0.85.2`

## 0.20.30

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.252.0`
  - `@substrat-run/contracts`: `^0.245.0`
  - `@substrat-run/dev-issuer`: `^0.14.1`
  - `@substrat-run/attachment-extractors`: `^0.2.113`
  - `@substrat-run/model-emit`: `^0.24.1`
  - `@substrat-run/cli`: `^0.85.1`

## 0.20.29

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.251.0`
  - `@substrat-run/contracts`: `^0.244.0`
  - `@substrat-run/dev-issuer`: `^0.14.0`
  - `@substrat-run/attachment-extractors`: `^0.2.112`
  - `@substrat-run/model-emit`: `^0.24.0`
  - `@substrat-run/cli`: `^0.85.0`

## 0.20.28

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.250.0`
  - `@substrat-run/contracts`: `^0.243.0`
  - `@substrat-run/dev-issuer`: `^0.13.4`
  - `@substrat-run/attachment-extractors`: `^0.2.111`
  - `@substrat-run/model-emit`: `^0.23.0`
  - `@substrat-run/cli`: `^0.84.0`

## 0.20.27

### Patch Changes

- 415e795: What a builder's tools write and say uses app and published module instead of vertical and engine (D-75): the `PERMISSIONS.md` text and the generated entry's and client's comments, `model-emit`'s refusals, `boundary-lint`'s rule messages, and the bump classifier's labels. The classifier reads a `PERMISSIONS.md` written in the earlier words as the same surface, so regenerating one ranks as prose only.

## 0.20.26

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.248.0`
  - `@substrat-run/contracts`: `^0.241.0`
  - `@substrat-run/dev-issuer`: `^0.13.2`
  - `@substrat-run/attachment-extractors`: `^0.2.109`
  - `@substrat-run/model-emit`: `^0.22.0`
  - `@substrat-run/cli`: `^0.82.0`

## 0.20.25

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.247.0`
  - `@substrat-run/contracts`: `^0.240.0`
  - `@substrat-run/dev-issuer`: `^0.13.1`
  - `@substrat-run/attachment-extractors`: `^0.2.108`
  - `@substrat-run/model-emit`: `^0.21.0`
  - `@substrat-run/cli`: `^0.81.0`

## 0.20.24

### Patch Changes

- 6c28cd1: The CLI's help and messages, the scaffold's README, help and agent rules, and both npm READMEs say app where they said vertical, and published module where they said engine (D-75). Commands, flags and package names are unchanged.

## 0.20.23

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.245.0`
  - `@substrat-run/contracts`: `^0.238.0`
  - `@substrat-run/dev-issuer`: `^0.12.0`
  - `@substrat-run/attachment-extractors`: `^0.2.106`
  - `@substrat-run/model-emit`: `^0.19.0`
  - `@substrat-run/cli`: `^0.80.0`

## 0.20.22

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.244.0`
  - `@substrat-run/contracts`: `^0.237.0`
  - `@substrat-run/dev-issuer`: `^0.11.1`
  - `@substrat-run/attachment-extractors`: `^0.2.105`
  - `@substrat-run/model-emit`: `^0.18.6`
  - `@substrat-run/cli`: `^0.79.1`

## 0.20.21

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.243.0`
  - `@substrat-run/contracts`: `^0.236.0`
  - `@substrat-run/dev-issuer`: `^0.11.0`
  - `@substrat-run/attachment-extractors`: `^0.2.104`
  - `@substrat-run/model-emit`: `^0.18.5`
  - `@substrat-run/cli`: `^0.79.0`

## 0.20.20

### Patch Changes

- 2f55e01: Share the persisted platform identity-pool key across relying parties and describe the current OIDC configuration in the starter playbook.

## 0.20.19

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.241.0`
  - `@substrat-run/contracts`: `^0.234.0`
  - `@substrat-run/dev-issuer`: `^0.10.15`
  - `@substrat-run/attachment-extractors`: `^0.2.102`
  - `@substrat-run/model-emit`: `^0.18.3`
  - `@substrat-run/cli`: `^0.77.0`

## 0.20.18

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.240.0`
  - `@substrat-run/attachment-extractors`: `^0.2.101`

## 0.20.17

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.239.0`
  - `@substrat-run/contracts`: `^0.233.0`
  - `@substrat-run/dev-issuer`: `^0.10.14`
  - `@substrat-run/attachment-extractors`: `^0.2.100`
  - `@substrat-run/model-emit`: `^0.18.2`
  - `@substrat-run/cli`: `^0.76.0`

## 0.20.16

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.238.0`
  - `@substrat-run/contracts`: `^0.232.0`
  - `@substrat-run/dev-issuer`: `^0.10.13`
  - `@substrat-run/attachment-extractors`: `^0.2.99`
  - `@substrat-run/model-emit`: `^0.18.1`
  - `@substrat-run/cli`: `^0.75.1`

## 0.20.15

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.237.0`
  - `@substrat-run/contracts`: `^0.231.0`
  - `@substrat-run/dev-issuer`: `^0.10.12`
  - `@substrat-run/attachment-extractors`: `^0.2.98`
  - `@substrat-run/model-emit`: `^0.18.0`
  - `@substrat-run/cli`: `^0.75.0`

## 0.20.14

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.236.0`
  - `@substrat-run/contracts`: `^0.230.0`
  - `@substrat-run/dev-issuer`: `^0.10.11`
  - `@substrat-run/attachment-extractors`: `^0.2.97`
  - `@substrat-run/model-emit`: `^0.17.3`
  - `@substrat-run/cli`: `^0.74.1`

## 0.20.13

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.235.0`
  - `@substrat-run/contracts`: `^0.229.0`
  - `@substrat-run/dev-issuer`: `^0.10.10`
  - `@substrat-run/attachment-extractors`: `^0.2.96`
  - `@substrat-run/model-emit`: `^0.17.2`
  - `@substrat-run/cli`: `^0.74.0`

## 0.20.12

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.234.0`
  - `@substrat-run/contracts`: `^0.228.0`
  - `@substrat-run/dev-issuer`: `^0.10.9`
  - `@substrat-run/attachment-extractors`: `^0.2.95`
  - `@substrat-run/model-emit`: `^0.17.1`
  - `@substrat-run/cli`: `^0.73.0`

## 0.20.11

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.233.0`
  - `@substrat-run/attachment-extractors`: `^0.2.94`

## 0.20.10

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.232.0`
  - `@substrat-run/attachment-extractors`: `^0.2.93`
  - `@substrat-run/cli`: `^0.72.1`

## 0.20.9

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.231.0`
  - `@substrat-run/contracts`: `^0.227.0`
  - `@substrat-run/dev-issuer`: `^0.10.8`
  - `@substrat-run/attachment-extractors`: `^0.2.92`
  - `@substrat-run/model-emit`: `^0.17.0`
  - `@substrat-run/cli`: `^0.72.0`

## 0.20.8

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.230.0`
  - `@substrat-run/contracts`: `^0.226.0`
  - `@substrat-run/dev-issuer`: `^0.10.7`
  - `@substrat-run/attachment-extractors`: `^0.2.91`
  - `@substrat-run/model-emit`: `^0.16.0`
  - `@substrat-run/cli`: `^0.71.0`

## 0.20.7

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.229.0`
  - `@substrat-run/contracts`: `^0.225.0`
  - `@substrat-run/engine-invoicing`: `^0.13.2`
  - `@substrat-run/dev-issuer`: `^0.10.6`
  - `@substrat-run/attachment-extractors`: `^0.2.90`
  - `@substrat-run/model-emit`: `^0.15.4`
  - `@substrat-run/cli`: `^0.70.0`

## 0.20.6

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.228.0`
  - `@substrat-run/attachment-extractors`: `^0.2.89`
  - `@substrat-run/cli`: `^0.69.0`

## 0.20.5

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.227.0`
  - `@substrat-run/contracts`: `^0.224.0`
  - `@substrat-run/engine-invoicing`: `^0.13.1`
  - `@substrat-run/dev-issuer`: `^0.10.5`
  - `@substrat-run/attachment-extractors`: `^0.2.88`
  - `@substrat-run/model-emit`: `^0.15.3`
  - `@substrat-run/cli`: `^0.68.1`

## 0.20.4

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.226.0`
  - `@substrat-run/contracts`: `^0.223.0`
  - `@substrat-run/dev-issuer`: `^0.10.4`
  - `@substrat-run/attachment-extractors`: `^0.2.87`
  - `@substrat-run/model-emit`: `^0.15.2`
  - `@substrat-run/cli`: `^0.68.0`

## 0.20.3

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.225.0`
  - `@substrat-run/contracts`: `^0.222.0`
  - `@substrat-run/dev-issuer`: `^0.10.3`
  - `@substrat-run/attachment-extractors`: `^0.2.86`
  - `@substrat-run/model-emit`: `^0.15.1`
  - `@substrat-run/cli`: `^0.67.1`

## 0.20.2

### Patch Changes

- 95aebd0: An app's `/api/docs` shows its event contract beside its HTTP API (#3691). `mountOperations(…, { docs: { modules } })` serves the AsyncAPI 3 document of what those modules send and receive at `/api/asyncapi.json`, behind the same sign-in as `/api/openapi.json`, and the page offers both as one Scalar reference with a switch between **HTTP API** and **Events**: channels, send and receive operations, and each message's payload schema. The kernel exports `deliveryContractOf` and `declaredPayloadsOf`, the functions the checked-in `asyncapi.json` is written with, so the served document is the same contract. The generated entry passes the modules its host registers, so an app on one gets the events section with no route or Scalar setup of its own; the scaffold's entry is re-emitted with it. An app with no event contract renders its HTTP reference alone, as before.

## 0.20.1

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.223.0`
  - `@substrat-run/contracts`: `^0.220.0`
  - `@substrat-run/dev-issuer`: `^0.10.1`
  - `@substrat-run/attachment-extractors`: `^0.2.84`
  - `@substrat-run/model-emit`: `^0.14.1`
  - `@substrat-run/cli`: `^0.66.1`

## 0.20.0

### Minor Changes

- 37a4033: The platform build refuses a release whose source declares a model, an API document or a permission surface and whose revision does not carry `model.json`, `openapi.json` or `PERMISSIONS.md`, and one that declares a permission surface and pins no `@substrat-run/model-emit` with a `PERMISSIONS.md` renderer, naming the file and the fix (D-76). A new scaffold carries `model.json` and `PERMISSIONS.md`, and a studio project pins the scaffold's model-emit.

## 0.19.0

### Minor Changes

- 3b6700b: A new project runs on a generated worker entry: `src/worker.generated.ts`, emitted from `substrat.entry` in its package.json by `substrat entry`, with `@substrat-run/model-emit` pinned as a devDependency. `POST /api/invoke` is a route of the project's own, in `src/entry-routes.ts`. The builder studio keeps laying down its generic entry, and the agent rules page describes the generated one.

## 0.18.24

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.220.0`
  - `@substrat-run/contracts`: `^0.217.0`
  - `@substrat-run/boundary-lint`: `^0.10.0`
  - `@substrat-run/dev-issuer`: `^0.9.19`
  - `@substrat-run/attachment-extractors`: `^0.2.81`

## 0.18.23

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.219.0`
  - `@substrat-run/attachment-extractors`: `^0.2.80`

## 0.18.22

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.218.0`
  - `@substrat-run/contracts`: `^0.216.0`
  - `@substrat-run/dev-issuer`: `^0.9.18`
  - `@substrat-run/attachment-extractors`: `^0.2.79`

## 0.18.21

### Patch Changes

- 508692d: `substrat dev` reaches real Workers AI through your `substrat login`: a project with `usesModels` gets a loopback relay over short-lived, workspace-scoped model access, and no Cloudflare token (#3420). The control plane issues that access and files each call on the workspace's model usage ledger; the client gains `issueModelAccess()`; the template's agent rules say so.

## 0.18.20

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.216.0`
  - `@substrat-run/attachment-extractors`: `^0.2.77`

## 0.18.19

### Patch Changes

- 5fd00d8: Engines and connectors take `@substrat-run/kernel` and `@substrat-run/contracts` as peer dependencies (`>=0.213.0 <1.0.0`) instead of their own `^0.x` copy: the vertical installs the one kernel they run in, and a kernel release no longer republishes every engine. A project scaffolded by `create-substrat` already declares both; the scaffold now pins `contracts` on its own version line.

## 0.18.18

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.214.0`
  - `@substrat-run/engine-workorder`: `^0.13.39`
  - `@substrat-run/engine-invoicing`: `^0.11.98`
  - `@substrat-run/dev-issuer`: `^0.9.16`
  - `@substrat-run/attachment-extractors`: `^0.2.75`

## 0.18.17

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.213.0`
  - `@substrat-run/engine-workorder`: `^0.13.38`
  - `@substrat-run/engine-invoicing`: `^0.11.97`
  - `@substrat-run/dev-issuer`: `^0.9.15`
  - `@substrat-run/attachment-extractors`: `^0.2.74`

## 0.18.16

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.212.0`
  - `@substrat-run/engine-workorder`: `^0.13.37`
  - `@substrat-run/engine-invoicing`: `^0.11.96`
  - `@substrat-run/dev-issuer`: `^0.9.14`
  - `@substrat-run/attachment-extractors`: `^0.2.73`

## 0.18.15

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.211.0`
  - `@substrat-run/engine-workorder`: `^0.13.36`
  - `@substrat-run/engine-invoicing`: `^0.11.95`
  - `@substrat-run/dev-issuer`: `^0.9.13`
  - `@substrat-run/attachment-extractors`: `^0.2.72`

## 0.18.14

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.210.0`
  - `@substrat-run/engine-workorder`: `^0.13.35`
  - `@substrat-run/engine-invoicing`: `^0.11.94`
  - `@substrat-run/dev-issuer`: `^0.9.12`
  - `@substrat-run/attachment-extractors`: `^0.2.71`

## 0.18.13

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.209.0`
  - `@substrat-run/engine-workorder`: `^0.13.34`
  - `@substrat-run/engine-invoicing`: `^0.11.93`
  - `@substrat-run/dev-issuer`: `^0.9.11`
  - `@substrat-run/attachment-extractors`: `^0.2.70`

## 0.18.12

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.208.0`
  - `@substrat-run/engine-workorder`: `^0.13.33`
  - `@substrat-run/engine-invoicing`: `^0.11.92`
  - `@substrat-run/dev-issuer`: `^0.9.10`
  - `@substrat-run/attachment-extractors`: `^0.2.69`

## 0.18.11

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.207.0`
  - `@substrat-run/engine-workorder`: `^0.13.32`
  - `@substrat-run/engine-invoicing`: `^0.11.91`
  - `@substrat-run/dev-issuer`: `^0.9.9`
  - `@substrat-run/attachment-extractors`: `^0.2.68`

## 0.18.10

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.206.0`
  - `@substrat-run/engine-workorder`: `^0.13.31`
  - `@substrat-run/engine-invoicing`: `^0.11.90`
  - `@substrat-run/dev-issuer`: `^0.9.8`
  - `@substrat-run/attachment-extractors`: `^0.2.67`

## 0.18.9

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.205.0`
  - `@substrat-run/engine-workorder`: `^0.13.30`
  - `@substrat-run/engine-invoicing`: `^0.11.89`
  - `@substrat-run/dev-issuer`: `^0.9.7`
  - `@substrat-run/attachment-extractors`: `^0.2.66`

## 0.18.8

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.204.0`
  - `@substrat-run/engine-workorder`: `^0.13.29`
  - `@substrat-run/engine-invoicing`: `^0.11.88`
  - `@substrat-run/dev-issuer`: `^0.9.6`
  - `@substrat-run/attachment-extractors`: `^0.2.65`

## 0.18.7

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.203.0`
  - `@substrat-run/engine-workorder`: `^0.13.28`
  - `@substrat-run/engine-invoicing`: `^0.11.87`
  - `@substrat-run/dev-issuer`: `^0.9.5`
  - `@substrat-run/attachment-extractors`: `^0.2.64`

## 0.18.6

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.202.0`
  - `@substrat-run/engine-workorder`: `^0.13.27`
  - `@substrat-run/engine-invoicing`: `^0.11.86`
  - `@substrat-run/boundary-lint`: `^0.9.2`
  - `@substrat-run/dev-issuer`: `^0.9.4`
  - `@substrat-run/attachment-extractors`: `^0.2.63`

## 0.18.5

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.201.0`
  - `@substrat-run/engine-workorder`: `^0.13.26`
  - `@substrat-run/engine-invoicing`: `^0.11.85`
  - `@substrat-run/dev-issuer`: `^0.9.3`
  - `@substrat-run/attachment-extractors`: `^0.2.62`

## 0.18.4

### Patch Changes

- 12ea0e6: vertical-host exports `refuse` and `refuseStatus`, so a vertical answers a refusal it decides itself as the same RFC 9457 problem document the host does; the connector-attachment 404 answers one too. vertical-auth's unserved `/api/auth/*` 404 and the scaffold's dev-server 401 and unknown-`/api` 404 are problem documents, with `error` beside `detail`.

## 0.18.3

### Patch Changes

- cdd061a: A `provision-tenant` request can name the requester's verified address as `instance.ownerEmail`. The new scope's owner seat then opens no first-sign-in window, and only a sign-in whose issuer verified that address claims it. A claim link still works.

  A vertical's `onProvision` hook must pass `ownerEmail` on to `setPendingOwner` and return what it answers. The provision route refuses (501) a request naming an address that the hook did not report reserved, and the platform fails such a `provision-tenant` request without activating the scope, so a vertical that cannot reserve the seat never leaves the window open on a tenant reported as created. Deleting a scope deletes the address its seat was reserved for, and a claim clears it.

  `GET /api/me` (`mountSession`) adds `ownerAddressReserved: true` to its `needs-setup` answer while the seat is reserved for an address, so an app offers a sign-in there instead of sending the owner for a claim link; the address is never in the answer. A worker that resolves its own callers uses vertical-auth's new `resolveSignedIn`, which claims a reserved seat for the verified address after `resolvePrincipal` finds nobody.

## 0.18.2

### Patch Changes

- 508fec4: create-substrat: the template's AGENTS.md says how to call a model (the platform model host, never a provider key)

## 0.18.1

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.197.1`

## 0.18.0

### Minor Changes

- 7b93798: kernel: `ScopeAttachments.openStream(id, { range })` reads one byte range, and a blob store may read it as a slice (`getRangeStream`).
  adapter-sqlite: the file store reads a byte range as a slice.
  adapter-cloudflare: R2 reads a byte range as a slice.
  vertical-host: `door.attachments(c)` is the signed-in person's files; `workerDoor({ attachments: true })` serves and removes a file at `/api/attachments/:attachmentId`, streamed and seekable; `serveAttachment` answers a file request the same way, and the link-share download now streams and answers ranges.
  create-substrat: a generated app serves its files through the door.

### Patch Changes

- 2fd76c2: contracts: download links, the read-side counterpart of upload links: the mint input, the path, and two kernel-authored events (`attachment.download-link-minted`, `attachment.download-link-revoked`).
  kernel: `ctx.attachments.mintDownloadUrl` and `revokeDownloadLink`; `ScopeHost.openDownloadLink` reads one file as the principal who minted the link, re-checking their read key on every read.
  adapter-sqlite: download links, in a new `_substrat_download_links` spine table that a copy leaves behind.
  adapter-cloudflare: download links, in a new `_substrat_download_links` spine table that a copy leaves behind.
  contract-tests: `downloadLinkContractSuite`, which both adapters run.
  vertical-host: `mountDownloadLinkRedeem` serves a download link's file, streamed and seekable, and `workerDoor({ attachments: true })` mounts it; the invocation log redacts its secret.
  control-plane-api: the platform entry re-emitted, so a pushed vertical's invocation log redacts a download link's secret.
  create-substrat: the template's comment names download links.

## 0.17.2

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.196.0`
  - `@substrat-run/engine-workorder`: `^0.13.21`
  - `@substrat-run/engine-invoicing`: `^0.11.80`
  - `@substrat-run/dev-issuer`: `^0.8.0`
  - `@substrat-run/attachment-extractors`: `^0.2.57`

## 0.17.1

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.195.0`
  - `@substrat-run/engine-workorder`: `^0.13.20`
  - `@substrat-run/engine-invoicing`: `^0.11.79`
  - `@substrat-run/dev-issuer`: `^0.7.1`
  - `@substrat-run/attachment-extractors`: `^0.2.56`

## 0.17.0

### Minor Changes

- 0dab770: A deployed vertical can hold its sample world in a seeded preview (#3108). `workerDoor({ world })` serves `/internal/seed-world` and `/internal/personas`, which seat the world's personas only in a clean-room preview; `seatWorldWith` and `personaPrincipal` seat them through the vertical's own identity directory, as the same principal on every push. A persona marked `invited` is offered but never seated. The template's sample world moves to `src/world.ts`.

## 0.16.2

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.193.0`
  - `@substrat-run/engine-workorder`: `^0.13.18`
  - `@substrat-run/engine-invoicing`: `^0.11.77`
  - `@substrat-run/dev-issuer`: `^0.6.1`
  - `@substrat-run/attachment-extractors`: `^0.2.54`

## 0.16.1

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.192.0`
  - `@substrat-run/engine-workorder`: `^0.13.17`
  - `@substrat-run/engine-invoicing`: `^0.11.76`
  - `@substrat-run/dev-issuer`: `^0.6.0`
  - `@substrat-run/attachment-extractors`: `^0.2.53`

## 0.16.0

### Minor Changes

- 86e51bd: A person a member invite names gets in on a local dev server too: `devMemberInvites` keeps a dev server's invites and admits the invitee by the address the issuer verified, through `devLogin({ admit })`, and mounts the same `/api/member-invites` routes the worker door does (now `mountMemberInvites` in vertical-auth). The template's dev server admits invited people, both entry files show how to name `invites`, and the builder wires them for a model with an invite: its skills say how, and the `member-invites` gate refuses a build that leaves the worker, the dev server or the screen unwired.

### Patch Changes

- 2bb8c5b: The builder's instructions say that withdrawing an invite needs the same permissions as making it, that widening the inviting role is a permission change, that a role holding a system-reserved key cannot be invited at, and that the local person to invite stays unlinked by the seed and is invited at their persona's address. The template's dev server comment says how.
- dd32e79: The builder's instructions say that the role that invites must hold every permission of each role it invites at, as the platform refuses an invite otherwise, and that a local cast holds one unseeded person to invite. The template's dev server says the same about its cast.

## 0.15.4

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.190.2`

## 0.15.3

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.190.1`

## 0.15.2

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.190.0`
  - `@substrat-run/engine-workorder`: `^0.13.15`
  - `@substrat-run/engine-invoicing`: `^0.11.74`
  - `@substrat-run/boundary-lint`: `^0.9.1`
  - `@substrat-run/dev-issuer`: `^0.4.3`
  - `@substrat-run/attachment-extractors`: `^0.2.51`

## 0.15.1

### Patch Changes

- dde9f11: `mountOperations` serves the OpenAPI document its `/api/docs` page renders, at `/api/openapi.json`, derived from the operations it mounts and read through `resolveStub`. The page read a root `/openapi.json` that the template and every generated app never served, and that a dev server's Vite proxy and a hosted app's worker-first routes did not reach, so the reference said the specification was unavailable. `docs: { info }` names the derived document, and `docs: { document }` serves one the app already builds.
- 4e3086b: A CSV export a spreadsheet opens as data, never as a formula.

  - `csvTable(header, rows)` and `csvCell(value)` from `@substrat-run/contracts`. A cell starting with `=`, `+`, `-`, `@`, a tab, CR or LF gets a leading `'`, then RFC 4180 quoting; a decimal string such as `-12.50` and a number are written as they are, and `null` is an empty cell.
  - `boundary-lint` rule **R13** refuses CSV cells joined by hand with `','` in module code, and names `csvTable`. A join that is not a CSV row opts out in a `boundary-lint-allow R13` … `boundary-lint-end R13` block.
  - The scaffold's `AGENTS.md` gains rule 12: a CSV is written by `csvTable`.

- c5aedc8: `devMailOutbox(host, { dataDir, actor })` writes each mail a dev server's scopes queue with `requestEmail` to `.data/outbox/<request>.eml` (or `MAIL_OUTBOX_DIR`), logs one line naming the file, and settles it with `email.sent` as the platform's drain does hosted. Spread `outbox.kick(caller)` into `getScope` to write a mail as soon as the call that queued it commits. Locally a queued invitation went nowhere and said so nowhere. The template's `src/server.ts` wires it.

## 0.15.0

### Minor Changes

- 8bbd127: `workerDoor` joins a person the first time they reach a scope, through the `join` a worker names, and then gives them every shape its `permissions` declare `bootstrap` with `holder: 'self'`, once, so a revoke stays revoked (`grantSelfShapesLocal`, `grantEntityShapeOnceIn`). A hosted owner could sign in and then not create anything. The template's worker says where a join goes.

### Patch Changes

- 2ced573: A new project pins the pnpm the platform builds with (`packageManager`). Unpinned, it took whatever pnpm was installed, and pnpm 11 stops on better-sqlite3's ignored build and holds back a release younger than its minimum age.
- 98d0703: The template's worker imports only from `src/provision.ts` (`MODULES`, `OWNER_ROLE_KEY`, `ROLES`, `permissions`, `envSpec`) and `src/routes.ts`, so a vertical built from it needs no edit there beyond naming its join.

## 0.14.0

### Minor Changes

- c31c3d6: An operation reads the caller's verified address as `ctx.verifiedEmail` (K-61), passed to `getScope` by the door. A `join` or `sign-up` that takes `email` no longer loads: upgrading such a vertical means reading `ctx.verifiedEmail` instead.
- 86f40c2: A generated app can sign people in once it is deployed. `workerDoor` in `@substrat-run/vertical-host/worker-door` owns the login round-trip, `/api/me`, the owner claim and the provisioning hooks, and hands every operation the caller's verified address. The template's worker uses it, and its `ConfigDO` store is replaced by the `IdentityDO` store `AUTH`. Member invites are not in it yet: a worker that wants them mounts `mountInviteRoutes` with its own admin gate.

## 0.13.25

### Patch Changes

- 63165c5: A generated project starts from the real project files, teaches the real login, and fails a build whose app calls a route the server never mounts. The app starter shows a refused read as a refusal. `create-substrat` exports the package.json a scaffold gets.

## 0.13.24

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.185.0`
  - `@substrat-run/engine-workorder`: `^0.13.10`
  - `@substrat-run/engine-invoicing`: `^0.11.69`
  - `@substrat-run/dev-issuer`: `^0.3.5`
  - `@substrat-run/attachment-extractors`: `^0.2.46`

## 0.13.23

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.184.0`
  - `@substrat-run/engine-workorder`: `^0.13.9`
  - `@substrat-run/engine-invoicing`: `^0.11.68`
  - `@substrat-run/dev-issuer`: `^0.3.4`
  - `@substrat-run/attachment-extractors`: `^0.2.45`

## 0.13.22

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.183.0`
  - `@substrat-run/engine-workorder`: `^0.13.8`
  - `@substrat-run/engine-invoicing`: `^0.11.67`
  - `@substrat-run/dev-issuer`: `^0.3.3`
  - `@substrat-run/attachment-extractors`: `^0.2.44`

## 0.13.21

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.182.0`
  - `@substrat-run/engine-workorder`: `^0.13.7`
  - `@substrat-run/engine-invoicing`: `^0.11.66`
  - `@substrat-run/dev-issuer`: `^0.3.2`
  - `@substrat-run/attachment-extractors`: `^0.2.43`

## 0.13.20

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.181.0`
  - `@substrat-run/engine-workorder`: `^0.13.6`
  - `@substrat-run/engine-invoicing`: `^0.11.65`
  - `@substrat-run/dev-issuer`: `^0.3.1`
  - `@substrat-run/attachment-extractors`: `^0.2.42`

## 0.13.19

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.180.0`
  - `@substrat-run/engine-workorder`: `^0.13.5`
  - `@substrat-run/engine-invoicing`: `^0.11.64`
  - `@substrat-run/dev-issuer`: `^0.3.0`
  - `@substrat-run/attachment-extractors`: `^0.2.41`

## 0.13.18

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.179.0`
  - `@substrat-run/engine-workorder`: `^0.13.4`
  - `@substrat-run/engine-invoicing`: `^0.11.63`
  - `@substrat-run/dev-issuer`: `^0.2.61`
  - `@substrat-run/attachment-extractors`: `^0.2.40`

## 0.13.17

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.178.0`
  - `@substrat-run/engine-workorder`: `^0.13.3`
  - `@substrat-run/engine-invoicing`: `^0.11.62`
  - `@substrat-run/dev-issuer`: `^0.2.60`
  - `@substrat-run/attachment-extractors`: `^0.2.39`

## 0.13.16

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.177.0`
  - `@substrat-run/engine-workorder`: `^0.13.2`
  - `@substrat-run/engine-invoicing`: `^0.11.61`
  - `@substrat-run/dev-issuer`: `^0.2.59`
  - `@substrat-run/attachment-extractors`: `^0.2.38`

## 0.13.15

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.176.0`
  - `@substrat-run/engine-workorder`: `^0.13.1`
  - `@substrat-run/engine-invoicing`: `^0.11.60`
  - `@substrat-run/dev-issuer`: `^0.2.58`
  - `@substrat-run/attachment-extractors`: `^0.2.37`

## 0.13.14

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.175.0`
  - `@substrat-run/engine-workorder`: `^0.13.0`
  - `@substrat-run/engine-invoicing`: `^0.11.59`
  - `@substrat-run/dev-issuer`: `^0.2.57`
  - `@substrat-run/attachment-extractors`: `^0.2.36`

## 0.13.13

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.174.0`
  - `@substrat-run/engine-workorder`: `^0.12.58`
  - `@substrat-run/engine-invoicing`: `^0.11.58`
  - `@substrat-run/dev-issuer`: `^0.2.56`
  - `@substrat-run/attachment-extractors`: `^0.2.35`

## 0.13.12

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.173.0`
  - `@substrat-run/engine-workorder`: `^0.12.57`
  - `@substrat-run/engine-invoicing`: `^0.11.57`
  - `@substrat-run/dev-issuer`: `^0.2.55`
  - `@substrat-run/attachment-extractors`: `^0.2.34`

## 0.13.11

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.172.0`
  - `@substrat-run/engine-workorder`: `^0.12.56`
  - `@substrat-run/engine-invoicing`: `^0.11.56`
  - `@substrat-run/dev-issuer`: `^0.2.54`
  - `@substrat-run/attachment-extractors`: `^0.2.33`

## 0.13.10

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.171.0`
  - `@substrat-run/engine-workorder`: `^0.12.55`
  - `@substrat-run/engine-invoicing`: `^0.11.55`
  - `@substrat-run/dev-issuer`: `^0.2.53`
  - `@substrat-run/attachment-extractors`: `^0.2.32`

## 0.13.9

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.170.0`
  - `@substrat-run/engine-workorder`: `^0.12.54`
  - `@substrat-run/engine-invoicing`: `^0.11.54`
  - `@substrat-run/dev-issuer`: `^0.2.52`
  - `@substrat-run/attachment-extractors`: `^0.2.31`

## 0.13.8

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.169.0`
  - `@substrat-run/engine-workorder`: `^0.12.53`
  - `@substrat-run/engine-invoicing`: `^0.11.53`
  - `@substrat-run/dev-issuer`: `^0.2.51`
  - `@substrat-run/attachment-extractors`: `^0.2.30`

## 0.13.7

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.168.0`
  - `@substrat-run/engine-workorder`: `^0.12.52`
  - `@substrat-run/engine-invoicing`: `^0.11.52`
  - `@substrat-run/dev-issuer`: `^0.2.50`
  - `@substrat-run/attachment-extractors`: `^0.2.29`

## 0.13.6

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.167.1`
  - `@substrat-run/boundary-lint`: `^0.8.2`

## 0.13.5

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.167.0`
  - `@substrat-run/engine-workorder`: `^0.12.51`
  - `@substrat-run/engine-invoicing`: `^0.11.51`
  - `@substrat-run/dev-issuer`: `^0.2.49`
  - `@substrat-run/attachment-extractors`: `^0.2.28`

## 0.13.4

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.166.0`
  - `@substrat-run/engine-workorder`: `^0.12.50`
  - `@substrat-run/engine-invoicing`: `^0.11.50`
  - `@substrat-run/dev-issuer`: `^0.2.48`
  - `@substrat-run/attachment-extractors`: `^0.2.27`

## 0.13.3

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/boundary-lint`: `^0.8.1`

## 0.13.2

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.165.0`
  - `@substrat-run/engine-workorder`: `^0.12.49`
  - `@substrat-run/engine-invoicing`: `^0.11.49`
  - `@substrat-run/dev-issuer`: `^0.2.47`
  - `@substrat-run/attachment-extractors`: `^0.2.26`

## 0.13.0

### Minor Changes

- 97865c6: The CLI works on Windows.

  - **`substrat push` builds with your project's own wrangler, and wrangler must be installed in the project.** The push used to run `npx wrangler`, which failed on Windows with `spawnSync npx ENOENT` before it built anything. Where a project had no wrangler, `npx` also silently downloaded the newest one, so a deploy's bundle depended on the day it was built. The push now resolves `wrangler` from the vertical's `node_modules` (or a parent's, for a workspace) and runs it with Node, with no shell. Paths with spaces or non-ASCII letters reach it intact on every OS. **A project without wrangler is refused with the command to add it** (`npm install --save-dev wrangler`). `npm create substrat` now adds it to a new project, together with `@cloudflare/workers-types` 5, which current wrangler requires. The build line names the version it used: `building Worker with wrangler 4.x …`. Your build command (`runtimeNeeds.build`, or `build.command`) still finds the tools your project installs, such as `vite` or `tsc`: the project's `node_modules/.bin` comes first on its PATH, as it did under `npx`, also when the CLI is installed globally. Wrangler 4 needs Node 22 or later. Yarn Plug'n'Play projects need `nodeLinker: node-modules`.
  - **`substrat login` opens the whole sign-in URL on Windows.** It went through `cmd /c start`, which cut the URL at its first `&`, and the sign-in page answered "bad cli request". It now opens the URL directly. On a machine with no browser opener (a headless Linux box without `xdg-open`), login no longer crashes; it prints the URL to visit.
  - **`substrat login` works without a terminal** (a coding agent, piped input, CI, Git Bash in its own mintty window). It used to wait for an answer that could never come, then exit 0 having saved nothing. Without a terminal it now asks nothing. The control-plane URL is `--cp`, else the one you used before, else `https://console.substrat.net/api`. With several workspaces it saves your session without picking a default and tells you how to pick one. A sign-in that completed in the browser is always saved.
  - **New: `substrat doctor [dir]`** checks that this machine and project can push: Node 22 or later, wrangler installed in the project, and, on Windows, long paths turned on. It exits 1 when a check fails. **`substrat doctor --fix`** turns Windows long paths on: Windows asks you to allow it once, and the CLI reads the setting back before it says it worked. A project's `node_modules` holds files deeper than Windows' old 260-character limit, and many programs stop there until the setting is on.
  - **`npm create substrat` offers to turn Windows long paths on** when they are off: one question, then Windows' own permission prompt. Without a terminal (a coding agent) it asks nothing and prints the `doctor --fix` command instead.
  - **Ctrl+C at any CLI question stops the command** with exit code 130. It is never read as an answer, so a `push` asked whether to pin its workspace does not go on to upload.
  - **New: `substrat login --workspace <slug>`** sets the default workspace (slug or id) without asking. An unknown one still saves the session, lists your workspaces and exits non-zero.
  - **`substrat changeset` and `substrat plan` work when the project is reached through a Windows short path** (`C:\Users\ABCDEF~1\…`). They used to fail with `cannot list ../../…`, because git names the checkout by its long path.
  - File paths the CLI prints are written with forward slashes on every OS (`src/worker.ts:12`). This covers the undeclared-outbound-host report, the Node-builtin import chain `push` refuses, and `store-driver`'s refusals.

### Patch Changes

- 170078f: A vertical declares only entitlement keys inside its own namespace (#2388): its bare slug and the keys the platform publishes for engines; a tenant-provisioner manager (one declaring `provisions`) may also declare plan SKUs that are not another vertical's slug. A push declaring any other key is refused with a 422, and a platform-granted key (`dashboard`, `builder`) is declarable by none. The install and grant paths read a registry row through the same rule, so a vertical pushed earlier grants nothing foreign while its published versions keep loading. `@substrat-run/contracts` exports `bareSlug`, `declarableEntitlementKey`, `grantableEntitlements`, `entitlementNamespaceRefusal`, `ENGINE_ENTITLEMENT_KEYS` and `PLATFORM_ENTITLEMENT_KEYS`. `npm create substrat` now gates the scaffold on its project name, which is the slug it is pushed under, instead of a fixed `bikeshop`.

  The control plane must deploy before the dashboard: the dashboard's install reads the grantable keys from the control plane's install catalog and no longer filters a pushed vertical's declared set itself.

## 0.12.13

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.163.0`
  - `@substrat-run/engine-workorder`: `^0.12.47`
  - `@substrat-run/engine-invoicing`: `^0.11.47`
  - `@substrat-run/dev-issuer`: `^0.2.45`
  - `@substrat-run/attachment-extractors`: `^0.2.24`

## 0.12.12

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.162.0`
  - `@substrat-run/engine-workorder`: `^0.12.46`
  - `@substrat-run/engine-invoicing`: `^0.11.46`
  - `@substrat-run/dev-issuer`: `^0.2.44`
  - `@substrat-run/attachment-extractors`: `^0.2.23`

## 0.12.11

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.161.0`
  - `@substrat-run/engine-workorder`: `^0.12.45`
  - `@substrat-run/engine-invoicing`: `^0.11.45`
  - `@substrat-run/dev-issuer`: `^0.2.43`
  - `@substrat-run/attachment-extractors`: `^0.2.22`

## 0.12.10

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.160.0`
  - `@substrat-run/engine-workorder`: `^0.12.44`
  - `@substrat-run/engine-invoicing`: `^0.11.44`
  - `@substrat-run/dev-issuer`: `^0.2.42`
  - `@substrat-run/attachment-extractors`: `^0.2.21`

## 0.12.9

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.159.0`
  - `@substrat-run/engine-workorder`: `^0.12.43`
  - `@substrat-run/engine-invoicing`: `^0.11.43`
  - `@substrat-run/dev-issuer`: `^0.2.41`
  - `@substrat-run/attachment-extractors`: `^0.2.20`

## 0.12.8

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.158.0`
  - `@substrat-run/engine-workorder`: `^0.12.42`
  - `@substrat-run/engine-invoicing`: `^0.11.42`
  - `@substrat-run/dev-issuer`: `^0.2.40`
  - `@substrat-run/attachment-extractors`: `^0.2.19`

## 0.12.7

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.157.0`
  - `@substrat-run/engine-workorder`: `^0.12.41`
  - `@substrat-run/engine-invoicing`: `^0.11.41`
  - `@substrat-run/dev-issuer`: `^0.2.39`
  - `@substrat-run/attachment-extractors`: `^0.2.18`

## 0.12.6

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.156.0`
  - `@substrat-run/engine-workorder`: `^0.12.40`
  - `@substrat-run/engine-invoicing`: `^0.11.40`
  - `@substrat-run/dev-issuer`: `^0.2.38`
  - `@substrat-run/attachment-extractors`: `^0.2.17`

## 0.12.5

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.155.0`
  - `@substrat-run/engine-workorder`: `^0.12.39`
  - `@substrat-run/engine-invoicing`: `^0.11.39`
  - `@substrat-run/dev-issuer`: `^0.2.37`
  - `@substrat-run/attachment-extractors`: `^0.2.16`

## 0.12.4

### Patch Changes

- 34c4455: The scaffold template, the demo verticals and the dashboard hand their scope hosts the permission surface `substrat push` reads (`permissions`), so a module registered beside that surface is refused at registration rather than judged by neither lint nor push (#2430). The todo demo's `MODULES` and `ROLES` move into `src/provision.ts` beside it; `src/seed.ts` still exports both.

## 0.12.3

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.153.0`
  - `@substrat-run/engine-workorder`: `^0.12.37`
  - `@substrat-run/engine-invoicing`: `^0.11.37`
  - `@substrat-run/dev-issuer`: `^0.2.35`
  - `@substrat-run/attachment-extractors`: `^0.2.14`

## 0.12.2

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.152.0`
  - `@substrat-run/engine-workorder`: `^0.12.36`
  - `@substrat-run/engine-invoicing`: `^0.11.36`
  - `@substrat-run/dev-issuer`: `^0.2.34`
  - `@substrat-run/attachment-extractors`: `^0.2.13`

## 0.12.1

### Patch Changes

- 55c961b: `substrat plan [dir]` shows the concept delta a design gate approves, computed from `model.json`, `openapi.json` and `PERMISSIONS.md` against the merge-base: the entities added, changed and removed with the model as a Mermaid diagram before and after, lifecycle changes with the operation that triggers each transition, the permission-diff table (key, description, roles before and after), the spec-version impact from the same classifier `substrat changeset` uses, and the decisions-log entry approving it would write. `--json` prints the delta for an agent. Nothing is written until a person approves: `substrat plan --approve <digest> --by <name> --why <reason>` appends the entry to the Decisions log of `spec/concept.md` and re-syncs it, and refuses a digest that no longer matches the delta, so an approval records what was shown. `@substrat-run/model-view` exports `entityDiagram` and `lifecycleDiagram`, the renderers behind the concept document's generated regions. The scaffold's playbook shows the concept delta at its design gate for a change to an existing model.

## 0.12.0

### Minor Changes

- 08ada82: `spec/concept.md` keeps its roles, entity model and processes true to the code. Three regions between `<!-- substrat:roles -->`, `<!-- substrat:entities -->` and `<!-- substrat:processes -->` markers are rendered from `PERMISSIONS.md` and `model.json`: a roles and permissions table, a Mermaid `erDiagram`, and a `stateDiagram-v2` per declared lifecycle. `substrat concept sync [dir]` rewrites them (the same input gives byte-identical output; `--check` writes nothing and exits 1 when the file is stale), and `@substrat-run/model-view` exports the pure `syncConcept` behind it. A new project ships a `spec/concept.md` with the markers and a decisions-log section, and its playbook tells the agent to sync after every model or permission change and to write the decisions-log entry itself.

## 0.11.9

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.149.0`
  - `@substrat-run/engine-workorder`: `^0.12.33`
  - `@substrat-run/engine-invoicing`: `^0.11.33`
  - `@substrat-run/dev-issuer`: `^0.2.31`
  - `@substrat-run/attachment-extractors`: `^0.2.10`

## 0.11.8

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.148.0`
  - `@substrat-run/engine-workorder`: `^0.12.32`
  - `@substrat-run/engine-invoicing`: `^0.11.32`
  - `@substrat-run/dev-issuer`: `^0.2.30`
  - `@substrat-run/attachment-extractors`: `^0.2.9`

## 0.11.7

### Patch Changes

- 7a1ab65: An app that keeps no owner of record (no `resolveOwner` hook) now receives what each new version declares on its existing installs. Until now its reconcile answered 501, so an install provisioned before a version that adds a peer, a schedule or a connection grant never received it, and a peer's calls stayed refused.

  The platform's reconcile and `substrat scope provision` now ask for the ownerless reconcile (`ownerless: 'seat'`). The vertical seats only the tuples its running version declares: schedule grants, peer permissions, and the connection grants the platform delivers. It also re-applies the switches the platform recorded off. It changes nothing else. It writes no owner, leaves roles, entitlements, identity links and sealing keys as they are, and reconciles no entity-grant shapes. It answers `owner: null`. `substrat scope provision` then says the owner was not re-sourced, and that a locked-out owner is not repaired by it. An app that keeps an owner of record but has none for the install still answers 409, and is retried until the record exists. An entitlements delivery does not ask for the ownerless reconcile and is refused as before. `adapter-cloudflare` adds `seatScopeLocal`, which only seats a scope already provisioned for that tenant.

  The console's "Re-run provisioning" says the same when no owner was re-sourced. The "What this app calls" panel now names the second reason a target can grant an app nothing: its install predates the version that declares the app as a peer.

## 0.11.6

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.146.0`
  - `@substrat-run/engine-workorder`: `^0.12.30`
  - `@substrat-run/engine-invoicing`: `^0.11.30`
  - `@substrat-run/boundary-lint`: `^0.7.1`
  - `@substrat-run/dev-issuer`: `^0.2.28`
  - `@substrat-run/attachment-extractors`: `^0.2.7`

## 0.11.5

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.145.0`
  - `@substrat-run/engine-workorder`: `^0.12.29`
  - `@substrat-run/engine-invoicing`: `^0.11.29`
  - `@substrat-run/dev-issuer`: `^0.2.27`
  - `@substrat-run/attachment-extractors`: `^0.2.6`

## 0.11.4

### Patch Changes

- e286f87: **Breaking:** `create` is now a derivable shape (#2157). After upgrading, `defineOperations` refuses at module load a create that matches it and declares neither `derive` nor `authored`, and the error names the operation and both remedies:

  - Declare `derive: 'create'` and delete the handler. `operationsFor` no longer asks for it and supplies the platform's.
  - Or keep the handler and declare `authored: '<what the derived create would get wrong here>'`.

  A create matches when it is served as `POST`, emits about the row by its id, answers with the entity's own `fields`, and every column of the row is filled by exactly one thing the model names:

  - the primary key, a minted ULID (so it must be a single string column);
  - the link column `<parent>_id`, from the id of the parent the check is narrowed to;
  - an input field, filling the column of its snake_case name, of the same type (string or number);
  - a declared stamp (below);
  - the column's default (`NULL` unless the table sets one), for a nullable column nothing else names: it is left out of the insert. An optional input the caller leaves out is written as `NULL`.

  The derived create checks the declared key first. With a parent, it answers `not_found` for a parent that does not exist and links the new row to the parent, so the parent's grants reach it. On an entity with a natural `key`, a row already holding that key is the answer, with no write and no event. Under a parent, that key must include the link column, or the create is not derivable. A replay answers on the write key alone, as a hand-written idempotent create does. An entity that declares `trash` or `archive` cannot pair a natural key with a derived create, because the replay would answer a row the kernel hides; that create is written by hand. Otherwise it inserts the row and emits the declared event once.

  **Behaviour change, derived `list`:** a derived page whose check is narrowed to a parent now answers `not_found` for a parent that does not exist, where it answered an empty page. The check still comes first, so a caller without the key is still `permission_denied`.

  What changes:

  - `@substrat-run/contracts`:
    - `EntityDef.stamps`, `{ column: 'createdAt' | 'createdBy' }`, names the columns a derived create fills from the call: `ctx.now()` or the calling principal. A derived update refuses a body field that writes a stamped column. Only the created pair exists, because a row is inserted once and the declaration stays true of it. An updated pair waits for the host to hold it on every write, authored ones included.
    - `defineEntities` refuses a stamp on a column that is not a field, on the primary key, or on a column that is not a string. Stamps add no migration.
    - `emitModel` renders `stamps` into `model.json`. `DERIVED_KINDS` gains `'create'`, and the plan types gain `DerivedParent` and `DerivedStamp`.
    - `emittedModel`, the schema a reader such as the control plane parses a pushed `model.json` with, is forward-compatible. A `derive` kind, a stamp kind or an extra key on a handler entry that a newer emitter wrote is carried rather than refused. Before, a closed list refused every model whose emitter was newer than the reader, so a vertical's push was a 400 until the control plane was redeployed. What the reader holds is typed `IngressModel`. `emitModel` and the `EmittedModel` type still allow only the kinds this release knows, and `defineOperations` still refuses an unknown kind at load.
  - `@substrat-run/kernel`: the derived create, with its stamps, and the parent-existence check on a derived list.
  - `@substrat-run/contract-tests`: `derivedHandlersContractSuite` covers both on both adapters.

  Nothing derives a hook around a handler: an operation that needs one more step than its shape stays authored.

- f6d671b: **Archive and trash operations are derived handlers (#119).** An entity that declares `archive: { permission }` or `trash: { permission }` no longer needs a hand-written handler for its moves or its bin. Declare the operation with `derive` and the platform writes it:

  - `derive: 'archive'` / `'unarchive'` / `'trash'` / `'restore'`: a `POST` whose input is the id alone, checked on that row (`permission: { key, entity, idFrom }`) under the key the entity declares for the move: its archive key for archive and unarchive, its trash key for trash and restore. It answers the new `entityStateOutput` schema (`{ id, state }`) and declares no `emits`, because the kernel announces the move. A `restore` declares `trashed: 'admits'`, and the other three must not.
  - `derive: 'trashed'`: the bin. A `GET` page (`paged.over`) of an entity that declares `trash`, answering its `fields`. It declares `narrows` checking exactly the trash key and no leading check, because `ctx.pageTrashed` checks the key on every row. Optional inputs are declared filters.
  - A derived `list` over an entity that declares `archive` may take one optional `view: z.enum(['active', 'archived'])` input, passed to `ctx.page`. Without it the page is the active rows.

  `@substrat-run/contracts` exports `entityStateOutput`, and `DERIVED_KINDS` grows to nine. `@substrat-run/kernel` writes the five new handlers through the existing verbs, adding no `ctx` surface. `@substrat-run/contract-tests`' derived-handler suite holds them on both adapters.

  **Compatibility.** `defineOperations` already refuses, at module load, an operation of a derivable shape that declares neither `derive` nor `authored` (#1773). The new shapes join that check. An operation that matches one exactly, including answering `entityStateOutput` itself, must now declare it. The error names the operation and the shapes it matches, for example `derivable from the model as \`archive\` or \`unarchive\``. Archive and unarchive declare the same shape, so the error offers both, and `derive`says which move it is. The widened`list`shape is gated the same way: a hand-written page over an entity that declares`archive`, whose only input beyond the declared filters is an optional `view: z.enum(['active', 'archived'])`, was not derivable before and is now refused as derivable as `list`.

  The one-word migration: add `derive: 'archive'` (or the move it is) to the declaration, delete its handler, and use `entityStateOutput` as its output. For such a page, add `derive: 'list'` and delete its handler. Or, to keep the handler, declare `authored: '<why>'`. An operation answering its own `{ id, state }` schema is not matched, and is unaffected.

## 0.11.3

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

- 88a4380: **Deprecated:** a status read from an error's sentence (part of #113). `classifyError`, and with it `mountOperations`, `mountPlatformSurface` and `problemResponse`, still answers a throw that declared no code with 403 for "permission denied", 404 for "not found" or "unknown scope", and 409 for "invalid transition" or "immutable". A later release stops reading the sentence, and such a throw will answer 400 like any other unrecognised one. Until then a match logs `vertical-host.untyped-refusal` in the vertical's own logs, naming the code that keeps the status. Each worker isolate logs a given code and first 120 characters of the sentence once (a longer sentence is logged cut to those 120, marked `… (truncated)`), and goes silent after 100 such lines; the status is unaffected either way. Declare it where you throw, with the same sentence: `substratError('not_found', …)` answers the same 404 with the same `detail`, and adds `code`.

  No status changes in this release. The scaffold's two missing-record refusals (`customer not found`, `bike not found`) now declare `not_found`. `ControlPlaneClient.assertScopeActive`'s unknown-scope refusal is still a `ControlPlaneError` with status 403, and now also declares `not_found` (new optional `ControlPlaneErrorDetail.code`, surfaced as `ControlPlaneError#code`), so a vertical rethrowing it keeps answering the 404 it answers today. Its `status` and its code disagree (403 against `not_found`) on purpose for this release, so neither reader's answer moves; the gate's other three refusals (unknown tenant, tenant or scope not active) declare no code yet.

## 0.11.2

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.142.0`
  - `@substrat-run/engine-workorder`: `^0.12.26`
  - `@substrat-run/engine-invoicing`: `^0.11.26`
  - `@substrat-run/dev-issuer`: `^0.2.24`
  - `@substrat-run/attachment-extractors`: `^0.2.3`

## 0.11.1

### Patch Changes

- 018fdec: The contract suites now accept vitest 4 and 5 as well as 3, and `defineScopeDO`'s return type now carries its env (`DurableObject<ScopeDoEnv>`). A new scaffold installs vitest 5, and `pnpm test:ui` is opened at the tokenised URL vitest prints rather than redirected to.

## 0.11.0

### Minor Changes

- 6d49012: A bootstrap entity-grant shape can declare `holder: 'grantee'` (#2083). It is for a portal-style record that names no principal and can have several people on it, such as a customer or a contact.

  - Whoever holds a live key of the shape on an entity of that type counts as given the shape there. The backfill marks those people as holders, so a key the shape gains later reaches them too. A person whose only key there was revoked is not marked.
  - The kernel enforces this: from the first reconcile that carries the declaration, `ctx.grant` refuses every key of the shape on that entity type with `permission_denied`. Only `grantEntityShape` / `grantEntityShapeLocal` can mint those keys, and other keys on the same type can still be shared. A reconcile whose registry drops the declaration lifts the refusal.
  - A tuple written before that first reconcile can't be told apart. Declaring `'grantee'` therefore marks every current holder of any key of the shape on that type, however they got it. `PERMISSIONS.md` §4 says so in the shape's row.
  - The starter template's portal grant is now a bootstrap shape with `holder: 'grantee'`. Its seed gives the shape whole on every boot and reconciles it, so a key you add to `portalPerms` reaches customers who were seeded before you added it.

### Patch Changes

- ae80b0d: `pageVisible` no longer hands a caller the position of a row it may not see (#2073). It used to return the cursor of the last row it EXAMINED, and a cursor carries its row's id and sort value, so a per-row-filtered read with `limit: 1` told a caller the id and sort value of every row the check refused. Every portal walk and the scaffold template used it.

  It now walks on past refused rows until it has `limit` visible ones or reaches the end, and mints the cursor from the last visible row of a full page. One call reads at most `VISIBLE_SCAN_BUDGET` (2 000) rows. A page that stops short of `limit`, at the end or at the budget, answers the same way: the visible rows it found and a null cursor. So a short page now ends the walk, which is `pageOf`'s rule again. The cost: a caller whose next visible row lies more than the budget past their previous one never reaches it, and is told the walk ended. A sealed continuation that carries the walk on without revealing a position is #2074.

  `pageVisible` reads in batches of `max(limit, VISIBLE_BATCH)` (64), so a sparse walk costs about `budget / 64` reads rather than one per refused row. A page may now carry each row's own cursor as `rowCursors`, aligned with `entries`, when the read is asked for it with `rowCursors: true`: `pageOf`, `countedPageOf`, `mapPage` (by index, so rows that map to equal values keep their own) and `ctx.page` on both adapters. `pageVisible` asks for them. When its page fills partway through a batch, it reads that visible row's cursor off the same response, so it survives an RPC and no concurrent write can change it. A fetch that returns no `rowCursors` ends the walk at that row with a null cursor, as a short page does. It is never read a second time. Pass the walk's params on (`{ ...input, ...p }`) and that never happens. An ordinary page is unchanged.

  `pageVisible` never returns `rowCursors`, and no external caller ever sees or sets them. `@substrat-run/vertical-host` adds one door, `wire.ts`, and every external transport goes through it: the HTTP mount (paged and whole), MCP, a peer vertical's call, the connector write-back and the exported-events read.

  - `externalInput` drops a caller's `rowCursors` flag.
  - `externalJson` is `c.json` with a `JSON.stringify` replacer that scrubs every PAGE in the result (an `entries` array and a `nextCursor` key) of its `rowCursors`, at any depth. It is one serialisation, so what is scrubbed is exactly what reaches the wire: repeated references, class instances and `toJSON` included. A `rowCursors` property on anything that is not a page, such as a domain field or an opaque record, is left as it is.
  - `externalResult` is the same scrub as a round trip, for MCP's structured content.

  Contracts exports the replacer pieces: `ROW_CURSORS_KEY`, `rowCursorsReplacer`, `serializeWithoutRowCursors` and `withoutRowCursors`. The scaffold template's hand-written `/api/invoke` route goes through the same door, so a scaffolded vertical starts with it. A vertical's own `respond` envelope is handed the result untouched, as before. `rowCursors` travel only inside a scope and over the host↔scope `invoke`.

  `pageVisible` grows two optional parts. The test may be `{ batch }`, one verdict per row for a whole batch, for a proof cheaper asked of a set. A fourth `options` argument takes `scanBudget`. `fetch` may now be async.

  `@substrat-run/contract-tests`: the `ctx.page` suite now asserts three things on every adapter. Each row's `rowCursors` entry resumes the walk right after that row, on a tied sort and on a counted page. An ordinary page carries none. A host-side `pageVisible` walk across invokes, with rows written between calls, neither leaks a refused row's position nor skips a visible row.

  `ctx.pageTrashed` is now this same walk with the declared trash key as its check, so the two cannot drift apart. `TRASH_SCAN_BUDGET` is `VISIBLE_SCAN_BUDGET`. The scaffold template's comment on its portal walk says what the walk now does.

## 0.10.16

### Patch Changes

- d62f6fb: Attachment content search now reads PDFs, reaches attachments uploaded before extraction existed, and lets a host tighten its bounds (#1575).

  - `pdfExtractor` joins `defaultAttachmentExtractors()`, so a host already constructed with them reads PDFs with no change. It reads the text each page draws, in page order, through a font's `ToUnicode` map or its encoding (WinAnsi, MacRoman, Standard, `/Differences`). It handles classic and stream cross-references, incremental updates and object streams, and falls back to scanning for objects when the cross-reference data is unusable. It decodes Flate (with PNG predictors), LZW, ASCIIHex, ASCII85 and RunLength, with no dependency. It is written for hostile input:

    - one stream decoding past 8 MiB fails the file, and all of a file's streams stop together at `maxInflatedBytes`;
    - the cross-reference chain is followed through at most 64 sections and refused when it loops, and at most 200 000 objects are declared;
    - arrays and dictionaries, the page tree, form XObjects and object streams are each depth-bounded and cycle-checked;
    - every loop is paced against the kernel's time budget.

    An encrypted PDF records `failed` with that reason, and a scanned one, which has no text layer, records `empty`.

  - **Backfill.** An attachment uploaded before its scope had extraction has no text row, so it was never searchable. The job driver (`runDueJobs`) now starts a one-shot kernel job, `attachment-text-backfill`, in every scope that holds attachments. It queues extraction for those with no text row, `ATTACHMENT_TEXT_BACKFILL_BATCH` (200) per pass. Its run row marks the scope, so the scope is never walked again, and it never runs on a request path. The kernel exports `startAttachmentTextBackfill`, `queueAttachmentTextBackfill` and `attachmentTextBackfillJob`, which both adapters use, and `kernelJobFor`, the one place a kernel job is dispatched.
  - **`attachmentTextBounds`**, a new option on `SqliteScopeHost` and `CloudflareScopeHost`. It tightens the input ceiling, the text cap or the time budget, for example for a host whose CPU limit is under the 30 s default. `resolveAttachmentTextBounds` refuses, when the host is built, a bound that is not a positive integer or that raises a default.
  - `attachmentTextContractSuite` now takes `(options?) => fixture`, with `attachmentExtractors` and `attachmentTextBounds` in the options. Its fixture also provides `forgetAttachmentText(tenantId, scopeId)`, which returns a scope to its state before extraction. The suite holds both adapters to the bounds, the backfill, the PDF fixtures and a set of hostile PDFs (`hostilePdfs()`).
  - A scaffolded project's pinned `@substrat-run/attachment-extractors` moves with this release, so its uploads read PDFs too.

## 0.10.15

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.138.0`
  - `@substrat-run/engine-workorder`: `^0.12.22`
  - `@substrat-run/engine-invoicing`: `^0.11.22`
  - `@substrat-run/dev-issuer`: `^0.2.20`
  - `@substrat-run/attachment-extractors`: `^0.1.4`

## 0.10.14

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.137.0`
  - `@substrat-run/engine-workorder`: `^0.12.21`
  - `@substrat-run/engine-invoicing`: `^0.11.21`
  - `@substrat-run/dev-issuer`: `^0.2.19`
  - `@substrat-run/attachment-extractors`: `^0.1.3`

## 0.10.13

### Patch Changes

- 3ed9e9d: Host-side exports start moving out of the kernel (part of #1978). Every existing import keeps working: the kernel still exports each one for this release, as the same binding, and marks it `@deprecated` with its new home.

  - **Header names** move to `@substrat-run/contracts`: `PLATFORM_SECRET_HEADER`, `PLATFORM_REQUEST_HEADER`, `EXPORTED_EVENTS_HEADER`, `CONNECTOR_ATTACHMENT_RECORD_HEADER`, `LIVE_MODE_HEADER` and the `LiveRefusal` type. They are importable from the package root and from a new `@substrat-run/contracts/wire-headers` subpath, which imports nothing.
  - **`@substrat-run/vertical-host`** now exports `invocationLog`, `withInvocationLog`, `invocationStampOf`, `INVOCATION_RECORD_KEY`, `readRoutedNode`, `RouterAssertionError`, `assertPlatformCall`, `PlatformCallError`, `kickFlags`, `isUpgradeRequest` and their types. Import them from there.
  - **`@substrat-run/adapter-cloudflare`** now exports the Analytics Engine connector-call recorder: `analyticsEngineConnectorCallRecorder`, `CONNECTOR_CALL_DATA_POINT_LAYOUT`, `connectorCallDataPoint` and `AnalyticsEngineDatasetLike`. The neutral recorder interface stays in the kernel.
  - **`@substrat-run/control-plane-api`** now exports `isTerminalDispatchFailure`, `isTerminalProviderError`, `providerErrorStatus` and `RETRYABLE_CLIENT_STATUSES`.
  - `invocationLevelOf` and `InvocationLevel` were already defined in `@substrat-run/contracts`. The kernel's copies of those exports are deprecated in favour of contracts.

  The scaffold template and the demos now import from the new homes. Nothing a deployed vertical sends, reads or logs changes.

- 07e5981: A new project's worker and dev seed now construct their scope host with `attachmentExtractors: defaultAttachmentExtractors()`, and `@substrat-run/attachment-extractors` joins its dependencies. An attachment uploaded to a scaffolded vertical is therefore searchable by its text (plain text, Markdown, CSV, HTML, DOCX, XLSX, PPTX) instead of being recorded as `unsupported`.

## 0.10.12

### Patch Changes

- faa5e22: A scaffolded project gets `pnpm test:ui`: the live vitest dashboard on `127.0.0.1:5290`, declared as a `tests` entry in `.claude/launch.json` so Claude Desktop's Browser pane can open it. The bare origin redirects to the UI, and the port moves with `VITEST_UI_PORT`. `@vitest/ui` joins the devDependencies.

## 0.10.11

### Patch Changes

- 4347933: The scaffold's playbook says that an `outsideText` field, like an `erasable` one, never rides an event payload, and when to mark one.

## 0.10.10

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.133.0`
  - `@substrat-run/engine-workorder`: `^0.12.17`
  - `@substrat-run/engine-invoicing`: `^0.11.17`
  - `@substrat-run/dev-issuer`: `^0.2.15`

## 0.10.9

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.132.1`
  - `@substrat-run/boundary-lint`: `^0.6.1`

## 0.10.8

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.132.0`
  - `@substrat-run/engine-workorder`: `^0.12.16`
  - `@substrat-run/engine-invoicing`: `^0.11.16`
  - `@substrat-run/dev-issuer`: `^0.2.14`

## 0.10.7

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.131.0`
  - `@substrat-run/engine-workorder`: `^0.12.15`
  - `@substrat-run/engine-invoicing`: `^0.11.15`
  - `@substrat-run/dev-issuer`: `^0.2.13`

## 0.10.6

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.130.1`

## 0.10.5

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.130.0`
  - `@substrat-run/engine-workorder`: `^0.12.14`
  - `@substrat-run/engine-invoicing`: `^0.11.14`
  - `@substrat-run/dev-issuer`: `^0.2.12`

## 0.10.4

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.129.0`
  - `@substrat-run/engine-workorder`: `^0.12.13`
  - `@substrat-run/engine-invoicing`: `^0.11.13`
  - `@substrat-run/dev-issuer`: `^0.2.11`

## 0.10.3

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.128.0`
  - `@substrat-run/engine-workorder`: `^0.12.12`
  - `@substrat-run/engine-invoicing`: `^0.11.12`
  - `@substrat-run/dev-issuer`: `^0.2.10`

## 0.10.2

### Patch Changes

- A new project now installs the package versions released alongside this one:
  - `@substrat-run/kernel` and the runtime packages versioned with it: `^0.127.0`
  - `@substrat-run/engine-workorder`: `^0.12.11`
  - `@substrat-run/engine-invoicing`: `^0.11.11`
  - `@substrat-run/dev-issuer`: `^0.2.9`

## 0.10.1

### Patch Changes

- 50d912e: `npm create substrat` installs the runtime packages at `^0.126.0` again. The previous release scaffolded a project pinned to `^0.124.0` beside an `engine-workorder` that needs `^0.126.0`, so the new project got two copies of the kernel and failed its own typecheck.

## 0.10.0

### Minor Changes

- 6fd31c2: A scaffolded project's own test suite now sees the 50-byte `LIKE`/`GLOB` pattern limit a
  Durable Object enforces, by default. `npm create substrat` writes a new `test/setup.ts` that
  imports `@substrat-run/adapter-sqlite/testing` and wires it into `vitest.config.ts`'s
  `setupFiles`, so a pattern over 50 bytes throws `LIKE or GLOB pattern too complex` locally
  instead of only failing once deployed. A new `test/sql-limits.test.ts` proves the wiring
  itself, not just the helper — it fails if `setupFiles` or `test/setup.ts` is ever removed.

## 0.9.9

### Patch Changes

- a235648: Cross-vertical events now reach hosted verticals, and arrive in seconds rather than at the next sweep (#1705).

  `@substrat-run/vertical-host`'s platform surface gains three platform-secret-gated routes: `POST /internal/exported-events` (the producer's release after a watermark), `GET /internal/import-state` (the consumer's imports and watermarks) and `POST /internal/import-events` (a batch, applied under the watermark's compare-and-set). They call three new optional `VerticalScopeHost` members: `exportedEventsLocal`, `importStateLocal` and `importEventsLocal`. A host without them answers 501, naming the redeploy.

  `@substrat-run/adapter-cloudflare` implements the three far ends. Before answering, each proves the scope was provisioned in this deployment for this tenant, and refuses `conflict` otherwise. A CP-less deployment has no directory, and an unprovisioned Durable Object would answer with a plausible empty result. The coordinator also fires the new `ScopeStubOptions.onExportedEvents` when an invoke commits an exported type.

  `@substrat-run/control-plane-api` adds `VerticalClient.exportedEvents`, `importState` and `importEvents`. A deployment that predates the routes (a 404, or its SPA shell) is a 501 that says to redeploy, so it is never an empty answer. It also adds `hostedCrossVerticalReach`, the control plane's reach for the phase. That reach decides which scopes to call from the version registry, so a fleet with no importer makes no `/internal` call. A consumer's `imports` reach the registry only from `substrat` CLI **0.34.0** on. A version pushed by an older CLI reads as importing nothing, and its scopes are not asked until it is pushed again. A version the registry cannot answer for (an unknown version, an unparseable manifest, or a scope bound to no version) keeps its scopes as candidates. They are asked once per sweep tick, never on a kick, and it is reported.

  `@substrat-run/kernel` adds `EXPORTED_EVENTS_HEADER`, `ScopeStubOptions.onExportedEvents`, and `kickFlags(setHeader)`, which returns both kick callbacks for a worker to spread into `getScope`'s options. It also adds `runCrossVerticalFrom`, which runs one producer's outgoing edges for the router kick; `registryImportCandidates`, the registry-backed narrowing; and a `{ from }` hint on `CrossVerticalReach.candidates`. `@substrat-run/adapter-sqlite` fires `onExportedEvents` too. `@substrat-run/contracts` adds `importsOfManifestJson`, which answers `none`, `imports` or `unreadable`. The adapter-cloudflare host adds `versionImports`, the unaudited registry read the narrowing uses.

  `@substrat-run/contract-tests`: a `VerticalEventsFixture` may pass a `transport` and an `afterInstall`, which is how the suite now also runs over the hosted transport on workerd.

  The scaffold's worker wires both flags with `kickFlags`, so its responses also carry `x-substrat-exported-events`. The router passes that flag on its drain kick. The control plane then asks the producer's kick coalescer, a new `CrossVerticalKickDO`, one per producer scope, built with adapter-cloudflare's new `defineKickCoalescerDO`. The coalescer runs at most one pass per `CROSS_VERTICAL_KICK_WINDOW_MS` (5 s) per producer, plus one trailing pass per burst, fleet-wide. The control plane's wrangler config gains a `v2` migration for the class. The control plane runs the phase on its scheduled sweep, with `CROSS_VERTICAL_CONSUMERS_PER_PASS` as the per-pass cap (`0` pauses).

## 0.9.8

### Patch Changes

- 44ca301: The scaffolded worker now flags a response whose operation enqueued a platform intent, so the router drains that scope within seconds instead of leaving it for the next sweep.

## 0.9.7

### Patch Changes

- cae39ed: The scaffolded `AGENTS.md` now says that the permission array handed to `defineOperations` is the same `keys` array `src/provision.ts` hands `definePermissions`, which throws at module load when the two disagree.

## 0.9.6

### Patch Changes

- f98f514: The scaffold template's route layer is derived from its operations, the way the reference verticals do it. Each operation in `src/operations.ts` declares its `http`, the two composed engines are bound with `defineEngineRoutes`, and `src/routes.ts` mounts the result with `mountOperations` — so the hand-written table and its two page helpers are gone, a paged read's `Link` walk comes with the derivation, and a `{var}` naming no input field is a compile error rather than a route that 404s.

## 0.9.5

### Patch Changes

- f67cb21: The scaffold template's permission keys are now checked against the modules it
  registers. `src/operations.ts` already declared `SHOP_PERMISSIONS` as the union a
  mistyped `permission:` fails against; `src/provision.ts` now hands the SAME array
  to `definePermissions` as `keys`, so the two descriptions cannot part company —
  a key the modules declare but the array omits, or the other way round, throws at
  module load. The array grew the four engine keys a scaffolded project's modules
  declare but no shop operation checks yet (`workorder:assign`, `workorder:report`,
  `invoicing:read`, `invoicing:export`), which is what makes the two sets equal.

## 0.9.4

### Patch Changes

- 53fb27d: The scaffolded project's `AGENTS.md` now says where the API reference is and how to get
  there. A launch entry declares a **port**, never a path, so a browser pane opens the bare
  origin and no configuration can deep-link a page beneath it — an agent has to navigate
  after the preview is up. It now knows to do that by default, and that the page to open on
  a vertical serving the Scalar reference is `/api/docs`, same-origin, so a try-it request
  runs as the principal already signed in.

## 0.9.3

### Patch Changes

- b10f0a8: The scaffold template now declares its model. `src/entities.ts` declares the bike
  shop's entities with `defineEntities`, `src/operations.ts` declares its ten
  operations with `defineOperations`, and `src/module.ts` binds its handlers to that
  declaration with `satisfies OperationImpl<…>` instead of a string-keyed `as never`
  table — so a handler that disagrees with its declaration is a compile error at the
  exact method. The three list reads (`shop/list-customers`, `shop/price-list`,
  `shop/timeline`) now answer with a page rather than the whole table, which is what
  declaring the surface forces. `src/routes.ts` forwards the page trio and projects the
  walk into a `Link` header, so every paged read the scaffold serves — the engines' list
  reads included — can be walked past its first page over HTTP.

## 0.9.2

### Patch Changes

- 3cdaec0: A scaffolded project's dev API now defaults to `:8891` instead of `:8873`. The `887x`/`527x`
  block is reserved for this monorepo's own demos, and `8873` is the shop demo's API — so a
  project created with `npm create substrat` refused to boot beside the demo it was read from.
  `PORT=…` still moves it, and the issuer default is unchanged at `:8879` (that is
  `@substrat-run/dev-issuer`'s own default, which the scaffold's `issuer` script relies on).

## 0.9.1

### Patch Changes

- bd22615: The template's `AGENTS.md` now lists `operation` and `version` among the fields
  `readHistory` returns, beside the payload, the authorization chain, the
  impersonation stamp and the PII class — and says what each field's `null` means,
  and that `version` is read from the outbox column rather than the event envelope.
- 0cd3055: A hosted vertical's schedule outcomes reach the platform's sweep record (#1232,
  closing the CP-less gap the last release named). The scope sweeper batches each
  pass's per-schedule outcomes — skips included, stamped with PASS time and the
  version whose code actually ran (`env.SUBSTRAT_VERSION_ID`) — into one
  `sweep-runs` platform intent per scope, which the control plane's drain lands in
  `_substrat_sweep_runs` with identity proven by the scope the intent lives in,
  never read from the payload. Telemetry gets its own low sub-cap on the journal
  and DROPS rather than throws when full: a pass must never fail, or starve a
  provision-sibling's slot, because its record could not be queued.

  The write is now idempotent on (intent id, unit) — a new nullable `request_id`
  column with a unique index and an ignore-on-conflict insert — so a replayed
  drain writes nothing twice, while the direct sweep path (no request id) dedupes
  nothing, as two real passes are two facts. `SweepRunInput` gains optional `at`
  (a drained batch keeps pass time; drain time would skew every freshness read)
  and `requestId`. The template's sweeper wires the version accessor; existing
  workers compile untouched — the accessor and the host method are optional, and
  a pass on a pre-widening deployment reports nothing, exactly as before.

## 0.9.0

### Minor Changes

- 92a3a98: `envSpec` is declared once, in the code (#1206). `substrat push` now reads the vertical's
  config surface off the same import it already makes for `permissions`: the entry named by
  `substrat.permissions` may re-export the manifest's spec as `envSpec`, and when it does,
  that code-side declaration — the copy the worker actually reads at runtime — is what the
  push uploads. Before this, push read only package.json `substrat.envSpec`, so a key added
  to `src/manifest.ts` alone was a key nobody could ever set: no settings-form field, no
  stored value, and the app silently serving the manifest default.

  A vertical that has not adopted the export pushes exactly as before (package.json's copy
  still ships). One that has adopted it and still carries a _drifted_ package.json copy is
  refused — with the differing keys named — rather than warned; an identical leftover copy
  passes with a note to delete it. `substrat push --check` runs the same refusal and reports
  the code-declared keys (in `--json` too), so CI catches the drift before a push does, and
  `preview create` goes through the same path. The scaffold template now declares its
  settings once, in `src/manifest.ts`, re-exported from `src/provision.ts` — the generated
  package.json carries no `envSpec` block.

## 0.8.6

### Patch Changes

- eed49a2: A symptom → fix table in `AGENTS.md`, for the failures that point somewhere other than
  their cause.

  Six of them, each of which has cost someone a day: a Zod error naming nothing you wrote
  (two copies of Zod — import `z` from `@substrat-run/contracts`), a `pkill` that takes down
  every other Substrat project on the machine, a green local run that is red in CI because
  the build output was warm, a green test suite over an app whose HTTP layer nobody drove, a
  permission still denied after the role was widened because the scope keeps the projection
  it was provisioned with, and an install that dies compiling `better-sqlite3` because an
  `onlyBuiltDependencies` entry makes pnpm run a `node-gyp rebuild` that 13.x does not need.

  The table lands in the always-on rules file, so it reaches every scaffolded project and —
  through `lint:agent-rules` — the published copy at
  [substrat.net/guide/agent-rules](https://substrat.net/guide/agent-rules) that an agent can
  read before it has scaffolded anything.

## 0.8.5

### Patch Changes

- 17eca12: The scaffold's agent documentation catches up with the platform it describes: the coverage
  map names all seven engines (`engine-absence` and `engine-metering` were missing, so an
  agent would have quoted a build estimate for leave handling and usage metering that already
  exist), the module section stops telling handlers to hand-parse their input when the
  starter's own module passes `operationInputsOf` to the host, and both `AGENTS.md` and the
  playbook now carry the rule that catching an engine error requires `ctx.atomic` — the one
  rule whose absence lets a caught failure commit the partial writes an engine's invariants
  were protecting.

## 0.8.4

### Patch Changes

- 90e46d7: The `_substrat_*` rule now names the helper for the read it allows. A scaffolded project's `AGENTS.md` — and the same page on the docs site — points at `readTimeline` / `readHistory` from `@substrat-run/kernel` instead of leaving "reads are fine" to be answered with a hand-rolled `SELECT`, and says what `readHistory`'s three nullable fields mean, since each `null` there is a fact rather than missing data.

## 0.8.3

### Patch Changes

- 744325c: The scaffold now hands the host its declared operation inputs. Every `npm create substrat`
  project starts with `operationInputs` on its `ModuleRegistration`, so a malformed call is
  refused at the scope door — before the guards, before the permission check, on every path
  in — instead of reaching a handler that reads the field raw. The template's operations
  declare their input as a Zod object and take their handler's input type from it, so the
  schema and the type are one description rather than two that can drift; the timeline
  operation's hand-parse is gone, because the host already did it.

## 0.8.2

### Patch Changes

- 0a536b7: `readRoutedNode` fails closed without a secret (#966). When a request carries
  `x-substrat-tenant`/`x-substrat-scope` headers and the worker has no `expectedSecret`
  configured, it now throws `RouterAssertionError` instead of trusting the unsigned
  assertion — a vertical deployed without its `ROUTER_SECRET` refuses routed requests (400)
  rather than serving whichever tenant the header named. The new `allowUnsigned` option is
  the explicit opt-out for an un-routed local instance behind a dev router; the scaffolded
  `worker.ts` sets it from `ALLOW_DEV_NODE` and from nothing else. The no-headers → `null`
  path is unchanged, so a standalone deploy and `ALLOW_DEV_NODE` keep working as before.

## 0.8.1

### Patch Changes

- e745b6a: The scaffold's `AGENTS.md` names `ctx.grant` / `ctx.revoke` as how an app shares a record

  An agent building a shared-list app found `CapabilityGrant` (the general capability-grant
  type in `@substrat-run/contracts` — a principal, a permission, a node, an optional entity),
  saw no revoke on it, checked that `ctx.link` edges cannot be removed, and concluded the
  only revocable per-entity primitive was org membership — so it minted two orgs per list
  and a tombstoned membership table, all in an append-only migration (#798). The primitive
  it wanted was one file away on `OperationContext`, and nothing an agent reads had ever
  named it.

  `AGENTS.md` (and its published twin, `/guide/agent-rules`) now has a section that shows
  the two-line shape — `ctx.grant(principal, perm, entityRef)` and
  `ctx.revoke(principal, perm, entityRef)` — with the three guardrails (entity-required,
  delegating, transactional), and says in the same breath why neither alternative is it: a
  `ctx.link` edge is permanent, and org membership is revocable but coarse-grained. The
  template playbook's kernel tier and seed step point at the same call and at the todo demo,
  so a scaffolded project cannot rediscover the wrong answer from either document.

## 0.8.0

### Minor Changes

- 2352a3b: Every surface answers problem+json — and the message-matching goes with it

  `/openapi.json` has said `application/problem+json` on every error response since the error
  model's first phase. Nothing served one. Seven verticals, the scaffold template and the
  control plane each hand-rolled a handler that read a status out of an error's **prose** —
  `/not found/` → 404, `/out of stock/` → 409, `/cannot edit|frozen|already/` → 409 — and
  answered `{ error: "<message>" }`. This is phase 4 of #113: the transports read the code.

  ```http
  409 Conflict
  content-type: application/problem+json
  ```

  ```json
  {
    "type": "https://substrat.net/errors/conflict",
    "title": "Conflict",
    "status": 409,
    "detail": "out of stock: SKU-14 — 2 available, 5 requested",
    "code": "conflict",
    "reason": "out_of_stock",
    "instance": "/api/op/shop/add-to-cart",
    "error": "out of stock: SKU-14 — 2 available, 5 requested"
  }
  ```

  **The patterns were not kept as a fallback; the throw sites were typed instead.** A regex
  table living beside typed throws is a table nobody maintains. So 73 raw `new Error(...)`
  across the six verticals became `substratError('conflict', …, { reason })` — the platform
  owns the code, the vertical owns the reason — and the two platform refusals every vertical
  had independently hand-matched (`unknown operation`, `operation not entitled`) are typed in
  the adapters and the kernel where they are raised. Seven `onError` handlers are one line
  each now. `problemResponse(c, err)` is exported from `@substrat-run/vertical-host` and is
  what the scaffold template ships with.

  **A body with no `code` is information.** Two failures reach a transport that the closed
  taxonomy cannot name: a throw nobody typed (answered with the caller's 400, deliberately —
  an unrecognised throw must not claim to be the platform's fault) and a status raised
  somewhere else (a downstream vertical's refusal, a Durable Object fault's 502). Those get
  RFC 9457's `about:blank` form — status, message, no code — because inventing one would put
  our vocabulary on a failure we cannot describe, and a client switching on `code` would
  match it. `problem.code` is optional in the schema for exactly that reason, and the absence
  doubles as a visible to-do list: every one marks a throw site still untyped.

  **Nothing breaks.** `error` still duplicates `detail` on every body, which is why roughly
  thirty contract-suite assertions on message text, and every SPA in the repo, went green
  untouched. It goes in phase 5, along with the last patterns; `detail` is what to read.

  Three deliberate exclusions, stated rather than hidden:

  - **`engine-booking`'s `SlotUnavailable`** publishes its own `code = 'SLOT_UNAVAILABLE'`,
    which both RallyPoint clients switch on. An engine surface evolves additively only, so
    retyping it is a dual-emit through a deprecation window — `demos/rally` answers it by
    hand and says so.
  - **`demos/auth-server`** is an OIDC issuer whose OAuth endpoints owe RFC 6749 error
    bodies, where `error` is an OAuth code rather than a message. Merging the two
    vocabularies on one surface is the OAuth work's call, not a transport sweep's.
  - **The control plane's 23 remaining patterns** cover untyped `HostAdmin` throws. The table
    names a **code** per row now instead of a status, so an entry says what the failure IS and
    the status follows from the catalog — the two can no longer disagree.

  **Statuses moved, and that is the point.** A vertical's default for anything its pattern
  list did not recognise was the caller's 400, so every domain refusal that did not happen to
  say "not found" arrived as one: `cart is empty`, `discount code expired`, `the club is
closed on 2026-08-25`, `no employment terms set`, `only a submitted expense can be decided`.
  Those are 409 now — the request was well-formed and the state refused it — and `no such
plan` / `no such credit pack` are 404, which their wording had hidden from the pattern that
  would have caught them. No client in the repo branches on those statuses (the demo SPAs
  read `{ error }`, and only Todo's reads a status at all, for 403), so this lands as a
  correction rather than a break.

  One outright fix falls out: Manyfold's public delivery read of an unpublished slug answered
  409, because `not published` sat in an app-level pattern list that meant "conflict". It is a
  404 — the entry does not exist yet.

## 0.7.3

### Patch Changes

- 925b262: The scaffold template is compiled against the workspace on every PR (#878).

  `packages/create-substrat/template` is a call site of every engine surface it imports, and
  it was the one call site the TypeScript compiler never saw. A non-additive engine change
  could therefore be correct, reviewed, merged and released — and reach `npm create substrat`
  broken — with no gate red until after publish. #811 moved `listOrders(ctx, status?)` to
  `listOrders(ctx, page)`, `lint:pins` advanced the template's pins in the same
  Version-packages PR, and `create-substrat@0.7.1` shipped a scaffold failing **all three**
  gates it ships with: 4 of 9 scenario tests, 2 type errors, 1 boundary violation.

  `tools/template-sync.mjs` materializes the template into `packages/template-check`, a
  private member that owns the `workspace:*` links, so `pnpm -r typecheck`, `pnpm -r test` and
  `node tools/boundary-lint.mjs` all reach it — no new command, no new CI step. Verified by
  renaming an engine export and watching the template's typecheck go red on the import.

  **This does not weaken #797, and does not add a `pull_request` trigger to `scaffold.yml`.**
  The two ask different questions and only one of them can run on a PR: `lint:scaffold`
  installs from the **registry** and answers "does a real npm install produce a working
  project?", which is only honest after a release. This compiles against the **workspace** and
  answers "does the template's source still match the surface we are about to ship?" Being
  ahead of npm is a pass here and a legitimate red there — #812 put `ctx.now()` in the template
  while the pins still said `^0.83.0`. #811 would have gone red in its own PR, beside the
  eleven other call sites it fixed.

  `create-substrat` changes only in that the generated `tsconfig.json` and `vitest.config.ts`
  move to `project-files.js` (added to `files`), so the check compiles the template under
  exactly the configs a scaffold gets rather than a second hand-kept copy. The scaffolder's
  output is byte-identical; the package stays dependency-free and buildless.

  **boundary-lint**: an external engine's ownership scan is narrowed to its shipped `dist`
  when it has one — what the function's own doc comment already claimed. Scanning the whole
  package directory picks up `CREATE TABLE` in text that is not a table declaration: an
  engine's test suite asserting `no CREATE TABLE for '<name>'` registers a phantom table
  called `for`, and every consumer with the word `for` in any line is then told it references
  a private table. A published install is dist-only so this never fired there; a
  workspace-linked one — a monorepo linting its own scaffold template — points at the full
  source tree, and it produced six false R5 violations immediately.

- b6e7ee4: A UI the push would never serve is refused, and the rule that prevents it moved to where
  `app/` is created (#881).

  The playbook told the agent to scaffold a UI in Step 7 and to declare it in Step 9, sixty
  lines and one **optional** step apart. A build that stopped before deploying therefore
  produced a vertical whose `app/` was real, tested, and invisible in production — and the
  failure is silent at every gate that runs before it: `pnpm test` never touches `server.ts`,
  `boundary-lint` has no opinion about static files, and `substrat push` cannot complain
  because a vertical with no UI must legitimately declare no assets.

  It reached a live vertical: `training`, a gym app with a full mobile web app under `app/`,
  deployed clean and answered 404 at its own hostname. Its `runtimeNeeds` declared `entry`,
  `needsNodeCompat`, `stores` and a five-key `envSpec` — no `build`, no `assets` — so
  `app/dist` was never built, never uploaded, and `/` fell through to a Hono 404 that looks
  exactly like an unbound hostname.

  **cli**: `assertUiIsServed` runs before the bundle is built and refuses a push whose UI
  nothing would serve, with the `runtimeNeeds.assets` recipe in the message. It fires only
  where the UI is provably unreachable — `app/index.html` present, no `assets` in either
  vocabulary, and no inlined-assets module under `src/` (the pre-#340 base64 pattern serves
  its files from the worker and correctly declares nothing). `--allow-unserved-ui` is the
  deliberate override for an `app/` the tree cannot speak for: a mock, a fixture, or one
  built and deployed elsewhere.

  **create-substrat**: the assets block now lives at the UI-scaffold point in
  `.substrat/playbook.md` — _the same change that creates `app/` declares it_ — with Step 9
  carrying a back-reference instead of a second copy that can drift, plus the two adjacent
  failures that are each silent on their own (`runWorkerFirst` missing a worker-owned prefix
  answers API calls with `index.html`; an app that bakes a base URL instead of calling its own
  origin works on the author's machine and reaches nothing from a phone). Step 9 gains a
  verification gate — a deploy is not done until `curl /` returns HTML and `curl /api/me`
  returns the worker — and a triage table separating a router 404 from a worker 404. The
  same edit is ported into the source skill, and `AGENTS.md` states the rule in one line
  because it is the always-on file and the playbook is not.

  **Not fixed here, and worth its own issue:** a scaffold freezes `.substrat/playbook.md` at
  create time and nothing updates it. `main` being right for months did not help the affected
  vertical, whose 310-line copy ends at Step 8, and will not help any vertical already
  scaffolded.

## 0.7.2

### Patch Changes

- 0d5fe04: A scaffolded project passes its own three gates again (scaffold checkpoint, #797).

  The post-release scaffold job went red on the run that published `create-substrat@0.7.1`,
  and it was right to: `npm create substrat` produced a project failing **all three** of the
  gates it ships with — 4 of 9 scenario tests, 2 type errors, 1 boundary violation. Two
  independent causes, neither of them the scaffolder's.

  **The template never followed #811 through the paging change.** `listOrders` became
  `listOrders(ctx, page): Page<WorkOrder>` — two required arguments, and a page rather than an
  array — but `portalRepairsOp` still called `listOrders(ctx)` and iterated the result, and the
  scenario asserted `toHaveLength` on what `invoicing/list` now returns as `{ entries }`. The
  portal walk is now built on `pageVisible`, which is the helper this exact shape wants:
  a permission-filtered walk must OVER-FETCH, because twenty rows read from the table can leave
  three standing after the proof walk, and the cursor must advance by the last row _examined_ or
  the rejected rows are re-examined forever. Callout and Handlebar were migrated when #811
  landed; the template is not a workspace member, so nothing in the repo compiled it and it was
  left behind.

  **`config-do.ts` was not in `DEFAULT_HARNESS`.** The R2 violation message advertises
  _"harness code (worker.ts, `_-do.ts`)"*, but the list is literal filenames — `auth-do.ts`,
`do-contract.ts`, and no `config-do.ts`. The template ships `src/config-do.ts`(the durable half
of`/internal/configure`, and a file whose own header says it is a harness store), so **every
scaffolded project was born holding a boundary-lint violation** while the message explaining it
described the file as exempt. Its `cloudflare:workers`import is the`DurableObject` base class
  workerd requires, not a reach for the ambient env that #862 added R2 to close.

  The gate itself needed no change — it caught this on the first release after the breakage
  existed, which is what it was built in #797 to do.

## 0.7.1

### Patch Changes

- 77b0c1f: R2 bans `cloudflare:workers` in module code — the ambient env is not a capability (#862).

  Every capability module code holds is meant to arrive on `ctx`, and the scope boundary was
  described as physical on that basis: `ctx.sql` is closed over one scope's storage, so no SQL
  string a module composes can reach another scope's database. That half is true. The other
  half was not enforced.

  `cloudflare:workers` exports an **ambient** `env` — `export const env: Cloudflare.Env` in
  `@cloudflare/workers-types`, confirmed by probe under the repo's own workerd test pool, which
  returned the full binding list (`SCOPE`, `CONTROL_PLANE`, …) to a module that was passed
  nothing. So one import hands module code every binding and secret the vertical's script
  declares, including its own `SCOPE` namespace:

  ```ts
  import { env } from "cloudflare:workers";
  env.SCOPE.get(env.SCOPE.idFromName(someOtherScopeId)); // another tenant's scope
  ```

  That is the one import that turns the scope boundary from physical into advisory, and it is
  sharper for engines than for verticals: an installed engine — the layer whose whole job is
  owning invariants — could reach every scope of the vertical that composed it.

  It belongs to R2 rather than a new rule for the reason `node:*` does: a capability the host
  owns and injects, imported behind the host's back. Numbering is untouched, so #786's
  `catch`-outside-`ctx.atomic` rule keeps R7.

  Harness code is exempt exactly as it is for `node:*` — `worker.ts` and `*-do.ts` are where
  `DurableObject` legitimately comes from, and every such file in this repo stays green
  (`boundary-lint: all layer rules hold`).

  **This is a lint, and lint is not containment.** It runs in this repo's CI and in a
  vertical's own, not on the hosted push path, so for third-party code it raises the floor
  rather than closing the hole. Whether the layer rules should run platform-side at
  push/admit — over the built bundle, where obfuscation is harder — is the open question this
  change does not answer.

- 2580eb3: One name for the design document: `spec/concept.md`.

  The playbook told a scaffolded project to write `DESIGN.md` in the project root, while every
  demo, the docs site, the builder studio and `CLAUDE.md` called the same artifact
  `spec/concept.md`. Two names for one file — and the root/`spec` split put it in a different
  directory from `spec/model.ts`, which is that same design one rung more concrete.

  `spec/concept.md` wins because it is the name everything mechanical already keys on:
  `apps/builder/src/phase.ts` detects the interview phase by its absence and
  `interviewWriteGuard` refuses every non-`spec/**` write until it exists; the eval fixtures
  and `tools/model-diff.mts` name it; D-56 encodes it as a phase-ladder fact. `DESIGN.md`
  appeared only in prose instructions, never in code.

  The old rationale — `DESIGN.md` for a standalone project, `spec/concept.md` inside the
  monorepo — was already false when it was written: the builder generates standalone projects
  and writes `spec/concept.md` into them.

  So the three artifacts now read the same everywhere, one role each:

  | artifact          | says                 | written by                 |
  | ----------------- | -------------------- | -------------------------- |
  | `spec/concept.md` | what the business is | human, approved            |
  | `spec/model.ts`   | what exists          | human-approved, AI-drafted |
  | `src/`            | how it behaves       | AI, gated                  |

  **No `spec/` ships in the template, on purpose.** A pre-made `concept.md` would mark the
  interview as already done — exactly the fact the phase ladder reads — so the agent creates
  the directory when it writes the file at Step 3.

## 0.7.0

### Minor Changes

- 8b9f234: The scaffold's deployed surface is the one you developed against, and it can receive
  config (#799).

  **Two entrypoints, two APIs.** `server.ts` mounted ~20 named REST routes; `worker.ts` —
  the one that actually deploys — mounted `/api/me` and `POST /api/invoke`. Nothing was
  wrong with either alone. What was wrong is that a scaffolded project's local surface was
  not its deployed surface, and nothing said so until deploy: build a UI against the dev
  routes, ship it, and it talks to an API that isn't there. The failure is silent in the
  direction that matters, arriving after the route names are load-bearing.

  The fix already existed in the repo. `src/routes.ts` is now one route table with a
  `mountApi(app, resolveStub)`, and both entrypoints mount it — callout's shape, and its
  stronger claim: the SAME vertical surface runs on both adapters, so the two cannot drift.
  Each entrypoint keeps only what is genuinely its own — building a host, resolving a
  caller, and its one auth-shaped route. `/api/cast` (the dev persona picker) and `/api/me`
  stay split on purpose; that asymmetry is how a client tells a dev server from a
  deployment, and it is now written down rather than incidental. `/api/invoke` moved into
  the shared table: it is the useful generic escape hatch and read as a Cloudflare-only
  affordance.

  **One error vocabulary.** The table's `onError` is built on `classifyError`
  (`@substrat-run/vertical-host`) — the same function `mountPlatformSurface` uses. This
  matters more than it looks: Hono keeps only the last-registered `onError`, so in the
  worker the platform's envelope replaces the table's. That is safe precisely because both
  classify through one function. It also retires the starter's hand-rolled
  `/invalid transition|immutable|already/` regex in favour of the #113 taxonomy, so a
  refusal that declares what it is outranks a guess about its prose.

  **`onConfigure`, the seam that was missing.** The template passed six hooks to
  `mountPlatformSurface` and not this one, so a scaffolded vertical answered **501** to
  per-instance config for its whole life. Concretely: the dashboard delivers a scope's
  Identity choice (the `substrat:auth` entry) over exactly that route, so saving an issuer
  in Settings landed in the account's record and never reached the running app. The
  dashboard was honest about it (`delivered: false`) — but the remedy is a new version
  pushed and promoted, and nobody knows they need one until they are standing at the wall.
  It also taught at least one agent that the platform was stricter than it is: finding no
  delivery seam in its own worker, it concluded OIDC wiring was create-time and permanent.

  Deliveries now land in `src/config-do.ts`, a per-tenant DO whose `scope_config` table
  matches `@substrat-run/vertical-auth`'s `IdentityDO` exactly — so a project that later
  adopts vertical-auth for real logins swaps the binding and keeps its rows. They are read
  back through `resolveScopedEnvSpec`, which is the half that keeps the hook from being
  write-only: an `envSpec` default rides as a worker binding shared by every install of one
  serving script, so reading `env.FOO` directly always yields the shared default no matter
  what a tenant saved. A declared `SHOP_NAME` (manifest + `substrat.envSpec`) makes that
  demonstrable rather than theoretical.

  The starter still ships no auth — the seam is deliberate — so `substrat:auth` is stored,
  typed and surfaced rather than acted on. What changes is the failure: a 401 now names the
  situation instead of being bare, because "an issuer is configured and every request is
  still 401" is the case that reads as a platform bug and isn't.

  **Found while verifying, and worth recording.** `export const AUTH_CONFIG_KEY` on
  `worker.ts` made workerd refuse to boot — every named export of the entry module must be a
  handler or a Durable Object class. `tsc` was clean and all nine scenario tests passed. The
  constant moved to `config-do.ts`. That is the same defect class this changeset fixes,
  reproduced on the fix for it, and it is what #797 exists to catch: the template is not a
  workspace member, so no repo gate builds the artifact we hand users. Verification was a
  real scaffold — `npm install` from the registry, both hosts driven over HTTP.

## 0.6.4

### Patch Changes

- 87ec6f2: Every published package now actually ships its license text.

  `LICENSING.md` has always opened by claiming each package "ships the full text in its
  tarball." Eight of them did not: `adapter-cloudflare`, `control-plane-api`,
  `vertical-auth`, `oidc-rp`, `psl`, `boundary-lint`, `model-emit` and `create-substrat`
  declared a license in `package.json` and shipped no `LICENSE` file. npm auto-includes
  `LICENSE*` when present — none was present, so nothing was included.

  That is worth a version bump rather than a docs fix, because a tarball is where the
  claim is either true or false, and `adapter-cloudflare` is the load-bearing case: §5.7
  makes the Cloudflare adapter half of the two-adapter rule that keeps the escrow story
  literally true, and AGPL is what stops a hosted derivative of it from staying closed.
  An AGPL package distributed without its license text is the weakest possible version of
  that. The texts are the stock unmodified AGPL-3.0 and Apache-2.0, byte-identical to the
  copies already in `kernel` and `contracts`.

  No code changes.

## 0.6.3

### Patch Changes

- c40449d: The scaffold ships against the packages we actually publish, and can no longer drift.

  `index.js` pinned `^0.71.0` and `^0.4.3` while we shipped 0.75.0 and 0.6.2. On 0.x a
  caret locks the minor, so those ranges never drifted forward — every project scaffolded
  for four minors got old packages, and the session hook then pointed each one at
  `llms-0.71.0.txt`, a docs slice that 404s.

  The pins going stale is what hid the real damage. Frozen there, the template kept
  testing green against packages nobody runs, while two surfaces moved underneath it:

  - **`engine-invoicing`** split document-level provenance from per-line (#328).
    `source_type`/`source_id` used to carry the delivery; now `document_type`/`document_id`
    do, and `source_*` carries `time`/`material` and is nullable. The scenario test still
    asserted the old meaning, and now asserts both levels.
  - **`vertical-host`** types `onProvision`/`onDeleteScope` as `Promise<void>`. The worker
    passed the sweeper's roster calls straight through, which return a count — so the
    scaffold did not typecheck. They await and discard now.

  Both are additive changes the template simply never followed, and nothing would have
  said so: `packages/create-substrat/template` is not a workspace member, so its tests and
  typecheck never ran in CI.

  The pins are now emitted from each package's own version by `pnpm lint:pins`, checked in
  CI, and written by `version-packages` so a bump and its pins land in the same PR. The
  tool also asserts the seven runtime packages really do share one version, because
  `SUBSTRAT` being a single range for all of them is only correct while that holds.

  A gate on the numbers still says nothing about whether the template _compiles_ against
  them — that needs the scaffold built and tested against published packages, which is a
  separate job and not yet in CI.

## 0.6.2

### Patch Changes

- 7ef5106: The SessionStart hook now knows whether it is the project's copy or the plugin's.

  The Substrat agent plugin (#753) reaches the projects the scaffold never did — someone who
  opens an agent on a directory we did not generate — and it ships this same hook, because a
  script is the one thing an adapter cannot route to: it has to be somewhere the client can
  execute. That matters most for a project scaffolded before the hook existed, which today is
  nearly all of them.

  Two copies of a hook that both fire would announce the project twice, so the script now asks
  where it is running from. The project's copy always wins: it ships beside the playbook it
  points at, so it is the one that matches what is actually checked out. The plugin's exits
  silently whenever the project owns one.

  Asked positionally rather than through a flag, deliberately — the two copies must stay
  byte-identical for `pnpm lint:plugin --check` to have anything to compare, and a copy that is
  invoked differently is a copy that can be edited differently.

## 0.6.1

### Patch Changes

- 2fe7ae4: The design interview now decides the auth seam, and the deploy step tells the truth
  about assets and versioning.

  Three corrections to the build flow, all of them things a vertical got wrong _after_
  the design was approved, which is the expensive place to find out.

  **Auth.** The playbook offered to "wire a real login" with a credential-store pattern
  the reference verticals no longer use. The vertical is a pure OIDC relying party:
  a separate issuer, `@substrat-run/vertical-auth`, `IdentityDO` bound as a third DO
  store, `substrat:auth` config read per scope. The trap worth stating at design time is
  that the dashboard wires identity **only at app creation** — an install made without
  that choice stays unwired forever, and a worker whose `authenticatedPrincipal` returns
  null answers 401 to everything, however many auth servers the team has.

  **Assets.** A SPA is declared in `runtimeNeeds.assets` and served from the edge
  without invoking the worker. Base64-inlining a built `app/dist` into a generated
  worker module costs ~+33 % script size and a worker invocation per image.

  **Versioning.** `substrat push` defaults to the registry's highest semver,
  patch-bumped — `package.json`'s version is only a seed for the first push of a new
  slug. Left alone, the registry and `package.json` drift apart within a few deploys, so
  the release script lets changesets own the version and passes it with `--version`,
  read via `node -p` _after_ `changeset version` has rewritten the file (not
  `$npm_package_version`, which was captured before it).

## 0.6.0

### Minor Changes

- 1913e2d: A scaffolded vertical ships `.claude/launch.json`, so Claude Desktop starts its dev server,
  opens it in the Browser pane, and verifies its own changes there (#752).

  The dev topology is declared in the neutral `substrat.devServers` block of `package.json` —
  the block `substrat push` and the SessionStart hook already read — and the client file is
  emitted from it, because an adapter may trigger but may not _hold_ substance
  (design/agent-surface.md §3). A declaration names the env var that moves a port and the file
  that binds it; the number itself is read out of that file, so the launch file cannot drift
  from the server it starts.

  This matters most for the part tests cannot reach: a scenario test composes the host
  directly and never boots `src/server.ts`, so the HTTP layer is exactly what an agent needs a
  browser to check.

## 0.5.0

### Minor Changes

- dfcb6ad: A scaffolded vertical now announces itself to an agent at session start, and pins
  the docs it should read to the kernel version actually installed.

  The smooth part of a framework's agent integration is that the user never has to
  remember the framework _has_ one. `.substrat/hooks/session-start.mjs` runs when an
  agent session opens and hands it what it would otherwise have to discover: that this
  is a Substrat vertical, that the always-on rules are in `AGENTS.md` and the build
  flow in `.substrat/playbook.md`, and — the reason this exists — the URL of the docs
  slice describing **this project's** kernel.

  Substrat is 0.x and interfaces change without notice, so an agent working from pages
  it cached two minors ago is the expensive failure: confident, plausible, wrong.
  `llms.txt` is published at a version-pinned URL so the hook can point at the matching
  slice, and a 404 there is the mechanical signal that the docs have moved on. The hook
  also records which version it last announced, so the session after an upgrade opens
  with the kernel jump stated rather than discovered.

  The script lives in `.substrat/` — the tool-neutral home, beside `playbook.md` — and
  `.claude/settings.json` is a three-line adapter that runs it. Any other client that
  grows a session hook binds the same way.

  It is silent unless `package.json` has a `substrat` block (the same block
  `substrat push` reads — no sentinel file to invent), makes no network request, and
  never fails a session: any unexpected error exits quietly. Opt out entirely with
  `.substrat/no-session-context`.

## 0.4.2

### Patch Changes

- c0ca4d8: Fix the dependency pins — a scaffolded project could not install.

  `index.js` carried one `ENGINES` constant, `^0.3.37`, for every engine. Engines do
  not share a version line: `engine-workorder` had moved to 0.4.x and
  `engine-invoicing` to 0.6.x, and a caret range on a 0.x version pins the minor. So
  `npm create substrat my-app && pnpm install` resolved _nothing_ for either engine
  and failed at the first command in the getting-started guide.

  One pin per engine now, with the reason in a comment, so the next engine minor
  breaks one line instead of all of them. `SUBSTRAT` moves to `^0.71.0` and
  `BOUNDARY_LINT` to `^0.0.7` at the same time — both were pointing at releases
  several months old.

  Found while rewriting the getting-started page against what the scaffolder
  actually does. A template's pins are the one thing no test in this repo exercises:
  CI installs from the workspace, so the published ranges are only ever resolved by
  a stranger.

## 0.4.1

### Patch Changes

- 6ac51d1: docs: every package has a README, and the one on npm stops lying about the initializer

  `create-substrat`'s published README said "The initializer is not released yet. This package
  prints a pointer to the docs and exits. It does not scaffold anything." That has been false
  since the template landed — `index.js` copies the full template tree and generates
  `package.json`, `tsconfig.json`, `vitest.config.ts`, `.gitignore` and a project README. The
  text on npm was telling readers the entry point to Substrat doesn't work. It also instructed
  `pnpm add … zod`, contradicting the rule the same package's generated `package.json` comment
  states — Zod schemas don't compose across copies, so `z` comes from `@substrat-run/contracts`
  and zod is never installed directly.

  - **Every package now has a README**, including the three that were public on npm without one
    (`vertical-auth`, `oidc-rp`, `psl`) and the monorepo-internal `engine-test-kit` and `ui`.
  - **Every README links substrat.net** — `boundary-lint`, `vertical-host`, `engine-invites` and
    `connector-scrive` each gained the documentation pointer in the shape its README already
    used.
  - **The docs site covers the package list**: new `/reference/vertical-auth`, `/reference/psl`
    and `/reference/create-substrat` pages, all three in the sidebar.

  README-only for the packages listed here; a patch is what carries the corrected text to npm.
  `vertical-host`'s README changed too but is deliberately not bumped — it is in the `fixed`
  group, and a documentation link is not worth a seven-package lockstep release. It ships with
  that group's next version.

## 0.4.0

### Minor Changes

- 0061325: chore(deps): one better-sqlite3, and it is 13.0.3

  The workspace had drifted onto three copies — `^13.0.3` in adapter-sqlite, `^13.0.2` in
  manyfold, `^12.0.0` in ten other packages — which is how `pnpm install` started failing.

  v13 changed its packaging: it **dropped its install script** and now ships prebuilt binaries
  for all eight platform targets inside the tarball, declaring `"gypfile": false`. It still
  ships a `binding.gyp`, and pnpm applies npm's legacy rule — _binding.gyp present + no install
  script ⇒ `node-gyp rebuild`_ — ignoring that opt-out. With `better-sqlite3` on the
  `onlyBuiltDependencies` allowlist, pnpm ran that phantom build and died wherever `node-gyp`
  isn't installed. CI images ship one, which is why it only bit locally.

  So the allowlist entry is now the bug rather than the fix: nothing in the tree needs
  compiling. Dropping `better-sqlite3` from `onlyBuiltDependencies` is the whole repair — the
  prebuilt binary is already on disk and `lib/binding.js` finds it.

  Two things had to move for that to be true everywhere:

  - **`overrides: { "better-sqlite3": "13.0.3" }`** — better-auth declares a `^12.0.0` peer, so
    pnpm was quietly resolving a _second_, duplicate v12 copy alongside ours. That copy needs a
    real build, and once better-sqlite3 left the allowlist it would have arrived with no binary
    at all on a fresh clone. The override collapses the tree to one version; a matching
    `peerDependencyRules.allowedVersions` records that v13 is deliberate, not unnoticed. All six
    better-auth packages pass on it.
  - **`create-substrat`** no longer scaffolds `onlyBuiltDependencies: ['better-sqlite3']`, which
    would have handed every new project the same failure.

  `@types/better-sqlite3` goes `^7.6.x` → `^9.6.0` to match. Requires Node >= 22, which CI
  (22 and 24) already satisfies.

## 0.3.0

### Minor Changes

- 54d3d0e: Add `@substrat-run/vertical-host` — the platform's `/internal/*` management contract
  (provision, reconcile, introspection, the read-only SQL console, platform-request drain,
  snapshot/delete/export/restore, bookmarks/rewind, configure) plus the guaranteed `{ error }`
  response envelope, authored once and mounted with `mountPlatformSurface(app, deps)`.

  Verticals no longer hand-copy these routes and a Hono `onError` into their own `worker.ts` —
  copies that had already drifted (route sets disagreed; some workers shipped without the error
  handler, so a failing `/internal/restore` reached the control plane as the runtime's bare
  `Internal Server Error` with no diagnosis, issue #510). Meridian, Manyfold and the
  `create-substrat` template now mount the shared surface; a repo-wide `hono` override pins a
  single version so the mounted `Hono` app type matches its consumers.

## 0.2.0

### Minor Changes

- 5a9d7bd: The scaffold is pushable from day one. The template gains `src/worker.ts` (the
  sandbox-clean Cloudflare shape: own `ScopeDO`, the full platform-gated
  `/internal/*` management contract — provision, reconcile, tables, query,
  platform-requests, snapshot/export/restore/bookmarks/rewind — and a clearly
  marked auth seam; the dev `x-principal` header is the only caller resolution
  until real auth is wired) and `src/provision.ts` (node-free MODULES/ROLES/
  grant shapes + `definePermissions`, registered by both hosts and read by
  `substrat push`). The generated package.json now carries
  `substrat.permissions` + `substrat.runtimeNeeds` (the CLI derives the deploy
  config — no wrangler.jsonc), a worker typecheck config, and current version
  pins (kernel line ^0.39.0, engines ^0.3.37, plus @types/node that the old
  scaffold only got by hoisting luck).
- b82d40f: `defineScopeSweeperDO` — the timer a CP-less vertical owns (#461, closing the trigger
  half). `runPlatformSweep`'s drain and schedule phases enumerate scopes via the
  control-plane directory, which a CP-less dispatch vertical does not have — so its
  declared schedules parsed, granted, and never ran. The new singleton DO keeps a roster
  of the deployment's scopes (fed by the platform through `/internal/provision` and
  `/internal/reconcile` via `noteScope`, pruned by `/internal/delete-scope` via
  `forgetScope` — forks stay off by construction, since a snapshot target is never
  provisioned) and alarm-drives each rostered scope's `drainDue` + `runDueSchedules`
  through the deployment's own host, with the same non-overlap/never-dies loop as
  `definePlatformSweeperDO`. The alarm lapses on an empty roster and re-arms on the
  next `noteScope`, so an idle deployment costs nothing. The create-substrat template
  wires it by default: a `SWEEPER` store in `substrat.runtimeNeeds`, the three route
  calls, and the kernel-line pin moves to the release that ships the sweeper.

## 0.1.1

### Patch Changes

- 33163f4: Point `create-substrat` at the live docs domain and clarify the missing-directory error.

  The `DOCS` constant still referenced the old Cloudflare Pages hostname
  (`substrat.ahlstrand.es`), so the usage text, the generated README, and the getting-started
  link in every scaffolded project pointed at a stale domain. It now uses the canonical
  `https://substrat.net`.

  Running `npm create substrat` with no target directory previously dumped the usage text and
  exited non-zero, which npm surfaces as a bare `npm error code 1` with no hint that an argument
  was missing. It now prints an explicit `a target directory is required` message, while
  `--help`/`-h` exits 0 as expected.

## 0.1.0

### Minor Changes

- 8873aad: `npm create substrat <dir>` now scaffolds a real project instead of printing a
  placeholder message.

  The initializer copies a **tool-agnostic instruction layer** into the new project so
  Claude Code, Cursor, and opencode all read the same rules and build flow from one source:

  - **`AGENTS.md`** — the always-on constitution (module-code boundaries, the gates, the two
    human checkpoints). Read by every tool; `CLAUDE.md` is a one-line `@AGENTS.md` import so
    Claude sees it too without a symlink.
  - **`.substrat/playbook.md`** — the interview → coverage-map → scaffold → run → checkpoints
    flow, as a single source of truth. Its Step 8 now updates `AGENTS.md` (which every tool
    reads) rather than a Claude-only file, so a vertical stays multi-tool-competent for the
    next session in any editor.
  - **Per-tool entry points** that all point at the playbook: a thin Claude skill (keeps
    `/substrat` + progressive disclosure), a Cursor command + rule, and an opencode command.

  It also generates the tooling configs that need the project name interpolated
  (`package.json` with the published `@substrat-run/*` deps and no `zod`, `tsconfig.json`,
  `vitest.config.ts`, `.gitignore`, `README.md`), refuses to overwrite an existing project,
  and stays dependency-free (node built-ins only).

  The reference vertical (`src/*` + scenario test) is not shipped yet — a fresh scaffold
  installs and is ready for the agent to build the vertical, guided by the playbook.

- a47b155: `npm create substrat` now scaffolds a **working reference vertical** in `src/` + `test/`,
  not an empty `src/`.

  The reference is a minimal bike-repair shop composed on `engine-workorder` and
  `engine-invoicing`, green out of the box (`npm test` → 9 passing, `tsc --noEmit` and
  `substrat-boundary-lint` clean, verified against the published packages). It demonstrates
  every load-bearing pattern in one place — the manifest/migrations/module split, the
  permission check as each operation's first line, the **pricing moment** (read the engine's
  reported lines → apply the vertical's price list → hand priced lines back to
  `completeWorkOrder`), invoicing **by event** (the star topology, zero imports between
  engines), the customer-portal **proof walk** (per-entity `ctx.check`), a two-tenant seed
  whose second tenant exists to be attacked, and denial assertions pinned to their messages
  and paired with open-door controls.

  The playbook's Step 4 becomes "reshape the reference" rather than "build from empty": the
  agent reads a real, green implementation and renames it into the user's domain, which is
  both safer and faster than authoring from scratch. The generated `package.json` gains the
  two engine dependencies (`^0.3.27`).

## 0.0.1

### Patch Changes

- cb6131c: docs: point every published package's `homepage` at its substrat.net page and
  swap the stale `substrat.ahlstrand.es` doc links in READMEs for `substrat.net`.
  Add the three missing READMEs (`engine-booking`, `cli`, `control-plane-api`).
  Metadata/docs only — no code or API change; a republish is needed for the
  updated README + homepage to render on npm.
