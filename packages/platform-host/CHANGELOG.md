# @substrat-run/platform-host

## 0.313.0

### Patch Changes

- Updated dependencies [c92e349]
- Updated dependencies [4c84389]
- Updated dependencies [4c84389]
- Updated dependencies [4c84389]
- Updated dependencies [cf86b2f]
- Updated dependencies [18c0356]
- Updated dependencies [c92e349]
- Updated dependencies [c92e349]
- Updated dependencies [c92e349]
- Updated dependencies [c92e349]
- Updated dependencies [b1defe7]
- Updated dependencies [eb6b926]
- Updated dependencies [6779798]
- Updated dependencies [eeca1b3]
- Updated dependencies [dfd74fc]
- Updated dependencies [c92e349]
- Updated dependencies [483fbdd]
- Updated dependencies [dfd74fc]
- Updated dependencies [c92e349]
- Updated dependencies [eeca1b3]
- Updated dependencies [cdc0570]
- Updated dependencies [dfd74fc]
- Updated dependencies [e9d0958]
- Updated dependencies [3c33def]
- Updated dependencies [c92e349]
- Updated dependencies [6779798]
- Updated dependencies [4b125f4]
- Updated dependencies [e9d0958]
- Updated dependencies [e9d0958]
  - @substrat-run/kernel@0.313.0
  - @substrat-run/adapter-cloudflare@0.313.0
  - @substrat-run/contracts@0.301.0
  - @substrat-run/vertical-host@0.313.0

## 0.312.0

### Patch Changes

- Updated dependencies [6c4c9eb]
- Updated dependencies [ac93a15]
- Updated dependencies [181b19d]
- Updated dependencies [181b19d]
- Updated dependencies [181b19d]
- Updated dependencies [175535d]
- Updated dependencies [61000f8]
- Updated dependencies [340787a]
- Updated dependencies [6c4c9eb]
- Updated dependencies [e775f4e]
- Updated dependencies [d86eadd]
- Updated dependencies [c7faa4d]
- Updated dependencies [c7faa4d]
- Updated dependencies [c7faa4d]
- Updated dependencies [2763eda]
- Updated dependencies [e8c3de6]
- Updated dependencies [ab04ea6]
- Updated dependencies [88ac57c]
  - @substrat-run/kernel@0.312.0
  - @substrat-run/contracts@0.300.0
  - @substrat-run/adapter-cloudflare@0.312.0
  - @substrat-run/vertical-host@0.312.0

## 0.311.0

### Patch Changes

- Updated dependencies [768d4c5]
- Updated dependencies [4355319]
- Updated dependencies [4355319]
- Updated dependencies [e8fe25b]
- Updated dependencies [3913966]
- Updated dependencies [a102a0a]
- Updated dependencies [0e8cacf]
- Updated dependencies [4506f1f]
- Updated dependencies [768d4c5]
- Updated dependencies [d4ebb3a]
  - @substrat-run/adapter-cloudflare@0.311.0
  - @substrat-run/contracts@0.299.0
  - @substrat-run/kernel@0.311.0
  - @substrat-run/vertical-host@0.311.0

## 0.310.0

### Patch Changes

- Updated dependencies [84a5792]
- Updated dependencies [563c3e8]
- Updated dependencies [be46c90]
- Updated dependencies [1bfa562]
- Updated dependencies [9562e61]
- Updated dependencies [a94594d]
- Updated dependencies [43f73e0]
- Updated dependencies [a832c43]
- Updated dependencies [9a46499]
- Updated dependencies [0387215]
- Updated dependencies [bfd203f]
- Updated dependencies [b570c6b]
- Updated dependencies [386a14a]
- Updated dependencies [08b7e0d]
- Updated dependencies [b7b090e]
- Updated dependencies [92c4e5d]
- Updated dependencies [c4e0120]
- Updated dependencies [0a50fc1]
- Updated dependencies [ba25109]
- Updated dependencies [386a14a]
- Updated dependencies [386a14a]
- Updated dependencies [bb6d267]
- Updated dependencies [029464d]
  - @substrat-run/contracts@0.298.0
  - @substrat-run/kernel@0.310.0
  - @substrat-run/vertical-host@0.310.0
  - @substrat-run/adapter-cloudflare@0.310.0

