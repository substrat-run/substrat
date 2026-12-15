# @substrat-run/app-client

## 0.2.1

### Patch Changes

- 4f0820d: A re-read a `stale` asked for is named to the scope with `have` even when the answer came back the same, so the scope does not hold the read as owed (#4577).

## 0.2.0

### Minor Changes

- b6ef1ab: app-client: a page opens the signal socket when its scope offers one, asks again for a read its scope says changed, and leaves a read the scope watches fully off the interval. cli: `substrat serve` passes a WebSocket upgrade through to the vertical, and `SUBSTRAT_READ_SIGNALS=on` turns the signals on locally.

## 0.1.0

### Minor Changes

- 5973553: First published release: a page names the declared reads it shows, and the library asks for them together, keeps them fresh and shows a pending write at once. For Lit and React.
