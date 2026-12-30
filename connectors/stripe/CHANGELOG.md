# @substrat-run/connector-stripe

## 0.6.0

### Minor Changes

- 336d558: A Stripe checkout served as a connector call answers a refusal as its result, with the status and words the app is shown, and any other failure as a failed call, rather than throwing either. `runStripeCall` no longer takes `rethrow`.
- 4cd2b57: Stripe serves the connector call contract's `prepare` role: the key a person entered is pinned to its account over the contract before it is checked and stored. A replacement is judged by the stored credential's account alone.

### Patch Changes

- 3c9cb2a: A Checkout Session whose opening was never answered, and that then only expired, lands nothing once its reference is held by another checkout. File payments by `checkoutId`, not by `reference` alone: one reference may be charged through more than one checkout.

## 0.5.0

### Minor Changes

- ccd0d9e: A Stripe payment check that fails is answered with its status and who failed, rather than thrown, and its words never carry a key; a checkout Stripe no longer has is marked by the check that found it.

## 0.4.0

### Minor Changes

- 3c421d6: A checkout opened inside a vertical's request is a role of the connector call contract (`checkout`, #3377): contracts adds it to the first-party call, `firstPartyCheckout` makes the call over the opened connection with the live ledger and the scope's door beside it, Stripe serves it (`stripeCheckoutCalls`), and the control plane takes that path for a provider in `CONNECTOR_CHECKOUT_CALL`, unset everywhere.
- 5b35ebd: A connector's `reconcile` may answer what it lands instead of being handed a door into its scope (#3377): contracts adds `land` and `holds` to an ok call answer, `withCarriedState` checks the held rows live, lands each in the call's one scope as the connection, then applies the writes, Stripe's sweep answers that way (`stripeReturnCalls(…, { carried: true, answered: true })`), and the control plane takes that path for a provider in both `CONNECTOR_STATE_IN_CALL` and `CONNECTOR_LANDING_IN_ANSWER`, unset everywhere.
- 6a054a9: A connector call can answer a compare-and-swap write of its connection's state, the third hop role of D-73 (#3377). Contracts' `connectorCallStateSwaps` is an optional `swaps` on an answer: each writes its value only while the row still holds what the call was carried, and one that lost is dropped. `withCarriedState` applies them for a call that holds no lease, over the rows it carried and only those, and refuses a swap under a lease, beside a plain write or on a projected read. Stripe's sweep reconcile serves the rows its call carries (`stripeCallState`: its checkout row and its scope's binding) and answers its write of the row as a swap; a checkout Stripe no longer has is marked missing by the pass. `firstPartyPassReturnDoor` takes a connector's `carriedState`, and the control plane carries Stripe's rows behind `CONNECTOR_STATE_IN_CALL=stripe`, which no environment sets. Off, the ledger is handed live, as before.

## 0.3.0

### Minor Changes