## 0.309.0

### Minor Changes

- d636999: Each install can limit how many new people its open sign-up admits a minute (#2773). `substrat.entry.signUp.rateSetting` names a `kind: 'count'` setting the provision module's `envSpec` declares; no value is no limit, `0` and any value that is not a whole number admit nobody, and the dashboard refuses a malformed one when it is saved. The count lives in the identity object's memory, and a newcomer past it is answered as when sign-up is closed. An app that sets `rateSetting` needs this release of `@substrat-run/vertical-auth` too: an identity object from an older one cannot count, so on an install with a limit a newcomer's sign-in fails.

### Patch Changes

- Updated dependencies [840f478]
- Updated dependencies [1d8da41]
- Updated dependencies [93ba9b1]
- Updated dependencies [ee56590]
- Updated dependencies [d636999]
- Updated dependencies [2f6fc25]
- Updated dependencies [504fc4d]
- Updated dependencies [1d8da41]
- Updated dependencies [157b7f9]
- Updated dependencies [733834c]
- Updated dependencies [0af1012]
- Updated dependencies [7499e3b]
- Updated dependencies [60aa8ef]
- Updated dependencies [49eac49]
- Updated dependencies [60aa8ef]
- Updated dependencies [2ae14da]
- Updated dependencies [d636999]
- Updated dependencies [b1c6735]
- Updated dependencies [ad22f70]
- Updated dependencies [8346f3e]
- Updated dependencies [bc702a3]
- Updated dependencies [76e9c05]
- Updated dependencies [812b9cc]
- Updated dependencies [dc5cf75]
- Updated dependencies [d636999]
- Updated dependencies [d636999]
- Updated dependencies [78fab12]
- Updated dependencies [d636999]
- Updated dependencies [66a4ba3]
- Updated dependencies [51b4a54]
- Updated dependencies [46f0138]
- Updated dependencies [d636999]
- Updated dependencies [179d6f6]
- Updated dependencies [509b768]
- Updated dependencies [ad31b8b]
- Updated dependencies [d636999]
- Updated dependencies [d636999]
- Updated dependencies [e8185ac]
- Updated dependencies [1585e10]
- Updated dependencies [a3b7eb6]
- Updated dependencies [66dcf84]
- Updated dependencies [5088364]
- Updated dependencies [753904b]
- Updated dependencies [d636999]
- Updated dependencies [6eb27f5]
- Updated dependencies [f019d66]
- Updated dependencies [d636999]
- Updated dependencies [d636999]
- Updated dependencies [1d3906b]
- Updated dependencies [4061bd6]
- Updated dependencies [96f0143]
- Updated dependencies [330e1b2]
- Updated dependencies [d636999]
- Updated dependencies [f4dc41d]
- Updated dependencies [d636999]
- Updated dependencies [d636999]
- Updated dependencies [d636999]
- Updated dependencies [5703d7c]
- Updated dependencies [b8e14ae]
- Updated dependencies [8bd0a23]
  - @substrat-run/contracts@0.297.0
  - @substrat-run/kernel@0.309.0
  - @substrat-run/vertical-host@0.309.0
  - @substrat-run/adapter-cloudflare@0.309.0

## 0.308.0

### Patch Changes

- Updated dependencies [0a1a47f]
- Updated dependencies [b3ce7d0]
- Updated dependencies [b3ce7d0]
- Updated dependencies [0a1a47f]
- Updated dependencies [92a68ef]
- Updated dependencies [92a68ef]
- Updated dependencies [0a1a47f]
- Updated dependencies [688053b]
- Updated dependencies [a0ed486]
- Updated dependencies [0a1a47f]
- Updated dependencies [8be06d9]
- Updated dependencies [239ba7f]
- Updated dependencies [0a1a47f]
- Updated dependencies [0a1a47f]
- Updated dependencies [99006fc]
- Updated dependencies [639a92a]
  - @substrat-run/contracts@0.296.0
  - @substrat-run/kernel@0.308.0
  - @substrat-run/vertical-host@0.308.0
  - @substrat-run/adapter-cloudflare@0.308.0

## 0.307.0

### Patch Changes

- Updated dependencies [d54fb0e]
- Updated dependencies [adc5505]
- Updated dependencies [25602b3]
- Updated dependencies [ab0b09f]
- Updated dependencies [34f87ae]
- Updated dependencies [7d695f3]
- Updated dependencies [77b86f0]
- Updated dependencies [1736fe1]
- Updated dependencies [ef7c1eb]
- Updated dependencies [ef7c1eb]
- Updated dependencies [338a7dc]
- Updated dependencies [6ddc333]
- Updated dependencies [8393ef7]
- Updated dependencies [be85fdd]
- Updated dependencies [a95cbfe]
- Updated dependencies [686437a]
- Updated dependencies [9b5c53c]
- Updated dependencies [0e6addb]
- Updated dependencies [686437a]
- Updated dependencies [8393ef7]
- Updated dependencies [be85fdd]
- Updated dependencies [7b36667]
- Updated dependencies [95ec55a]
- Updated dependencies [d57ed61]
  - @substrat-run/kernel@0.307.0
  - @substrat-run/contracts@0.295.0
  - @substrat-run/adapter-cloudflare@0.307.0
  - @substrat-run/vertical-host@0.307.0

## 0.306.0

### Patch Changes

- Updated dependencies [8402f91]
- Updated dependencies [4302059]
- Updated dependencies [255c2cf]
- Updated dependencies [a28b7fd]
- Updated dependencies [b1501d1]
- Updated dependencies [b215de7]
- Updated dependencies [e0b18eb]
- Updated dependencies [bce8bbd]
- Updated dependencies [56eed52]
- Updated dependencies [1d60eb9]
- Updated dependencies [721fb23]
- Updated dependencies [c7bcf32]
- Updated dependencies [f8504f4]
- Updated dependencies [29dd4a2]
- Updated dependencies [33199d9]
- Updated dependencies [60eaa24]
- Updated dependencies [4877535]
  - @substrat-run/kernel@0.306.0
  - @substrat-run/adapter-cloudflare@0.306.0
  - @substrat-run/contracts@0.294.0
  - @substrat-run/vertical-host@0.306.0

## 0.305.0

### Patch Changes

- Updated dependencies [33bf5d6]
- Updated dependencies [6fba8d2]
- Updated dependencies [04d87c0]
- Updated dependencies [2840c18]
- Updated dependencies [fa0059f]
- Updated dependencies [e702535]
- Updated dependencies [f09b9f5]
- Updated dependencies [6d3e5ff]
- Updated dependencies [e505a02]
- Updated dependencies [9ccfe78]
- Updated dependencies [81ca3be]
- Updated dependencies [0f4d7e0]
- Updated dependencies [76b91ff]
- Updated dependencies [aa84aa8]
- Updated dependencies [0f4d7e0]
- Updated dependencies [60cddc2]
- Updated dependencies [99c4ba8]
- Updated dependencies [bcd6b68]
- Updated dependencies [64771e3]
- Updated dependencies [7a698c3]
- Updated dependencies [6fba8d2]
- Updated dependencies [e1ce495]
- Updated dependencies [76b91ff]
- Updated dependencies [0be1dcd]
- Updated dependencies [bb4139c]
- Updated dependencies [dd40992]
- Updated dependencies [98d7898]
- Updated dependencies [abd45a0]
- Updated dependencies [8e24d8a]
- Updated dependencies [d3ade22]
- Updated dependencies [00977f4]
- Updated dependencies [0f4d7e0]
- Updated dependencies [1464ed6]
- Updated dependencies [9ab57f5]
- Updated dependencies [ac1843a]
- Updated dependencies [a2fd25f]
- Updated dependencies [c241505]
- Updated dependencies [0f4d7e0]
- Updated dependencies [f09b9f5]
- Updated dependencies [9ccfe78]
- Updated dependencies [ceb65f8]
- Updated dependencies [d68703d]
- Updated dependencies [a452946]
- Updated dependencies [6c90628]
- Updated dependencies [76b91ff]
- Updated dependencies [76b91ff]
- Updated dependencies [bcd6b68]
- Updated dependencies [bcd6b68]
- Updated dependencies [76b91ff]
- Updated dependencies [53b6465]
- Updated dependencies [be108bd]
- Updated dependencies [6c61b1a]
- Updated dependencies [6c49444]
- Updated dependencies [a117541]
- Updated dependencies [2a2f9b6]
  - @substrat-run/adapter-cloudflare@0.305.0
  - @substrat-run/contracts@0.293.0
  - @substrat-run/vertical-host@0.305.0
  - @substrat-run/kernel@0.305.0

## 0.304.0

### Patch Changes

- Updated dependencies [761b652]
- Updated dependencies [832af12]
- Updated dependencies [6b91fd3]
- Updated dependencies [32cc430]
- Updated dependencies [59c46c2]
- Updated dependencies [1d4b896]
- Updated dependencies [97be55e]
- Updated dependencies [e621ae5]
- Updated dependencies [43e99d1]
- Updated dependencies [59c46c2]
- Updated dependencies [9f153da]
- Updated dependencies [e963f85]
- Updated dependencies [3c69403]
- Updated dependencies [a3cf95f]
- Updated dependencies [e7fb2d3]
- Updated dependencies [e0e7f2a]
- Updated dependencies [ec31273]
  - @substrat-run/contracts@0.292.0
  - @substrat-run/adapter-cloudflare@0.304.0
  - @substrat-run/kernel@0.304.0
  - @substrat-run/vertical-host@0.304.0

## 0.303.0

### Patch Changes

- Updated dependencies [51781c5]
- Updated dependencies [df8ed0d]
  - @substrat-run/kernel@0.303.0
  - @substrat-run/adapter-cloudflare@0.303.0
  - @substrat-run/vertical-host@0.303.0

## 0.302.0

### Patch Changes

- Updated dependencies [9e172b3]
- Updated dependencies [231b594]
- Updated dependencies [f1d77c4]
- Updated dependencies [39f265a]
- Updated dependencies [a468dc3]
- Updated dependencies [0d18729]
- Updated dependencies [da86dc0]
- Updated dependencies [ee65afc]
- Updated dependencies [f8ccb8b]
- Updated dependencies [2ee90bf]
- Updated dependencies [f1d77c4]
  - @substrat-run/adapter-cloudflare@0.302.0
  - @substrat-run/kernel@0.302.0
  - @substrat-run/contracts@0.291.0
  - @substrat-run/vertical-host@0.302.0

## 0.301.0

### Patch Changes

- Updated dependencies [b1ea25e]
- Updated dependencies [01a5799]
- Updated dependencies [2d63b53]
- Updated dependencies [b095269]
- Updated dependencies [134aceb]
- Updated dependencies [d96d6b7]
- Updated dependencies [534597b]
- Updated dependencies [6f91101]
- Updated dependencies [312e42f]
- Updated dependencies [3324fde]
- Updated dependencies [edbf3f3]
- Updated dependencies [22e6418]
- Updated dependencies [947427e]
- Updated dependencies [5eafbb8]
- Updated dependencies [c328ce1]
- Updated dependencies [01a5799]
- Updated dependencies [22eb489]
- Updated dependencies [fff305a]
- Updated dependencies [c05eded]
  - @substrat-run/adapter-cloudflare@0.301.0
  - @substrat-run/kernel@0.301.0
  - @substrat-run/contracts@0.290.0
  - @substrat-run/vertical-host@0.301.0

## 0.300.0

### Patch Changes

- Updated dependencies [c8e76dd]
- Updated dependencies [f10ebe8]
- Updated dependencies [b85e9a8]
- Updated dependencies [6fe27cc]
- Updated dependencies [79e027d]
- Updated dependencies [efec327]
- Updated dependencies [c520326]
- Updated dependencies [6fee3b0]
  - @substrat-run/contracts@0.289.0
  - @substrat-run/adapter-cloudflare@0.300.0
  - @substrat-run/vertical-host@0.300.0
  - @substrat-run/kernel@0.300.0

## 0.299.0

### Minor Changes

- 93ffb1b: A route that runs in its facet can read from the platform: `door.platform` makes `listBindings`, `listOwnConnections`, `syncConnections`, `requestCheckout`, `listConnectLinks` and `mailInAddress` through the door handle, for the handle's tenant and the routed scope, with no credential. An older host answers that the call is not available. The refusal at build now points at `door.platform`.

  A checkout's return urls are at most 5000 characters, as Stripe's Checkout Session holds them, and a unit amount at most 32, so no free string in the handle's call schemas is unbounded.

### Patch Changes

- Updated dependencies [9855f17]
- Updated dependencies [f6c8d5e]
- Updated dependencies [cefef8f]
- Updated dependencies [f934e95]
- Updated dependencies [93ffb1b]
  - @substrat-run/vertical-host@0.299.0
  - @substrat-run/adapter-cloudflare@0.299.0
  - @substrat-run/kernel@0.299.0

## 0.298.0

### Patch Changes

- Updated dependencies [4cc6657]
- Updated dependencies [9b3aad2]
- Updated dependencies [2d0d332]
- Updated dependencies [2d0d332]
- Updated dependencies [6b7847f]
- Updated dependencies [fd9b57b]
- Updated dependencies [0021fa5]
- Updated dependencies [8437631]
- Updated dependencies [8be2e52]
- Updated dependencies [2efcdae]
- Updated dependencies [386f0db]
  - @substrat-run/contracts@0.288.0
  - @substrat-run/kernel@0.298.0
  - @substrat-run/adapter-cloudflare@0.298.0
  - @substrat-run/vertical-host@0.298.0

## 0.297.0

### Patch Changes

- Updated dependencies [522c93d]
- Updated dependencies [0d97032]
- Updated dependencies [2aedd53]
- Updated dependencies [b28e304]
- Updated dependencies [d18281a]
- Updated dependencies [6015091]
- Updated dependencies [f6acc90]
- Updated dependencies [b469aac]
- Updated dependencies [4e0ab0f]
- Updated dependencies [cb3a91f]
  - @substrat-run/kernel@0.297.0
  - @substrat-run/adapter-cloudflare@0.297.0
  - @substrat-run/vertical-host@0.297.0
  - @substrat-run/contracts@0.287.0

## 0.296.1

## 0.296.0

### Patch Changes

- Updated dependencies [bc61446]
- Updated dependencies [2bf8145]
  - @substrat-run/adapter-cloudflare@0.296.0
  - @substrat-run/contracts@0.286.0
  - @substrat-run/kernel@0.296.0
  - @substrat-run/vertical-host@0.296.0

## 0.295.1

## 0.295.0

### Patch Changes

- Updated dependencies [127da4e]
  - @substrat-run/adapter-cloudflare@0.295.0
  - @substrat-run/contracts@0.285.0
  - @substrat-run/kernel@0.295.0
  - @substrat-run/vertical-host@0.295.0

## 0.294.0

### Patch Changes

- Updated dependencies [11aea32]
  - @substrat-run/kernel@0.294.0
  - @substrat-run/adapter-cloudflare@0.294.0
  - @substrat-run/vertical-host@0.294.0

## 0.293.0

### Patch Changes

- Updated dependencies [cafab59]
- Updated dependencies [4f607f4]
- Updated dependencies [79a0e80]
- Updated dependencies [24578bc]
- Updated dependencies [b431a22]
- Updated dependencies [55f2c9c]
- Updated dependencies [666646d]
- Updated dependencies [3ecd905]
- Updated dependencies [b3bb51f]
  - @substrat-run/kernel@0.293.0
  - @substrat-run/adapter-cloudflare@0.293.0
  - @substrat-run/contracts@0.284.0
  - @substrat-run/vertical-host@0.293.0

## 0.292.0

### Patch Changes

- Updated dependencies [b50cd80]
- Updated dependencies [ce347d4]
- Updated dependencies [1d32913]
- Updated dependencies [2e9f3c8]
- Updated dependencies [86114f7]
- Updated dependencies [a14fd1a]
- Updated dependencies [79daa62]
- Updated dependencies [4aa2521]
- Updated dependencies [8d3530d]
- Updated dependencies [97e5d08]
  - @substrat-run/contracts@0.283.0
  - @substrat-run/kernel@0.292.0
  - @substrat-run/adapter-cloudflare@0.292.0
  - @substrat-run/vertical-host@0.292.0

## 0.291.0

### Patch Changes

- Updated dependencies [ed1a82f]
- Updated dependencies [4523e1f]
- Updated dependencies [e8a1f15]
- Updated dependencies [a5ad15a]
- Updated dependencies [035cd88]
- Updated dependencies [8f77b0f]
- Updated dependencies [4454e00]
- Updated dependencies [ac5928e]
- Updated dependencies [ac5928e]
- Updated dependencies [01e4e7e]
- Updated dependencies [c20c8fc]
  - @substrat-run/contracts@0.282.0
  - @substrat-run/vertical-host@0.291.0
  - @substrat-run/kernel@0.291.0
  - @substrat-run/adapter-cloudflare@0.291.0

## 0.290.0

### Patch Changes

- Updated dependencies [6eb82da]
- Updated dependencies [3725b80]
- Updated dependencies [d837ebc]
- Updated dependencies [103d2e7]
- Updated dependencies [653ae21]
  - @substrat-run/contracts@0.281.0
  - @substrat-run/adapter-cloudflare@0.290.0
  - @substrat-run/kernel@0.290.0
  - @substrat-run/vertical-host@0.290.0

## 0.289.0

### Patch Changes

- Updated dependencies [39f9424]
- Updated dependencies [bc0485f]
- Updated dependencies [ab30afe]
- Updated dependencies [6d2532f]
- Updated dependencies [741077c]
- Updated dependencies [96d17b4]
- Updated dependencies [e48b949]
- Updated dependencies [0690cc7]
- Updated dependencies [78e829d]
- Updated dependencies [d161857]
- Updated dependencies [7d1caf4]
- Updated dependencies [0a8ebea]
- Updated dependencies [af4c31f]
- Updated dependencies [ca17eeb]
- Updated dependencies [ed557c0]
- Updated dependencies [246ded4]
- Updated dependencies [1aea606]
  - @substrat-run/contracts@0.280.0
  - @substrat-run/adapter-cloudflare@0.289.0
  - @substrat-run/vertical-host@0.289.0
  - @substrat-run/kernel@0.289.0

## 0.288.0

### Patch Changes

- Updated dependencies [376fbee]
- Updated dependencies [924d807]
- Updated dependencies [a62439e]
- Updated dependencies [5fe70ba]
- Updated dependencies [75a34a0]
- Updated dependencies [79ba2a1]
- Updated dependencies [c63ea58]
- Updated dependencies [49395ca]
- Updated dependencies [defc3e5]
- Updated dependencies [d61d865]
- Updated dependencies [aa2728c]
- Updated dependencies [5f74a5a]
- Updated dependencies [fd57ead]
- Updated dependencies [58ae1d0]
- Updated dependencies [d0f05f9]
- Updated dependencies [cf532aa]
  - @substrat-run/adapter-cloudflare@0.288.0
  - @substrat-run/vertical-host@0.288.0
  - @substrat-run/contracts@0.279.0
  - @substrat-run/kernel@0.288.0

## 0.287.0

### Minor Changes

- 6376985: The platform host is published prebuilt (`dist/platform-host.js`), and contracts lists the builds the platform trusts by digest (`PLATFORM_HOST_BUILDS`, `platformHostBuildState`), each trusted or revoked.

### Patch Changes

- d8a2234: D-91: the platform's exits name the scope that calls (`x-substrat-egress-caller`, replacing whatever the app wrote), the uploader marks the egress gate binding `isolated` only for a release whose main module is a trusted platform host build, and the fence re-reads that build's state and asks the directory (`gatedCaller`) for the caller's app and kind before it passes a call or injects a credential: a revoked build is refused, an unknown one is inert. All behind `PLATFORM_HOST` and `GATED_FENCE`, off by default.
- Updated dependencies [b12ef4f]
- Updated dependencies [e2ca65c]
- Updated dependencies [1e4ce35]
- Updated dependencies [544ca3a]
- Updated dependencies [e033bb3]
- Updated dependencies [42c252d]
- Updated dependencies [accc763]
- Updated dependencies [26fb7ea]
- Updated dependencies [8437662]
- Updated dependencies [d8a2234]
- Updated dependencies [e8bc0e6]
- Updated dependencies [a352869]
- Updated dependencies [fbe3bb9]
- Updated dependencies [e2a4ca1]
- Updated dependencies [313a864]
- Updated dependencies [f52b6a2]
- Updated dependencies [6376985]
- Updated dependencies [1890afb]
- Updated dependencies [70a4df5]
- Updated dependencies [9ba20da]
- Updated dependencies [ac3657c]
- Updated dependencies [1c28bc4]
- Updated dependencies [9e30a6f]
- Updated dependencies [b629a68]
- Updated dependencies [692ecdb]
- Updated dependencies [8b85ddc]
- Updated dependencies [d99e9f2]
- Updated dependencies [3a715b4]
- Updated dependencies [a7ba5b2]
  - @substrat-run/contracts@0.278.0
  - @substrat-run/kernel@0.287.0
  - @substrat-run/adapter-cloudflare@0.287.0
  - @substrat-run/vertical-host@0.287.0

## 0.0.1

### Patch Changes

- Updated dependencies [1dc613c]
- Updated dependencies [8ff9d9c]
- Updated dependencies [eb6f8e6]
- Updated dependencies [0353743]
- Updated dependencies [24add22]
- Updated dependencies [db39f7e]
- Updated dependencies [97a2e42]
- Updated dependencies [3e8f602]
- Updated dependencies [f2939a1]
- Updated dependencies [823d9c7]
- Updated dependencies [e27eefb]
- Updated dependencies [744db73]
- Updated dependencies [52b7dda]
- Updated dependencies [b177de0]
- Updated dependencies [1c0a7ef]
- Updated dependencies [3f04211]
- Updated dependencies [edc0003]
- Updated dependencies [7f8ce67]
- Updated dependencies [9de6841]
- Updated dependencies [f51e41b]
- Updated dependencies [590b84a]
- Updated dependencies [17ef104]
- Updated dependencies [f8706e1]
- Updated dependencies [e5d8d49]
- Updated dependencies [91c16d6]
- Updated dependencies [4d8d196]
- Updated dependencies [c5c3d70]
- Updated dependencies [637793c]
- Updated dependencies [9f026bd]
- Updated dependencies [7f75584]
- Updated dependencies [1edbb2a]
- Updated dependencies [5d0a3e6]
- Updated dependencies [33f1325]
- Updated dependencies [860a552]
- Updated dependencies [56792c3]
- Updated dependencies [2282853]
- Updated dependencies [9605f74]
- Updated dependencies [4115155]
  - @substrat-run/adapter-cloudflare@0.286.0
  - @substrat-run/vertical-host@0.286.0
  - @substrat-run/kernel@0.286.0
  - @substrat-run/contracts@0.277.0