- 2c93a91: control-plane-api: `firstPartyPassReturnDoor` opens a connection once for a pass and makes one contract `reconcile` call per record over it. connector-stripe: the sweep re-reads each outstanding checkout as one `reconcile` call for the scope its row names (`runStripeCall` serves it with the ledger and that scope's door handed beside it, `stripeReturnCalls`, `stripeSweepPass`); an unpinned key's account is still asked at most once a pass. control-plane: Stripe's sweep is made over the contract (#3377).

## 0.2.0

### Minor Changes

- 58f3b63: Stripe binds over the one connector call contract: `runStripeCall` serves the `bind` role, which admits no options and calls nothing, and `bindStripeScope`, `unbindStripeScope` and `StripeBindingDoor` are gone. `keyedInspection` gains `bind`, which refuses a missing landing key before the connection is opened, opens it by the account it is keyed on, makes the call and keeps the binding where `keyedBindings` keeps it. A Stripe binding keeps its key and shape.

## 0.1.0

### Minor Changes

- 42eae04: Stripe runs over the one connector call contract: its probes are calls the control plane makes in its own process (`runStripeCall`), opened by the account the connection is keyed on, and every Stripe function is handed one connection instead of a `ScopeHost`. `createStripeCheckout` takes the chosen connection's door, `handleStripeCallback` and `sweepStripe` a door held to one connection id, `bindStripeScope` a binding door, `listStripeBindings`, `unbindStripeScope` and `stripeConnectionActivity` the connection's state, `probeStripeConnection` an opened credential and `stripeCredentialSummary` the credential itself. Checkouts, references and the webhook keep their keys and shape, and a payment is opened, heard, swept and landed as before. `@substrat-run/control-plane-api`'s connection state gains `swap` (`FirstPartyConnectionState`), and `firstPartyConnectionDoor`'s opener takes the account a keyed connection is opened by.

## 0.0.16

### Patch Changes

- Updated dependencies [fdfcc48]
- Updated dependencies [d419e56]
- Updated dependencies [72300c5]
  - @substrat-run/contracts@0.214.0
  - @substrat-run/kernel@0.214.0

## 0.0.15

### Patch Changes

- Updated dependencies [b6ac54e]
- Updated dependencies [86b1995]
  - @substrat-run/contracts@0.213.0
  - @substrat-run/kernel@0.213.0

## 0.0.14

### Patch Changes

- Updated dependencies [7506838]
- Updated dependencies [f7dae19]
  - @substrat-run/kernel@0.212.0
  - @substrat-run/contracts@0.212.0

## 0.0.13

### Patch Changes

- Updated dependencies [48f81c6]
- Updated dependencies [f2df1c8]
- Updated dependencies [d909214]
- Updated dependencies [ae9dfd2]
- Updated dependencies [e50545c]
- Updated dependencies [d4b2c07]
  - @substrat-run/contracts@0.211.0
  - @substrat-run/kernel@0.211.0

## 0.0.12

### Patch Changes

- Updated dependencies [5c87d2a]
- Updated dependencies [9287e1d]
  - @substrat-run/contracts@0.210.0
  - @substrat-run/kernel@0.210.0

## 0.0.11

### Patch Changes

- Updated dependencies [fa85e62]
  - @substrat-run/contracts@0.209.0
  - @substrat-run/kernel@0.209.0

## 0.0.10

### Patch Changes

- Updated dependencies [188d7a2]
  - @substrat-run/contracts@0.208.0
  - @substrat-run/kernel@0.208.0

## 0.0.9

### Patch Changes

- Updated dependencies [ef699c1]
- Updated dependencies [ef699c1]
- Updated dependencies [98e8423]
  - @substrat-run/contracts@0.207.0
  - @substrat-run/kernel@0.207.0

## 0.0.8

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

## 0.0.7

### Patch Changes

- Updated dependencies [dccd345]
- Updated dependencies [d7a79e5]
- Updated dependencies [af44e9e]
- Updated dependencies [3b8ba29]
- Updated dependencies [b83cf97]
- Updated dependencies [95a6184]
  - @substrat-run/contracts@0.205.0
  - @substrat-run/kernel@0.205.0

## 0.0.6

### Patch Changes

- Updated dependencies [dd3c1ad]
- Updated dependencies [0e9e717]
  - @substrat-run/contracts@0.204.0
  - @substrat-run/kernel@0.204.0

## 0.0.5

### Patch Changes

- Updated dependencies [f1f01b0]
  - @substrat-run/contracts@0.203.0
  - @substrat-run/kernel@0.203.0

## 0.0.4

### Patch Changes

- Updated dependencies [7892b6b]
- Updated dependencies [ef4631e]
- Updated dependencies [d8530ae]
- Updated dependencies [44ce6fd]
- Updated dependencies [b59a4af]
- Updated dependencies [f642a08]
  - @substrat-run/contracts@0.202.0
  - @substrat-run/kernel@0.202.0

## 0.0.3

### Patch Changes

- Updated dependencies [1f564fe]
- Updated dependencies [e210618]
  - @substrat-run/contracts@0.201.0
  - @substrat-run/kernel@0.201.0

## 0.0.2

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

## 0.0.1

### Patch Changes

- Updated dependencies [cdd061a]
- Updated dependencies [1227128]
  - @substrat-run/contracts@0.199.0
  - @substrat-run/kernel@0.199.0
