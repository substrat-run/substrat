# @substrat-run/control-plane

## 0.22.54

### Patch Changes

- Updated dependencies [c92e349]
- Updated dependencies [c92e349]
- Updated dependencies [4c84389]
- Updated dependencies [4c84389]
- Updated dependencies [4c84389]
- Updated dependencies [cf86b2f]
- Updated dependencies [c92e349]
- Updated dependencies [18c0356]
- Updated dependencies [c92e349]
- Updated dependencies [c92e349]
- Updated dependencies [c92e349]
- Updated dependencies [c92e349]
- Updated dependencies [b1defe7]
- Updated dependencies [eb6b926]
- Updated dependencies [c92e349]
- Updated dependencies [6779798]
- Updated dependencies [420f6db]
- Updated dependencies [eeca1b3]
- Updated dependencies [dfd74fc]
- Updated dependencies [c92e349]
- Updated dependencies [f970ddb]
- Updated dependencies [f970ddb]
- Updated dependencies [483fbdd]
- Updated dependencies [483fbdd]
- Updated dependencies [dfd74fc]
- Updated dependencies [dfd74fc]
- Updated dependencies [c92e349]
- Updated dependencies [85fb96e]
- Updated dependencies [c92e349]
- Updated dependencies [ec75087]
- Updated dependencies [c92e349]
- Updated dependencies [eeca1b3]
- Updated dependencies [cdc0570]
- Updated dependencies [7170da2]
- Updated dependencies [dfd74fc]
- Updated dependencies [e9d0958]
- Updated dependencies [3c33def]
- Updated dependencies [c92e349]
- Updated dependencies [dfd74fc]
- Updated dependencies [6779798]
- Updated dependencies [4b125f4]
- Updated dependencies [9042a1a]
- Updated dependencies [6332552]
- Updated dependencies [e9d0958]
- Updated dependencies [e9d0958]
  - @substrat-run/kernel@0.313.0
  - @substrat-run/adapter-cloudflare@0.313.0
  - @substrat-run/control-plane-api@0.313.0
  - @substrat-run/contracts@0.301.0
  - @substrat-run/vertical-host@0.313.0

## 0.22.53

### Patch Changes

- Updated dependencies [6c4c9eb]
- Updated dependencies [ac93a15]
- Updated dependencies [181b19d]
- Updated dependencies [e8c3de6]
- Updated dependencies [181b19d]
- Updated dependencies [181b19d]
- Updated dependencies [175535d]
- Updated dependencies [61000f8]
- Updated dependencies [340787a]
- Updated dependencies [6c4c9eb]
- Updated dependencies [6c4c9eb]
- Updated dependencies [e775f4e]
- Updated dependencies [d86eadd]
- Updated dependencies [c7faa4d]
- Updated dependencies [c7faa4d]
- Updated dependencies [c7faa4d]
- Updated dependencies [c7faa4d]
- Updated dependencies [2763eda]
- Updated dependencies [e8c3de6]
- Updated dependencies [07dfc2b]
- Updated dependencies [de69224]
- Updated dependencies [ab04ea6]
- Updated dependencies [88ac57c]
  - @substrat-run/kernel@0.312.0
  - @substrat-run/control-plane-api@0.312.0
  - @substrat-run/contracts@0.300.0
  - @substrat-run/adapter-cloudflare@0.312.0
  - @substrat-run/vertical-host@0.312.0
  - @substrat-run/connector-fortnox@0.19.0

## 0.22.52

### Patch Changes

- Updated dependencies [768d4c5]
- Updated dependencies [4355319]
- Updated dependencies [4355319]
- Updated dependencies [e8fe25b]
- Updated dependencies [d9d02ec]
- Updated dependencies [e8fe25b]
- Updated dependencies [3913966]
- Updated dependencies [a102a0a]
- Updated dependencies [0e8cacf]
- Updated dependencies [4506f1f]
- Updated dependencies [768d4c5]
- Updated dependencies [d4ebb3a]
  - @substrat-run/adapter-cloudflare@0.311.0
  - @substrat-run/contracts@0.299.0
  - @substrat-run/control-plane-api@0.311.0
  - @substrat-run/kernel@0.311.0
  - @substrat-run/vertical-host@0.311.0

## 0.22.51

### Patch Changes

- 563c3e8: An app's serving script that could not be read is an error, never taken for an app that has none, so a call for a scope with no script on record does not go to another script.
- 43f73e0: The dashboard answers whether a person is an owner or admin of a team, and the builder answers whether an app was made in it, so the control plane can ask before a publish. Off until a team is named.
- Updated dependencies [52e90ac]
- Updated dependencies [84a5792]
- Updated dependencies [563c3e8]
- Updated dependencies [be46c90]
- Updated dependencies [1bfa562]
- Updated dependencies [c4e0120]
- Updated dependencies [9562e61]
- Updated dependencies [1bfa562]
- Updated dependencies [a94594d]
- Updated dependencies [27ce487]
- Updated dependencies [43f73e0]
- Updated dependencies [a832c43]
- Updated dependencies [9a46499]
- Updated dependencies [0387215]
- Updated dependencies [96568a3]
- Updated dependencies [bfd203f]
- Updated dependencies [b570c6b]
- Updated dependencies [0f35216]
- Updated dependencies [386a14a]
- Updated dependencies [386a14a]
- Updated dependencies [386a14a]
- Updated dependencies [386a14a]
- Updated dependencies [08b7e0d]
- Updated dependencies [b7b090e]
- Updated dependencies [9819e8c]
- Updated dependencies [be49b7a]
- Updated dependencies [c4e0120]
- Updated dependencies [92c4e5d]
- Updated dependencies [c4e0120]
- Updated dependencies [0a50fc1]
- Updated dependencies [13e9fcc]
- Updated dependencies [c4e0120]
- Updated dependencies [ba25109]
- Updated dependencies [386a14a]
- Updated dependencies [08b7e0d]
- Updated dependencies [386a14a]
- Updated dependencies [795783f]
- Updated dependencies [e73cf16]
- Updated dependencies [7334328]
- Updated dependencies [bb6d267]
- Updated dependencies [07fc043]
- Updated dependencies [029464d]
- Updated dependencies [bfc2646]
  - @substrat-run/control-plane-api@0.310.0
  - @substrat-run/contracts@0.298.0
  - @substrat-run/kernel@0.310.0
  - @substrat-run/vertical-host@0.310.0
  - @substrat-run/adapter-cloudflare@0.310.0

## 0.22.50

### Patch Changes

- bdf1806: Staff can read whether the dashboard holds the key its own directory's secrets were sealed under: `GET /api/secret-box/canary/dashboard` answers `yes`, `no` or `cannot-say`.
- 336d558: A Stripe checkout served as a connector call answers a refusal as its result, with the status and words the app is shown, and any other failure as a failed call, rather than throwing either. `runStripeCall` no longer takes `rethrow`.
- Updated dependencies [840f478]
- Updated dependencies [1d8da41]
- Updated dependencies [93ba9b1]
- Updated dependencies [d636999]
- Updated dependencies [ee56590]
- Updated dependencies [d636999]
- Updated dependencies [69961fe]
- Updated dependencies [d636999]
- Updated dependencies [2f6fc25]
- Updated dependencies [504fc4d]
- Updated dependencies [d667002]
- Updated dependencies [b247e2c]
- Updated dependencies [1d8da41]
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
- Updated dependencies [c270919]
- Updated dependencies [000d1ab]
- Updated dependencies [b1c6735]
- Updated dependencies [ad22f70]
- Updated dependencies [8346f3e]
- Updated dependencies [bc702a3]
- Updated dependencies [b071968]
- Updated dependencies [f86b15e]
- Updated dependencies [76e9c05]
- Updated dependencies [812b9cc]
- Updated dependencies [c633e88]
- Updated dependencies [dc5cf75]
- Updated dependencies [d636999]
- Updated dependencies [6d461a0]
- Updated dependencies [5322f5e]
- Updated dependencies [d636999]
- Updated dependencies [78fab12]
- Updated dependencies [d636999]
- Updated dependencies [25ffc4e]
- Updated dependencies [66a4ba3]
- Updated dependencies [5c39fc9]
- Updated dependencies [51b4a54]
- Updated dependencies [59d8973]
- Updated dependencies [46f0138]
- Updated dependencies [d636999]
- Updated dependencies [179d6f6]
- Updated dependencies [509b768]
- Updated dependencies [ad31b8b]
- Updated dependencies [d636999]
- Updated dependencies [d636999]
- Updated dependencies [d636999]
- Updated dependencies [d636999]
- Updated dependencies [e8185ac]
- Updated dependencies [93912df]
- Updated dependencies [1585e10]
- Updated dependencies [d8b79cb]
- Updated dependencies [a3b7eb6]
- Updated dependencies [e3824db]
- Updated dependencies [66dcf84]
- Updated dependencies [5088364]
- Updated dependencies [4c8a112]
- Updated dependencies [9a32908]
- Updated dependencies [753904b]
- Updated dependencies [d636999]
- Updated dependencies [6876d0e]
- Updated dependencies [6eb27f5]
- Updated dependencies [293b1a1]
- Updated dependencies [f019d66]
- Updated dependencies [0a2c60b]
- Updated dependencies [d636999]
- Updated dependencies [d636999]
- Updated dependencies [1d3906b]
- Updated dependencies [d636999]
- Updated dependencies [b1a547b]
- Updated dependencies [4061bd6]
- Updated dependencies [96f0143]
- Updated dependencies [330e1b2]
- Updated dependencies [f968103]
- Updated dependencies [d636999]
- Updated dependencies [f4dc41d]
- Updated dependencies [d636999]
- Updated dependencies [3c9cb2a]
- Updated dependencies [336d558]
- Updated dependencies [4cd2b57]
- Updated dependencies [d636999]
- Updated dependencies [d636999]
- Updated dependencies [5703d7c]
- Updated dependencies [229670a]
- Updated dependencies [b8e14ae]
- Updated dependencies [83c417a]
- Updated dependencies [8bd0a23]
  - @substrat-run/contracts@0.297.0
  - @substrat-run/kernel@0.309.0
  - @substrat-run/vertical-host@0.309.0
  - @substrat-run/control-plane-api@0.309.0
  - @substrat-run/adapter-cloudflare@0.309.0
  - @substrat-run/connector-woocommerce@0.1.0
  - @substrat-run/connector-microsoft365@0.3.0
  - @substrat-run/connector-shopify@0.1.0
  - @substrat-run/connector-stripe@0.6.0

## 0.22.49

### Patch Changes

- ef9bc49: Signals for reads are on by default (K-78). The control plane's `VERTICAL_READ_SIGNALS` now selects every app when it is unset, and `off` turns them off for every app at its next upload; `all` and a list of app IDs keep their meaning, and a value it cannot read still selects none. `readSignalsApps` reads it so, and `READ_SIGNALS_OFF` names the stop value. `substrat serve` serves every app with signals on unless started with `SUBSTRAT_READ_SIGNALS=off`. A platform worker's own scopes are still not bound, the node host's `readSignals` stays off by default, and a page still asks on its interval for every read no open socket has confirmed. Takes effect at each app's next upload.
- Updated dependencies [0a1a47f]
- Updated dependencies [b3ce7d0]
- Updated dependencies [b3ce7d0]
- Updated dependencies [0a1a47f]
- Updated dependencies [b3ce7d0]
- Updated dependencies [92a68ef]
- Updated dependencies [92a68ef]
- Updated dependencies [0a1a47f]
- Updated dependencies [688053b]
- Updated dependencies [a0ed486]
- Updated dependencies [0a1a47f]
- Updated dependencies [544152c]
- Updated dependencies [8be06d9]
- Updated dependencies [0a1a47f]
- Updated dependencies [ef9bc49]
- Updated dependencies [239ba7f]
- Updated dependencies [0a1a47f]
- Updated dependencies [0a1a47f]
- Updated dependencies [99006fc]
- Updated dependencies [639a92a]
  - @substrat-run/contracts@0.296.0
  - @substrat-run/kernel@0.308.0
  - @substrat-run/control-plane-api@0.308.0
  - @substrat-run/vertical-host@0.308.0
  - @substrat-run/adapter-cloudflare@0.308.0

## 0.22.48

### Patch Changes

- a95cbfe: The uploader binds `SUBSTRAT_INTENT_CAPS=broker` on every app's script but the issuer whose mail the broker carries; the `intentCapsBrokerApps` upload option, `intentCapsBrokerApps` and `INTENT_CAPS_SETTING` are gone, and so is the control plane's `VERTICAL_INTENT_CAPS_BROKER`.
- Updated dependencies [3b355cc]
- Updated dependencies [b5f3381]
- Updated dependencies [8dab69f]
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
- Updated dependencies [1fd5440]
- Updated dependencies [8393ef7]
- Updated dependencies [11c9349]
- Updated dependencies [11c9349]
- Updated dependencies [c502ccb]
- Updated dependencies [5d9a47a]
- Updated dependencies [be85fdd]
- Updated dependencies [7b36667]
- Updated dependencies [95ec55a]
- Updated dependencies [fbbb258]
- Updated dependencies [d57ed61]
- Updated dependencies [685964d]
- Updated dependencies [fe50058]
- Updated dependencies [8c0d419]
  - @substrat-run/control-plane-api@0.307.0
  - @substrat-run/kernel@0.307.0
  - @substrat-run/contracts@0.295.0
  - @substrat-run/adapter-cloudflare@0.307.0
  - @substrat-run/vertical-host@0.307.0

## 0.22.47

### Patch Changes

- Updated dependencies [8402f91]
- Updated dependencies [4302059]
- Updated dependencies [255c2cf]
- Updated dependencies [de22772]
- Updated dependencies [1732a4f]
- Updated dependencies [a28b7fd]
- Updated dependencies [b1501d1]
- Updated dependencies [b215de7]
- Updated dependencies [e0b18eb]
- Updated dependencies [bce8bbd]
- Updated dependencies [56eed52]
- Updated dependencies [1d60eb9]
- Updated dependencies [02e819c]
- Updated dependencies [721fb23]
- Updated dependencies [c7bcf32]
- Updated dependencies [f8504f4]
- Updated dependencies [29dd4a2]
- Updated dependencies [33199d9]
- Updated dependencies [60eaa24]
- Updated dependencies [4877535]
- Updated dependencies [10acb31]
  - @substrat-run/kernel@0.306.0
  - @substrat-run/adapter-cloudflare@0.306.0
  - @substrat-run/contracts@0.294.0
  - @substrat-run/control-plane-api@0.306.0
  - @substrat-run/vertical-host@0.306.0

## 0.22.46

### Patch Changes

- 6c61b1a: A scope's alarm steps arm their own recovery when they throw, instead of leaving the scope to wait for the control plane's pass. The wake stores and arms its next look before it applies what the answer asks of the scope, and a call to a scope whose stored look is already due with no alarm behind it arms the alarm for it (no state is written), so a stuck scope asks at its next call. A due alarm that throws before it keeps its record, a handoff retry that throws, and an alarm prune that cannot judge each arm their next look; arming the live expiry has its own catch, so a throw there no longer skips the other steps. A handoff retry that throws after a round was acknowledged keeps the acknowledged mark. Each failure line names the scope, and the pass's check line names up to ten scopes it rescued. Takes effect with the next platform release (control plane) and each app's next version built on it (adapter).
- Updated dependencies [33bf5d6]
- Updated dependencies [6fba8d2]
- Updated dependencies [04d87c0]
- Updated dependencies [bed6fcd]
- Updated dependencies [2840c18]
- Updated dependencies [fa0059f]
- Updated dependencies [f2e4c81]
- Updated dependencies [e702535]
- Updated dependencies [0f4d7e0]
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
- Updated dependencies [2179a2f]
- Updated dependencies [0f4d7e0]
- Updated dependencies [0f4d7e0]
- Updated dependencies [81ca3be]
- Updated dependencies [bbde748]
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
  - @substrat-run/control-plane-api@0.305.0
  - @substrat-run/contracts@0.293.0
  - @substrat-run/vertical-host@0.305.0
  - @substrat-run/kernel@0.305.0

## 0.22.45

### Patch Changes

- e963f85: An archive retention window of `0` days reads as no window, in the sweep and in the directory that arms the reap alike (`scopeRetentionDays`), as the sweep takes no copy.

  A retention window now reads only whole decimal digits within what a date holds (`retentionWindowDays`): `0x1e`, `1e1`, `+5`, `1.0` and a value past ten thousand years are no window, for the archive, tenant, backup and access-log windows alike. `0` keeps its meaning for the tenant, backup and access-log windows.

- Updated dependencies [060463a]
- Updated dependencies [761b652]
- Updated dependencies [832af12]
- Updated dependencies [6b91fd3]
- Updated dependencies [32cc430]
- Updated dependencies [59c46c2]
- Updated dependencies [1d4b896]
- Updated dependencies [97be55e]
- Updated dependencies [8ea8c82]
- Updated dependencies [e621ae5]
- Updated dependencies [43e99d1]
- Updated dependencies [59c46c2]
- Updated dependencies [b355103]
- Updated dependencies [2029a68]
- Updated dependencies [9f153da]
- Updated dependencies [e963f85]
- Updated dependencies [3c69403]
- Updated dependencies [9dfe137]
- Updated dependencies [a3cf95f]
- Updated dependencies [e7fb2d3]
- Updated dependencies [e0e7f2a]
- Updated dependencies [ec31273]
  - @substrat-run/control-plane-api@0.304.0
  - @substrat-run/contracts@0.292.0
  - @substrat-run/adapter-cloudflare@0.304.0
  - @substrat-run/kernel@0.304.0
  - @substrat-run/vertical-host@0.304.0

## 0.22.44

### Patch Changes

- Updated dependencies [51781c5]
- Updated dependencies [df8ed0d]
- Updated dependencies [9f4b999]
- Updated dependencies [7ad47f4]
- Updated dependencies [2ffdc79]
- Updated dependencies [2fba41e]
  - @substrat-run/kernel@0.303.0
  - @substrat-run/adapter-cloudflare@0.303.0
  - @substrat-run/control-plane-api@0.303.0
  - @substrat-run/vertical-host@0.303.0

## 0.22.43

### Patch Changes

- Updated dependencies [9e172b3]
- Updated dependencies [565abf8]
- Updated dependencies [231b594]
- Updated dependencies [f1d77c4]
- Updated dependencies [39f265a]
- Updated dependencies [a468dc3]
- Updated dependencies [0d18729]
- Updated dependencies [da86dc0]
- Updated dependencies [ee65afc]
- Updated dependencies [f8ccb8b]
- Updated dependencies [ba2d959]
- Updated dependencies [2ee90bf]
- Updated dependencies [f1d77c4]
  - @substrat-run/adapter-cloudflare@0.302.0
  - @substrat-run/kernel@0.302.0
  - @substrat-run/control-plane-api@0.302.0
  - @substrat-run/contracts@0.291.0
  - @substrat-run/vertical-host@0.302.0

## 0.22.42

### Patch Changes

- Updated dependencies [b1ea25e]
- Updated dependencies [01a5799]
- Updated dependencies [0dc54e1]
- Updated dependencies [2d63b53]
- Updated dependencies [b095269]
- Updated dependencies [134aceb]
- Updated dependencies [d96d6b7]
- Updated dependencies [0b24e25]
- Updated dependencies [534597b]
- Updated dependencies [6f91101]
- Updated dependencies [312e42f]
- Updated dependencies [3324fde]
- Updated dependencies [edbf3f3]
- Updated dependencies [22e6418]
- Updated dependencies [947427e]
- Updated dependencies [5eafbb8]
- Updated dependencies [c328ce1]
- Updated dependencies [b1125b5]
- Updated dependencies [58d3319]
- Updated dependencies [01a5799]
- Updated dependencies [22eb489]
- Updated dependencies [fff305a]
- Updated dependencies [c05eded]
  - @substrat-run/adapter-cloudflare@0.301.0
  - @substrat-run/kernel@0.301.0
  - @substrat-run/control-plane-api@0.301.0
  - @substrat-run/contracts@0.290.0
  - @substrat-run/vertical-host@0.301.0
  - @substrat-run/connector-scrive@0.26.0

## 0.22.41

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
  - @substrat-run/control-plane-api@0.300.0
  - @substrat-run/adapter-cloudflare@0.300.0
  - @substrat-run/vertical-host@0.300.0
  - @substrat-run/kernel@0.300.0

## 0.22.40

### Patch Changes

- ef00fd1: The control plane no longer builds a client for a `VERTICAL_*` service binding: no config binds one, and every call to an app goes through the dispatch namespace's signed client. It says outright that its scopes live in the apps' deployments (`delegatesToVerticals`), so a storage reading for a scope no deployment resolves still fails for that scope.
- 75589fc: The relay's caller requirement can be turned on per route: `RELAY_REQUIRE_CALLER` also takes a comma-separated list of relay route paths, as the up-call line writes them; an unknown name is warned about and the names beside it still hold.
- d5989a4: The wire readiness report's first page shows what the relay's caller requirement covers (route names only) and, per relay route, the calls that arrived with no proven caller, by app.
- Updated dependencies [9855f17]
- Updated dependencies [ef00fd1]
- Updated dependencies [f6c8d5e]
- Updated dependencies [cefef8f]
- Updated dependencies [7db3541]
- Updated dependencies [d5989a4]
- Updated dependencies [dd6af8f]
- Updated dependencies [f934e95]
- Updated dependencies [93ffb1b]
  - @substrat-run/vertical-host@0.299.0
  - @substrat-run/control-plane-api@0.299.0
  - @substrat-run/adapter-cloudflare@0.299.0
  - @substrat-run/kernel@0.299.0

## 0.22.39

### Patch Changes

- Updated dependencies [7f3eedc]
- Updated dependencies [4cc6657]
- Updated dependencies [9b3aad2]
- Updated dependencies [2d0d332]
- Updated dependencies [2d0d332]
- Updated dependencies [ee7675a]
- Updated dependencies [e918ab6]
- Updated dependencies [6b7847f]
- Updated dependencies [fd9b57b]
- Updated dependencies [0021fa5]
- Updated dependencies [8437631]
- Updated dependencies [8be2e52]
- Updated dependencies [2efcdae]
- Updated dependencies [386f0db]
  - @substrat-run/control-plane-api@0.298.0
  - @substrat-run/contracts@0.288.0
  - @substrat-run/kernel@0.298.0
  - @substrat-run/adapter-cloudflare@0.298.0
  - @substrat-run/vertical-host@0.298.0

## 0.22.38

### Patch Changes

- 522c93d: A scope carried onto another script (a push to a preview, `scope bind`, adopt-serving, rebind) keeps its attachment text: the platform reads it from the source after the copy's last batch and takes it on the destination after the load (`/internal/attachment-text`), instead of the load queueing one extraction per attachment and leaving the text `pending` and out of search until a job driver has re-read every file. A row is trusted only for an attachment holding the same sha256; every other attachment is queued again, a source or destination without the route falls back to the old behaviour, and a store loaded or written meanwhile refuses the carry. Also fixes `carriesAttachmentText` being ignored by a load run in one transaction.
- 0d97032: A promote or rollback, a release into an earlier major and an environment serve to a version without the supervisor class (`SupervisedScopeDO`) are refused with 409 while installs of the app live in facets, are moving into or out of one, or cannot be read; the CLI and the dashboard's rollback say so.
- 204e577: Two first connects for one account at once (#5269): the second is answered with a 503 to try again, instead of an unexplained error, and the first one's credential is kept whole. Tried again, it renews that connection and keeps both halves.
- b2e82a1: A copy of a scope marked as carried away is refused as a source: a move onto another script, a backup and a snapshot refuse it (412) instead of storing or routing an empty copy, a restore into it and an export of it are refused (409) with nothing written, and a promote skips the safety copy of such an install and names it in `safetyCopiesSkipped` instead of refusing.
- f589f1a: A scope its deployment refuses to the platform-request drain as unknown for its tenant is filed once, with one line, and asked again once a day instead of on every 15-minute pass. Nothing is written into the scope (#4319).
- 288a688: An upload's part links answer an expiry from the same whole second they are signed at, so the platform's own check no longer refuses them on a clock with milliseconds.
- b469aac: The directory comparison writes an owner's progress once, when its comparison finishes or when a pass ends with it unfinished, instead of after every table page: about 50 fewer directory rows written per owner per run.
- Updated dependencies [522c93d]
- Updated dependencies [0d97032]
- Updated dependencies [204e577]
- Updated dependencies [2aedd53]
- Updated dependencies [b28e304]
- Updated dependencies [d18281a]
- Updated dependencies [b2e82a1]
- Updated dependencies [6015091]
- Updated dependencies [f6acc90]
- Updated dependencies [288a688]
- Updated dependencies [b469aac]
- Updated dependencies [4e0ab0f]
- Updated dependencies [cb3a91f]
  - @substrat-run/kernel@0.297.0
  - @substrat-run/adapter-cloudflare@0.297.0
  - @substrat-run/vertical-host@0.297.0
  - @substrat-run/control-plane-api@0.297.0
  - @substrat-run/contracts@0.287.0

## 0.22.37

### Patch Changes

- 49c383c: Deleting an app judges its slug-named scripts with one read of the directory by script name (`HostAdmin.scriptHolds`), answered through two new indexes, instead of reading every tenant, so the guard runs a fixed number of statements on a plane of any size, never gives up past a read cap, and writes no access-log row per tenant. `DELETED_APP_GUARD_READS` is gone with the walk it capped.

## 0.22.36

### Patch Changes

- bc61446: The directory backfill fills only a table newly added to the mirror (or switched off and on again), instead of every table for every owner; each owner keeps the table fills its object holds, counted only while stamped with its own fill's start.
- 2bf8145: An app-defined connector may declare both `oauth` and `webhook` (#5269): its signing secret is the one required field besides the access token. The consent round keeps the signing secret when it renews a connection, a typed secret keeps the round's token, and neither write takes the other half from its own input. Behind the existing switches, which are off.
- Updated dependencies [bc61446]
- Updated dependencies [2bf8145]
  - @substrat-run/adapter-cloudflare@0.296.0
  - @substrat-run/contracts@0.286.0
  - @substrat-run/control-plane-api@0.296.0
  - @substrat-run/kernel@0.296.0
  - @substrat-run/vertical-host@0.296.0

## 0.22.35

### Patch Changes

- 5b24f62: Reads and uploads at a customer's own storage (#4315): a call refused for a person is not counted against the install. The relays take the install's hourly cap as `installCap` (`SourceInstallCap`): looked at before the proof is redeemed, so a call refused for the install still spends no proof, and counted once the person's share has admitted the call.

## 0.22.34

### Patch Changes

- 127da4e: Uploads carry the delegation mark on both hosts, as reads do (#4315). Uploads to a customer's own storage (#4315): caps on starts per person (60 a minute, 1 000 an hour, in a scope) and per install (5 000 an hour, with one person's share across the install at 1 000), answered `rate_limited`, and the MCP mount withholds an answer carrying an upload proof as it does a read proof. The per-session ceiling is reserved when the proof is written, and complete has one, and it holds for the whole session. The typed-host sender for uploads is built whenever `SOURCE_ITEM_UPLOAD` is on. The switch `SOURCE_ITEM_UPLOAD` stays off.
- Updated dependencies [127da4e]
  - @substrat-run/adapter-cloudflare@0.295.0
  - @substrat-run/contracts@0.285.0
  - @substrat-run/kernel@0.295.0
  - @substrat-run/vertical-host@0.295.0
  - @substrat-run/control-plane-api@0.295.0

## 0.22.33

### Patch Changes

- Updated dependencies [11aea32]
  - @substrat-run/kernel@0.294.0
  - @substrat-run/adapter-cloudflare@0.294.0
  - @substrat-run/control-plane-api@0.294.0
  - @substrat-run/vertical-host@0.294.0

## 0.22.32

### Patch Changes

- 79a0e80: A peer call can name the contract it uses and one of its members instead of the app (`door.peerAs(c, { contract }, member, input)`): the directory resolves it through the install's binding for that contract and maps the member to the operation the bound install offers it through. The local broker, `devDelegate` and `substrat serve --peer` resolve it the same way. An entry may keep refresh tokens when its model uses a contract, with no app in `substrat.dependencies`.
- 666646d: The tenant's door to choose read or read-write for a bound folder (#4315, source-item-presign.md §11 Q3 and Q4): `GET`/`PUT /tenants/:tenantId/connections/:id/bindings/:scopeId/mode` (`readSourceBindingMode`, `setSourceBindingMode`), served only where `SOURCE_ITEM_UPLOAD=on`. It writes the stored `vc:mode:<scopeId>` choice, refuses a provider that cannot upload (`source_presign_unsupported`), lets only the holder of a connection shared with the scope (D-99) allow uploads while anyone permitted may switch back to read, audits each change as a binding change with the new optional `mode` field and the person who asked (required), and on a switch back to read writes `read` first, then calls the `abortOpenUploads` seam. Contracts add `sourceBindingModeView` (with the folder uploads go to) and `sourceBindingModeChange`. The dashboard shows the choice on the connection's page, naming the folder and stating the overwrite window of a server without conditional writes, asks before switching back to read, changes it behind `dashboard:manage-integrations`, and reads a mode change in the audit log as that rather than as a bind.
- 3ecd905: A retention for store scripts, switched off (D-101): with `STORE_SCRIPT_RETENTION=delete` the control plane's scheduled pass deletes a (driver, app) store script once its app has nothing left (`storeScriptDeleteRefusal`): never while production or an earlier major serves the app, any scope of it is not reaped, a named environment exists, a backup of a scope the directory names can still be restored, or its backups cannot be read, and only once nothing has held it for 30 days. The window is a directory record (`store_script_quiet`, `HostAdmin.noteStoreScriptQuiet` / `clearStoreScriptQuiet` / `storeScriptQuiet`) that every push and serve clears under the driver's shared hold, and every provision, import, fork, restore, preview delete and reap of a scope of the app clears under the app's shared hold (`withStoreAppHold`, `storeAppHoldKey`; `clearStoreScriptQuiet` takes `{ vertical }` too), so a scope that comes and goes between two passes restarts the window; the delete runs under the driver's and the app's exclusive holds and is audited as `deleteStoreScript` (`HostAdmin.recordStoreScriptDeleted`). `report` only reads and logs what holds each script.
- b3bb51f: A host takes `beforeConnectionsEnd`, work done as a connection just before it ends: run before a revoke, before a team turns `deleting` and before a scope is archived, outside any transaction, bounded in time, and never able to stop the change. The control plane uses it, with uploads switched on, to abort the open uploads it started in a customer's storage (`endSourceUploads`), and an unbind does the same for its scope first. A team's delete and an archive run it only when the directory will admit them, and an archive runs it for each child archived with it too. An upload it could not abort is settled `source_disconnected` and left to the customer's lifecycle rule, and the expiry clean-up stops retrying an upload whose binding or scope stays gone after three alarms (`left` in its report). A switch of a folder to read now aborts its open uploads too, after `read` is written, keeping one the storage refused for the alarm to retry. Only the person who connected a team connection may let an app upload to it, whether it is shared with the app or bound there by an every-install landing; an app's own connection keeps the app's integrations key as the rule.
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
  - @substrat-run/control-plane-api@0.293.0

## 0.22.31

### Patch Changes

- ce347d4: A connector's `dispatch` call may carry its credential's binding (`credentialBinding`), and a failed answer may carry what it landed before it failed (`land`), so a lookup placed on a connector's own script leaves the same rows and the same error as it does in process (D-73's Bolagsverket pilot, #3377). The control plane sends Bolagsverket's lookup to its script only behind `CONNECTOR_DISPATCH_HOP`, and times it both ways behind `CONNECTOR_HOP_TIMING`; neither is set in any environment.
- 1d32913: An app-defined connector may declare `oauth`: the platform runs its consent round (PKCE, one exact redirect address on the control plane, the connect state naming the person and the scope) and renews its token before injecting it, one renewal per connection at a time. Behind `APP_CONNECTOR_OAUTH`, set in no environment (#4806).
- de00898: Deleting an app also deletes the scripts named after its slug (its serving script and each earlier major's), once nothing can need them, so the same slug can be pushed and promoted again; a promote that still meets such a script is refused with a 409 that says why.
- 79daa62: Suspending an app turns its machine client off at its team auth-server, and the same client is on again whenever the app is live again (an unsuspend, or a restore after an archive made while it was suspended), with the same id and secret: nothing is deleted or registered anew. The suspend happens even when the auth-server cannot be reached, or it or its team is not active; it then answers 502 and the same request repeated finishes the client. A client an operator had disabled stays disabled after the resume. New issuer verb `PATCH /internal/machine-client` (`machineClientPause`).
- 770c5eb: One answer for an oversized delivery (#4806): a webhook call declaring a body over the bound is a 413 before anything is looked up, and one whose body runs past it is answered as an unknown connection is. `connectorWebhookResponse` builds the answer the route sends.
- 8d3530d: Staff can call a read an app declares it serves to staff (#4737). An app names each one in `staffReads` on `mountPlatformSurface`. A read gets no `env` and no host, only the scope's read-only console (`sql`), so it cannot write through what it is handed. `sql` refuses what the console hides (`hiddenQueryRefusal`) and takes bound values (`scopeQueryParams`, on both hosts' `introspectScopeQuery`), so a value staff gave is never read as SQL. It is served at `GET /internal/staff-read/<name>` and listed at `GET /internal/staff-reads`. The control plane serves it at `GET /tenants/:tenantId/scopes/:scopeId/staff-reads/:name`. Only staff may call it. The control plane checks that the scope belongs to the tenant, and asks only at that one route, so no other `/internal/*` route can be reached through it. It bounds the time to 30 s and the answer to 1 MiB, holds back any answer that contains the platform credential, and writes an `appStaffRead` access-log row naming the staff member before the app is asked, then a second row with the outcome (`VerticalClient.staffRead`, contracts' `staffReadName` and bounds).
- 97e5d08: #4379: once a tenant is reaped, its own studio workspace is deleted too: every project's hosted repositories, sandboxes, chats and build records, with each project's conversation record deleted 30 days later. Never while the tenant is still deleting and can be restored. The builder checks with the control plane that the tenant is reaped and refuses anything else, refuses while a turn or a build runs, and the control plane retries until it is done; a team's own GitHub repository is never deleted. Staff can list what would go first with `GET /tenants/:tenantId/studio-workspace`.
- Updated dependencies [b50cd80]
- Updated dependencies [ce347d4]
- Updated dependencies [1d32913]
- Updated dependencies [2e9f3c8]
- Updated dependencies [de00898]
- Updated dependencies [86114f7]
- Updated dependencies [a14fd1a]
- Updated dependencies [79daa62]
- Updated dependencies [770c5eb]
- Updated dependencies [45c1d9e]
- Updated dependencies [4aa2521]
- Updated dependencies [8d3530d]
- Updated dependencies [97e5d08]
  - @substrat-run/contracts@0.283.0
  - @substrat-run/kernel@0.292.0
  - @substrat-run/adapter-cloudflare@0.292.0
  - @substrat-run/control-plane-api@0.292.0
  - @substrat-run/vertical-host@0.292.0

## 0.22.30

### Patch Changes

- ed1a82f: An app-defined connector may declare a webhook (`webhook: { scheme: 'github' | 'slack-v0', secretField, handle }`): the platform verifies the provider's call with a secret the app's code never reads, bounds its size (and, for `slack-v0`, its age), answers a repeat it still remembers without running it (up to a day for `github`, ten minutes for `slack-v0`, the last 500 per connection, so a landing must be safe to repeat), answers the provider and only then hands the app the verified delivery, landing what it answers per scope. Behind `CONNECTOR_WEBHOOKS`, off in every environment (#4806, D-100).
- ad3e82a: An app's own builder, signed in as a person, sets and takes back a named environment's settings, peer pairs, peer recordings and connector recordings; production, an environment holding a copy of production's data, a push token and another team are refused.
- 4523e1f: A tenant's connection can be shared with named scopes of its app (#4823, D-99): `PUT /tenants/:tenantId/connections/:id/shares/:scopeId` (only by the person who connected it), `DELETE` to take a scope off, `GET …/shares` to read the list, and `shareConnectionScope`, `unshareConnectionScope` and `listConnectionShares` on the client. A scope on the list binds the connection through its own on-request landing with its own options, as it binds a connection of its own, and the bindings read with `connections: true` answers it under `shared`, label and status only. A scope off the list is answered as if the connection did not exist. Taking a scope off ends its use at once: its landing key and binding are taken back there, and what it landed stays. Each change is a `shareConnectionScope` audit row (`HostAdmin.recordConnectionShareChange`). Nothing is shared by default, and an every-install landing is unchanged.
- e8a1f15: A schedule that was not due leaves no sweep-run row. A pass that ran nothing and failed nothing queued one `skipped` row per schedule per scope, and the directory stored each with its indexes. Only a run, a failure, a schedule switched off or held (now with its reason in the row), a bound connector with no sweeper and a freshness verdict that never landed are recorded now, plus one `skipped` schedule row about every ten minutes per scope so the dashboard still sees its sweeper (`schedulePulseDue`). The control plane drops a reason-less `skipped` schedule row from an older package, keeping that pulse. A scope's schedule-state row is written only when its time, status or call changed.
- a5ad15a: K-63: a call to an app's people master reaches only the install the tenant bound as its master. The `PEOPLE_MASTER_BINDING` switch and the answer by name it fell back to are removed: the directory, the routing read model and the drain refuse an unbound master (`master-unbound`) on every host, and a directory's peer answers published before this are computed again once. A promote now binds the people master as the install step does, whatever `PEOPLE_BINDING_BACKFILL` says; that switch gates only the staff backfill's writes.
- 035cd88: A release of a listed plugin that grows what the install review shows is ranked major, so a promote within its major is refused and the admin sees the widening at the move to a new major (D-84, #3615; owner question Q5 stays open and this is its recommendation). `pluginWidening` compares the manifest fields the review is computed from (`INSTALL_REVIEW_SOURCES`, which `InstallReviewFacts` is held to by its type) rather than a list of its own, so a standing grant added to a connector, a dropped `credential: 'injected'`, a public read, a registry export or an issuer scope each count. `classify` takes the version's stored manifest beside the three artifacts (`Artifacts.manifest`); a caller that holds none ranks as before, and an app is judged when either side's model says `plugin: true`. A base version that recorded a manifest but no artifacts (pushed before they were kept, or while private) has its manifest compared with the head's on its own instead of not being judged at all; a base with neither is refused as not judgeable when the head is a plugin. A plugin that drops a declared `outbound` list (an empty one included) is ranked major too, since an undeclared list leaves egress unenforced; and a head with no readable manifest over a plugin base that recorded no artifacts is refused rather than passed.
- ac5928e: Uploads straight to the customer's own storage, end to end, behind a switch that is off (#4315). A connector may declare `upload` beside `presign` (its provider's limits, whether it honours conditional writes, and one hook per S3 step: start, parts, status, complete, abort), carried as the new `upload` connector-call role. Host code moves an upload on with `uploadSourceItem`; the platform redeems each step's proof with the app's deployment, builds the key from the bound folder, refuses a folder connected read-only, judges every link it hands back with the headers the browser must send, resumes from what the storage says arrived, completes from ListParts with `If-None-Match: *` where the server takes it (and on a server without conditional writes plans every upload as parts, so nothing reaches the name before its last look), and lands the file through the binding's operation as `content: 'at-source'`. An upload the browser never finishes is aborted from its connection's own alarm; nothing the platform did not record is touched, and no finished file is ever deleted.
- 01e4e7e: K-64 (#4187): a deployment's capability record names the platform host build its upload carried (`platformHost`), the directory answers it by script (`deploymentPlatformHostOf`, `createDeploymentHostReader`), and the router reads it to decide whether a store proof's confirmation came from platform code, for the apps `STORE_PROOF_ATTESTED` names (off by default).
- c20c8fc: A tenant's due-work object writes nothing when the pass hands over work it already holds unchanged: a row whose next time and attempts stay as they were is not re-put (unless its run is in flight, when the handoff still moves its generation), and an earliest the tenant due index already holds is confirmed with a read (`note(…, unchangedSince)`, answered `unchanged`) instead of rewritten. An index that lost the row, or holds a newer note, is written again as before.
- Updated dependencies [ed1a82f]
- Updated dependencies [ad3e82a]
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
  - @substrat-run/control-plane-api@0.291.0
  - @substrat-run/vertical-host@0.291.0
  - @substrat-run/kernel@0.291.0
  - @substrat-run/adapter-cloudflare@0.291.0

## 0.22.29

### Patch Changes

- 6eb82da: An app's Settings tab lists the outside apps that may call its API for a person who signs in, edited by whoever may change the app's sign-in settings. The dashboard registers the app's API at its team auth-server beside its MCP endpoint, and delivers the list there, only when that auth-server says it enforces the list and the person's consent; an older one gets the MCP endpoint alone, and the list applies once it is updated. A configure through the control plane now answers what the instance says it enforces (`enforces`), and a configure with no entries only asks.
- 37f61d0: The control plane's `deploy-build` line, and a few operator lines beside it, carry a short `message`, so the staff logs search finds them.
- 4609b97: K-68: the fleet's connection list (`GET /connections/health` naming no tenant) has its own switch, `DIRECTORY_CONNECTION_LIST`, off unless set. Under `compare` the directory's copy answers and the lake's list is compared after the answer, at most one comparison at a time and one a minute per isolate, each given 20 s, the difference logged as counts. Under `lake` the lake answers, as `DIRECTORY_FLEET_LISTS=registry` used to make it. `DIRECTORY_FLEET_LISTS` no longer moves the connection list.
- d837ebc: #4137: seating a role at a scope whose type does not declare it is refused with `reason: role_not_on_scope_type` (`ROLE_NOT_ON_SCOPE_TYPE`, `roleNotOnScopeType` in the kernel), on both hosts. `/internal/reconcile` answers name the version the deployment runs (`x-substrat-running-version`, from `SUBSTRAT_VERSION_ID`). A `provision-reconcile` intent refused for that reason by a deployment stating it runs the due version now ends on its first attempt instead of retrying a hundred times; its error quotes the app's refusal as one capped line. A refusal from a deployment on another version, or one that names none, is retried as before. A reconcile run from the tenant's alarm stops for the same reason instead of backing off. Any other refusal still retries. The failed intent records `{ outcome: 'cannot-reconcile', versionId, reason }`, so the scope does not ask again on that version; the next promote asks afresh.
- 103d2e7: Reads at the customer's storage (#4315), behind the switch that is off: one person's hourly share of an install (600 read links, 300 `process` calls) is also counted across every scope of the install when a proof is redeemed, so a person in many scopes cannot use up the install's hour alone. `SourceReadRelayOptions.withinPersonCap` asks it; over it the answer is `rate_limited`.
- Updated dependencies [6eb82da]
- Updated dependencies [37f61d0]
- Updated dependencies [3725b80]
- Updated dependencies [4609b97]
- Updated dependencies [d837ebc]
- Updated dependencies [103d2e7]
- Updated dependencies [653ae21]
  - @substrat-run/control-plane-api@0.290.0
  - @substrat-run/contracts@0.281.0
  - @substrat-run/adapter-cloudflare@0.290.0
  - @substrat-run/kernel@0.290.0
  - @substrat-run/vertical-host@0.290.0

## 0.22.28

### Patch Changes

- bc0485f: Where `DELIVERY_BROKER_PEER` gives a scope's queued peer calls to the delivery broker, a call the broker owns stays its own, retries included. A drain that holds nothing else for the broker (the broker's kick, and the drain object's return for what one left pending) leaves a young `peer-invoke` intent to the broker's peer receiver (`brokerPeerHold`), and runs one only when the broker's live receiver names it in its ask (`peerCall`). That is the way back from the peer receiver, and also how a call handed off before the scope was told `peer` gets delivered. The scope's own kick as it goes live holds no peer call. With the switch off, nothing changes.
- 6d2532f: A connection's grant can name one entity of the scope instead of the whole scope (#4857): the connection holds the key on that entity and what lies beneath it, by the walk a person's narrowed grant takes, and is refused everywhere else in the scope. The entity's existence is not checked. A grant without an entity means what it did. The directory records a narrowed grant in a table of its own, which older code never reads, so a rollback cannot deliver it as a scope-wide grant, and a reconcile takes off a narrowed key no record holds any more. A scope binds its own connection on one entity through a route of its own, `/internal/connections/bind-entity` (`bindConnectionOnEntity`), which an older platform answers 404 with nothing granted; the scope-wide bind refuses an entity rather than dropping it. The checks before a bind, a sweep or a write-back no longer count a key on one entity as held on the scope.
- 96d17b4: A named environment is bound for a contract as its app's install is, to its pair and never to production (D-83, D-89). `scopeContractBindingsIn` answers a scope's contract bindings: an install's are the tenant's own rows, and a named environment's scope is bound, for the same contracts, from every environment of a bound app whose pair it is, read by the edge rule its calls already follow. Both hosts' `contractBindingsTo`, a cut-over tenant's object and the event relay read it, so a call, a queued write and an event taken through a use reach an environment's pair by the contract, and nothing is stored for it. An environment's binding never takes more personal data, or acts as the person more, than production's install's use does, and the relay lists an environment's bound subscribers from its pair. Whatever moves production's binding (made, narrowed or cleared, its caller's version, its caller archived or returned, a pair) re-seats the environments bound from it: the pure host in the same call, the hosted directory on the tenant's due work, whose alarm runs the environment's seat (`environmentScopesOfAppsIn`, `environmentScopesBoundFromIn`). Hosted, an environment is bound for a contract only while the tenant's reconciles run from its alarm (`RECONCILE_OWNER`); with it off the directory and the relay bind a named environment for no contract, and a define or a serve of an app taking part in a contract binding says so (`ENVIRONMENT_CONTRACT_BINDINGS_WAIT`).
- d161857: K-68: behind `DIRECTORY_ROUTE_READS` (off unless set), the router's miss read for a tenant cut over with every table it joins is compared with that tenant's object (`compare`) or answered by it (`object`). The version and serving policy come from the registry's rows, a residency-pinned name is answered too, and a tenant that is not cut over is answered by the directory's copy in every mode. Under `compare` the comparison runs after the answer, bounded; under `object` the object is given 500 ms, and past that, or on an error, the copy answers.
- 7d1caf4: The platform's routes module answers a routes facet that does not answer at all, because its code throws as it is loaded or outside its handlers, with a `500` problem document that carries none of the app's error text, and logs the error. Before, the throw left the script and the runtime answered with its own exception page. It is supplied only behind `ROUTES_FACETS`, which is set in no environment.
- 0a8ebea: D-88: a team held at the serving ceiling has its background work wait as a paused team's does. `HostAdmin.backgroundHoldOf` reads the tenant's own row for the later of its pause and its hold, in one read, and the schedule pass, the connector sweeps and inbound mail's delivery skip the tenant through it, leaving the work due. The platform-request drain reads the same while `BILLING_ALLOWANCE_PAUSE` or `BILLING_SERVING_CEILING` is on. A hosted app's scopes are delivered the hold with their lifecycle (`ScopeLifecycle.heldUntil`, moved with the tenant's revision), which holds their background doors and refuses no write. With both switches off nothing is held and nothing extra is read.
- af4c31f: Short-lived read links to one file kept at the customer's own storage (#4315), behind a switch that is off. An app declares `sourceReads` and mints a single-use proof in an operation with `ctx.sourceItems.mintRead`, recorded in a new `_substrat_source_reads` spine table on both hosts (kept 90 days). A connector may declare a `presign` role; host code asks with `presignSourceItem` and opens a file with `mountSourceItemOpen`. The platform redeems the proof with the app's deployment, checks the minter's key again, judges the item inside the bound folder and the link itself, and chooses the response headers from the file name. `fileSourceChange.content` gains `'at-source'`. `PERMISSIONS.md` shows an app's source reads.
- ca17eeb: The header check for read links to a file kept at the customer's storage (#4315), behind the switch that is off. A connector's `presign` definition gains a required `sample` hook (the new `presign-sample` role) naming one file under the bound folder. The platform signs that file with test header values, reads one byte from the customer's server under the typed-host rule of D-98 with no redirect followed, and records on the connection whether the server honours the headers. It runs when a folder is bound, when the connection is tested (shown as "Files open in a browser"), and from a read whose pass is missing, older than 7 days or for an earlier address. A browser link is issued only after a pass.

  The check is recorded per host a link names, so in virtual-hosted style each bucket's server is checked apart, and the check's values are made of its nonce.

- ed557c0: Reading a file kept at the customer's storage on the app's server (#4315), behind the switch that is off. A connector may declare `process: { tasks, run }`: the app mints a proof with `audience: 'process'` and calls `processSourceItem`, and the platform runs the task as the connection and lands what it answers through the binding, once the item is judged inside the folder. Read links and `process` calls are capped per person (120 and 60 a minute, 600 and 300 an hour) and per install (6 000 and 3 000 an hour), answering `rate_limited`. A mint for a call another app or an agent makes for the person is refused, an MCP tool answer that carries a read proof is withheld from the agent, and a connector declaring `presign` without a secret to sign with, or `process` without a binding, is refused. The presign route refuses a proof minted for `process`.
- 246ded4: Staff can backfill the builder-studio projects removed before a removal marked them for deletion (`POST /builder-studio/removed-projects/backfill`): a dry run by default, a project marked only when no studio workspace of its team still lists it, its 30 days counted from the run, and each page written to the admin log (`backfillStudioRemovedProjects`). Staff drop a mark made by mistake with `POST /builder-studio/removed-projects/:projectId/keep` (`keepStudioRemovedProject` on the admin log), and the daily purge asks the team's agent and every admitted scope's again before it deletes. `HostAdmin.studioAdmittedScopes` lists a tenant's scopes with a studio admission on record, and `ControlPlaneClient.studioAdmittedScopes` reads them.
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
  - @substrat-run/control-plane-api@0.289.0
  - @substrat-run/adapter-cloudflare@0.289.0
  - @substrat-run/vertical-host@0.289.0
  - @substrat-run/model-providers@0.9.0
  - @substrat-run/kernel@0.289.0

## 0.22.27

### Patch Changes

- 75a34a0: The control plane's daily pass reads yesterday's memory resets of the builder's Durable Objects and files one `builder.memory` finding for staff when there were any; the builder sends each release's size with its build (#2931).
- defc3e5: An app's declared issuer scopes (`substrat.issuerScopes`) are now part of its permission surface. `substrat push` carries them in the registry the permission digest covers, and the control plane refuses a push whose declaration and registry copy disagree, so a version that adds or drops a scope cannot be promoted without the permission acknowledgement. The promote diff names each scope gained or lost, in `substrat promote`, the dashboard's promote dialog, Permissions tab and release ledger, and the console. A promote or rollback that moves the scopes settles the machine client of every install it moved in the same request, so a narrowing is taken from the client at once; the answer reports it as `machineClients`. An app that declares issuer scopes needs this CLI to push.
- 8683815: A model call a vertical never reports can be metered from AI Gateway's count (#3322), behind `MODEL_USAGE_BACKSTOP`, which no environment sets. With it on, the model reconciliation records each `gateway-only` day of a (tenant, scope, model) as one ledger line: the gateway's input and output tokens, priced from the platform's rate card under the scope's own vertical (`runModelReconciliationPass`'s new `backstop`). Only a (tenant, scope) day with no ledger line for any model is counted, read again just before the write, and the drain drops a line that arrives for a scope-day already counted this way (`modelUsageHandler`'s new `backstop`), so no call is counted twice. The platform's own model callers, the dashboard's AI explanations and Ask among them, are never counted (`PLATFORM_MODEL_VERTICALS`). Only Workers AI is billed this way; a rate with tiers records the line unpriced. Off, a gap is only filed, as before.
- 58ae1d0: Staff can read who holds which role in an app's scope and take back one named seat (#3721): `substrat scope seats <scopeId>` lists each seat with the holder its role records (`unrecorded` for a role stored before holders were recorded), and `substrat scope unseat <scopeId> --principal <id> --role <key>` prints the role's seats and takes back the one named, in the app's own deployment. It never takes the owner of record's seat in the owner's role, nor their last seat; a seat in a role stored `holder: 'system'` is taken only with `--system-held`; each take-back is audited as a member change (`take-back`). New staff-only routes: `GET /tenants/:tenantId/scopes/:scopeId/role-seats` and `POST …/role-seats/take-back`; on the app, `/internal/role-seats` and `/internal/role-seats/take-back` (an app pushed before them answers that it must be pushed again). The refusal of a system-held role whose seat predates recorded holders now names the two commands.
- cf532aa: A scope can list its own live connections, bound or not (#4828): `listOwnConnections({ controlPlaneUrl, tenantId, scopeId })` in `@substrat-run/vertical-host` answers each one's `connectionId`, `provider`, `label`, `createdAt` and whether it is `bound`, so an app can find a credential an earlier disconnect left and revoke it. It is the bindings read asked with `connections: true` (`ownConnectionSummary` in `@substrat-run/contracts`), on the same route and with the same refusals. It never answers the credential, a revoked connection, the tenant's connections or another scope's.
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
- Updated dependencies [8683815]
- Updated dependencies [5f74a5a]
- Updated dependencies [fd57ead]
- Updated dependencies [58ae1d0]
- Updated dependencies [d0f05f9]
- Updated dependencies [cf532aa]
  - @substrat-run/adapter-cloudflare@0.288.0
  - @substrat-run/vertical-host@0.288.0
  - @substrat-run/contracts@0.279.0
  - @substrat-run/kernel@0.288.0
  - @substrat-run/control-plane-api@0.288.0
  - @substrat-run/model-providers@0.8.0

## 0.22.26

### Patch Changes

- b12ef4f: An app that declares `substrat.issuerScopes` gets its machine client at its own team auth-server, registered the way its sign-in client is: at install, on an Identity change and from the Apps list for installs that came before. The control plane reads the scopes from the version the app runs and the issuer from the app's recorded sign-in (an auth-server of the app's own team only), and delivers the client id and secret to the app alone, as `substrat:machine`. No answer carries the secret. A repeat keeps the same client and secret, a declaration that is dropped removes the client, and deleting the app or moving its Identity removes it at the issuer it leaves. New tenant routes: `POST` and `DELETE /tenants/:tenantId/scopes/:scopeId/machine-client`.
- 1e4ce35: D-90 (§5): the hosted transport for a queued peer call the broker delivers itself. The platform broker's peer receiver asks the control plane to deliver one call (`peerIntent` on the drain door, `brokerPeerAsk` / `brokerPeerAnswer` in contracts), which runs the drain's own step for it, behind the control plane's `DELIVERY_BROKER_PEER`, off by default. A call the broker delivered records `deliveryPath: 'broker'` on its receipt, and the readiness read counts it.
- 544ca3a: connector-scripts.md §5.1: a `reconcile` placed on a connector's script lands through a door the router signs (K-58) for the call's script, tenant, scope, connection and record, kept in the connection's own state and closed when the call answers. Each landing carries its own nonce and lands once (`connectorLandingDoorClient`, `landThroughDoor`). As for a probe or a send (D-81), a reconcile reaches a script only where the script declares it enforces a binding carried in the call, which the reconcile carries. Off everywhere: no registration declares the placement and the door's bindings are set in no environment.
- e033bb3: connector-scripts.md §5.2: a `send` placed on a connector's script carries a nonce the platform claims in the connection's own state, bound to the digest of the call's canonical body (`connectorScriptCallBody`), and the script's door consumes it once before it sends (`ConnectorSendNonceGate`, through the egress worker's `connector.substrat.internal` line). A replay, an expired nonce, another body, another connection and a consume after the call answered are refused. The router admits a send to a script only with a nonce and frames its attachments. As for a probe (D-81), a send reaches a script only where the script declares it enforces a binding carried in the call, which the send carries (`credentialBinding`). Off everywhere: no send is placed on a script until a registration declares one and `REMOTE_CONNECTORS` names it, and the egress worker's door is bound in no environment.
- 313a864: The directory answers a link's own scope on the membership read, which the dashboard's cut-over asks for.
- ac3657c: The directory answers `scopeIdentityLink`, which the dashboard's team-record copy calls to name a link's scope in place.
- 42c252d: D-81: a platform connector's credential binding is enforced for every provider with no exception. `CREDENTIAL_BINDING_OBSERVE` is removed (a value still configured is ignored), so Bolagsverket's client secret is refused before it is sent anywhere but its token host, in process and in its script, which now holds a call that carries no binding to its own declaration. The hop comparison (`PROBE_CONNECTOR_HOP`) is removed with it, its timing read in TEST on 2026-12-23.
- 01f927c: A routed event to a vertical-defined connector goes through the scope's own connection bound to it, so an own connection left unbound (after an account change) no longer shadows it, and an event may name one of several bound connections by a top-level `connectionId` in its payload; naming one the scope has not bound is refused in the same words whatever it is. An event that names none from a scope with several of its own bound is dispatched exactly as before, with a warning naming the app and the count.
- 26fb7ea: D-83: a named environment's scope is seated as an environment's when its name is defined, on every serve and by `substrat scope provision` (no longer refused 409 for having no owner of record), so a clean-room environment's declared peers hold grants and a call from the same-named environment of a peer app is answered. Its peers are seated no further than the app's install holds them: `peerSeats` takes a cap (`peerSeatCapOf`), a peer status row carries the keys it holds (`held`), and the seat is a route of its own, `/internal/environment-seat`, which a host answers only when it can apply the cap (`appliesPeerCap`), so a deployment whose packages predate it is refused with nothing seated. The cap is stored in the scope and bounds what its peers hold, so the next seat takes back a key the install lost and gives back one it regained (`capPeerDeclarations`). A move into a facet and back carries the source's cap with the scope.
- 20d0a32: connector-fortnox: an invoice file of 1 MiB or more, whose response states its length, goes to the app as a stream and is never held whole or copied (#4471). A smaller file, or a response with no stated length or with a `Content-Encoding`, is read whole as before. A deployment that predates the streamed route answers 501 and stores nothing; the file is then fetched again for the buffered route, and the rest of that pass reads whole. `FortnoxApi.archiveFile` is unchanged; `openArchiveFile` is new.
- fbe3bb9: Mail-in works with a Gmail automatic forward (#3563): Gmail's forwarding confirmation, when proven to come from Google, is admitted past an allowlist and held on the address (`MailInAddress.forwardingConfirmation`: the code and the asking address, never the link) instead of landing in the app, and the dashboard's Inbound email card shows the code. An allowlist entry for a whole address now also admits its `+` subaddresses on the SPF-proven envelope sender, which is how Gmail sends a forward.
- f52b6a2: `REFUSE_OLD_SPELLINGS=on` makes the control plane refuse a push that still writes a spelling the one dependency replaces (D-89, Q5). Unset, the default: such a push is warned with the exact replacement and still publishes.
- 70a4df5: R2 joins the platform's Cloudflare costs (#3316): each bucket's peak stored bytes and its class A and B operations per day, a tenant's own file bucket charged to that tenant and every other bucket to the platform, at list price before the free tier, with R2 Standard storage at $0.015 a GB-month until 2027-03-14 and $0.0185 from 2027-03-15. Measured only: no tenant's price, allowance or gate counts it. A day whose R2 read failed, or was read before R2 was, shows R2 as not read, never as $0, and the daily pass reads its R2 again while Cloudflare still answers for it (31 days). The console shows it in the cost chart by dimension and beside the script fee.
- 1b7cfd5: A card or a not-billable mark releases a team's serving hold and background pause only while it is held: a `payment-method` grant whose `expiresAt` has already passed no longer releases them until the next check.
- 1c28bc4: A scope can end its own connection (#4828): `requestConnectionRevoke(ctx, { connectionId })` in `@substrat-run/kernel` asks for it after the operation's own check. The drain takes the binding's landing key back, drops the binding, takes back every other key the connection holds on the scope, and revokes it, which deletes the sealed credential and the connector's state; the row and its audit entry stay without the credential. The revoke's audit row names the person who asked (`revokedBy`, a new optional argument of `HostAdmin.revokeConnection`) beside the relay actor. A binder that cannot unbind does not hold the revoke back: its key is taken back and the binding left is recorded as a failed binding change. Only a connection the scope owns is reached: the tenant's, another scope's and an unknown one are refused alike. A repeat answers revoked again. The app hears `connection.revoked` only once the directory reads the connection revoked, and `connection.revoke-refused` otherwise. Both adapters now refuse a connector-state write for a revoked connection, so a sweep still running when it was revoked leaves no state behind.
- b629a68: The Auth Server's platform sign-in self-heal says it is made on the proven caller alone (`SOCIAL_RELAY_SELF_PROVEN_HEADER`). The control plane refuses such a call it cannot prove, and an upload no longer counts a bundle carrying the mark as making the `social-relay-self` up-call on the shared credential (K-58 step 7).
- 692ecdb: Staff can mark a team not billable (D-88, amended 2026-12-24). The platform-granted `not-billable` entitlement carries no plan and an optional end; the reason is kept only on the admin-log row, through the new audit-only `note` on `grantEntitlement`, which no grant stores and `GET /admin-log` shows only to staff. Ending a mark is a row of its own, so who ended it is recorded beside who set it. The staff routes `/tenants/:tenantId/billing/not-billable` set and end it, and so does `substrat billing not-billable`. Every place that judges a payer asks `readPayerStanding`; a mark is not a card for the second-team limit. The console shows the mark on the tenant page, the tenant list and Meters, and the dashboard's Billing tab says the team is not billed. The mark counts in no licensing meter (`foldMeterReading`). A card granted or a mark set releases the hold and pause of every tenant the payer pays for, even when the payer's own row already reads clear.
- d99e9f2: `syncConnections` (and `/internal/connections/sync`) takes an optional `connectionId`: only that binding is polled, and only its own last minute refuses the call, so a scope can sync one of two bindings of one provider. A connection that is not of the provider and bound to the scope answers 404 in the same words whatever it is.
- a7ba5b2: The owner seat the platform relays keeps `addressReserved`, and the dashboard's Visit opens an app whose seat is unclaimed, unreserved and past its first-sign-in window through a freshly minted claim link, so an owner or admin opening an older app is seated instead of meeting a 401.
- Updated dependencies [b12ef4f]
- Updated dependencies [e2ca65c]
- Updated dependencies [1e4ce35]
- Updated dependencies [544ca3a]
- Updated dependencies [e033bb3]
- Updated dependencies [42c252d]
- Updated dependencies [accc763]
- Updated dependencies [01f927c]
- Updated dependencies [26fb7ea]
- Updated dependencies [8437662]
- Updated dependencies [20d0a32]
- Updated dependencies [d8a2234]
- Updated dependencies [e8bc0e6]
- Updated dependencies [a352869]
- Updated dependencies [fbe3bb9]
- Updated dependencies [e2a4ca1]
- Updated dependencies [313a864]
- Updated dependencies [f52b6a2]
- Updated dependencies [6376985]
- Updated dependencies [1890afb]
- Updated dependencies [d6fddf3]
- Updated dependencies [70a4df5]
- Updated dependencies [1b7cfd5]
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
  - @substrat-run/control-plane-api@0.287.0
  - @substrat-run/kernel@0.287.0
  - @substrat-run/adapter-cloudflare@0.287.0
  - @substrat-run/vertical-host@0.287.0
  - @substrat-run/connector-fortnox@0.18.0
  - @substrat-run/connector-scrive@0.25.0
  - @substrat-run/oidc-rp@0.20.0

## 0.22.25

### Patch Changes

- 1dc613c: Staff can open one admin row's whole archive in the lake (`GET /directory-lake/admin-archive/:id`): the newest version's sealed copy only, or its projection with why it cannot be opened. An opening of the admin archive leaves its access row also when it throws.
- 7a83f97: D-88: while a team's background work is paused at its free allowance, the platform-intent drain leaves its app's mail, connector calls and queued peer calls pending, unsettled and spending no attempt, and runs each once on the first drain after the pause ends (`backgroundPause` on `drainScopePlatformRequests`, `drainAllowancePause`, `allowancePauseHolds`). Every other kind runs as before, and the sign-in issuer's and the billing app's scopes are never held. The tenant's pause is read only while `BILLING_ALLOWANCE_PAUSE` is on, once per drain, so a team that is not paused drains as it did.
- db39f7e: D-81: a serve always refuses a version whose connector binds a secret to no host; the `unboundCredentialServe` option is removed. The control plane enforces every platform connector's credential binding unless `CREDENTIAL_BINDING_OBSERVE` names the provider, which replaces `CREDENTIAL_BINDING_ENFORCE`; leaving the setting out enforces every provider.
- 364ca9d: D-84: bundle admission is the only path; the `bundleAdmission` option and `BUNDLE_ADMISSION` are removed. A release the platform built is admitted on publish, any other version waits for staff to approve its exact bytes, a version with no digest is admitted by nobody, and an upload whose bytes read back differ from those stored at its push is refused.
- 823d9c7: A push never reaps or empties a named environment: `--refresh` on one is refused, and so is a push while an operator has it suspended or archived. Its data goes only with `substrat environment rm <name> --delete-data`. A tag named an environment while a push runs is judged again in the push's own writes: its reap claim and an expiry on an environment's preview are refused in the directory write, and naming a preview a push has claimed is refused.
- f996fbd: A named environment given connections of its own now sends its own mail through its own mail connection, and its scope is reconciled as soon as its own connection is stored, with no switch: `ENVIRONMENT_OWN_MAIL` and `ENVIRONMENT_OWN_CONNECTION_RECONCILE` are gone.
- 52b7dda: A release whose scopes run as facets is uploaded with the platform's own exit to the egress gate (`SubstratFacetEgress`, named by contracts' `PLATFORM_FACET_EGRESS_ENTRYPOINT`), exported by the platform entry over any export of that name in the app's entry. Nothing reaches it until a deployment switches its facets onto the gate (`SUBSTRAT_FACET_EGRESS=gate`), which no upload does.
- b177de0: The control plane can point a named app's scope facets at the egress gate (`FACET_EGRESS_APPS`, set in no environment): the uploader writes `SUBSTRAT_FACET_EGRESS=gate` on such an app's release that carries a scope facet, and refuses the upload when no gate is bound with the version's declared hosts or the release carries no facet exit.
- f51e41b: `substrat preview create --keep-world` keeps a seeded preview's world as it stands when its build never recorded its end, and builds nothing. keepWorld keeps only what a build left: with no build left open the push is refused and nothing is seated, built or changed (a preview never seeded is not seeded by it), a fresh preview is built as any is, and a build left open with nobody seated is built under a key of its own. A deployment from before keepWorld, read only by its unknown-field refusal, is answered with the vertical-host release that takes it.
- f8706e1: An app's deployment now holds the platform's other scope doors to the tenant they were made for, as it does the revokes: a connection's grant (`/internal/connector-grant`) and revoke (`/internal/connector-revoke`), the schedule kill switch (`/internal/system-switch`) and the capability read (`/internal/capabilities`). A call naming a scope the deployment does not hold for that tenant, or one with no tenant on record yet, is refused with a 409 before anything is written or read. The tenant rides an optional body field (a query parameter on the read), so an app built before it drops it and answers as before, and a control plane built before it is answered as before.
- 3f108ef: K-58 step 7: `platformSignedFetch` takes a `withhold` answer per call; when it answers true the call goes on the envelope alone, without the shared platform credential, and one that cannot be signed is refused. The control plane's `WIRE_LEGACY_WITHHOLD` (`off`, `canary:<app>` or `fleet`; off by default) answers it for the scripts of an app it names that hold a platform value of their own. On both signers, a value the setting refuses still withholds nothing, and now warns once per reason, never naming the value.
- 91c16d6: A promote onto a release that takes its people from another app settles each install it moved as the install step would (the tenant's one live install of the master, or a held binding recorded as the master's). It writes only where `PEOPLE_BINDING_BACKFILL=on`; elsewhere it writes nothing and answers what it would bind (`peopleBindings.dryRun`, `wouldBind`). Either way the answer, printed by `substrat promote`, lists the installs whose tenant must still choose. The owner seat says when an install owes that choice (`peopleChoice`), and the dashboard's app page shows it.
- fe6bf0c: A promote's people-master step that a failure stops partway still answers the bindings it wrote before it, the install it failed on and the installs it did not try (`peopleBindings.notTried`), and `substrat promote` prints all three.
- 1b41c5d: `WAITED_DEPLOYS=refuse` retires the waited-for deploy (D-66); unset, the deploy route builds while its caller waits, as before.
- 4d8d196: A tenant's directory object restored from its export, and a directory object rewound, answers `refill`: the tables the backfill will send again after the point, or why it will not and what a person must do (`DIRECTORY_BACKFILL` or `DIRECTORY_MIRROR` off, or the mirror stopped until staff resume it) (D-78).
- 44f451c: The drain-retirement census answers one row per tenant and app: what its installs run, which switches name it, where it stands, what holds it, and the next step with who takes it.
- c5c3d70: An app's deployment now holds a platform revoke to the tenant it was made for. A revoke of a per-entity grant (`/internal/entity-grants/revoke`) or of a capability (`/internal/capabilities/revoke`) naming a scope the deployment does not hold for that tenant is refused with a 409 and revokes nothing, where it used to act on the control plane's word alone. The capability revoke's tenant rides the query (`?tenantId=`), so an app built before it still revokes, and a control plane built before it is answered as before.
- 33f1325: Staff can take back one per-entity grant from the control plane (#4586): `HostAdmin.revokeEntityGrant` on both hosts, `DELETE /tenants/:tenantId/scopes/:scopeId/entity-grants` (staff and the platform service only), and the staff client's `revokeEntityGrant`. On the shared control plane the revoke is made in the app's own deployment over `/internal/entity-grants/revoke`; an app built before it is refused `unavailable` until it is pushed again. A K-21 tombstone, idempotent, and audited as `revokeEntityGrant`, which the console's review queue and the dashboard's activity now show.
- 860a552: With the control plane's `STORE_LOADED_ISOLATES` on, a store driver's release is also canaried under the supervised store entry, in `scopeStoreLoadedCanaryScriptName(driver)` beside today's canary, before any app's script moves; the fleet rebuild and a guarded revoke keep it too (D-70, part 3). Off, nothing reads or writes that script.
- c6bf630: A store driver behind the supervised store entry keeps its alarm: `ctx.storage.setAlarm` works as before, and the supervisor holds the object's one alarm (D-70, part 2). Still off unless the control plane's `STORE_LOADED_ISOLATES` is on.
- 56792c3: A store driver can run in a loaded isolate of its own, with no network and an empty env, as a facet of its store object (D-70, part 1): `withSupervisedStoreEntry` and the supervised store entry, behind the control plane's `STORE_LOADED_ISOLATES`, off by default and reaching only a store script's first upload. Today's entry refuses an object the supervisor served. `storeDriverReleaseDigest` is also exported from `@substrat-run/contracts/store-release-digest`.
- 19675b5: A guarded store driver revoke reads the supervised canary script (`scopeStoreLoadedCanaryScriptName(driver)`) whatever the control plane's `STORE_LOADED_ISOLATES` says, and refuses with a 409 while one left behind after the switch was turned off still runs the release being revoked (D-70).
- ccd0d9e: A Stripe payment check that fails is answered with its status and who failed, rather than thrown, and its words never carry a key; a checkout Stripe no longer has is marked by the check that found it.
- 9605f74: A seeded preview's scope keeps the world build it began until it completes (`world_build` in `_substrat_meta`), so a seating whose answer was lost, or a push racing another's build, is refused (`WORLD_BUILD_RUNNING`, `WORLD_BUILD_FAILED`) rather than read as built. A completed build's close is tried again by the same instant, a named environment is never discarded for an open build, and a push with `keepWorld` closes one without building, keeping every record.
- 4115155: A seeded preview whose sample world's build does not finish is discarded rather than left reading as built: the door answers `WORLD_BUILD_FAILED`, also for a build asked over people already seated, and the control plane suspends the preview so the next push starts from an empty one.
- Updated dependencies [1dc613c]
- Updated dependencies [7a83f97]
- Updated dependencies [8ff9d9c]
- Updated dependencies [eb6f8e6]
- Updated dependencies [0353743]
- Updated dependencies [24add22]
- Updated dependencies [db39f7e]
- Updated dependencies [364ca9d]
- Updated dependencies [97a2e42]
- Updated dependencies [3e8f602]
- Updated dependencies [f2939a1]
- Updated dependencies [823d9c7]
- Updated dependencies [f996fbd]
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
- Updated dependencies [3f108ef]
- Updated dependencies [91c16d6]
- Updated dependencies [fe6bf0c]
- Updated dependencies [6a50d9b]
- Updated dependencies [f8dac6c]
- Updated dependencies [1b41c5d]
- Updated dependencies [4d8d196]
- Updated dependencies [c5c3d70]
- Updated dependencies [637793c]
- Updated dependencies [9f026bd]
- Updated dependencies [7f75584]
- Updated dependencies [1edbb2a]
- Updated dependencies [5d0a3e6]
- Updated dependencies [33f1325]
- Updated dependencies [860a552]
- Updated dependencies [c6bf630]
- Updated dependencies [56792c3]
- Updated dependencies [19675b5]
- Updated dependencies [ccd0d9e]
- Updated dependencies [2282853]
- Updated dependencies [9605f74]
- Updated dependencies [4115155]
  - @substrat-run/control-plane-api@0.286.0
  - @substrat-run/adapter-cloudflare@0.286.0
  - @substrat-run/vertical-host@0.286.0
  - @substrat-run/kernel@0.286.0
  - @substrat-run/contracts@0.277.0
  - @substrat-run/connector-stripe@0.5.0

## 0.22.24

### Patch Changes

- a67af49: A plugin built in the studio for one place is published only if the app still lets its builder build there: the app is asked again just before the publish. If it says no, or does not answer in five tries, nothing is published.
- 9aa277d: An answer from Fortnox that is not an invoice at all fails the pass and is read again, instead of setting the supplier invoice aside as unreadable.
- 27e0ee9: `platformHostnameDomain` requires `PLATFORM_HOSTNAME_DOMAIN` and throws instead of using the first base domain; a retried install names the app under it too.
- Updated dependencies [a67af49]
- Updated dependencies [27e0ee9]
- Updated dependencies [4069e14]
  - @substrat-run/contracts@0.276.0
  - @substrat-run/control-plane-api@0.285.0
  - @substrat-run/adapter-cloudflare@0.285.0
  - @substrat-run/kernel@0.285.0
  - @substrat-run/vertical-host@0.285.0

## 0.22.23

### Patch Changes

- 278aeee: A connector sweep no longer reads a provider for an app that is archived or otherwise not active; it starts again by itself once the app is active.
- 6d3c8bb: The control plane's worker deploys minified, so an idle isolate holds about 15 MB less of its 128 MB.
- df25a54: The platform-request pass names the scopes whose drain failed, and an expiring snapshot fork its deployment refuses no longer fails every pass (#4140).
- 3e1fdd1: A connector sweep or a schedule with no success for 24 hours while it was attempted now shows in the console and, for a connection, on the integration in the dashboard (`GET /failing-syncs`).
- eef773d: A Fortnox supplier invoice the connector cannot read no longer stops the ones after it: it is set aside, named with its field in the failed sync, and tried again each pass until it lands.
- 8a13764: The MCP endpoint speaks protocol revisions `2025-11-25` and `2026-07-28`, and asks a caller to sign in before it judges the version. The invocation line names the version, method and error code of an MCP request.
- dc523d4: A WooCommerce or Shopify record too large for a whole pass no longer stops a store's sync for good: it is listed as skipped after three passes, the records after it land, and its hourly retry no longer keeps the delete check from starting.
- 2192b57: Every host a scheduled pass builds joins the pass's one access-log row (K-73); the drains used to write a row per read. A pass that dies leaves its record, which a later pass writes marked `unfinished`. A read made for a person always keeps its own row.
- e17a61e: A maintenance plan too large to read in one pass (some 200 facilities or more) now syncs: a pass stops before the platform's ten-minute limit, stores how far it came, and the next one goes on from there. Pages still land as one sync, with `final` on the last. A plan that is already synced lands once more after the upgrade.
- c8375c3: A preview acts as the app's service accounts: each push gives it the ones production recorded, and one the pushed version adds is made for the preview. Before, every route that acts as a service account answered 503 on a preview. The app's production version must run this release first.
- 2d94f66: A promotion-history row from a retired channel no longer stops the archive-script retention or the pruned-marks route. Both keep every version such a row names. `HostAdmin` gains `listStoredChannelHistory`, the history as stored.
- cd8377e: A Shopify sync that meets an app which is not active stops there and skips no products or orders; they all land once the app is active again.
- bc1c317: Speech-to-text usage sums to the list price of all the audio sent (#4724). Each line now carries the rate it was priced at (`listUsdPer1TUnits`), and the usage summary prices the summed quantity once instead of adding rounded lines, so many short clips are no longer $0. Lines recorded before this keep their recorded price. An app picks it up when it upgrades `@substrat-run/vertical-host` and is pushed again.
- 1e26a01: A WooCommerce removal the app refuses no longer holds back every later one: it is listed on the connection with its error and reported again at each hourly check, while the removals after it land.
- Updated dependencies [278aeee]
- Updated dependencies [6d3c8bb]
- Updated dependencies [df25a54]
- Updated dependencies [3e1fdd1]
- Updated dependencies [eef773d]
- Updated dependencies [8a13764]
- Updated dependencies [2192b57]
- Updated dependencies [e17a61e]
- Updated dependencies [c8375c3]
- Updated dependencies [ead517d]
- Updated dependencies [2d94f66]
- Updated dependencies [f20b754]
- Updated dependencies [bc1c317]
  - @substrat-run/kernel@0.284.0
  - @substrat-run/control-plane-api@0.284.0
  - @substrat-run/contracts@0.275.0
  - @substrat-run/adapter-cloudflare@0.284.0
  - @substrat-run/connector-fortnox@0.17.0
  - @substrat-run/vertical-host@0.284.0
  - @substrat-run/connector-planima@0.9.0
  - @substrat-run/model-providers@0.7.0

## 0.22.22

### Patch Changes

- 67b6d53: A team that manages other tenants can no longer be deleted or reaped while any of them is not deleted; the refusal names them. No tenant can be created or un-deleted under a deleted manager.
- caceabf: The failure ledger is read by scope and operation through an index, so a lookup that finds nothing no longer reads every row. Existing directories build it on their next start. The scheduled pass looks up an expiring snapshot its deployment does not hold once a day instead of every fifteen minutes.
- 443afe8: A scope no longer keeps its own sweep reports for good. A report that has landed on the platform is deleted from the scope after seven days, a bounded batch at a time. Every other platform request is kept as before.
- b7d662f: The data-loss check before a push no longer stops at the first migration it cannot run on made-up rows. A JSON list column moved into rows with `json_each` is now checked; any other such migration is skipped and named, the ones after it are still checked, and the result stays INCOMPLETE.

## 0.22.21

### Patch Changes

- 51c846e: Staff can mark an app's versions whose stored script is already gone from Cloudflare as pruned, and take the mark back. It is a dry run unless asked to write, and it deletes nothing.
- 65fe18a: A scope's pending platform requests are read by a partial index, so a scope with a long history of settled ones no longer scans it on every drain, request and sweep report. Existing scopes get the index on their next wake.
- 2a1959f: The staff cost view prices the Workers for Platforms script fee on the count Cloudflare reports, less the plan's 1,000, not on the platform's catalog, which still counts scripts deleted straight at Cloudflare. Stored days follow at once, since they are priced when read; a day without Cloudflare's count shows no fee. The console's cost chart gains "Not billed", per tenant and beside Cost and Billed. No price changes.
- 0c27348: The staff cost view shows a tenant's share of the script fee per day, and lists a read day that has no script count, so the notice about a missing Cloudflare count always appears.
- Updated dependencies [51c846e]
- Updated dependencies [65fe18a]
- Updated dependencies [2a1959f]
- Updated dependencies [0c27348]
  - @substrat-run/control-plane-api@0.283.0
  - @substrat-run/adapter-cloudflare@0.283.0
  - @substrat-run/kernel@0.283.0
  - @substrat-run/vertical-host@0.283.0

## 0.22.20

### Patch Changes

- c5b7951: Logouts an issuer has waiting are drained until none are left, not a few at each scheduled pass.
- d559afb: Planima: read a numeric field sent as a decimal string. Such a value no longer refuses the whole scope's sync; any other string is still refused, naming the field.
- 9c5d997: A promote review asks for exactly what the promote refuses, and names each Durable Object class added or removed.
- c5cb46d: Deleting a team in the dashboard now deletes its tenant on the platform too, and is retried until it has. `POST /tenants/:tenantId/delete` is new; a deleted tenant's credentials can no longer publish, and it is not charged for later months.
- Updated dependencies [c5b7951]
- Updated dependencies [9c5d997]
- Updated dependencies [c5cb46d]
  - @substrat-run/control-plane-api@0.282.0
  - @substrat-run/contracts@0.274.0
  - @substrat-run/kernel@0.282.0
  - @substrat-run/adapter-cloudflare@0.282.0
  - @substrat-run/vertical-host@0.282.0

## 0.22.19

### Patch Changes

- 026fd42: The backups of a deleted app are deleted 30 days after the delete, and the delete dialog says so. `ScopeBackupStore` gains `endAll`, which a custom store must implement.
- ce328f6: A view of a platform request shows only the fields its kind lists, so a mail's text is never shown to a reader.
- 1b1c0b2: Reaping a tenant, or an app past its retention, releases its hostnames and custom domains. They stayed `active` in the directory.
- Updated dependencies [026fd42]
- Updated dependencies [ce328f6]
- Updated dependencies [1b1c0b2]
  - @substrat-run/control-plane-api@0.281.0
  - @substrat-run/kernel@0.281.0
  - @substrat-run/adapter-cloudflare@0.281.0
  - @substrat-run/vertical-host@0.281.0

## 0.22.18

### Patch Changes

- c6125f0: The platform can deliver an issuer's back-channel logout to an app of the same tenant (`deliver-logout`). No issuer asks for it yet.
- Updated dependencies [c6125f0]
  - @substrat-run/contracts@0.273.0
  - @substrat-run/control-plane-api@0.280.0
  - @substrat-run/kernel@0.280.0
  - @substrat-run/adapter-cloudflare@0.280.0
  - @substrat-run/vertical-host@0.280.0

## 0.22.17

### Patch Changes

- Updated dependencies [3bf4efa]
- Updated dependencies [3bf4efa]
- Updated dependencies [36d51d9]
  - @substrat-run/vertical-host@0.279.0
  - @substrat-run/oidc-rp@0.19.0
  - @substrat-run/adapter-cloudflare@0.279.0
  - @substrat-run/control-plane-api@0.279.0
  - @substrat-run/kernel@0.279.0

## 0.22.16

### Patch Changes

- c580b71: Staff can stop the directory's dual-write, its backfill and its comparison at once, without waiting for the directory object to be rebuilt.
- Updated dependencies [435f2ce]
- Updated dependencies [c580b71]
- Updated dependencies [96a004a]
  - @substrat-run/adapter-cloudflare@0.278.0
  - @substrat-run/contracts@0.272.0
  - @substrat-run/kernel@0.278.0
  - @substrat-run/oidc-rp@0.18.0
  - @substrat-run/control-plane-api@0.278.0
  - @substrat-run/vertical-host@0.278.0

## 0.22.15

### Patch Changes

- ca03b79: The Workers for Platforms script fee is counted from the platform's own catalog, not from Cloudflare's list: each day's live archive, serving, environment and unfinished-copy scripts are attributed per tenant and app (`wfp_catalog_script_days`, `CloudflareUsageDay.catalogScripts`, `readCatalogScripts`), the staff platform-costs reading gains `scripts` (catalog and Cloudflare counts per day, the fee beyond the plan's 1,000), and the cost rollup runs without a Cloudflare token. Once a day the namespace's list (`listDispatchScripts`) is compared with the catalog, and a difference over 50 scripts or 5 % is filed as a `cost.script-drift` row the staff failure digest mails. Cloudflare's own list (`wfp_script_days`) is kept as the reconciliation and no longer priced.

  **Changes a billed allocation:** an environment's serving script (`<stem>_e<ulid>`) and a major's (`<stem>_m<N>`) that is not the app's current serving script are now attributed to the stem's app. Their Worker CPU and Durable Object requests move from `unknown` (no tenant, billed to nobody) to the app's owner. It applies to days the rollup reads once this is deployed; days already read are not recomputed.

- Updated dependencies [79e4d4a]
- Updated dependencies [ca03b79]
- Updated dependencies [8658819]
  - @substrat-run/adapter-cloudflare@0.277.0
  - @substrat-run/kernel@0.277.0
  - @substrat-run/contracts@0.271.0
  - @substrat-run/control-plane-api@0.277.0
  - @substrat-run/vertical-host@0.277.0

## 0.22.14

### Patch Changes

- 63567b2: The console's Meters page draws cost and billing per day above its tables: stacked bars by tenant, Cloudflare cost class or app, or cost against billed, over 7, 30 or 90 days. `GET /meters/platform-costs` carries the per-day cuts by class and app (`series`), optional on a plane from before it.
- 1c1f8b2: The install catalog marks a plugin (D-84): a push whose model declares `plugin: true` records `plugin` on the app's registry row, and the tenant plane's `listCatalog` carries it. Behind `PLUGIN_CATALOG_HOST_FILTER=on` on the dashboard, off by default, a team's New-app catalog lists a plugin only where an active install offers every contract it uses, as the install preflight plans it.
- Updated dependencies [63567b2]
- Updated dependencies [da1c432]
- Updated dependencies [1c1f8b2]
  - @substrat-run/contracts@0.270.0
  - @substrat-run/control-plane-api@0.276.0
  - @substrat-run/kernel@0.276.0
  - @substrat-run/adapter-cloudflare@0.276.0
  - @substrat-run/vertical-host@0.276.0

## 0.22.13

### Patch Changes

- 4e16fa6: A retention for version archive scripts, switched off: with `ARCHIVE_SCRIPT_RETENTION=delete` the control plane's scheduled pass deletes a bounded number of archive scripts per pass that nothing runs or names (`archiveScriptDeleteRefusal`): never one production, an earlier major, a live scope, an environment or an unfinished copy uses, none younger than 14 days, and none of the last five versions a channel was promoted to. `report` logs what it would delete. The version is kept and marked `bundlePrunedAt` (`HostAdmin.markVersionBundlePruned`, a directory column on both hosts, audited as `pruneVersionBundle`; the directory refuses a bind onto a marked version, and `HostAdmin.clearVersionBundlePruned` takes a mark back when a hold read after it still needs the script, audited as `unpruneVersionBundle`), and a promote, backout, serve, bind or preview of it is refused with a 409 that asks for a push. A push whose registration fails now deletes the script it uploaded unless a version records it.
- Updated dependencies [4e16fa6]
- Updated dependencies [7c81c11]
- Updated dependencies [98bd6ec]
- Updated dependencies [3000ec6]
  - @substrat-run/contracts@0.269.0
  - @substrat-run/kernel@0.275.0
  - @substrat-run/adapter-cloudflare@0.275.0
  - @substrat-run/control-plane-api@0.275.0
  - @substrat-run/vertical-host@0.275.0

## 0.22.12

### Patch Changes

- e9c85d9: D-88's hard cap at the free allowance, switched off: with `BILLING_ALLOWANCE_PAUSE=on` (`billingAllowancePause`), a team with no card on file whose month reaches its allowance has its background work paused until a card is added, staff clear it or the month turns. `HostAdmin.setBackgroundPause` writes `tenants.background_paused_until` onto every tenant the payer pays for (a directory column on both hosts), and a tenant provisioned under a paused team is paused too. The control plane's connector sweeps, its scheduled runs and inbound mail delivery skip a paused tenant and leave the work due (`backgroundPauseReader`); mail is still accepted and kept. The owners are mailed once (`pause`), and the allowance read carries `backgroundPause`. Apps keep serving and nothing is deleted.
- 49fc167: A push to a connected GitHub repository starts its build with a credential for that one commit (D-66). The control plane mints it at `POST /build-tokens` for the platform's own services only; it names the team, the app, the commit, the version and the build's id, lasts ten minutes, and reaches nothing but `POST /verticals/:slug/builds`. Used again it answers with the same build, and so does a redelivery after a lost answer: the caller names the build, and the builder accepts an id once. Building on push stays switched off.
- df42c04: A platform build has a page in the dashboard, and its check runs on GitHub link to it (#2957). It shows the steps, how long each took and how the build ended, and follows a build that is still running. What the build printed is shown to people who can manage the team's apps. The control plane answers it at `GET /tenants/:tenantId/builds/:buildId`.
- c149ddc: Production enforces bundle admission (D-84): staff admit a version only on the bytes digested at its push, a platform-built release is admitted on publish, and any other upload waits for staff to approve its exact bytes. A version with no digest cannot be approved and is pushed again; for a listed app that also holds at promote, upload and listing, while an already-admitted private version without a digest still passes those.
- 0f2e02b: `GET /meters/cost-anomalies` (staff, `readCostAnomalies`): a Durable Object class's rows read and written per closed UTC day, and what each class, script and the whole day cost at list price, each against the day before and against a ceiling (`COST_ANOMALY_THRESHOLDS`: 3x the day before from a floor, or over a ceiling in rows or USD). The rollup gains a `dispatch_scripts` cost dimension, one platform row a day holding the dispatch namespace's script count (`CloudflareUsageDay.dispatchScripts`, read when the reader names `dispatchNamespace`), and the reading shows each day's share of Workers for Platforms' script fee beyond the 1 000 included scripts (`wfpScriptFeeOf`).

  The control plane's scheduled pass judges each newly read closed day (`cost.jump`): a class, script or the whole day at 3x the day before or over its USD ceiling is filed once as an ops-failure row, which the staff failure digest mails to `STAFF_ALERT_EMAIL`. The console's Meters page shows the jumps and the dispatch namespace's scripts and script fee per day.

- a7a128f: Production enforces a connector credential's host binding and refuses to serve a version whose connector secret names no host (D-81).
- 36b724a: A tenant's meter can be read on its due-work object's first alarm of a UTC day (K-69), beside the pass's daily snapshot, and `GET /meters/days/compare` sums the two per day. Behind `METER_ON_WAKE`, on in TEST only.
- c7695f7: The hosted code-review spend limit counts a tenant's reviews at the markup schedule's model-call rate for the day, the rate the ledger prices them at, instead of a fixed 30 %.
- 8e67635: Staff can read a scope's whole copy ledger with `GET /tenants/:tenantId/scopes/:scopeId/copies`: every script it names as holding a copy of the scope, with each entry's state and role. Read-only and staff-only, so the scripts a scope may still hold data in can be checked before any of them is deleted.
- 1ae03c8: A tenant's alarm can prune its own storage samples past retention after its meter reading of the day, and only once the directory lake holds a copy (`pruneTenantScopeStorage`, three new lake data sets for the samples). Behind `STORAGE_PRUNE_ON_WAKE`, on in TEST only.
- 5ece073: Production hands a connection's typed host to the router (`CONNECTION_TYPED_HOSTS=on`, D-98).
- 8cac15a: The wire envelope has one version, `substrat-wire/2` (K-66, W9). The router and the control plane sign it whenever they sign, and the platform entry refuses a version 1 envelope as `malformed`. `WIRE_SIGN_VERSION` (both signers), `MCP_LINE_CALLER` (the router) and `WIRE_ENVELOPE_MIN` (the control plane) are no longer read; the MCP line's delivery always names its caller. An app whose entry predates version 2 is held at `dual` until it is pushed again. Removed from contracts' `wire-signing`: `WIRE_ENVELOPE_VERSIONS`, `WireEnvelopeVersion`, `WIRE_SIGNED_VERSION_DEFAULT`, `wireEnvelopeTag`, `wireEnvelopeMinOf`, `WIRE_ENVELOPE_MIN_VAR`, `v` on the claims and the signer's input, an expectation's `minVersion` and the refusal reason `version`; from control-plane-api: `platformWireVersionOf` and the signer's `version` setting. `version2-preflight` also holds on any envelope refused in the cutover window outside client noise, and on counts it cannot judge (absent, unread, sampled or cut short).
- Updated dependencies [489f482]
- Updated dependencies [e9c85d9]
- Updated dependencies [a663d11]
- Updated dependencies [49fc167]
- Updated dependencies [df42c04]
- Updated dependencies [3035ad1]
- Updated dependencies [ac2a81c]
- Updated dependencies [0f2e02b]
- Updated dependencies [ebce816]
- Updated dependencies [def1831]
- Updated dependencies [1967b93]
- Updated dependencies [09d4bd8]
- Updated dependencies [759f984]
- Updated dependencies [9519812]
- Updated dependencies [78e4587]
- Updated dependencies [0abc9ce]
- Updated dependencies [9da0245]
- Updated dependencies [649ae2c]
- Updated dependencies [3919acb]
- Updated dependencies [bb4d9bb]
- Updated dependencies [0789a64]
- Updated dependencies [36b724a]
- Updated dependencies [ef46290]
- Updated dependencies [10a7313]
- Updated dependencies [14fcab4]
- Updated dependencies [55f7ff5]
- Updated dependencies [69fd2d9]
- Updated dependencies [61d6764]
- Updated dependencies [3a5d040]
- Updated dependencies [3a60c61]
- Updated dependencies [8e67635]
- Updated dependencies [2149658]
- Updated dependencies [62b9d50]
- Updated dependencies [2c3aed4]
- Updated dependencies [1ae03c8]
- Updated dependencies [8cac15a]
  - @substrat-run/contracts@0.268.0
  - @substrat-run/kernel@0.274.0
  - @substrat-run/adapter-cloudflare@0.274.0
  - @substrat-run/control-plane-api@0.274.0
  - @substrat-run/vertical-host@0.274.0
  - @substrat-run/connector-scrive@0.24.0

## 0.22.11

### Patch Changes

- 0f90784: The control plane can answer a question from staff about the fleet (`POST /assistant/ask`, `GET /assistant/status`): a model the host injects reads a closed list of reads, field by field, as the person asking. Off unless the host offers one. Each question leaves an `assistantAsk` access-log row, without its words, before the model is asked. In `assistant-turn`, a refused or failed read no longer counts as a source. The label of a read shows `20+` for a page that more may follow.
- 124e645: The console has a search palette. ⌘K or Ctrl+K, or the search box in the top bar, opens it from any page; it finds pages (every menu entry and the tabs inside Settings, Permissions and Apps), tenants, apps, scopes and domains by name, slug or id, and an empty field offers the places you opened last. The bell next to the search box, which opened nothing, is gone.
- 51beb9f: A connector call that fails because the platform refused its request says so, instead of reporting the provider's 403, and a failed check of a typed credential no longer blames the provider.
- 5234ee7: The control plane computes a version's permission digest from the registry it carries, and stores that one.
- 543d2f2: The address of a customer's own server is checked, counted and logged when a person saves it, and refused from the app's own server. A connector call carries it only where `CONNECTION_TYPED_HOSTS` is on.
- Updated dependencies [fd2bd5f]
- Updated dependencies [35ec5b7]
- Updated dependencies [0f90784]
- Updated dependencies [14310fa]
- Updated dependencies [51beb9f]
- Updated dependencies [d2f45f6]
- Updated dependencies [7262273]
- Updated dependencies [5234ee7]
- Updated dependencies [263da43]
- Updated dependencies [3426f20]
- Updated dependencies [b7bc80f]
- Updated dependencies [1cd2aa7]
- Updated dependencies [d73b88c]
- Updated dependencies [2b77211]
- Updated dependencies [d00921f]
- Updated dependencies [543d2f2]
  - @substrat-run/contracts@0.267.0
  - @substrat-run/control-plane-api@0.273.0
  - @substrat-run/kernel@0.273.0
  - @substrat-run/vertical-host@0.273.0
  - @substrat-run/adapter-cloudflare@0.273.0

## 0.22.10

### Patch Changes

- 30a9eb0: An app that keeps no nonces, such as an auth server, is no longer read as keeping them and stays in dual. The up-call path table moves to `@substrat-run/contracts/wire-up-calls`, so a bundle built on this release reads as making only the up-calls it can make, not every one.
- 2a966c9: Signing out ends on a "You're signed out" page with a "Sign in again" button, instead of starting a new sign-in that could bring the same account straight back.
- Updated dependencies [9d2744b]
- Updated dependencies [5e96143]
- Updated dependencies [30a9eb0]
- Updated dependencies [345574d]
- Updated dependencies [345574d]
- Updated dependencies [8910b8a]
- Updated dependencies [90c9910]
- Updated dependencies [e2b13c0]
  - @substrat-run/contracts@0.266.0
  - @substrat-run/control-plane-api@0.272.0
  - @substrat-run/oidc-rp@0.17.0
  - @substrat-run/kernel@0.272.0
  - @substrat-run/adapter-cloudflare@0.272.0
  - @substrat-run/vertical-host@0.272.0

## 0.22.9

### Patch Changes

- 8be9e6c: K-69: the lake drain is the scheduled pass's, fixed in code (`LAKE_DRAIN_OWNER`), and `SCOPE_WAKE_PHASES` is no longer read. A scope's own kick for its lake is answered `pass` and ships nothing, whatever value an environment still holds, and the `scope-wake-check` line no longer carries a lake count. A scope whose lake its broker owns (`DELIVERY_BROKER_LAKE`) is shipped from its drain object as before.
- a3d9941: The drain door and the public-read budget write one log line (the tenant and scope asked for, nothing else) when a script's binding names no app, so a binding that lost its props shows in the logs instead of only as a 503.
- db4701d: Filter and sort the console's scopes, run explicit backups with progress, and inspect backup history and retention. The staff client supports polling a backup in progress and reading the platform's retention settings.
- Updated dependencies [cfb8a60]
- Updated dependencies [ab1d8f4]
- Updated dependencies [8ff7946]
- Updated dependencies [25c9817]
- Updated dependencies [8a22d8a]
- Updated dependencies [d5b3442]
- Updated dependencies [03e79cf]
- Updated dependencies [df0a1a8]
- Updated dependencies [4e9ab92]
- Updated dependencies [2d1e228]
- Updated dependencies [3792ee8]
- Updated dependencies [26f948f]
- Updated dependencies [d5d73ac]
- Updated dependencies [562b4d0]
- Updated dependencies [fc97662]
- Updated dependencies [8be9e6c]
- Updated dependencies [353e209]
- Updated dependencies [d26478d]
- Updated dependencies [f57eef5]
- Updated dependencies [40b9512]
- Updated dependencies [56ed8fe]
- Updated dependencies [98c6d9f]
- Updated dependencies [9dd7fe1]
- Updated dependencies [ebf6798]
- Updated dependencies [1c80600]
- Updated dependencies [edca19a]
- Updated dependencies [02a5771]
- Updated dependencies [1dc4f66]
- Updated dependencies [126ac06]
- Updated dependencies [4f2c4fe]
- Updated dependencies [caa692f]
- Updated dependencies [db4701d]
- Updated dependencies [057af4c]
- Updated dependencies [5d4144b]
- Updated dependencies [c00fc0c]
- Updated dependencies [69cc2ac]
- Updated dependencies [931b667]
- Updated dependencies [fce5762]
- Updated dependencies [d945ccc]
- Updated dependencies [6b3df3e]
- Updated dependencies [42b4be5]
- Updated dependencies [a3d9941]
- Updated dependencies [aae44b9]
- Updated dependencies [243c029]
- Updated dependencies [3bcad30]
  - @substrat-run/adapter-cloudflare@0.271.0
  - @substrat-run/contracts@0.265.0
  - @substrat-run/kernel@0.271.0
  - @substrat-run/control-plane-api@0.271.0
  - @substrat-run/vertical-host@0.271.0

## 0.22.8

### Patch Changes

- 805cfb9: A production install is live for its delivery broker while its running version hands everything to the broker, and the issuer whose mail the broker carries while that mail is routed to it: `DELIVERY_BROKER_SHADOW`, `DELIVERY_BROKER_LIVE` and `DELIVERY_BROKER_LIVE_TENANTS` are no longer read.
- d6aa6cf: K-69: every script the hosted uploader uploads or serves is bound `SUBSTRAT_CADENCE_DUE=alarm`, so a schedule with a fixed cadence runs from its scope's own alarm with no setting. The `VERTICAL_CADENCE_DUE` switch, on in production since 12 December with no rollback, is no longer read. A script uploaded before keeps its bindings until its app is pushed or served again.
- 3816de8: K-69: a scope's own wake drains its platform requests wherever the control plane binds the drain object, and the tenant due index is noted into, read and nudged from wherever it is bound. `SCOPE_WAKE_PHASES` now names only the lake drain (`events`; `platform-requests` is accepted and changes nothing), and `TENANT_DUE_INDEX_NOTES` is no longer read. Both were on in production since 9 and 11 December with no rollback.
- Updated dependencies [05217cb]
- Updated dependencies [fd59c8d]
- Updated dependencies [805cfb9]
- Updated dependencies [c29549e]
- Updated dependencies [dc88b71]
- Updated dependencies [7250c66]
- Updated dependencies [c0e7cef]
- Updated dependencies [5603d00]
- Updated dependencies [dd39c5c]
- Updated dependencies [d6aa6cf]
- Updated dependencies [3816de8]
- Updated dependencies [f3c7c0c]
- Updated dependencies [c1051f3]
- Updated dependencies [fc055b6]
- Updated dependencies [ae542e2]
- Updated dependencies [72945ae]
- Updated dependencies [be75456]
- Updated dependencies [7f597c6]
- Updated dependencies [119f85d]
- Updated dependencies [4a254e8]
- Updated dependencies [9a80216]
- Updated dependencies [c72ebd3]
- Updated dependencies [ffc1fae]
- Updated dependencies [72f95ec]
- Updated dependencies [d561e17]
- Updated dependencies [5b6b6a7]
- Updated dependencies [cbe21a1]
- Updated dependencies [15c8e10]
- Updated dependencies [186bf65]
- Updated dependencies [7c65f7d]
- Updated dependencies [dc88b71]
  - @substrat-run/kernel@0.270.0
  - @substrat-run/contracts@0.264.0
  - @substrat-run/adapter-cloudflare@0.270.0
  - @substrat-run/control-plane-api@0.270.0
  - @substrat-run/vertical-host@0.270.0

## 0.22.7

### Patch Changes

- 39fbd5d: `substrat install <slug>` installs an app the workspace owns at its prod version, and `substrat update <slug|scopeId>` moves an install to the current prod version, with no visit to the dashboard. Both require the signed-in person to have permission to manage apps in the selected workspace. A resumed binding reports an unknown owner-seat reservation. An install that needs a choice the workspace leaves open is refused, naming the flag that makes it; an update that would break another install's imports is refused with the listing, unless `--ack-export-break`. Running `substrat install` again finishes an install an earlier attempt left part way. Installs made this way appear in the dashboard's Apps list once they finish. The kernel exports the home-scope rule over scope rows already read (`homeScopeAmong`, `isHomeScopeCandidate`).
- c2adc52: The staff database drops the four tables of the old password sign-in, which nothing has read since staff sign in at the OIDC issuer. The staff roster is unchanged.
- c978bdd: A promote whose answer is lost reports the current channel and any different serving version while leaving the request outcome unknown, and a promote may use more CPU time to copy a large app.
- Updated dependencies [e7fa814]
- Updated dependencies [39fbd5d]
- Updated dependencies [99d1d55]
- Updated dependencies [06c68d8]
- Updated dependencies [50f486a]
- Updated dependencies [175d316]
- Updated dependencies [aaad075]
- Updated dependencies [9cff2d3]
- Updated dependencies [e36b63b]
- Updated dependencies [477bc89]
  - @substrat-run/adapter-cloudflare@0.269.0
  - @substrat-run/control-plane-api@0.269.0
  - @substrat-run/contracts@0.263.0
  - @substrat-run/kernel@0.269.0
  - @substrat-run/vertical-host@0.269.0

## 0.22.6

### Patch Changes

- 982b7b0: Add `substrat clone` for hosted app source. People who can manage apps can clone the project branch, and the workspace audit records each issued read.
- e093f4c: Show staff the stored fleet prefix and signing public key before placing an installation.
- Updated dependencies [7004cec]
- Updated dependencies [982b7b0]
- Updated dependencies [59d7da9]
- Updated dependencies [e093f4c]
  - @substrat-run/kernel@0.268.0
  - @substrat-run/adapter-cloudflare@0.268.0
  - @substrat-run/control-plane-api@0.268.0
  - @substrat-run/contracts@0.262.0
  - @substrat-run/vertical-host@0.268.0

## 0.22.5

### Patch Changes

- fca8335: Allow staff to register regional credentials once in the console and store them encrypted in the control plane.
- Updated dependencies [fca8335]
  - @substrat-run/contracts@0.261.0
  - @substrat-run/control-plane-api@0.267.0
  - @substrat-run/adapter-cloudflare@0.267.0
  - @substrat-run/kernel@0.267.0
  - @substrat-run/vertical-host@0.267.0

## 0.22.4

### Patch Changes

- 34d2740: Deploy signed regional builds under a dedicated prefix in an existing celld bucket.

## 0.22.3

### Patch Changes

- Updated dependencies [652548f]
- Updated dependencies [c721713]
- Updated dependencies [edaa457]
- Updated dependencies [864118e]
- Updated dependencies [8631549]
- Updated dependencies [8597299]
- Updated dependencies [ba7cf2d]
  - @substrat-run/adapter-cloudflare@0.266.0
  - @substrat-run/control-plane-api@0.266.0
  - @substrat-run/kernel@0.266.0
  - @substrat-run/contracts@0.260.0
  - @substrat-run/vertical-host@0.266.0

## 0.22.2

### Patch Changes

- b649b62: Staff can see, for a value of `DELIVERY_BROKER_LIVE`, which production tenant and app pairs stop or start being live for their delivery broker if live follows the running version alone: `POST /api/delivery-broker/live-rule-check`. Read-only.
- 2969d4f: The events lake always carries each event's trace id, and a trace read always looks for a trace's events there: the setting that turned it on while the lake's stream was recreated is gone.
- 9fb8205: Each relay up-call line says whether the platform proved which app made the call, and every call the relay's caller check refuses writes a line naming the app it was for.
- Updated dependencies [cd1a6f4]
- Updated dependencies [a60d8bf]
- Updated dependencies [6ef7c6c]
- Updated dependencies [69b75a8]
- Updated dependencies [959171b]
- Updated dependencies [eba64a9]
- Updated dependencies [b013781]
- Updated dependencies [fec2fdf]
- Updated dependencies [d6160e2]
- Updated dependencies [2969d4f]
- Updated dependencies [0cc25c6]
- Updated dependencies [e43f657]
  - @substrat-run/kernel@0.265.0
  - @substrat-run/adapter-cloudflare@0.265.0
  - @substrat-run/control-plane-api@0.265.0
  - @substrat-run/contracts@0.259.0
  - @substrat-run/vertical-host@0.265.0

## 0.22.1

### Patch Changes

- 3b24792: Every delivery of `substrat:auth` records the sign-in it delivered: there is no setting for it any more. `createControlPlaneApi`, `ManagedTenantDeps` and `StudioInstallDeps` lose the optional `recordSignIns`; a host that implements no `recordScopeSignIn` records nothing, as before (K-67, #3567).
- Updated dependencies [06cd0d2]
- Updated dependencies [23d3fd9]
- Updated dependencies [7af9a6c]
- Updated dependencies [a5f5d90]
- Updated dependencies [96b2ad3]
- Updated dependencies [6b4d98f]
- Updated dependencies [1d8617a]
- Updated dependencies [72e41d4]
- Updated dependencies [3b24792]
- Updated dependencies [142f702]
- Updated dependencies [4f0820d]
- Updated dependencies [381f576]
- Updated dependencies [fd6e7a2]
  - @substrat-run/control-plane-api@0.264.0
  - @substrat-run/adapter-cloudflare@0.264.0
  - @substrat-run/kernel@0.264.0
  - @substrat-run/vertical-host@0.264.0
  - @substrat-run/contracts@0.258.0

## 0.22.0

### Minor Changes

- 1b7ac14: Each tenant's app can have a daily share of the platform's mail quota (`PLATFORM_MAIL_APP_SHARE`), so one app's batch waits for tomorrow instead of using the day up for every other app (#4374). Over its share, an app's mail waits as for a spent quota. The senders behind `send-email` and `connect-link-send` are told whose tenant the mail is for. Off until the setting names a share.
- d5f5871: Staff can read the platform's mail over the last 24 hours against its daily quota (`GET /api/mail-quota`), and the failure digest says it once a day when that reaches 80%, before apps start waiting (#4374). Counts only, and only while the quota is set.

### Patch Changes

- Updated dependencies [e9227d4]
- Updated dependencies [6589d68]
- Updated dependencies [29a41f3]
- Updated dependencies [60d1432]
- Updated dependencies [b7f9408]
- Updated dependencies [87aaf44]
- Updated dependencies [3e69f72]
- Updated dependencies [22d1df9]
- Updated dependencies [882e9e1]
- Updated dependencies [1b7ac14]
- Updated dependencies [68e95a6]
- Updated dependencies [31df219]
- Updated dependencies [7671d2c]
- Updated dependencies [4ec7854]
- Updated dependencies [6114b0b]
- Updated dependencies [817a1f5]
- Updated dependencies [fe62bde]
- Updated dependencies [f370abb]
- Updated dependencies [5e57633]
- Updated dependencies [49ab03a]
- Updated dependencies [e4bda66]
  - @substrat-run/control-plane-api@0.263.0
  - @substrat-run/contracts@0.257.0
  - @substrat-run/kernel@0.263.0
  - @substrat-run/adapter-cloudflare@0.263.0
  - @substrat-run/vertical-host@0.263.0

## 0.21.2

### Patch Changes

- dc3b321: An app serving a call made for a person may ask the install that made the call who that person is: the call reaches that install's `@substrat/identity.person@1` questions alone, holding that offer's permissions for the one call, with nothing seated (D-96).
- dfd3315: The router's drain kick and the control plane's calls to the social relay go through their named entrypoints: the two bindings are added (K-58, #3374).
- Updated dependencies [aeb700e]
- Updated dependencies [dc3b321]
- Updated dependencies [99199b7]
- Updated dependencies [7fbd5f8]
- Updated dependencies [8be7d9e]
- Updated dependencies [244f40a]
- Updated dependencies [244f40a]
- Updated dependencies [028d439]
- Updated dependencies [7aee94d]
- Updated dependencies [e9d0590]
  - @substrat-run/kernel@0.262.0
  - @substrat-run/adapter-cloudflare@0.262.0
  - @substrat-run/vertical-host@0.262.0
  - @substrat-run/contracts@0.256.0
  - @substrat-run/control-plane-api@0.262.0

## 0.21.1

### Patch Changes

- 59da625: A schedule with a fixed cadence can run from its scope's own alarm instead of the scope sweeper's pass. Off by default.
- 1bf98cb: Every signed call the control plane makes to a deployment names the tenant and scope it is for, so each one that changes state can be verified on its signature alone.
- 38662bd: A promote that changes the database of a private app copies every install before the new code is served, and is refused with nothing changed when a copy fails. `substrat promote … --without-copy` (`acknowledge.withoutCopy`) releases it without one, and is recorded. The copy is a backup the platform deletes after 30 days; `promoteVersion` takes `judgeOnly` (K-79).
- b2e6275: A named environment's connector calls can be answered from its recordings instead of the provider (D-93): `substrat environment effects <name> recorded-connections`. Nothing is sent, and a request with no recorded answer is refused. Off until the control plane switches it on.
- bd96d2b: A script moves to `signed-only` on its own counts: one app's refusals or faults hold that app, not the fleet. The counts are read by the hour, so a day or a week is exact, and the version must have run for the whole window, which no schedule of the app may be slower than.
- b18c31a: An operation that only reads can say `query: true`, as one served by `GET` already does by its method. Behind a router switch that is off by default, another app's synchronous call made as that app may reach only such an operation, and a write in another app is queued (D-90).
- 7176ba5: The platform's own workers can call each other over a binding that names the caller, with no shared credential. `SocialRelayOptions` takes a `door`, and `platformSecret` is optional.
- 47e9645: An install that no version ask reaches (no receipt yet, or one that left something open) can be reconciled from its tenant's alarm instead of the scheduled pass. Off by default.
- c383787: One tenant's directory object can be restored from its export into a fresh object, under a new epoch. Staff list a tenant's exports and load one through the control plane's directory-split routes. The restore is audited first, as the new `restoreDirectoryObject` admin action, and never brings back the key of an erased person. The backfill fills a restored or rewound tenant again.
- 2eedf53: D-94: reaping a scope deletes the studio workspace kept for the people its app let build there: the source and its repositories, the sandboxes and the chats. It is the last step before the directory ends the scope, after the scope can no longer be restored. While a turn or a build runs in the workspace, or the studio cannot be reached, the reap is refused before it backs up or wipes anything. A scope nobody was ever let in to build for has no workspace, and is reaped without asking the studio. A reap asked again with a backup after an earlier try was cut short still takes no second one, and its refusal now names the backup the earlier try stored. The dashboard's Delete and Retire then finish with that backup instead of failing.
- a595ebf: The texts about a team with no card say that running apps serve up to the limit, and that paused apps resume within about five minutes of a card being added.
- bd96d2b: The wire-key walk and readiness report cover live scripts only, and now include named environments and earlier majors.
- Updated dependencies [59da625]
- Updated dependencies [1bf98cb]
- Updated dependencies [75c84cd]
- Updated dependencies [139c10c]
- Updated dependencies [38662bd]
- Updated dependencies [b2e6275]
- Updated dependencies [7b4f0dc]
- Updated dependencies [22a9c68]
- Updated dependencies [7e21262]
- Updated dependencies [b2e6275]
- Updated dependencies [dedb9ef]
- Updated dependencies [b2e6275]
- Updated dependencies [bd96d2b]
- Updated dependencies [d34a5e0]
- Updated dependencies [2929c27]
- Updated dependencies [35d913f]
- Updated dependencies [3b74595]
- Updated dependencies [975c855]
- Updated dependencies [2224604]
- Updated dependencies [91068a5]
- Updated dependencies [b18c31a]
- Updated dependencies [7176ba5]
- Updated dependencies [29a4cf1]
- Updated dependencies [47e9645]
- Updated dependencies [c383787]
- Updated dependencies [95b850d]
- Updated dependencies [7124849]
- Updated dependencies [2eedf53]
- Updated dependencies [a595ebf]
- Updated dependencies [7b57e9a]
- Updated dependencies [7885317]
- Updated dependencies [bd96d2b]
  - @substrat-run/kernel@0.261.0
  - @substrat-run/adapter-cloudflare@0.261.0
  - @substrat-run/control-plane-api@0.261.0
  - @substrat-run/contracts@0.255.0
  - @substrat-run/vertical-host@0.261.0

## 0.21.0

### Minor Changes

- 847ae35: The limit of 32 waiting requests can be lifted for every app the platform delivers for directly, with one setting (`VERTICAL_INTENT_CAPS_BROKER=all`) instead of a list of apps. An app whose requests still wait for the scheduled pass, a preview and a named environment keep the limit.
- d02dea8: The platform can keep a fifth of its daily mail quota for sign-in mail, so one app's batch no longer stops people from signing in (#4374). The senders behind `send-email` and `connect-link-send` are told which app the mail is for. Off until the quota is set.

### Patch Changes

- cd15762: A push that asks for an accepted build is accepted whatever the size of its source: the control plane streams the snapshot to the builder, which keeps it as it arrives. Before, a source over 8 MiB encoded was built while the push waited. `SourceBuildService` gains the optional `acceptStream`.
- 1240470: An accepted build keeps whose push it is: its release is recorded in the audit log as the pusher's, not the builder's. A push by someone who may build for one scope alone is now accepted too, and judged within that scope's bounds when it is published. Such a build starts within two minutes of the push, as one that is waited for does, or ends asking for a new push. `SourceBuildService.accept` and `acceptStream` take the push (`SourcePush`), and the control plane API takes `serviceActor`.
- 223fa7e: A named environment's scope can hand its exported events to the relay, behind `ENVIRONMENT_BROKER_RELAY`, off by default (D-83, #3530).
- 38d1f87: A named environment holds secret settings of its own (D-83, #3530). A setting the version it serves declares secret is given with `substrat environment set <name> <KEY>`, which asks for the value without echo or reads it from stdin, or on the environment's Settings tab. It is sealed before it is stored, listed by name only and never shown again, and delivered to the environment at once and on every serve; production's secrets are never carried. `KEY=value` is refused for a secret key and stores nothing. `HostAdmin.setEnvironmentSecret` and `openEnvironmentSecrets` are new, `setEnvironmentSetting` answers `hadSecret`, and an environment lists `secrets`. One new directory table, `environment_secrets`, empty until a secret is set.
- 79ac887: An event edge always runs between the two apps' home scopes (K-64, #3625). Where a tenant has several live installs of an app, the earliest one sends and receives its events, as it already answers a peer call. Before, such an edge was refused as ambiguous and delivered nothing. An edge still waits while the home scope is suspended and several other installs are active. The options `homeScopeEnds` and `eventEdgeHomeScope` and the control plane's `EVENT_EDGE_HOME_SCOPE` are gone.
- a972a9d: A copy of a scope that stops half-way always expires after 30 days, and so does the copy taken before a single app is updated across a migration.
- cd15762: An accepted build whose release the control plane refuses as a conflict ends at once with that answer instead of being handed over four more times, and a release whose version label another build has already published is refused as one before anything is uploaded.
- 21ae836: Opening a connection's scope or attachments, its sealing keys, a rotation and a revoke can name the connection's tenant, and the platform's callers do. The hosted directory refuses a call that names another tenant (K-68).
- 676c789: The event lake receives every event. An event that no person emitted (a schedule, a connection, a capability, another app or the platform) carried its actor in a form the lake's table does not take, and was left out while its outbox row was marked as shipped.
- dfd0f83: The production control plane may query the event lake: staff, and a team's owners and admins for their own team.
- 6c4da30: With the delivery broker live for every tenant, an install joins once its running version hands all its deliveries to the broker. An older version stays on the drain.
- ca65733: D-80: a manager can list the tenants it provisioned (`GET /tenants/:tenantId/managed-tenants`) on the hosted platform. The control plane no longer reads `MANAGED_TENANT_LIST`; `managedTenantList` stays an option for a control plane run elsewhere.
- 54e7cb4: The monthly overage charge (D-88) reads a team staff exempted with an end date as `exempt` instead of trying to charge a card it never saved, and refuses a month before January 2027, the first one charged.
- 5887016: Exporting an app reads it in pages, so exporting a large app no longer restarts it. An app's export file holds at most 32 MiB of data and a tenant's 64 MiB; past that it is refused and the app is backed up instead. A promote that is live but could not take an installed app's safety copy says so, instead of saying the new code failed to go live.
- 973c160: A request that stays pending under the delivery broker (a provider asking to wait, a person who has not answered) is tried again by the platform until it settles, and no longer pauses the app's other requests.
- ca86112: A store connection's delete check goes on where the last pass stopped, its position is saved along the way, and a sweep row says when the pass's time or size limit ran out instead of "did not land".
- 7aad3ed: `DELETE /tenants/:t/connections/:id/bindings/:scope` and `substrat connection unbind` take one app off a shared connection, leaving the connection and its other apps.
- dbc41d1: A script's scopes, sweeper and delivery broker ask for a drain over a binding that names the app, where the uploader gives one, instead of with the shared credential (K-58 step 6, #3374). Off until `SCOPE_PROMPTS_SERVICE` is set.
- 54e7cb4: D-88's serving ceiling, off unless `BILLING_SERVING_CEILING=on`: when a team with no card on file writes usage, its month is checked against the ceiling (`BILLING_SERVING_CEILING_USD`, default 50), at most once per 15 minutes. Past 80% a warning notice is recorded once a month, and at the ceiling every tenant its payer pays for is held until the month turns and a stop notice is recorded; each notice goes to the control plane's `servingNotify` option, which the control plane wires to the dashboard's new `BillingNotices` entrypoint (a service binding, `BILLING_NOTICES`). The dashboard mails the team's active owners from its own roster, so no owner address enters the control plane; without the binding a notice is recorded and logged as unsent. A card, a staff clear (`POST /tenants/:tenantId/billing/serving-hold/clear`) or the month's turn ends the hold. Billing shows the ceiling and the hold, and the cost rollup takes an `onRecorded` hook.
- 54e7cb4: A card the billing app reports (`set-payment-standing`) ends a team's serving hold at once, as a staff grant of `payment-method` does.
- 2d3255b: The store envelope's version 1 is gone (K-67): a store call always names its actor. Contracts signs, parses and verifies version 2 alone (`SCOPE_STORE_ENVELOPE_VERSION` is `2`, and `issueScopeStoreEnvelope` requires `actor`), and both store entries refuse a version 1 call as malformed. `STORE_CALLER_ENVELOPE_V2_SCRIPT` (router), `STORE_PLATFORM_ENVELOPE_V2_SCRIPT` and `STORE_ENVELOPE_MIN_SCRIPT` (control plane) are no longer read. Removed from contracts: `SCOPE_STORE_ENVELOPE_VERSIONS`, `ScopeStoreEnvelopeVersion`, `STORE_SETTING_ALL`, `storeSettingSelects` and the `v` option. Removed from control-plane-api: `envelopeMin`, `envelopeV2Script` and `envelopeMinScript`.
- Updated dependencies [cd15762]
- Updated dependencies [1240470]
- Updated dependencies [f666521]
- Updated dependencies [f633fe3]
- Updated dependencies [393f0b7]
- Updated dependencies [a325431]
- Updated dependencies [964b962]
- Updated dependencies [841b22d]
- Updated dependencies [ee65aed]
- Updated dependencies [6a3ead3]
- Updated dependencies [5e7e2de]
- Updated dependencies [80065ec]
- Updated dependencies [5a8a1cb]
- Updated dependencies [80065ec]
- Updated dependencies [b5437b5]
- Updated dependencies [3a3110e]
- Updated dependencies [8c78b04]
- Updated dependencies [831784f]
- Updated dependencies [964b962]
- Updated dependencies [99644ce]
- Updated dependencies [38d1f87]
- Updated dependencies [79ac887]
- Updated dependencies [98c2d06]
- Updated dependencies [a972a9d]
- Updated dependencies [cd15762]
- Updated dependencies [1159002]
- Updated dependencies [ce2b854]
- Updated dependencies [847ae35]
- Updated dependencies [21ae836]
- Updated dependencies [195d1ac]
- Updated dependencies [415223a]
- Updated dependencies [676c789]
- Updated dependencies [dfd0f83]
- Updated dependencies [d02dea8]
- Updated dependencies [56e2624]
- Updated dependencies [ca65733]
- Updated dependencies [964b962]
- Updated dependencies [b5437b5]
- Updated dependencies [b5437b5]
- Updated dependencies [c334e0d]
- Updated dependencies [009a25d]
- Updated dependencies [54e7cb4]
- Updated dependencies [5887016]
- Updated dependencies [973c160]
- Updated dependencies [34680c0]
- Updated dependencies [f9fe0b4]
- Updated dependencies [ca86112]
- Updated dependencies [1159002]
- Updated dependencies [7aad3ed]
- Updated dependencies [1aec389]
- Updated dependencies [b5437b5]
- Updated dependencies [964b962]
- Updated dependencies [00060eb]
- Updated dependencies [b5437b5]
- Updated dependencies [dbc41d1]
- Updated dependencies [e793a5b]
- Updated dependencies [54e7cb4]
- Updated dependencies [54e7cb4]
- Updated dependencies [9c1ea2b]
- Updated dependencies [ee65aed]
- Updated dependencies [2d3255b]
- Updated dependencies [a0a232a]
- Updated dependencies [a6510fd]
  - @substrat-run/contracts@0.254.0
  - @substrat-run/control-plane-api@0.260.0
  - @substrat-run/kernel@0.260.0
  - @substrat-run/adapter-cloudflare@0.260.0
  - @substrat-run/vertical-host@0.260.0

## 0.20.12

### Patch Changes

- de7f52f: An install binds each contract its app uses to a live install that offers it, as its peer binding for that install's app (`POST /tenants/:tenantId/scopes/:scopeId/contract-bindings`), refusing what the plan refuses, two installs of one app, and a different choice than a binding already held. Archiving an install a contract binding names is refused, through the archive route and through an app's own archive request, and so is moving it onto another app. `GET /tenants/:tenantId/scopes/:scopeId/bound-installs` answers that refusal before anything is removed: the dashboard's Delete reads it first, and Retire, there and in the console, archives before it releases a hostname. Deleting an organization clears the bindings between apps that hold each other, so none of them keeps serving, and logs one it could not take down.
- 7be92d2: While a deployment accepts both credentials, a platform call with a valid one is served when the store that remembers used envelopes fails; the failure is counted.
- 6791e31: An event edge can reach the app's home scope where a tenant has several live installs, as a peer call already does (K-64, #3625), behind a setting that is off by default: `homeScopeEnds` on the cross-app sweep options (read by the sweep, the router kick and the edge health read) and `eventEdgeHomeScope` on both hosts (read by the replay lever). The control plane sets both from `EVENT_EDGE_HOME_SCOPE=on`. A second install is then told that its edge's events reach the home scope. Off, an end with several installs stays ambiguous and its edge runs nothing, as before.
- 3c42929: A scope with more domain events than one scheduled pass ships no longer falls behind: the pass hands the rest to that scope's drain object, which ships batch after batch until it has caught up, and the pass's log line says how far behind a scope is. Kernel: `PlatformSweepOptions.eventDrainBacklog`, and `backlogRunning` and `behindSince` on the event-drain report.
- 50072ee: A mail an app asks for is claimed before it is sent, so two drains holding the same request no longer send it twice, and a send whose settle was lost is settled instead of repeated.
- 7f9e0ac: A team's payment standings apply in the order the billing app raised them: a newer standing waits while an older one for the same team is still being retried.
- 88d77e5: The control plane no longer reads `MANAGED_TENANT_USAGE`, `PASS_APPLICATION_RESTORE` or `VERTICAL_PURGE_DUE`: each held its final value in production past its soak, so managed-tenant usage, the pass-box application restore and due-by-event schedules are simply on. The adapter's doc comments say where `SUBSTRAT_PURGE_DUE` now comes from.
- e326f84: `@substrat/studio.builder@1` (D-94): an app says whether a person signed in at its issuer may build in the studio for a scope. An app offers the contract in its model; the offer's keys are seated for the offering module's system principal, and only for a contract the platform calls (`PLATFORM_CALLED_CONTRACTS`). The deployment answers the platform at `/internal/platform-contract` (`answerPlatformContractLocal` on both hosts); the control plane asks at `/internal/builder/studio-builder` (`ControlPlaneClient.studioBuilder`), and the studio keeps an answer at most 300 seconds. All behind `STUDIO_TENANT_SIGN_IN`, set in no environment.
- 6e36215: The wire walk skips a version that has no stored manifest (`no-manifest`) and names it, instead of reporting it as a failure on every pass.
- Updated dependencies [be34991]
- Updated dependencies [de7f52f]
- Updated dependencies [49ca6ab]
- Updated dependencies [7be92d2]
- Updated dependencies [6791e31]
- Updated dependencies [eb0693a]
- Updated dependencies [a284763]
- Updated dependencies [3b54b18]
- Updated dependencies [ab0c3aa]
- Updated dependencies [3c42929]
- Updated dependencies [50072ee]
- Updated dependencies [6ce4608]
- Updated dependencies [7f9e0ac]
- Updated dependencies [88d77e5]
- Updated dependencies [16bd071]
- Updated dependencies [e326f84]
- Updated dependencies [6e36215]
  - @substrat-run/contracts@0.253.0
  - @substrat-run/vertical-host@0.259.0
  - @substrat-run/control-plane-api@0.259.0
  - @substrat-run/kernel@0.259.0
  - @substrat-run/adapter-cloudflare@0.259.0

## 0.20.11

### Patch Changes

- 84d0fe2: The D-88 change gate reads a team's month in a fixed number of rounds however many tenants the team manages, and keeps it for 60 seconds per team (`billingGateCache`, `gateAllowanceCache`); the card is still read on every change.
- 1a2b441: `DELIVERY_BROKER_LIVE` takes `all` beside exact `<tenant id>:<app>` entries, so the issuer whose mail the broker carries can be named while every tenant is live (K-74).
- de3d6a1: K-68: a tenant's directory object projects its summary into the registry (the staff team list) from its alarm, at most every four minutes and only after a write, behind `DIRECTORY_TENANT_SUMMARY` (off by default).
- d89bf7f: Deleting a preview no longer fails with 503 when its scope object is cold or was wiped a moment before: a wiped object keeps its nonce tables, and the control plane signs a call again and resends it once when the platform's entry could not verify it.
- c06762e: The scheduled pass runs one at a time and once per cron slot: a slot delivered again beside a later one does nothing and logs one line (#4189).
- 7746a8f: The studio can ask for its sign-in at the issuer a scope signs in at (D-94), naming the tenant and the scope: `POST /internal/builder/studio-sign-in` (`ControlPlaneClient.studioSignIn`, `studioSignInFor` in control-plane-api), off until `STUDIO_TENANT_SIGN_IN` names the studio's hostname. A managed tenant's scope reap also removes the studio's client at its manager's auth-servers.
- Updated dependencies [6bc5f69]
- Updated dependencies [d6cd8c2]
- Updated dependencies [586b68e]
- Updated dependencies [9b4fb38]
- Updated dependencies [95ead02]
- Updated dependencies [b423028]
- Updated dependencies [84d0fe2]
- Updated dependencies [19905f2]
- Updated dependencies [de3d6a1]
- Updated dependencies [6c06d47]
- Updated dependencies [d89bf7f]
- Updated dependencies [bc9631f]
- Updated dependencies [5b27b96]
- Updated dependencies [7746a8f]
- Updated dependencies [1e7d581]
- Updated dependencies [f64d399]
  - @substrat-run/control-plane-api@0.258.0
  - @substrat-run/kernel@0.258.0
  - @substrat-run/adapter-cloudflare@0.258.0
  - @substrat-run/contracts@0.252.0
  - @substrat-run/vertical-host@0.258.0

## 0.20.10

### Patch Changes

- 22ca6c0: K-68: the staff team list and a hostname's claim are read from the directory registry — a summary row per tenant that the tenant objects will project into it (nothing projects yet, so the list stays empty and `GET /tenants` stays the staff list), and `GET /directory-registry/tenants` and `GET /directory-registry/hostnames/:hostname`, staff only and each on the access log (`listRegistryTenants`, `readHostnameClaim`).
- 00afcf5: K-69: a team's platform usage breaks each app's fixed-cadence rows out of its rows written and read as a "scheduled wakes" line (`scheduledWakes`, `scheduledWakesCounted`), priced as the rows it came from, so the total is the same; the dashboard's usage view shows it.
- Updated dependencies [f44afc9]
- Updated dependencies [89b0727]
- Updated dependencies [22ca6c0]
- Updated dependencies [00afcf5]
- Updated dependencies [8d5c776]
- Updated dependencies [cb9640e]
- Updated dependencies [58b091d]
  - @substrat-run/contracts@0.251.0
  - @substrat-run/kernel@0.257.0
  - @substrat-run/adapter-cloudflare@0.257.0
  - @substrat-run/control-plane-api@0.257.0
  - @substrat-run/vertical-host@0.257.0

## 0.20.9

### Patch Changes

- f193c5f: Add a card in Billing (D-88): an owner or admin opens Stripe's page that saves a card for the team, and the portal where it is replaced or removed, through the platform billing app's own Stripe connection. On the way back the card is read from Stripe at once. Behind `BILLING_CARD=on` with `BILLING_APP`, off by default. Nothing is charged yet.
- 131b38d: The monthly overage (D-88): staff charge a month that has ended, and each team holding a card is charged what it used past its free allowance, cut to whole cents, as one Stripe invoice on its saved card. A month is charged once per team, however often it is run. Behind `BILLING_OVERAGE=on`, off by default.
- 7307a8e: K-70: the access log is windowed on its lake copy (owner decision 2026-12-08, #3481). `prunableDirectoryDatasets` admits it without a history-read switch (`DIRECTORY_LAKE_WINDOWED_ON_COPY`); the admin log is still never pruned on its projected copy. `DIRECTORY_LAKE_PRUNE` stays off.
- 08d3799: K-70: a read-only census of the directory lake. `HostAdmin.directoryLakeCensus` reads the keys of the rows a prune of a data set to its window would delete, with the prune's verdict, and `GET /directory-lake/census` names each one the lake does not hold.
- 60e2c97: A team's month against its free allowance counts the tenants it provisioned, itemised in `managed`; a managed tenant's own read names the team it is billed through (`billedThrough`), and its changes are judged by that team's card and month (D-80).
- f6146e5: A manager can list the tenants it provisioned (`GET /tenants/:tenantId/managed-tenants`), behind the `managedTenantList` option (off by default; `MANAGED_TENANT_LIST=on` in the control plane). `HostAdmin.listTenants` takes a `provisionedByTenant` filter.
- 352e3b1: A team's month past its allowance is charged once, whichever Stripe connection the billing app is on: the overage run reads what the app's other Stripe connections recorded for the month before charging through the current one.
- 0215242: A team that pays for managed tenants reads its monthly overage invoice itemised: a line for its own usage, one per managed tenant and one taking off the free allowance (`overageLines`).
- Updated dependencies [f193c5f]
- Updated dependencies [131b38d]
- Updated dependencies [c354da5]
- Updated dependencies [a0dce40]
- Updated dependencies [7a8debb]
- Updated dependencies [b1e5c87]
- Updated dependencies [c4617cb]
- Updated dependencies [7307a8e]
- Updated dependencies [08d3799]
- Updated dependencies [2896605]
- Updated dependencies [91b625f]
- Updated dependencies [60e2c97]
- Updated dependencies [f6146e5]
- Updated dependencies [352e3b1]
- Updated dependencies [0215242]
- Updated dependencies [53ce91b]
- Updated dependencies [5c65b13]
  - @substrat-run/control-plane-api@0.256.0
  - @substrat-run/adapter-cloudflare@0.256.0
  - @substrat-run/contracts@0.250.0
  - @substrat-run/kernel@0.256.0
  - @substrat-run/connector-planima@0.8.0
  - @substrat-run/vertical-host@0.256.0

## 0.20.8

### Patch Changes

- 3d0fd7a: A team's free allowance (D-88): Billing shows this month's usage at the platform's price against 5 USD free, with what is left or over. The control plane answers it at `GET /tenants/:tenantId/billing/allowance`, behind `BILLING_ALLOWANCE=on`. Nothing is charged yet.
- 7849297: Changes past the free allowance (D-88): a team past this month's 5 USD with no card on file is refused pushes, deploys, promotes, previews, environments, new apps and studio changes, with a message telling the owner to add a card in Billing. Running apps keep serving. Behind `BILLING_GATE=on`, off by default.
- 1ac9295: A team's card on file (D-88): the platform's billing app tells the control plane whether a team has a card through a new `set-payment-standing` request, and the control plane grants or revokes the team's `payment-method` entitlement. Only the app named by `BILLING_APP`, in its own tenant, is admitted; unset, the request is not handled.
- a7444b8: The drain can be retired per live tenant or app (K-74, G). `DELIVERY_DRAIN_RETIRED`, off by default, leaves every pending intent of a live scope it names to the broker, from any kick but the broker's own. Each pass writes a `delivery-drain-retired` line counting what the drain would have run. The drain engine takes `brokerOverdueBefore` and reports `brokerOverdue`.
- 677cd85: Issuer mail can be proven on the broker (K-74). An issuer answers `GET /internal/delivery-mode` with the mode it holds, read without telling it anything (`IssuerDeliveryModeState`, `ISSUER_DELIVERY_MODE_PATH`), and `VerticalClient.issuerDeliveryMode` reads it (an issuer from before the read, answering 404 or 501, is unacknowledged). Retirement readiness then answers an issuer's mail `broker` only when the control plane routes it to the broker and the issuer acknowledges the live fence; otherwise `unsupported`, naming which half is missing.
- 25b9df2: K-69: `TENANT_DUE_INDEX_NOTE_FIRST_TENANT=all` puts every tenant's due-work object on the index-note-before-arm order (unset by default).
- 67748af: A script-side lake writer can have its batch sealed by the platform (K-74). The control plane's `LakeSealerCalls` entrypoint seals one scope's personal-data payloads with the directory's subject keys, for an app listed in `DELIVERY_BROKER_LAKE_WRITER_APPS` (exact app IDs, off by default). Contracts gain `LakeSealerCallsBinding`, `LakeSealAnswer` and the binding's names.
- 0e7930c: The uploader can give a listed app's script its own lake writer's bindings (K-74): the outbox stream, the control plane's sealer with the app in its props, and the row shape (`lakeWriter` on the uploader; `OUTBOX_LAKE_BINDING`, `OUTBOX_LAKE_TRACE_ID_BINDING`). Off unless `DELIVERY_BROKER_LAKE_WRITER_APPS` names an app.
- e077e27: The broker's lake receiver can ship a scope's events from the app's own script, sealed and stamped through the platform's sealer, where the uploader bound the outbox stream and the sealer (K-74). The Pipelines event sink moves into the kernel; control-plane-api re-exports it.
  The writer splits a batch into seal calls under both of the sealer's bounds, `LAKE_SEALER_MAX_ITEMS` and `LAKE_SEALER_MAX_CHARS` (now in contracts), so a backlog of large payloads is not refused as one call.
- 85d9a95: A live scope can owe its events to its app's relay (K-74): `HandOffOptions.relay`, stored as `live+relay` or `live+lake+relay`, so each event is owed the relay subscription beside the recorder and the lake. The control plane tells a scope so on its wake answer (`brokerRelay`) behind `DELIVERY_BROKER_RELAY`, off by default, and only while `SUPERVISOR_RELAY_SERVICE` is set.
- 9ec8648: The K-67 store settings (`STORE_CALLER_ENVELOPE_V2_SCRIPT`, `STORE_PLATFORM_ENVELOPE_V2_SCRIPT`, `STORE_ENVELOPE_MIN_SCRIPT`) also take `all`, selecting every store script; one exact script name stays the canary form.
- f7cdcd4: The signed-only gate's clean-count window is a control-plane setting, `WIRE_CUTOVER_WINDOW_HOURS` (1 to 168 hours, the week by default).
- c971696: Every call a credential-gated up-call route lets in writes one `up-call` line: its family, how it was let in, its origin and the script serving the scope it names (K-58 step 7, #3374).
- Updated dependencies [3d0fd7a]
- Updated dependencies [7849297]
- Updated dependencies [1ac9295]
- Updated dependencies [3a30ce0]
- Updated dependencies [618cc9b]
- Updated dependencies [a4bd976]
- Updated dependencies [a7444b8]
- Updated dependencies [677cd85]
- Updated dependencies [129bd24]
- Updated dependencies [67748af]
- Updated dependencies [0e7930c]
- Updated dependencies [e077e27]
- Updated dependencies [598be9e]
- Updated dependencies [54e9ba1]
- Updated dependencies [fafebb0]
- Updated dependencies [85d9a95]
- Updated dependencies [158a4d5]
- Updated dependencies [bdd1d5c]
- Updated dependencies [9ec8648]
- Updated dependencies [252161a]
- Updated dependencies [d040d6a]
- Updated dependencies [c58a2ee]
- Updated dependencies [f7cdcd4]
- Updated dependencies [e6ec6c9]
- Updated dependencies [780e97f]
  - @substrat-run/contracts@0.249.0
  - @substrat-run/control-plane-api@0.255.0
  - @substrat-run/connector-planima@0.7.0
  - @substrat-run/connector-fortnox@0.16.0
  - @substrat-run/connector-bolagsverket@0.2.0
  - @substrat-run/kernel@0.255.0
  - @substrat-run/adapter-cloudflare@0.255.0
  - @substrat-run/vertical-host@0.255.0
  - @substrat-run/connector-scrive@0.23.0

## 0.20.7

### Patch Changes

- e2ba156: A push whose client does not send its snapshot last (`x-substrat-snapshot: last`, a CLI older than 0.85.2) is read whole only up to 24 MiB (`BUFFERED_SOURCE_REQUEST_BYTES_MAX`). A larger one is refused with 413 and a problem document telling its caller to upgrade the CLI, which streams the snapshot to the builder: by its declared length before any of it is read, and by counting as it is read when it declares none. Such a push of about 35 MB used to exhaust the control plane's memory (Cloudflare 1102) instead.
- 3276ab7: Production switches on two control-plane settings TEST has run since #4197: a manager reads the metered usage of a tenant it provisioned, as amounts only (`MANAGED_TENANT_USAGE`, D-80), and a preview bound to a version by naming it remakes that script's pass-box container application if the operator's cleanup reaped it (`PASS_APPLICATION_RESTORE`, D-85, #4107).
- 2fd5b6f: A container pass's public reads are counted against the daily budget per (tenant, app) the app's worker reads share (D-86, owner decision 2026-12-09): contracts adds the `PassPublicReads` binding's names and schemas, the egress worker exports the entrypoint, the uploader binds it to a pass-box script with the app in its props where the control plane names the egress worker's service, and the pass box admits and settles each hop through it, refusing a read past the budget with a 429.
- 3e7d269: Installing an app that takes its people from another app of the team (K-63) now lets the person choose which install of that app it takes them from, when the team has several. `POST /tenants/:t/scopes/:s/people-master` takes an optional `{ "targetScopeId" }` naming the chosen install, binds it when it is a live install of the master in the tenant, and refuses it with `409` otherwise; a binding already held is still never replaced. The dashboard's install form asks **People from** when there is a choice to make, and a resume of an install that stopped part-way asks again.
- Updated dependencies [e2ba156]
- Updated dependencies [e10c654]
- Updated dependencies [2fd5b6f]
- Updated dependencies [3e7d269]
  - @substrat-run/control-plane-api@0.254.0
  - @substrat-run/kernel@0.254.0
  - @substrat-run/adapter-cloudflare@0.254.0
  - @substrat-run/contracts@0.248.0
  - @substrat-run/vertical-host@0.254.0

## 0.20.6

### Patch Changes

- 584f3c4: A push that asks for its build to be accepted (`substrat push --async-build`) and sends its snapshot last is read whole, and accepted when its source is within 8 MiB, up to 17 MiB as sent (`ACCEPTED_SOURCE_REQUEST_BYTES_MAX`). It used to be accepted only up to 8 MiB as sent, so a source just under 8 MiB, with its paths and JSON framing on top, built while the push waited. A larger request still streams to the builder unread.
- 2af1c05: Installing an app that takes its people from another app of the team (K-63) binds it to the team's install of that app. The control plane's new `POST /tenants/:t/scopes/:s/people-master` reads the running version's `people` master and, when the team has exactly one live install of it, records it as the app's peer binding for the master, so the person question keeps reaching that install after a second one is added, and refuses rather than moving to another when it goes away. No install, several, or a binding already held writes nothing, and the answer (`peopleMasterBinding` in contracts) says which. The dashboard's install and resume end with a **Bind where its people come from** step that calls it, and an unbound app still installs.
- 2d3a825: An erasure at the app a tenant's people come from now reaches the apps that take their people from it when the tenant pushed them itself (K-63). Such a push registers `<tenantSlug>/<slug>`, while `substrat.people` names its master by the bare slug, and the fan-out compared the two exactly, so it found no dependent and left the person's login and seat rows in each. It now reads the two spellings as one app, by the rule peer calls already use.
- 5451fcd: The install preflight finds a tenant's install of an app it pushed itself. Such a push registers `<tenantSlug>/<slug>`, while `calls` and `people` name the bare slug, so the preflight reported the app the version calls, or takes its people from, as missing while the tenant ran it. It now looks it up under both spellings, as the peer call resolves it, and reads each install's major under the name it is registered as.
- Updated dependencies [584f3c4]
- Updated dependencies [2af1c05]
- Updated dependencies [2b7a4dc]
- Updated dependencies [2d3a825]
- Updated dependencies [5b670f6]
- Updated dependencies [5451fcd]
- Updated dependencies [af3f2f3]
- Updated dependencies [c223c24]
- Updated dependencies [1637dc4]
  - @substrat-run/control-plane-api@0.253.0
  - @substrat-run/contracts@0.247.0
  - @substrat-run/kernel@0.253.0
  - @substrat-run/adapter-cloudflare@0.253.0
  - @substrat-run/vertical-host@0.253.0

## 0.20.5

### Patch Changes

- d504f6a: A push's snapshot no longer passes through the control plane's memory. `substrat push` writes the snapshot as the request's last key and says so (`x-substrat-snapshot: last`). The control plane then reads and judges only the fields before it, and streams the rest on to the builder, refusing the request as it streams if it leaves that shape: a key twice, a key after the snapshot, anything after the closing brace, or more than `SOURCE_REQUEST_BYTES_MAX` bytes. The builder refuses a request whose fields differ from the ones the control plane judged. A push of about 35 MB failed with Cloudflare error 1102 because the control plane held its snapshot as text and parsed at once. A CLI that does not send the header is read whole, as before. `@substrat-run/contracts` adds `sourceBuildScalars`, `sameSourceBuildScalars`, the header constants, `SOURCE_REQUEST_BYTES_MAX` and the optional `SourceBuildService.buildStream`.
- Updated dependencies [d504f6a]
  - @substrat-run/contracts@0.246.0

## 0.20.4

### Patch Changes

- 5054c19: A push's source goes to the builder as the control plane received it, rather than parsed, serialised again and encoded, so the deploy route holds the snapshot twice at its peak rather than three times. A push of about 34 MB or more went over the control plane's memory limit and failed with Cloudflare error 1102. `SourceBuildService.build` takes the received request as an optional fourth argument.
- Updated dependencies [5054c19]
- Updated dependencies [353ad2b]
  - @substrat-run/contracts@0.245.0
  - @substrat-run/control-plane-api@0.252.0
  - @substrat-run/kernel@0.252.0
  - @substrat-run/adapter-cloudflare@0.252.0
  - @substrat-run/vertical-host@0.252.0

## 0.20.3

### Patch Changes

- 88eafb3: A pasted connection credential is typed into a form the platform owns, so the app never holds it (#3374 decision (b), the write-only door, #3476). An operation calls `requestConnectCredential(ctx, { provider, fields })` from `@substrat-run/kernel` after its own check, and its worker sends the browser to `connectCredentialUrl` (re-exported from `@substrat-run/vertical-host`). The control plane's form probes and seals what the person types with the upsert relay's own core and answers with `connection.credential-stored` or `connection.credential-refused`. It runs behind a switch that is off by default (`CONNECT_CREDENTIAL_FORM=on`); off, the form stores nothing and each request is refused with its event. `openConnectCredentialForm`, `submitConnectCredentialForm` and `connectCredentialDrainHandler` are the control-plane-api half. vertical-host's `upsertConnection` deprecation note names the replacement.
- 7c6b266: D-81 inside a connector's own script (B16), off by default: a probe to a first-party connector script may carry the connection's credential binding (`credentialBinding`, `connectorScriptCredentialBinding`), which the script enforces. The router's `ConnectorCalls.describeScript` asks a script what its version declares (`CONNECTOR_DESCRIBE_PATH`, `connectorScriptDescription`, `connectorScriptDescribeTarget`) with no credential and no egress host; the control plane sends an enforced provider's probe to its script only when the script declares it, and keeps it in process otherwise.
- 8d25208: D-85: a container pass is priced at Cloudflare's list price for what its instance holds, times the markup in force (100 % by default, 0 % for a preview); `containerPassCostOf` and `containerPassPriceOf` replace the placeholder `CONTAINER_PASS_RATES`. A subject erasure that ends a pass's run now closes and announces its record (`job.pass-ended`, `lost`), and a scope copy closes the records it carried without announcing them. Behind settings that are off, the control plane serves a tenant's priced passes from the lake (`GET /tenants/:tenantId/container-passes`) and a preview create restores a reaped pass-box application (#4107).
- d38d8d2: A manager can read the usage of a tenant it provisioned, as amounts only, behind the `managedTenantUsage` option (off by default; `MANAGED_TENANT_USAGE=on` in the control plane).
- Updated dependencies [88eafb3]
- Updated dependencies [7c6b266]
- Updated dependencies [8d25208]
- Updated dependencies [ec0b09a]
- Updated dependencies [87cefa0]
- Updated dependencies [072f479]
- Updated dependencies [5f8679a]
- Updated dependencies [d38d8d2]
- Updated dependencies [4cf9780]
- Updated dependencies [7740fd7]
- Updated dependencies [f650b58]
- Updated dependencies [a397e9c]
- Updated dependencies [5b732ab]
- Updated dependencies [9ea4990]
- Updated dependencies [1b1a5e5]
- Updated dependencies [1ce79a1]
  - @substrat-run/contracts@0.244.0
  - @substrat-run/kernel@0.251.0
  - @substrat-run/control-plane-api@0.251.0
  - @substrat-run/vertical-host@0.251.0
  - @substrat-run/adapter-cloudflare@0.251.0

## 0.20.2

### Patch Changes

- 9d6aad0: The event drain files a snapshot fork its deployment does not hold once, not again every week until the fork expires.
- feaa989: The directory records the sign-in each app instance was delivered, and the router verifies a person's token on a store call against it (K-67, #3567). Each delivery of `substrat:auth` (the configure route, a managed tenant's provision, a preview's login) records its issuer and the app's own client, never the secret, on the scope's row (`HostAdmin.recordScopeSignIn`, optional and audited, implemented by the Cloudflare host; a reap clears it). The record rides the resolved route (`RouteTarget.signIn`, and `sign_in` on a KV route entry, present only when one is recorded) to the router, which hands it to egress with the dispatch, and egress passes it back as the store call's caller. It replaces the router's own per-app setting, which is removed. Off by default: the control plane records only with `SCOPE_SIGN_IN_RECORD` set to `on` (off, a delivery of `substrat:auth` clears any record instead), nothing is backfilled, and until an instance's next delivery a store call naming a person is refused, as before. With it on, one delivery at a time holds the scope until its record (`HostAdmin.beginScopeSignIn` and `abandonScopeSignIn`, optional, over a new directory table `scope_sign_in_holds`, at most a minute): another delivery is refused with a 409 problem document meanwhile, a delivery that changes the record clears it as it begins, a held delivery is aborted after 45 s (`configureInstance` takes an optional `deadlineMs`), and for ten minutes after a hold left unreleased every delivery records null, so the directory never records an older sign-in over a newer one. New in contracts: `scopeSignIn` and the `recordScopeSignIn` admin action. The pure SQLite directory carries the two new columns and records nothing.
- Updated dependencies [d23b887]
- Updated dependencies [f6aa2f9]
- Updated dependencies [fcec048]
- Updated dependencies [fb18460]
- Updated dependencies [64e5134]
- Updated dependencies [2a10478]
- Updated dependencies [f3a6bca]
- Updated dependencies [c8b02ec]
- Updated dependencies [9260afe]
- Updated dependencies [feaa989]
- Updated dependencies [9b11546]
  - @substrat-run/adapter-cloudflare@0.250.0
  - @substrat-run/contracts@0.243.0
  - @substrat-run/kernel@0.250.0
  - @substrat-run/control-plane-api@0.250.0
  - @substrat-run/vertical-host@0.250.0

## 0.20.1

### Patch Changes

- 3c421d6: A checkout opened inside a vertical's request is a role of the connector call contract (`checkout`, #3377): contracts adds it to the first-party call, `firstPartyCheckout` makes the call over the opened connection with the live ledger and the scope's door beside it, Stripe serves it (`stripeCheckoutCalls`), and the control plane takes that path for a provider in `CONNECTOR_CHECKOUT_CALL`, unset everywhere.
- 49dde95: A first-party dispatch can carry what the platform opened for it, the delivery half of a hop (D-73, #3377). Contracts' `connectorCallOpened` is an optional `opened` on a first-party dispatch: each sealed cell's value beside the cell it came from, and each attachment declared by id, filename, content type and length, its bytes beside the call in the order declared. Scrive serves a dispatch from it when handed no delivery doors, and `scriveDeliveryOpens` names what to open from the event and the ledger, so a redelivery opens nothing. The control plane opens them and carries them behind `CONNECTOR_DELIVERY_IN_CALL=scrive`, which no environment sets. Off, the delivery's doors are handed beside the call, as before.
- 5b35ebd: A connector's `reconcile` may answer what it lands instead of being handed a door into its scope (#3377): contracts adds `land` and `holds` to an ok call answer, `withCarriedState` checks the held rows live, lands each in the call's one scope as the connection, then applies the writes, Stripe's sweep answers that way (`stripeReturnCalls(…, { carried: true, answered: true })`), and the control plane takes that path for a provider in both `CONNECTOR_STATE_IN_CALL` and `CONNECTOR_LANDING_IN_ANSWER`, unset everywhere.
- 8c43a57: A first-party connector's state can travel in the call instead of beside it, the state half of a hop (D-73, #3377). `withCarriedState` carries the rows a connector names, holds a lease on a call that writes (a routed delivery that finds it held is deferred, spending no attempt), and applies only the writes the call may make, fenced on that lease. A connection's state gains `putFenced`. Scrive's dispatch, activity read and reconcile serve the ledger their call carries and answer their writes when no live ledger is handed (`scriveCallState` names the rows), and the control plane carries it behind `CONNECTOR_STATE_IN_CALL=scrive`, which no environment sets. Off, the ledger is handed live, as before.
- 6a054a9: A connector call can answer a compare-and-swap write of its connection's state, the third hop role of D-73 (#3377). Contracts' `connectorCallStateSwaps` is an optional `swaps` on an answer: each writes its value only while the row still holds what the call was carried, and one that lost is dropped. `withCarriedState` applies them for a call that holds no lease, over the rows it carried and only those, and refuses a swap under a lease, beside a plain write or on a projected read. Stripe's sweep reconcile serves the rows its call carries (`stripeCallState`: its checkout row and its scope's binding) and answers its write of the row as a swap; a checkout Stripe no longer has is marked missing by the pass. `firstPartyPassReturnDoor` takes a connector's `carriedState`, and the control plane carries Stripe's rows behind `CONNECTOR_STATE_IN_CALL=stripe`, which no environment sets. Off, the ledger is handed live, as before.
- 4fc8ae0: D-86: a team's public reads per app and host — `GET /tenants/:id/public-reads` on the control plane, read from the egress meter when its dataset is named, and a card on the dashboard's Pulse view that shows only when the plane answers. The egress worker meters a public read refused because no budget could count it as `unbudgeted`, so the card's over-budget count is only reads refused for a spent budget.
- 5409069: An approved outside connector release can be called (#2614). Contracts define the connector worker protocol, major 1 (`outsideConnectorCallRequest`, `outsideConnectorCallPath`, `outsideConnectorResultOf`): the D-73 call narrowed to the declared roles, never a credential value, no configuration. `callOutsideConnector` admits the release on every call, refuses an undeclared role, sends through a transport it is handed and refuses an answer outside the protocol. The control plane keeps release bytes behind `OUTSIDE_CONNECTOR_RELEASES=on`, off by default; without it the routes answer 501 as before.
- 272116a: The control plane's refusals, errors and log lines say app instead of vertical, a namespaced connector instead of a vertical-defined one, and the lake's query engine where they said engine (D-75).
- Updated dependencies [b480646]
- Updated dependencies [3c421d6]
- Updated dependencies [49dde95]
- Updated dependencies [5b35ebd]
- Updated dependencies [8c43a57]
- Updated dependencies [6a054a9]
- Updated dependencies [04a3c2d]
- Updated dependencies [24f2ef9]
- Updated dependencies [4fc8ae0]
- Updated dependencies [f676c00]
- Updated dependencies [7ce32ea]
- Updated dependencies [539bd9d]
- Updated dependencies [e04d5dc]
- Updated dependencies [5bb84bc]
- Updated dependencies [5409069]
- Updated dependencies [272116a]
- Updated dependencies [0dbdf1d]
- Updated dependencies [415e795]
- Updated dependencies [e14e07d]
- Updated dependencies [211a6f6]
- Updated dependencies [913465f]
- Updated dependencies [f76a56d]
  - @substrat-run/control-plane-api@0.249.0
  - @substrat-run/contracts@0.242.0
  - @substrat-run/connector-stripe@0.4.0
  - @substrat-run/connector-scrive@0.22.0
  - @substrat-run/adapter-cloudflare@0.249.0
  - @substrat-run/kernel@0.249.0
  - @substrat-run/vertical-host@0.249.0

## 0.20.0

### Minor Changes

- b463f32: K-74: the lake's payloads are sealed per subject unless `LAKE_PAYLOAD_SEAL` is `off`. Unset now seals; `off` ships payloads in the clear as before, and any other value is logged and read as sealed. A control plane with no wrapping key reads unset as sealed too, so a batch carrying personal data ships and stamps nothing, never the clear payload, until the key is set or the switch is `off`.
- 0f46b43: The flip to `signed-only` (K-58, RFC wire-signing follow-on 7), behind the control plane's `WIRE_DOWN_CHANNEL`, off by default: a fleet walk gives `signed-only` only while the cutover counts are clean and the lists hold standby keys, an upload follows the walk, and each script needs a bundle whose scope host keeps nonces (`nonceStore` on the capability record). The readiness report reads the counts, and its `signed-only` gate is no longer advisory.

### Patch Changes

- ee5c6c5: A mailed connect link is asked for by writing (K-58 step 6, #3374 decision (b)). An operation calls `requestConnectLink(ctx, { provider, to, subject, message })` from `@substrat-run/kernel` after its own check, and the platform mints the link and mails it through its own sender, so the link's URL never reaches the app; it answers with `connect-link.sent` (the link's id and expiry) or `connect-link.send-refused`. The control plane runs it behind a switch that is off by default (`CONNECT_LINK_SEND=on`); off, each request is refused with its event. `mintConnectLinkUrl` and `connectLinkUrlOf` are the mint core the relay and the new handler (`connectLinkSendHandler`) share. vertical-host's `mintConnectLink` and `listConnectLinks` deprecation notes name the replacement.
- 9a7a916: A directory object (the registry and each tenant's) can export itself (D-78). With the control plane's export switch on, each object counts its own changes, a write arms its alarm, and the alarm writes the object's tables (not the lake's data sets) to the directory backup bucket once it changed, at most once a day by default, and to a copy outside the account where an S3-compatible destination is configured. An object in a jurisdiction is not exported until a destination for it is configured. Off by default; off, an object is unchanged. The kernel exports `DIRECTORY_LAKE_DATASETS`, the tables each lake data set reads.
- 14c8946: A directory object (the registry and each tenant's) can be restored to a point in time (D-78). Staff read an object's bookmarks and rewind it through the control plane's directory-split routes. The rewind is audited first (the new `rewindDirectoryObject` admin action), and without `force` it is held to a bookmark the object recorded within 24 hours and refused for a tenant cut over. Its answer carries the bookmark that undoes it. With the control plane's bookmark switch on, each object records a bookmark before its own schema changes; off by default.
- eaebbfa: A named environment can be paired with an environment of another name of a target app (D-83, #3530). A person pairs it per target app with `substrat environment pair <name> <app> <env>` (`PUT /verticals/:slug/environments/:name/peer-pairs/:target`, `DELETE` to pair it by name again; `HostAdmin.setEnvironmentPeerPair`, audited), and every peer resolution then reaches that environment in place of the one of its own name. It is never production at either end and never falls back to the same-named environment. Off by default: a pairing can be made only on a control plane with `ENVIRONMENT_PAIRED_PEER_CALLS` set to `on` (`environmentPeerPairs`), and taking one away is never refused. New in contracts: `setEnvironmentPeerPairBody`, `PEER_PAIRS_PER_ENVIRONMENT_MAX`, and `peerPairs` on an environment; in the kernel: `setEnvironmentPeerPairIn`, `environmentPeerPairIn`, `APP_ENVIRONMENT_PEER_PAIRS_COLUMNS`.
- 647fe27: A named environment whose target app has no environment of its name can be answered from recorded calls (D-83, #3530). A person gives the environment a scrubbed recording of that app's answers with `substrat environment record <name> <app> <file>` (`PUT /verticals/:slug/environments/:name/peer-recordings/:target`, `DELETE` to take it away; `HostAdmin.setEnvironmentPeerRecording`, audited without the recording; the directory scrubs what it is given whatever its `scrubbed` mark says, `scrubbedPeerRecordingOf` in the kernel). The router answers a call whose operation and input match a recorded entry exactly and dispatches nothing (a recorded input keeps each redacted value as a digest of the original, so two inputs that differed never share an answer); a call the recording does not hold, or one made for a person, is refused, and production is never called in its place. Off by default: the router answers from a recording only with `ENVIRONMENT_RECORDED_PEER_CALLS` set to `on`, and until then such a call is refused as before. New in contracts: `peerRecording`, `scrubPeerRecording`, `answerFromPeerRecording` (both now async), `scrubJsonValue`, `digestScrubJsonValue`, and `peerRecordings` on an environment.
- 2c10a90: A promote can warm the installs in use before a person's first request has to (K-69). `reconcileWarmupPlan` lists a vertical's installs whose provision receipt is behind the version they run, leaving out the ones the stale-scopes report calls idle, and `reconcileWarmupEnabled` reads the `PROVISION_RECONCILE_WARMUP` setting. The control-plane API takes a `startReconcileWarmup` option, called after a promote serves a version on prod. The control plane runs the warm-up in an object per app, which wakes each listed install through its own drain, a batch at a time from its alarm. It is off until `PROVISION_RECONCILE_WARMUP` is `on`.
- 47476d9: A trace read can take a trace's events from the lake by the trace id each carries (`traceEvents: 'lake'`), beside the invocations its log lines name, so a trace past Workers Logs' retention still finds its events. The control plane turns it on with `LAKE_EVENTS_TRACE_ID=on`, the setting that writes the column; off by default.
- Updated dependencies [ee5c6c5]
- Updated dependencies [56ec35d]
- Updated dependencies [cfb22f6]
- Updated dependencies [9a7a916]
- Updated dependencies [14c8946]
- Updated dependencies [ae00aed]
- Updated dependencies [9f54e07]
- Updated dependencies [eaebbfa]
- Updated dependencies [647fe27]
- Updated dependencies [031cf44]
- Updated dependencies [e26800e]
- Updated dependencies [2c10a90]
- Updated dependencies [fa4b20b]
- Updated dependencies [bdb5e58]
- Updated dependencies [93bd52a]
- Updated dependencies [a960fd0]
- Updated dependencies [47476d9]
- Updated dependencies [0f46b43]
  - @substrat-run/contracts@0.241.0
  - @substrat-run/kernel@0.248.0
  - @substrat-run/control-plane-api@0.248.0
  - @substrat-run/vertical-host@0.248.0
  - @substrat-run/adapter-cloudflare@0.248.0

## 0.19.50

### Patch Changes

- 3804b30: D-81: a serve can refuse a version whose vertical-defined connector holds a secret field naming no host, pushed before a push refused one. With `unboundCredentialServe: 'refuse'` (the control plane's `UNBOUND_CREDENTIAL_SERVE=refuse`), a promote refuses it before anything moves, its in-place upload refuses it again, and so does an environment's serve, each a `conflict` with reason `credential_unbound` naming every connector and field. Off by default: such a version is served as before. New exports `unboundCredentialRefusal` and `CREDENTIAL_UNBOUND_REASON`.
- Updated dependencies [46f1028]
- Updated dependencies [7ada012]
- Updated dependencies [a656ccd]
- Updated dependencies [3804b30]
- Updated dependencies [059f0e6]
- Updated dependencies [a61976d]
- Updated dependencies [fe741d0]
  - @substrat-run/contracts@0.240.0
  - @substrat-run/control-plane-api@0.247.0
  - @substrat-run/vertical-host@0.247.0
  - @substrat-run/kernel@0.247.0
  - @substrat-run/adapter-cloudflare@0.247.0

## 0.19.49

### Patch Changes

- 9c141a5: The rest of the lifecycle heal and the storage gauge can run from a tenant's own alarm (K-69, #3540). With a lifecycle retry owner, a hold its deployment has not acknowledged is handed to the owner, due now, like every other delivery the heal finds, so the heal delivers nothing itself. The storage-gauge phase takes an `owner`: it selects the scopes due as before and hands them over instead of reading them, and `takeScopeStorageReading` reads and records one scope exactly as the phase does. The tenant due-work object gains a `gauge` kind. Both stay off until the control plane's switches are set.
- 01b36d3: Every event records the W3C trace id of the call that emitted it: a `trace_id` column on the outbox, stamped by both scope hosts from `InvokeOptions.traceId` or the request now running, lifted onto the drained event as `traceId`. The events lake writes it once its stream is recreated with the new schema and the control plane's `LAKE_EVENTS_TRACE_ID` is on (off by default). The control plane names the delivery broker's Analytics Engine dataset in each environment.
- Updated dependencies [902ac00]
- Updated dependencies [1fd6619]
- Updated dependencies [4b6ae3d]
- Updated dependencies [f23ca92]
- Updated dependencies [cf2024e]
- Updated dependencies [9c141a5]
- Updated dependencies [01b36d3]
  - @substrat-run/contracts@0.239.0
  - @substrat-run/kernel@0.246.0
  - @substrat-run/adapter-cloudflare@0.246.0
  - @substrat-run/control-plane-api@0.246.0
  - @substrat-run/vertical-host@0.246.0

## 0.19.48

### Patch Changes

- 713e5a1: kernel: `runPlatformSweep` takes `servedElsewhere`, verticals whose scopes no phase of the pass reaches (#1343 phase 2).
  adapter-sqlite: a comment on builtin re-registration no longer names the dashboard's retired catalog bootstrap.
  contract-tests: the same comment, in the registry suite.
  control-plane: the scheduled pass steps over a dashboard scope, whose object no script it reaches serves.
  dashboard: the catalog writes nothing to a directory; `CATALOG` is merged into the registry rows at read.
- 1b03c43: `environment rm --delete-data` now also deletes the script the environment served from, once its preview is reaped, and only past one guard: an environment script's own name, no scope or copy still on it, and nothing stranded. A script the guard keeps is named with the reason (`scriptKept`).
- e3a6b75: A listed app's named environment serves a newer major from a fresh script of its own, as production does: its data moves there once and the script it left keeps a rollback snapshot, and is deleted at a later serve once that snapshot has expired. A private app's environment still serves every version on its one script.
- 3cfd5e1: The receiving app's broker applies the delivery policy each relayed import declares: a relayed event goes into its store under a subscription per import (attempts, backoff, order per key and dead letter), an undeclared one under the platform's policy, and the uploader writes each version's imports as `SUBSTRAT_BROKER_IMPORTS`. A relayed event carries its ordering key.
- 53795e9: A queued peer call (`peer-invoke`) reads as one of three answers, `commandAnswer`, through `peerInvokeAnswerOf`: accepted with its request id while queued, done with the target's result, or refused with a taxonomy code. The drain journals a code for every peer refusal, and a refusal at the target's door settles at once instead of being retried.
- b5b3fdf: A version's capability record can hold the SHA-256 digests of per-deployment values for its legacy checks (`perDeployment`, Q10, #3374 decision (c)), minted with `mintDeploymentCredential` and digested with `deploymentCredentialDigest` from `@substrat-run/contracts/wire-auth`. The control plane accepts such a value on its up-call routes only for a scope the holding script serves. The fleet walk carries the digests and refuses to withdraw the lists of a script that holds them, and the readiness report stops naming that script's up-calls. A capability-record read takes `deploymentRef`, and `perDeployment: true` for only the records holding values. A person delivers the values with the staff re-wrap, `POST /verticals/:slug/rewrap`: a dry run by default, and applying it needs `versionRewrap: 'on'`. It serves a never-rebuilt version again in place with values minted for its serving script (`VerticalBundle.ownLegacyValues`, which the WfP uploader puts under its `legacyCredentialNames`). The readiness report's standing per-deployment blocker is gone, since each script is now named by its own up-calls.
- b1b81e4: A store driver's first rollout, and one after a deploy changed its registration, now waits for a person's attestation (`store-driver rebuild --deploy-finished`) on every control plane: the `deployAttestation` option and the hosted `STORE_ROLLOUT_ATTESTATION` setting are gone, and the status read always reports the gate `enforced`. A rollback is still never held.
- edebe33: A version can carry a retirement date (`VerticalVersion.retiresAt`) for a version that holds back the retirement of the platform's shared credentials (#3374 decision (c), K-58 step 7). Staff set it with `HostAdmin.setVersionRetirement`, or `POST /verticals/:slug/versions/:id/retirement` while the control plane's `versionRetirement` is `on` (off by default). It must be at least 90 days out, it is never moved earlier, and each change is audited. The date is shown on the owner's version list and in the release notice of every install that runs the version (`retirement`). Nothing happens at the date.
- bfd7658: RFC wire-signing Q5: the streamed attachment upload is signed with a stream marker (`substrat-wire-stream/1:<length>:<sha256 of the metadata header>`) that the platform entry verifies without reading the body, and the control plane checks the stored sha256 against the one it hashed while sending, removing a mismatched attachment through the new `POST /internal/connector-attachment-discard` and recording an ops failure. `WIRE_UNSIGNED_ROUTES` is now empty, and the readiness report blocks `signed-only` on every script whose entry cannot verify a marker (`streamMarker` on the capability record).
- 3b08edb: K-66: the control plane signs envelope version 2 (the actor `platform`) behind its own `WIRE_SIGN_VERSION`, refusing a call it cannot sign that way; and a deployment can refuse version 1 (`SUBSTRAT_WIRE_ENVELOPE_MIN`, refused as `version`), given by uploads and the fleet walk only while the control plane's `WIRE_ENVELOPE_MIN` is `2`, and recorded as `envelopeMin` on the capability record so the walk and the readiness report see it change. Both are off by default.
- Updated dependencies [f7f9233]
- Updated dependencies [713e5a1]
- Updated dependencies [1b03c43]
- Updated dependencies [e3a6b75]
- Updated dependencies [3cfd5e1]
- Updated dependencies [443e50b]
- Updated dependencies [f7f9233]
- Updated dependencies [53795e9]
- Updated dependencies [79bc39d]
- Updated dependencies [b5b3fdf]
- Updated dependencies [43d3b44]
- Updated dependencies [b1b81e4]
- Updated dependencies [ff595ca]
- Updated dependencies [edebe33]
- Updated dependencies [679a1a1]
- Updated dependencies [ee54a04]
- Updated dependencies [bfd7658]
- Updated dependencies [3b08edb]
  - @substrat-run/adapter-cloudflare@0.245.0
  - @substrat-run/kernel@0.245.0
  - @substrat-run/control-plane-api@0.245.0
  - @substrat-run/contracts@0.238.0
  - @substrat-run/vertical-host@0.245.0
  - @substrat-run/connector-scrive@0.21.0

## 0.19.47

### Patch Changes

- a6f0dff: A push that asks for an answer at once (`substrat push --async-build`) with submitted source over 8 MiB of base64 (`ACCEPTED_SOURCE_BYTES_MAX`) is built while its client waits, as the deploy route already does when it cannot accept, instead of failing with a 502 when the builder could not keep the snapshot. The staff route `POST /verticals/:slug/builds` refuses such a snapshot with a 413.
- df6a191: An app that takes its people from another app of the team (K-63) no longer shows an unclaimed owner seat and a "Get claim link" button that could only be refused. The owner seat the control plane relays carries `peopleFrom`, the app its people come from, read off the running version's `people` declaration, and the dashboard's Owner seat card says so and offers no claim link.
- 83cae6e: Production and TEST upload every vertical with `SUBSTRAT_PURGE_DUE=event` (`VERTICAL_PURGE_DUE`, #3540): a scope with a sweeper runs its purges, its `due: 'event'` schedules and, where it has such a schedule, its job runs from its own alarm, with the sweeper's pass as the net. The schedules and job runs move to the alarm only after the sweeper's first pass over the scope, which for a new scope can be up to one sweeper interval away. It reaches each script at its next upload or serve.
- 9e97cf9: With a lifecycle retry owner, a live scope's lifecycle delivery that never ran is the tenant alarm's: the heal hands it over instead of delivering it. A hold not acknowledged yet is still delivered by the heal.
- Updated dependencies [a6f0dff]
- Updated dependencies [df6a191]
- Updated dependencies [9e97cf9]
- Updated dependencies [dbb7b4f]
- Updated dependencies [83cae6e]
  - @substrat-run/control-plane-api@0.244.0
  - @substrat-run/contracts@0.237.0
  - @substrat-run/adapter-cloudflare@0.244.0
  - @substrat-run/vertical-host@0.244.0
  - @substrat-run/kernel@0.244.0

## 0.19.46

### Patch Changes

- Updated dependencies [a32f2d7]
- Updated dependencies [e15f2ae]
- Updated dependencies [b9b96c4]
- Updated dependencies [895ab40]
  - @substrat-run/kernel@0.243.0
  - @substrat-run/contracts@0.236.0
  - @substrat-run/vertical-host@0.243.0
  - @substrat-run/adapter-cloudflare@0.243.0
  - @substrat-run/control-plane-api@0.243.0

## 0.19.45

### Patch Changes

- 3fcc046: adapter-cloudflare: the tenant due index keeps connections' rows apart from the tenants' (`noteConnection`, `overdueConnections`), and `defineConnectionSweepDO` takes an optional `index` to note into after every check, arm and clear. control-plane: behind `CONNECTOR_SWEEP_CHECK` (unset by default), the pass reads the index's overdue connections before walking every connection: `compare` still walks every pass, `index` walks once an hour as the fallback, and a stored connection is armed at its write.
- 4d2d21c: Each copy-ledger write that hands copies over (a recorded copy, a confirmed move from an eligible source, a settle to eligible) logs what the directory saw of the copy selectors, and a tenant's object logs a copies handoff that none of its own selectors matches (`scopeCopySelectorSeen`).
- f9ebf17: With a lifecycle retry owner, the tenant-record ask is the tenant's alarm's: the heal hands each unrecorded scope over instead of asking it, and the owner asks again a quarter hour on while the deployment cannot record (`LIFECYCLE_TENANT_ASK_RELOOK_MS`).
- Updated dependencies [3fcc046]
- Updated dependencies [6cb7bde]
- Updated dependencies [b1b1bce]
- Updated dependencies [4d2d21c]
- Updated dependencies [2f55e01]
- Updated dependencies [15dcae9]
- Updated dependencies [dc9c57e]
- Updated dependencies [5928fc6]
- Updated dependencies [f9ebf17]
- Updated dependencies [2126960]
- Updated dependencies [3015eff]
- Updated dependencies [30a6a69]
- Updated dependencies [09c58dd]
- Updated dependencies [c13182e]
- Updated dependencies [1cd187c]
- Updated dependencies [83f01d3]
- Updated dependencies [7c49b08]
- Updated dependencies [009aec8]
- Updated dependencies [fb6fde9]
- Updated dependencies [07bb24f]
- Updated dependencies [5f53598]
- Updated dependencies [b67a57d]
- Updated dependencies [6c8586b]
  - @substrat-run/adapter-cloudflare@0.242.0
  - @substrat-run/control-plane-api@0.242.0
  - @substrat-run/contracts@0.235.0
  - @substrat-run/vertical-host@0.242.0
  - @substrat-run/kernel@0.242.0

## 0.19.44

### Patch Changes

- 8ecf4d2: Under a copy selector, the scheduled pass hands a selected tenant's due copies to its alarm and leaves them to it. `sweepScopeScriptCopies` and `retryScopeScriptCopies` take an optional `skip`.
- Updated dependencies [dc779dc]
- Updated dependencies [0cd0ce5]
- Updated dependencies [dbb0db4]
- Updated dependencies [de4e1b6]
- Updated dependencies [cf6b19a]
- Updated dependencies [cf6b19a]
- Updated dependencies [a0bcbf3]
- Updated dependencies [6330a09]
- Updated dependencies [8ecf4d2]
- Updated dependencies [227a670]
- Updated dependencies [b317e75]
- Updated dependencies [7c081e4]
- Updated dependencies [fe47c84]
  - @substrat-run/adapter-cloudflare@0.241.0
  - @substrat-run/contracts@0.234.0
  - @substrat-run/control-plane-api@0.241.0
  - @substrat-run/vertical-host@0.241.0
  - @substrat-run/kernel@0.241.0

## 0.19.43

### Patch Changes

- Updated dependencies [5a824ef]
  - @substrat-run/control-plane-api@0.240.0
  - @substrat-run/adapter-cloudflare@0.240.0
  - @substrat-run/kernel@0.240.0
  - @substrat-run/vertical-host@0.240.0

## 0.19.42

### Patch Changes

- 8ce1f2e: Keep the connector sweep pilot's evidence for 90 days. Where the tenant due index is bound and `CONNECTOR_SWEEP_OWNER` selects a connection, each selected connection's sweep outcome is recorded under the path that ran it (`connector-alarm`, or `connector-pass` for the pass's fallback), and each checked pass's wake counts as `connector-wake`. Staff read them at `GET /tenant-due/evidence`. Unset, nothing is recorded.
- Updated dependencies [afbf6a0]
- Updated dependencies [469e099]
  - @substrat-run/contracts@0.233.0
  - @substrat-run/adapter-cloudflare@0.239.0
  - @substrat-run/control-plane-api@0.239.0
  - @substrat-run/kernel@0.239.0
  - @substrat-run/vertical-host@0.239.0

## 0.19.41

### Patch Changes

- Updated dependencies [354b35d]
- Updated dependencies [96a37a4]
- Updated dependencies [1c447c8]
  - @substrat-run/kernel@0.238.0
  - @substrat-run/adapter-cloudflare@0.238.0
  - @substrat-run/control-plane-api@0.238.0
  - @substrat-run/contracts@0.232.0
  - @substrat-run/vertical-host@0.238.0

## 0.19.40

### Patch Changes

- ec6d857: Add `DELIVERY_BROKER_LIVE_TENANTS` for production installs whose running version has the platform broker, without replacing existing live selectors. It defaults to off and accepts only explicit tenant IDs. Team issuers and apps without verifiable broker support keep their previous delivery mode.
- ac552d3: Keep young lake events with their broker while the reserve drain ships older events from the same batch. A broker kick lifts the hold only for its own phase when intent and lake requests coalesce.
- d2c5371: Allow one connector connection to use its own sweep alarm with `CONNECTOR_SWEEP_OWNER=connection:<id>`. The pass still takes other connections and covers an unavailable pilot alarm. The pilot log identifies which path recorded its result.
- 26f8b71: A probe for the tenant copy alarm (#3540): `SCOPE_COPY_OWNER_TENANTS` names the tenants whose copy cleanup runs from their own alarm while `SCOPE_COPY_OWNER` is unset, and the scheduled pass keeps sweeping every tenant as their fallback. For those tenants, each copy handoff their object acknowledges and each copy the alarm or the pass looks at leaves a receipt, kept as evidence where `TENANT_DUE_INDEX` is bound; a run that looks at no copy leaves none, and a receipt that fails to record never fails the work, so a missing receipt does not prove the work did not run. adapter-cloudflare: `scopeCopyOwnedByTenant` and `scopeCopyOwnerTenants`; `defineTenantDueWorkDO`'s `owned` is also given the tenant, and it takes an optional `onEnsured` receipt hook. control-plane-api: `sweepScopeScriptCopies` takes an optional `onCopy` observer. Unset, nothing changes.
- 4b8adfc: Expose a staff-only read of the per-tenant directory cut-over gate. It reports whether a flip on is ready, blocked, already on, or draining without changing directory ownership. A skipped or truncated route comparison now blocks a flip on.
- 5df48d4: Give a selected Auth Server deployment a live mail broker behind an off-by-default control-plane setting. The broker reads mail intent status and kicks the existing sender through a service binding. Addresses and sign-in material stay in the issuer's journal.
- 2b04d95: Show settled issuer mail delivery paths in the staff broker readiness report. It reads a bounded `send-email` journal window for each primary issuer scope and returns aggregate counts from the receipts.
- 3250e8a: Let the control plane and router send store envelope v2 with their signed `platform` and `app` actors for an exact rebuilt store script. `STORE_PLATFORM_ENVELOPE_V2_SCRIPT` and `STORE_CALLER_ENVELOPE_V2_SCRIPT` are independent opt-ins. All scripts use v1 by default.
- eb876b3: Report all provisioning reconcile receipt paths observed per version. A later wake receipt no longer hides evidence that the reserve pass also wrote a receipt during the pilot window.
- c08b4b2: Allow a tenant-alarm copy cleanup probe for one explicit `tenantId:scopeId` pair. Both expired claims and eligible retries stay in that scope. The reserve pass continues to cover all scopes and can finish the selected copy after rollback.
- e8470fd: Allow one tenant to try the tenant due index's note-before-arm order with `TENANT_DUE_INDEX_NOTE_FIRST_TENANT` and index notes enabled. New pilot arms require a fresh acknowledgement. Removing the selection restores arm-first and keeps the stamp ordered across the change. The reserve pass stays available.
- Updated dependencies [ec6d857]
- Updated dependencies [ac552d3]
- Updated dependencies [394123b]
- Updated dependencies [33fcd4c]
- Updated dependencies [a58ad25]
- Updated dependencies [9419c6f]
- Updated dependencies [d2c5371]
- Updated dependencies [26f8b71]
- Updated dependencies [4b8adfc]
- Updated dependencies [5df48d4]
- Updated dependencies [e52d388]
- Updated dependencies [b5f5616]
- Updated dependencies [3250e8a]
- Updated dependencies [eb876b3]
- Updated dependencies [c6dc32b]
- Updated dependencies [c08b4b2]
- Updated dependencies [fedc0b9]
- Updated dependencies [f51992b]
- Updated dependencies [e8470fd]
  - @substrat-run/adapter-cloudflare@0.237.0
  - @substrat-run/kernel@0.237.0
  - @substrat-run/control-plane-api@0.237.0
  - @substrat-run/contracts@0.231.0
  - @substrat-run/vertical-host@0.237.0

## 0.19.39

### Patch Changes

- Updated dependencies [aa83d58]
- Updated dependencies [da38438]
- Updated dependencies [572cde1]
  - @substrat-run/contracts@0.230.0
  - @substrat-run/kernel@0.236.0
  - @substrat-run/adapter-cloudflare@0.236.0
  - @substrat-run/vertical-host@0.236.0
  - @substrat-run/control-plane-api@0.236.0

## 0.19.38

### Patch Changes

- 3c6fc24: A connector whose every field is optional can now be connected with them all left empty, instead of
  being refused as an empty secret. The Connect form no longer shows "(optional)" twice when a field's
  label already says it.
- bd2be78: The staff delivery-readiness read lists `connect-provider` as settled by the consent page, with the
  reason no delivery path applies, instead of as a kind whose receipt records none.
- 82f1d4c: A named environment given connections of its own can send its queued mail through a mail connection its own scope owns, never through the tenant's and never as the platform. Off by default: the control plane lets such mail through only with `ENVIRONMENT_OWN_MAIL` set to `on` (#3530 step 6).
- 8b9ef34: A named environment's queued peer call (`peer-invoke`) can reach the same environment of the app it calls, placed through the router so the target runs as no install, and never production's install in its place. Off by default: the control plane lets it through only with `ENVIRONMENT_QUEUED_PEER_CALLS` set to `on` and its `PEER_CALLS` binding present (#3530 step 5).
- c7467af: The email relay sends a named environment's mail through a mail connection its own scope owns, on a call proven to come from that scope, never through the tenant's and never as the platform. Off by default, under the same `ENVIRONMENT_OWN_MAIL` switch as its queued mail (#3530 step 6).
- cfa16a2: Record whether a broker kick or the ordinary drain settled a recorded `model-usage` intent in
  broker-live mode, and count it in the staff delivery-readiness read.
- 12c73be: Record whether a broker kick or the ordinary drain settled a delivered `peer-invoke` intent in
  broker-live mode, and count it in the staff delivery-readiness read.
- a43a42e: Record whether a broker kick or the ordinary drain settled a `provision-sibling`, `provision-child`,
  `archive-scope`, `provision-tenant` or `set-entitlements` intent in broker-live mode, and count them
  in the staff delivery-readiness read.
- 150380b: Record whether a broker kick or the ordinary drain applied a `connection-bind`, `connection-unbind`,
  `connect-link-revoke` or `mail-in-address` intent in broker-live mode, and count them in the staff
  delivery-readiness read.
- 560f4b5: A vertical that serves its scopes through the supervisor (`substrat.entry.scopes: "supervised"`) can
  now be pushed to a control plane that says it ships the scope facet: `substrat push` carries the
  facet as a Text module, and the upload binds the Worker Loader that loads it. No control plane says
  so yet, so such a push is still refused everywhere, as before.
- 9daa2a1: Record whether a broker kick or the ordinary drain settled a sent `send-email` intent or a landed
  `sweep-runs` intent in broker-live mode, and count both in the staff delivery-readiness read.
- 4277fa5: Say whether the tenant due index covers what the scheduled pass's handoff check rescues (K-69's safety net). A tenant's due-work object's `ensure` now reports what it held before the check (`heldEarliestAt`, `unarmed`) and the earliest of those rows once the check lowered any (`heldDueAt`), which a rescue is judged by, the index answers a read of given tenants' rows (`rows`), and `tenantDueCoverage` / `readTenantDueIndexRows` judge each rescued tenant `covered`, `late`, `missed` or `unread`. The control plane binds the index, and with `TENANT_DUE_INDEX_NOTES=on` (off by default) its objects note into it and each handoff site logs that reading; it moves no work.
- b1c3a12: Keep the evidence the reserve's retirement waits on (K-69's safety net, #3540). The tenant due index object now keeps 90 days of what the scheduled pass's coverage readings and the nudge reported (`record`, `evidence`; `coverageEvidence` and `nudgeEvidence` turn a report into a record): a tally per UTC day and source, and the tenants each named, up to 100 a day per source. With `TENANT_DUE_INDEX_NOTES=on` (off by default) the control plane records each reading beside its log line, and staff read the range at `GET /tenant-due/evidence?since=&until=` (the staff client's `readTenantDueEvidence`), which answers 501 where no index is bound. It records and reads only; the reserve pass is unchanged.
- 3a2e290: Run K-69's tenant due nudge from the control plane's scheduled pass behind `TENANT_DUE_INDEX_NOTES=on` (off by default): at the head of each pass, before the handoff checks, the tenants the index selects as overdue past the hour (at most 500 a pass) are asked to re-check themselves, and one line logs the index's lag and what the nudge did. The handoff checks stay as the reserve and rescue whatever the nudge did not reach. The nudge's own description now says where it runs.
- Updated dependencies [3c6fc24]
- Updated dependencies [ac408ee]
- Updated dependencies [450c0c7]
- Updated dependencies [82f1d4c]
- Updated dependencies [8b9ef34]
- Updated dependencies [521a201]
- Updated dependencies [9398f79]
- Updated dependencies [cfa16a2]
- Updated dependencies [12c73be]
- Updated dependencies [a43a42e]
- Updated dependencies [150380b]
- Updated dependencies [f57b9ba]
- Updated dependencies [560f4b5]
- Updated dependencies [9daa2a1]
- Updated dependencies [4277fa5]
- Updated dependencies [b1c3a12]
- Updated dependencies [3a2e290]
  - @substrat-run/contracts@0.229.0
  - @substrat-run/control-plane-api@0.235.0
  - @substrat-run/kernel@0.235.0
  - @substrat-run/adapter-cloudflare@0.235.0
  - @substrat-run/vertical-host@0.235.0

## 0.19.37

### Patch Changes

- 5b7356c: Give one pilot app's production uploads the dedicated broker delivery-events stream. Other apps keep
  their existing bindings.
- e047994: A subject erasure of an install on an earlier major refuses its claim when a release into that major lands before the key is destroyed, as a promote of the newest major already did.
- f96c643: connector-fortnox: a `sweep` call can be one part of a pass over every binding (`FortnoxCallDeps.pass`, from `fortnoxSweepPass()`), spending the pass's one budget of invoice details and one rate window. It answers the scope's part of the pass beside its poll (`swept`). `fortnoxBoundScopes` and `fortnoxSweepResultOf` list a connection's bound scopes and read the calls back as one pass. control-plane: Fortnox's scheduled sweep is one contract `sweep` call per bound scope, with the deployment's hosts and consent set carried in each call (#3377).
- 771d729: The connector call contract gains a connection-level `send` role: one message sent as a connection, with each attachment named by file and size and its bytes handed beside the call in process, answered as `connectorSendResult`. Microsoft 365's send through the email relay is now that call, made in the control plane's process; the relay still chooses the connection, reads the attachments and decides retries from the provider's status. A vertical-defined connector refuses a `send` call.
- 2c93a91: control-plane-api: `firstPartyPassReturnDoor` opens a connection once for a pass and makes one contract `reconcile` call per record over it. connector-stripe: the sweep re-reads each outstanding checkout as one `reconcile` call for the scope its row names (`runStripeCall` serves it with the ledger and that scope's door handed beside it, `stripeReturnCalls`, `stripeSweepPass`); an unpinned key's account is still asked at most once a pass. control-plane: Stripe's sweep is made over the contract (#3377).
- Updated dependencies [8b0e3a1]
- Updated dependencies [e047994]
- Updated dependencies [f96c643]
- Updated dependencies [771d729]
- Updated dependencies [9d4ab70]
- Updated dependencies [2c93a91]
  - @substrat-run/adapter-cloudflare@0.234.0
  - @substrat-run/kernel@0.234.0
  - @substrat-run/control-plane-api@0.234.0
  - @substrat-run/connector-fortnox@0.15.0
  - @substrat-run/contracts@0.228.0
  - @substrat-run/vertical-host@0.234.0
  - @substrat-run/connector-stripe@0.3.0

## 0.19.36

### Patch Changes

- 5b1872a: Record whether a broker kick or the ordinary drain settled a successful connector intent in
  broker-live mode.
- 2358fc2: A push whose container application the Cloudflare API refuses (401/403) now says the control plane's token lacks Account → Containers → Edit, still with the status and the response body.
- Updated dependencies [5b1872a]
- Updated dependencies [2358fc2]
- Updated dependencies [4ff7ea5]
- Updated dependencies [511792a]
  - @substrat-run/control-plane-api@0.233.0
  - @substrat-run/adapter-cloudflare@0.233.0
  - @substrat-run/kernel@0.233.0
  - @substrat-run/vertical-host@0.233.0

## 0.19.35

### Patch Changes

- bf5d912: Keep young broker-live intents with the broker even when the scope wake has yet to ask for a drain. The scope-wake backstop still applies outside the broker window, and both holds yield before the pending queue fills.
- 2590234: control-plane-api: `sweepFirstPartyScopes` sweeps every bound scope of a first-party connection with one contract `sweep` call each, through a door the caller builds (`sweepFirstPartyScopeThrough`), and a scoped sweep is handed the unrecorded egress and the use recorder beside the call. control-plane: Microsoft 365's channel-folder sweep is those calls, carrying the deployment's sign-in and Graph hosts in each call rather than having them handed beside it (#3377).
- 4b74035: An install on a listed app's earlier major reads the mail-in landing of the version its major's script runs, not the version it was bound to before a release into that major.
- Updated dependencies [918f7dc]
- Updated dependencies [bf5d912]
- Updated dependencies [1548ea9]
- Updated dependencies [2590234]
- Updated dependencies [7751124]
  - @substrat-run/kernel@0.232.0
  - @substrat-run/control-plane-api@0.232.0
  - @substrat-run/adapter-cloudflare@0.232.0
  - @substrat-run/vertical-host@0.232.0

## 0.19.34

### Patch Changes

- 0e2b219: Allow the control plane to grant the broker delivery-event stream to specific apps using exact registry app IDs. The upload applies the same selection to version scripts and serving scripts. Invalid selections refuse the binding.
- 4b04443: The uploader can bind the delivery broker's delivery-events stream on every pushed app (#3472), behind the control plane's `BROKER_DELIVERY_LAKE_STREAM`, which is unset by default. The setting names the stream as `<stream id>@<schema identity>`. The uploader binds the stream only when that identity matches the schema the build ships (`brokerDeliveryLakeReadiness`, `BROKER_DELIVERY_STREAM_SCHEMA_ID`), so a stream made from an older schema binds nothing. A broker whose binding is absent or not a stream records none of its delivery events, as before.
- ffa77fb: A named environment's scope can be reconciled as soon as its own connection is stored, so a hosted scope seals to its own Scrive account's key without a `substrat scope provision` (`reconcileEnvironmentOwnScope`; the relay's `onUpserted` now names the owning scope). The control plane runs it behind `ENVIRONMENT_OWN_CONNECTION_RECONCILE`, off by default.
- cd41afd: control-plane: Microsoft 365's channel-file write carries the deployment's sign-in and Graph host overrides in its call, as Bolagsverket's lookup does, rather than having them handed beside it (#3377).
- 0bb7447: Record which path settled a provision-reconcile intent during broker-live. The optional receipt field distinguishes a broker kick from the ordinary drain and preserves the reconciliation outcome.
- Updated dependencies [0e2b219]
- Updated dependencies [4b04443]
- Updated dependencies [e273102]
- Updated dependencies [ffa77fb]
- Updated dependencies [58a718d]
- Updated dependencies [0bb7447]
- Updated dependencies [65ad95f]
- Updated dependencies [a434960]
- Updated dependencies [90fcad2]
  - @substrat-run/control-plane-api@0.231.0
  - @substrat-run/kernel@0.231.0
  - @substrat-run/adapter-cloudflare@0.231.0
  - @substrat-run/contracts@0.227.0
  - @substrat-run/vertical-host@0.231.0

## 0.19.33

### Patch Changes

- 7b22c01: A named environment's lake can now be its own broker's, behind `DELIVERY_BROKER_LAKE_ENVIRONMENTS`, which is off by default. The environment must have connections of its own, and its tenant or app must also be live and listed in `DELIVERY_BROKER_LAKE`. A value set before this switch existed reaches production only.
- 3722dcf: A platform build can be reported to GitHub as check runs (#2957): one per stage (`substrat/build`, and `substrat/typecheck` and `substrat/test` once the project's own script ran), mapped from the build's record and written through the team's GitHub connection at `POST /source/github-check-runs` as an upsert keyed by build and stage. Summaries are the platform's own sentences; what a build printed reaches a check only on a private repository. Behind the builder's `GITHUB_CHECK_RUNS` switch, off by default, for accepted builds of a pinned revision of a GitHub project.
- 3dfbdc0: Staff can read how the on-wake provision reconcile compares with the batched pass, one row per version (K-69, #3540). `GET /verticals/:slug/reconcile-parity?since=<promote>` (`readReconcileParity`, the staff client's `readReconcileParity`) counts each version's installs settled and still pending, and the receipts written in the window by the path that wrote them, under the version each receipt names. It reads the existing scope rows and admin-log receipts and wakes nothing. `PLATFORM_SWEEP_ACTOR` names the sweep's actor beside `RECONCILE_ON_WAKE_ACTOR`. The batched phase and its default are unchanged.
- Updated dependencies [5417126]
- Updated dependencies [e2bf691]
- Updated dependencies [7f2a326]
- Updated dependencies [466355b]
- Updated dependencies [757a159]
- Updated dependencies [741944d]
- Updated dependencies [f07af36]
- Updated dependencies [b58c8e8]
- Updated dependencies [4fd000f]
- Updated dependencies [3722dcf]
- Updated dependencies [82d72a7]
- Updated dependencies [b8db919]
- Updated dependencies [3dfbdc0]
- Updated dependencies [81b38e0]
- Updated dependencies [d19b592]
- Updated dependencies [0cf0a00]
- Updated dependencies [01011ce]
  - @substrat-run/contracts@0.226.0
  - @substrat-run/adapter-cloudflare@0.230.0
  - @substrat-run/kernel@0.230.0
  - @substrat-run/control-plane-api@0.230.0
  - @substrat-run/connector-planima@0.6.0
  - @substrat-run/vertical-host@0.230.0

## 0.19.32

### Patch Changes

- 6611c38: The lake can be a subscriber of the delivery broker (K-74, #3472). This is off by default. When the platform says so on a live scope's wake, the scope hands its events off owed to the lake as well as the recorder. The broker's lake receiver (`lakeEventReceiver`, `LAKE_RECEIVER`) asks the platform to ship that scope's events through the drain's own read, seal, ship and stamp. It counts the delivery done once the scope has stamped the event shipped, so an event already shipped by the drain is never asked for or shipped again. A platform that does not hold the lake for the broker answers `not-owned`, and the event stays the drain's. The pass skips a scope whose shipment it hands to its owner (`eventDrainDelegate`). `brokerLakeContractSuite` holds the same on both adapters. The control plane's switch is `DELIVERY_BROKER_LAKE`, off by default.
- a55feb3: A scope asks for its provision reconcile again on a later wake when its ask gave up, or was answered for another version because the drain ran before the promote's serving pointer moved, at most three times a version. The on-wake handler writes its receipt as its own actor, `RECONCILE_ON_WAKE_ACTOR`, so the admin log says whether the scope's ask or the batched pass reconciled an install, and the dashboard names that actor.
- c5172a4: The connector call contract has a `reconcile` role: one of a connector's own records read against the provider and landed in the one scope that record names, scoped like a sweep (#3377). Scrive's return path (the sweep, the callback, an explicit reconcile) is now such calls, one per dispatch ledger row: the connector is handed a `ScriveReturnDoor` (its ledger and the platform's `reconcile`) and no opener, and `runScriveCall` serves `reconcile` with the ledger and that scope's doors handed beside it. `firstPartyReturnDoor` in `@substrat-run/control-plane-api` opens the connection where the row says and refuses one it cannot open before the provider is asked; `scriveReturnCalls` is what it serves Scrive through. `reconcileScriveDispatch(door, instanceId)`, `sweepScriveReconciliations(door)` and `handleScriveCallback(door, ref)` no longer take `{ baseUrl }`: the call carries it. A vertical-defined connector refuses a `reconcile` call. What a signer, a sweep and a callback see is unchanged.
- Updated dependencies [6611c38]
- Updated dependencies [c5e1e81]
- Updated dependencies [7560d7e]
- Updated dependencies [7973d74]
- Updated dependencies [a55feb3]
- Updated dependencies [c5172a4]
  - @substrat-run/kernel@0.229.0
  - @substrat-run/adapter-cloudflare@0.229.0
  - @substrat-run/control-plane-api@0.229.0
  - @substrat-run/contracts@0.225.0
  - @substrat-run/connector-scrive@0.20.0
  - @substrat-run/vertical-host@0.229.0

## 0.19.31

### Patch Changes

- Updated dependencies [2234c6e]
  - @substrat-run/kernel@0.228.0
  - @substrat-run/adapter-cloudflare@0.228.0
  - @substrat-run/control-plane-api@0.228.0
  - @substrat-run/vertical-host@0.228.0

## 0.19.30

### Patch Changes

- 8803a2e: A repository connected with the dashboard's one-click CI setup becomes the vertical's project repository when the vertical has none, with the branch and directory it was set up with, so a pinned revision build fetches from it (#2953). The control plane reads and sets it at `/tenants/:tenantId/verticals/:slug/repository`, held to the tenant's own verticals; an existing project is kept as it is, and the setup says which repository it builds from.
- f35dee5: The connector call contract has an `activity` role: a console's read of one connection that asks the provider, connection-level like a probe, carrying the console's `source` and `live` switches and answering `connectionActivity` (#3377). Scrive's archive read and its live join are now such calls: `runScriveCall` serves `activity` in process, with the ledger handed beside the call, and reads through the connection the call carries (`ScriveInspection.connection` replaces `open()`). The ledger alone is still read with nothing opened. A vertical-defined connector refuses an `activity` call. What the console shows is unchanged.
- Updated dependencies [daa7b33]
- Updated dependencies [9fb1665]
- Updated dependencies [8803a2e]
- Updated dependencies [7d29b73]
- Updated dependencies [f35dee5]
  - @substrat-run/control-plane-api@0.227.0
  - @substrat-run/contracts@0.224.0
  - @substrat-run/kernel@0.227.0
  - @substrat-run/vertical-host@0.227.0
  - @substrat-run/connector-scrive@0.19.0
  - @substrat-run/adapter-cloudflare@0.227.0

## 0.19.29

### Patch Changes

- 14c6b06: Mail-in answers its probes over the one connector call contract: `runMailInCall` serves `probe` and `probe-candidate`, reading a stored address's state handed beside the call, and the control plane opens the address it is asked about by its minted tag, refusing any other. A pasted credential is still refused, and Test connection answers as before.
- 21c6884: `substrat push --async-build` (or `SUBSTRAT_ASYNC_BUILD=1`) has the platform accept the build and answer at once, then follows it to its version and prints what a waited-for push prints (#2951). `POST /verticals/:slug/deploy` accepts the build when its client sends `Prefer: respond-async`, after the same pin and ownership checks, and answers 202 with where to follow it: `GET /verticals/:slug/deploy/:buildId`, readable by the workspace that pushed it. A control plane that cannot accept ignores the preference and builds while the client waits. The builder keeps the release's data-loss check and warnings on an accepted build's record. Without the flag, `substrat push` is unchanged.
- 58f3b63: Stripe binds over the one connector call contract: `runStripeCall` serves the `bind` role, which admits no options and calls nothing, and `bindStripeScope`, `unbindStripeScope` and `StripeBindingDoor` are gone. `keyedInspection` gains `bind`, which refuses a missing landing key before the connection is opened, opens it by the account it is keyed on, makes the call and keeps the binding where `keyedBindings` keeps it. A Stripe binding keeps its key and shape.
- Updated dependencies [ac7d2b2]
- Updated dependencies [057f0f6]
- Updated dependencies [0014341]
- Updated dependencies [14c6b06]
- Updated dependencies [4672ad5]
- Updated dependencies [74f641d]
- Updated dependencies [21c6884]
- Updated dependencies [ded5691]
- Updated dependencies [2bb922f]
- Updated dependencies [58f3b63]
  - @substrat-run/contracts@0.223.0
  - @substrat-run/adapter-cloudflare@0.226.0
  - @substrat-run/connector-mail-in@0.3.0
  - @substrat-run/vertical-host@0.226.0
  - @substrat-run/control-plane-api@0.226.0
  - @substrat-run/connector-stripe@0.2.0
  - @substrat-run/kernel@0.226.0

## 0.19.28

### Patch Changes

- 1641e0e: An accepted source build can now be of submitted source, not only a pinned revision (#2951). `POST /verticals/:slug/builds` (staff) takes a snapshot, and the builder keeps it in its agent's storage before it answers, so every start of the build, a restart after a reset included, stages the same tree, and the release is published as an accepted revision's is. The snapshot is dropped once the build has built, failed or been given up. `POST /verticals/:slug/deploy` and `substrat push` are unchanged.
- 39f6b19: Allow delivery broker live rollout for one app at a time with an exact `<tenant id>:<registry app slug>` entry in `DELIVERY_BROKER_LIVE`. Removing the pair restores the ordinary drain for that app, while other apps keep their mode and existing tenant-wide entries continue to work.
- 14f9ebf: An app installed from the dashboard reserves its owner seat for the installer's verified address, so their first sign-in claims it however long after install it comes; a vertical that cannot reserve keeps the first-sign-in window.
- Updated dependencies [1641e0e]
- Updated dependencies [14f9ebf]
- Updated dependencies [1b5e68b]
- Updated dependencies [2a1ff59]
- Updated dependencies [4679062]
  - @substrat-run/contracts@0.222.0
  - @substrat-run/control-plane-api@0.225.0
  - @substrat-run/kernel@0.225.0
  - @substrat-run/vertical-host@0.225.0
  - @substrat-run/adapter-cloudflare@0.225.0

## 0.19.27

### Patch Changes

- 6f98d9a: The iCal connector is registered (#3562): an app's tenant can connect a Google, Outlook or iCloud calendar from its secret iCal address, through a door in the dashboard. Test connection names the calendar and counts its events, a bound scope is polled every 30 minutes, and the address is sent only to its own host, never shown again once saved, and named in no answer, record or log line.

## 0.19.26

### Patch Changes

- 1bbc33e: An accepted source build's release is now published (#2951). The builder keeps the release once it has built and hands it to the control plane, which publishes it through the same checks, upload and admission as `POST /verticals/:slug/deploy` and meters the build's minutes. A hand-over that gets no answer is tried again from the kept release, five times at most, without building again, and a repeat is answered with the version the first one published. The build record names the version and its admission in a new optional `published` field (`sourceBuildPublished`). `substrat push` is unchanged.
- 72ae27c: A source build of a pinned revision can run without a client holding the request (#2951). The builder accepts it, answers its id at once, and runs it from its agent's alarm through to an outcome on the build record it already keeps; a reset of the agent starts it again (three starts at most), and a build that waited out its vertical's queue is queued again rather than failed. `SourceBuildService.accept` is the control plane's side, and staff accept one with `POST /verticals/:slug/builds`. An accepted build's release is not yet kept or published, and `substrat push` is unchanged.
- 99493a2: A named environment given connections of its own (D-83, #3530 step 6) now looks organisation numbers up in Bolagsverket through a Bolagsverket connection of its own, and never the tenant's, which is production's. The upsert relay stores such a connection for the environment's scope alone (`environmentOwned`); the scope binds it through the binding relay, and a scope's own connection binds that scope alone; and the dispatch (`ownDispatch`) opens that connection alone and lands the answer through it into that scope. An install's lookup does not change.
- 04df0cf: A named environment given connections of its own (D-83, #3530 step 6) now writes Microsoft 365 channel files through a Microsoft 365 connection of its own, and never the tenant's, which is production's. The upsert relay stores such a connection for the environment's scope alone (`environmentOwned`); the scope binds its own folder through the binding relay; the dispatch (`ownDispatch`) opens that connection alone; and the sweep reads the folder back into that scope while the choice stands. The tenant's mail is resolved among the tenant's connections alone. An install's write, bind, sweep and mail do not change.
- b38a31b: A first-party connector's `sweep` call may carry the deployment's configuration (`config`), as its probes and its dispatch already may (#3377). Fortnox's poll of one scope on request is now one such call: `runFortnoxCall` serves `sweep` in process, reading its provider hosts and consent set from the call's `config` (`fortnoxCallConfig` builds it), and `sweepFirstPartyScope` opens the connection where the scope's binding says and makes the call. What a poll answers is unchanged.
- a7b79c7: The Auth Server's mail journal is compared with its delivery broker in shadow (#3695): the drain's pending read tells a deployment its broker mode (`listPlatformRequests` takes it), the issuer hands each new mail intent to its broker with ids and times only, and its deployment answers the staff comparison at `/internal/delivery-comparison`. `@substrat-run/adapter-cloudflare/delivery-broker` exports the broker class on its own, for a deployment that runs no scope object.
- 0710de6: Stop re-delivering a lifecycle hold that a scope's deployment has already acknowledged on every scheduled pass, behind `LIFECYCLE_OWNER=tenant` (off by default). A lifecycle receipt now records the deployment that acknowledged it. The heal delivers nothing to an acknowledged hold whose scope is still served there, and hands one whose scope has moved since (or whose receipt names no deployment) to its `lifecycleRetryOwner`, where `retryLifecycle` delivers it to the deployment that serves the scope now. A hold not acknowledged yet, and tenant-record asks, stay in the heal.
- 5a30349: Let a tenant's alarm make a scope's first lifecycle delivery after a directory restore, behind `LIFECYCLE_OWNER=tenant` (off by default). The scheduled pass's lifecycle heal hands each live scope that has acknowledged nothing in the restored epoch to its `lifecycleRetryOwner` instead of delivering it, and `retryLifecycle` delivers it; one that fails is retried on the directory's back-off from then. Holds and tenant-record asks stay in the heal.
- Updated dependencies [1bbc33e]
- Updated dependencies [72ae27c]
- Updated dependencies [95aebd0]
- Updated dependencies [b6b62e1]
- Updated dependencies [5b5400d]
- Updated dependencies [b38a31b]
- Updated dependencies [a7b79c7]
- Updated dependencies [0710de6]
- Updated dependencies [5a30349]
- Updated dependencies [fd5398e]
- Updated dependencies [c860c25]
- Updated dependencies [5c87f3b]
- Updated dependencies [fde5b4a]
  - @substrat-run/contracts@0.221.0
  - @substrat-run/control-plane-api@0.224.0
  - @substrat-run/kernel@0.224.0
  - @substrat-run/vertical-host@0.224.0
  - @substrat-run/adapter-cloudflare@0.224.0
  - @substrat-run/connector-fortnox@0.14.0

## 0.19.25

### Patch Changes

- b7d9e1c: The delivery broker's dataset setting is judged before either half takes it (#3628): `brokerDatasetReadiness` refuses a name that is not a dataset identifier or that another writer's dataset already uses, the control plane then neither binds nor reads it, and a trace's broker source says why. `pnpm lint:broker-dataset` holds `BROKER_ANALYTICS_DATASET` in `wrangler.jsonc` to the same rule in CI.
- 289cd2f: A connector call's failed answer (`connectorCallResponse`, `ok: false`) may carry the failure's HTTP `status`, its `origin` (who refused, #841) and, for the platform's own refusal, its taxonomy `code` — all optional, so an answer without them reads as before. `ConnectorCallFailed` in `@substrat-run/control-plane-api` rebuilds such an answer as the error the drain reads, and `attributeFailure` takes the origin it carries at its word. Bolagsverket answers its failures this way instead of having its throw handed back in process, and its dispatch settles as it did (#3377).
- 1aa89fd: A first-party connector call's `dispatch` (`connectorScriptCallRequest`) may carry the deployment's configuration (`config`), as its probes do — optional, so a dispatch without it reads as before. The control plane sends Bolagsverket's environment on its dispatch, so a lookup is answered from the call alone rather than from configuration handed beside it (#3377).
- 1c8d85c: A release into an earlier major of a listed app now runs the promote's store backfill against that major (K-65, #3539). It reads the declaration of the version that major's script runs, mints a newly declared tenant store or bucket for the tenants installed on that script, attaches the bindings there, and reports it in the promote answer's `storeBackfill`. An install on another major is not minted a store its version does not declare. A scope's `/health` and its re-provision now judge an install by the major its script serves, so `substrat scope provision` mints a store that major declares, attaches it to that major's script and hands its handle to the reconcile. A promote on the newest major is unchanged.
- 1cd4897: A named environment given connections of its own (D-83, #3530 step 6) now has WooCommerce's write-back sent through its own store connection: `connectorDispatchHandler` takes an `ownConnector`, the dispatch held to the drained scope's own connection, and `keyedDispatch` takes `{ own: true }`, which refuses a request naming the tenant's connection. A first-party provider without one stays inert in every environment, and a dispatch handler handed such an event regardless refuses it (`ENVIRONMENT_FIRST_PARTY_DISPATCH_REFUSAL`) rather than using the tenant's connection. An install's dispatch does not change.
- 0092dbe: A named environment given connections of its own (D-83, #3530 step 6) now sends Scrive's signing requests through a Scrive account of its own, and never the tenant's, which is production's. `ConnectorContext.connection(provider, { own: true })` opens the delivering scope's own connection alone, and `deliveryConnectionOf` and the control plane's Scrive dispatch take the same option. `HostAdmin.connectionSealingKeys` takes the scope the keys are for, and such an environment's scope seals to its own connection of a provider in place of the tenant's (`sealingKeysForReach`), on the pure host's `sealToConnection` and on every projection a hosted scope is handed. The upsert relay stores a Scrive account as the environment's scope's own (`scopeOwned.environmentOwnable`) and still refuses one for an install's scope. `environmentOwnableConnectionDoor` opens Scrive's sweep and callback through the scope the ledger names while it may make effects, and Scrive's door passes that scope (`open({ scopeId })`). An install's sealing, dispatch, sweep and callback do not change.
- 1c6cc6c: A sibling beside the home scope of an app that declares scope types is refused (K-64, #2993). `ProvisionScopeInput.sibling` marks a scope another scope of the app asked for beside itself (`provision-sibling`, `POST /tenants/:tenantId/scopes`). For an app with declared types, by the host's own declaration or, on a module-less coordinator, its deployed version's, such a sibling is a second home scope, and both hosts refuse it in the directory write's own unit as they refuse a second install: `conflict` with reason `sibling_of_home` (`SIBLING_OF_HOME_REASON`). A new scope there is a child of the home scope (`provision-child`). The drain settles the refusal `failed` at once, and the scopes route answers it as a 409. An app that declares no types provisions its siblings as before.
- 8735d23: Let a tenant's alarm retry a failed lifecycle delivery, behind `LIFECYCLE_OWNER=tenant` (off by default). A delivery that fails makes its retry due on the tenant's object, which delivers it again on the directory's back-off, and the scheduled pass's lifecycle heal only hands over the scopes it finds owed a retry. A host takes the owner as `lifecycleRetryOwner` and runs a retry with `retryLifecycle`.
- 46c93a4: Binding a Microsoft 365 channel folder goes over the one connector call contract: the folder lookup is a `bind` call the control plane makes in its own process (`runMicrosoft365Call`, served by the new `resolveMicrosoft365Folder`), answering the folder's drive and item id as the binding's options, with each use recorded as it settles. `bindMicrosoft365Scope`'s door now resolves the folder (`folder(path)`) instead of opening the connection. Bindings keep their key and shape, a re-bind keeps its cursor and clears refusals as before, and the refusals and their order are unchanged.
- caee39f: Let a tenant's alarm heal a platform hostname left off `active`, behind `HOSTNAME_HEAL_OWNER=tenant` (off by default, and apart from `HOSTNAME_OWNER`). A status write that leaves one off `active` makes the heal due on the tenant's object, and the scheduled pass's hostname reconcile only hands over the platform hostnames it finds owed one.
- Updated dependencies [b7d9e1c]
- Updated dependencies [5d5f3ed]
- Updated dependencies [289cd2f]
- Updated dependencies [1aa89fd]
- Updated dependencies [1c8d85c]
- Updated dependencies [1cd4897]
- Updated dependencies [0092dbe]
- Updated dependencies [1c6cc6c]
- Updated dependencies [8735d23]
- Updated dependencies [46c93a4]
- Updated dependencies [caee39f]
- Updated dependencies [b04fb53]
  - @substrat-run/control-plane-api@0.223.0
  - @substrat-run/contracts@0.220.0
  - @substrat-run/kernel@0.223.0
  - @substrat-run/adapter-cloudflare@0.223.0
  - @substrat-run/connector-microsoft365@0.2.0
  - @substrat-run/vertical-host@0.223.0

## 0.19.24

### Patch Changes

- 4f793a4: The delivery broker's points reach a trace (#3628): the uploader binds the broker's Analytics Engine dataset on every pushed app (`brokerTelemetryDataset`), the control plane takes one setting, `BROKER_ANALYTICS_DATASET`, for both the binding and the trace read, and a trace reads broker points only from the tenant's own apps.
- 06cf84b: D-81 for the first-party connectors (#3640): `credentialBoundFetch` can observe instead of refusing (`enforce: false`, `onViolation`), sending every request as it would be sent without it. The control plane holds every `fetch` it hands a first-party connector beside a connection's credential to that connector's declared hosts, observing by default and refusing for the providers named in `CREDENTIAL_BINDING_ENFORCE`. A connection's credential hosts are a read (`GET /tenants/:tenantId/connections/:id/credential-hosts`, `connectionCredentialHosts`) the console shows on an opened connection, and `GET /connectors/unbound-credentials` names the running versions whose vertical-defined connectors bind a secret to no host.
- 69c325b: D-81: a connector's secret field names the hosts its value may be sent to (`sentTo`), and `substrat push` and the control plane refuse one that names none or a host outside `outbound`. The `fetch` a vertical-defined connector is handed refuses a request elsewhere that carries the value, redirects judged hop by hop (`credentialBoundFetch` in the kernel). Scrive, Fortnox and Planima export where their credentials may go (`scriveCredentialHosts`, `fortnoxCredentialHosts`, `planimaCredentialHosts`), and the control plane's registrations declare every first-party connector's.
- f8dc58a: An erasure at the app a tenant's people come from reaches every app that takes its people from it (K-63). The control plane's subject erasure asks each dependent's door (`/internal/people/erase`, which `workerDoor({ people })` serves, and `devPeople().erase` locally) to remove the person's login and seat rows, the roles seated for them and their logins' links. The receipt's new `dependents` names each one and its outcome; one that does not answer is `outstanding`, kept by the platform and asked again by the scheduled pass until it answers, and never reported as erased before then.
- a0bb1cc: K-68 (directory split), step 3e: a tenant whose last comparison verified, with the dual-write on, can be flipped so that it reads its role definitions from its own directory object and writes them there first, with the one directory written after it as the fallback. While a tenant is flipped, the directory refuses any other write of its role definitions, and the dual-write leaves those rows alone in the object. Flipping it back drains every write the object made first into the directory before reads return there. The flag is kept by the directory and recorded in the registry; staff read it at `GET /api/directory-split/cutover` and flip it at `POST /api/directory-split/cutover/:tenantId`. Off unless `DIRECTORY_CUTOVER` is `on`.
- 7bea491: An earlier major of a listed app takes additive releases on its own script (K-65, #3539). The promote names the major (`earlierMajor`, `substrat promote --earlier-major <N>`), and the version's label must be in it. Every gate is judged against the version that major's script runs, in place of prod's: the ranking within the major, the strand gate and the scope types over the installs on that script, the review binding, both checkpoints and the export breaks. The release moves neither `prod` nor the newest major. The control plane uploads it onto that major's script in place, and records it on that major's entry alone, compare-and-set on what the release read. A release into an earlier major that does not name it is still refused with `earlier_major_release`, and its refusal now says how to name it.
  Kernel: `HostAdmin.promoteVersion`'s `earlierMajor`, `setVerticalServing`'s `earlierMajor`, `earlierMajorReleaseTarget`, `releasedEarlierMajorJson`. Control-plane client: `promoteChannel`'s `earlierMajor`, `PromoteResult.earlierMajor`.
- cf0db46: A delivery broker per (tenant, app, environment) (D-83, #3639). The scope of a named environment given connections of its own hands its messages off to that environment's broker, never production's, and every other preview or fork still hands off nothing. Production's broker keeps its name, `<tenant>/<app>`, and what it stores, with no step by anyone. Subject erasure reaches the environment's broker, and the dead-letter view, the delivery comparison, the shipped counts and the broker's telemetry name the environment, production when none is named.
- fadc634: A named environment can be given connections of its own (D-83, #3530 step 6), a provider's sandbox for instance, as a choice its owner makes per environment: `substrat environment effects <name> own-connections` (`PUT /verticals/:slug/environments/:name/effects`). Its scope may then store, bind, poll and charge through connections it owns, and a vertical-defined connector's routed event goes through them. It never uses the tenant's connections, which are production's, and every other outside effect stays off. Without the choice, or once it is taken back with `… none`, the environment causes no outside effects, as every preview. Production's connections and doors do not change.
- 06d2e26: The home scope (#3625, K-64): every (tenant, app, environment) has one, and `HostAdmin.homeScopeOf(tenant, app, environment?)` finds it without a scope id. Production's is the app's earliest live install in the tenant, so an existing install is its home scope with nothing to change; a named environment's is its own preview. An install (`install: true` on a provision, `POST /scopes` and the client, set by the dashboard's install and a manager's `provision-tenant`) is refused with `conflict` while the tenant already has the app's home scope. A new typed scope that names no parent is provisioned as a child of the home scope, and `provision-child` takes `parent: 'home'`. Nothing is moved into the home scope.
- 6430df5: Child scopes on the hosted path (#2995, K-64): the Durable Object host and the hosted directory keep a scope's parent link, a deployed vertical's scope object holds its own (`childOf` on `/internal/provision`, answered back), `getChildScope` opens there, and the control plane drains `provision-child`. Archiving a parent archives its children in one directory unit. Every control-plane reap path reaps a parent's children first, and the hosted directory refuses a parent's reap until they are. A new scope of a type other than `home` is refused without a parent, a copy excepted. `listScopes` filters by `parentScopeId`.
- b12899c: Let a tenant's alarm take a custom domain's issuance steps, behind `HOSTNAME_OWNER=tenant` (off by default). A bind or a verify that leaves a domain owed a step makes it due a minute on, the alarm polls it each quarter hour until it is active or failed, and the scheduled pass only hands over what it finds owed.
- 0b9b689: A vertical asks for a connection bind or unbind, a connect link's revoke, and a mail-in address request, rotation or revoke by writing (#3374, K-58 step 6, decision (d)(1)): `requestConnectionBind`, `requestConnectionUnbind`, `requestConnectLinkRevoke` and `requestMailInAddressChange` in `@substrat-run/kernel` write a platform intent, the control plane's drain runs the relay's own core for the scope and the person the kernel stamped (`relayWriteIntentHandlers`), and the outcome comes back as a kernel-authored event (`connection.binding-applied`/`-refused`, `connect-link.revoked`/`.revoke-refused`, `mail-in.address-applied`/`-refused`). The mail-in address never enters the journal. The relay routes stay accepted until step 7; vertical-host's deprecation notes name the replacements.
- f4e617e: A trace follows the lake's own links (#3628): beyond the events its calls emitted, the trace read follows `caused_by` through the tenant's lake, up to three rounds, so an event a consumer emitted in another of the tenant's apps is a hop even where no log line names it. An event hop carries its `eventId` and the `causedBy` it names, and the dashboard shows it under its cause. A trace older than Workers Logs keep its lines answers `expired` for the lines and the lake, instead of an empty trace.
- 7511bed: A request can be followed through its trace (#3628): `GET /observability/trace` answers every hop one W3C trace id has in a tenant, in order, with each hop's app, scope, outcome and duration and no payload: the router's request, each app's operation, a call from one app into another, the calls each made, the events it emitted (from the lake) and the delivery broker's handoff and deliveries. Each source says whether it was read, and a hop not received yet is listed with how many arrived. In the dashboard, a request in Logs offers "Follow its trace".
- Updated dependencies [53a581f]
- Updated dependencies [4f793a4]
- Updated dependencies [06cf84b]
- Updated dependencies [69c325b]
- Updated dependencies [fd35037]
- Updated dependencies [f8dc58a]
- Updated dependencies [b77e15d]
- Updated dependencies [02720ce]
- Updated dependencies [a0bb1cc]
- Updated dependencies [7bea491]
- Updated dependencies [cf0db46]
- Updated dependencies [232fb4b]
- Updated dependencies [fadc634]
- Updated dependencies [06d2e26]
- Updated dependencies [6430df5]
- Updated dependencies [b12899c]
- Updated dependencies [652bcd2]
- Updated dependencies [0b9b689]
- Updated dependencies [d7e511e]
- Updated dependencies [c2f3be6]
- Updated dependencies [7c1076e]
- Updated dependencies [c2f3be6]
- Updated dependencies [fdfac61]
- Updated dependencies [f4e617e]
- Updated dependencies [7511bed]
  - @substrat-run/contracts@0.219.0
  - @substrat-run/kernel@0.222.0
  - @substrat-run/control-plane-api@0.222.0
  - @substrat-run/vertical-host@0.222.0
  - @substrat-run/connector-scrive@0.18.0
  - @substrat-run/connector-fortnox@0.13.0
  - @substrat-run/connector-planima@0.5.0
  - @substrat-run/adapter-cloudflare@0.222.0

## 0.19.23

### Patch Changes

- dd87b4b: An install of a listed app moves from an earlier major to the newest one when its tenant chooses to (K-65, #3539 part 3): `POST /tenants/:tenantId/scopes/:scopeId/adopt-major` with the major chosen, open to staff and the installing tenant's credential. Before anything moves it refuses a major that is not the newest served (`major_not_newest`), a newer major whose stored migrations do not continue from those the scope applied (`major_migrations_diverge`), the apps in the tenant it would break, and a scope over the copy size. It then binds the tenant's stores on the newer script, copies the data a page at a time, takes a snapshot on the earlier script once the copy has landed, and flips the route and the version in one write; a promote, a bind or an erasure since refuses that write (`major_move_stale`) and the earlier script keeps serving the scope intact. A bind naming another major than the scope's script runs is refused (`cross_major_bind`). `GET /tenants/:tenantId/scopes/:scopeId/release-notice` tells an install what it runs, an update applied within its major with K-33's badge (`code-only` or `schema-change`), and a newer major with the date its own major ends.
  Kernel: `scriptMajorOf`, `majorMigrationsRefusal`, `crossMajorBindRefusal`, `installReleaseNoticeOf`, `MAJOR_MIGRATIONS_DIVERGE_REASON`, `CROSS_MAJOR_BIND_REASON`.
- 2ede5c9: A named environment can serve from a script of its own (D-83, #3530 step 4), so it can run another version than production without its data being copied on every push. `substrat environment serve <name> --version <id>` (`POST /verticals/:slug/environments/:name/serve`) uploads the version onto the environment's own script and moves its preview's data there once; every later serve, `preview create --tag <name>` included, replaces that script in place and moves only the version. `substrat environment rm <name> --delete-data` deletes an environment with its data. Production's script, installs and channel do not change, and a command that names no environment still means production.
- 96c9732: A hosted Auth Server asks for its mail by writing (#3374, decision (e)): password resets, verification mail, invitations and sign-in codes are intents in the issuer's own journal, which the platform's drain sends and clears once each settles. Platform sign-in's self-heal no longer presents the shared credential: the control plane accepts the caller the dispatch proves instead.
- 964d387: Microsoft 365's SharePoint site is optional (a connection that only sends mail names none), and a sharing link pasted as the site (`/:f:/s/Team/…`) is refused on save and on Test connection, naming the site address to give instead; `/s/<name>` is read as `/sites/<name>`. In the dashboard, a provider with no activity view no longer empties the connection's drawer, and Rotate starts from the identifiers the connection holds, so one field can be changed without disconnecting.
- 47c57ef: A synchronous read a vertical makes on its worker's own request path needs no platform credential (K-58 step 6, #3374 decision (d)(2)). The control plane accepts the caller the dispatch proves instead on the connection bindings, the poll-now, the checkout, the connect-link list and reading the mail-in address. A call it cannot prove, such as one from inside a Durable Object, still presents the credential, and every write still does. `listBindings`, `syncConnections`, `requestCheckout`, `listConnectLinks` and `mailInAddress({ action: 'get' })` take `platformSecret` as optional and send it only when given one.
- 70ec2b4: A schedule may declare `due: 'event'` (#3540, K-69): the operation that creates its work writes when it is due with `ctx.scheduleDue`, every run clears that date and writes the next, and the scope's alarm runs it through the sweeper's new `runScopeDue`. Until it has run once under that form, and wherever the switch is off, its `cadence` decides as before. Behind the same switch as purges due by event (`SUBSTRAT_PURGE_DUE=event`, `purgeDue: 'event'`), off by default.
- Updated dependencies [dd87b4b]
- Updated dependencies [c35d74d]
- Updated dependencies [2ede5c9]
- Updated dependencies [47c57ef]
- Updated dependencies [70ec2b4]
- Updated dependencies [160b373]
- Updated dependencies [8cfaf7c]
- Updated dependencies [f1c0632]
- Updated dependencies [05279ae]
  - @substrat-run/kernel@0.221.0
  - @substrat-run/control-plane-api@0.221.0
  - @substrat-run/contracts@0.218.0
  - @substrat-run/adapter-cloudflare@0.221.0
  - @substrat-run/vertical-host@0.221.0

## 0.19.22

### Patch Changes

- fd1e996: An app has environments (D-83, #3530 step 3): production, which every app has and which is what runs today, and each name its owner puts on a tagged, pinned preview. `substrat environment ls`, `add <name>` and `rm <name>` and `GET/POST/DELETE /verticals/:slug/environments` list, name and unname them; `HostAdmin.listEnvironments` answers production first with no step by anyone. A named environment's preview stays pinned and is not reaped until the name is taken off. A command that names no environment still means production.
- b0e5a23: Bolagsverket runs over the one connector call contract: the control plane hands it one connection per call and no `HostAdmin`, in process, and holds its bindings itself.
- 6ae1465: The bump classifier compares `anyOf`, `oneOf` and `allOf` alternatives as sets (#3569): reordering a union ranks no change, a removed or added alternative is ranked by which way it bends, and a `oneOf` change ranks below major only where its branches provably cannot overlap. `substrat changeset`, `lint:changeset-bump` and the promote check of a listed app all gain it.
- eca063b: A connector call role for a whole connection (`sweep-connection`, #3376): a vertical-defined connector may define `sweepConnection`, which reads the provider once for every bound scope and answers what each scope lands; the platform lands it in each scope's own deployment. Used only when each connection is swept from its own alarm (`CONNECTOR_SWEEP_OWNER=connection`, off by default).
- 5a7c352: A provider consent round started from an app is asked for by writing (K-58 step 6, #3374). The operation calls `requestConnect(ctx, { provider, returnUrl?, subjectRef?, ttlSeconds?, owner? })` after its permission check, and the worker redirects to `connectRequestUrl(env.CONTROL_PLANE_URL, { tenantId, scopeId, requestId })`, the platform's own page, which reads the request out of the scope, spends it once and starts the round. No platform credential is used. `requestConnectUrl` is deprecated; the route it calls stays accepted until K-58 step 7.
- e359c69: K-68 (directory split), step 3c: the directory can backfill the rows it held before its dual-write was switched on into the objects they are placed in — the registry first, then each tenant — a page at a time through the dual-write's own apply path, so a backfilled row never overwrites a newer write or brings back a deleted one. It records per tenant whether it is filled, readable by staff at `GET /api/directory-split/backfill`. Off unless both `DIRECTORY_MIRROR` and `DIRECTORY_BACKFILL` are set; nothing reads the objects yet.
- b883c89: K-68 (directory split), step 3d: the directory can compare itself with the split's objects, owner by owner — every row by the same statement and digest on both sides, with a key still in flight reported apart from a difference — and, for a tenant whose rows agree, build its routes from its object and compare them with the ones the directory publishes, without publishing them. The report is per tenant, says when it last ran, and is readable by staff at `GET /api/directory-split/verify`. Off unless both `DIRECTORY_MIRROR` and `DIRECTORY_VERIFY` are set.
- d3fd2fe: An email intent can ask for its message to be cleared once it settles (#3568). `requestEmail` takes `clearOnSettle: true`, and `clearAlso` naming `fromName`, `attachments` or `about`. When the send is sent, refused, dead-lettered, settled inert on a preview or settled "not carried" by a copy, the kernel replaces its `subject`, `html` and `text` (and those fields) with a `_substratCleared` marker, in the transaction that records the outcome. The row keeps who asked, to whom, when and how it ended. A flagged intent is handed to the delivery broker already cleared. Kernel: `clearedEmailPayload`, `clearSettledEmailIn`, `CLEARED_EMAIL_MARKER`. The control plane's email handler accepts the new fields; deploy it before a vertical sends them.
- 17f36dd: Fortnox runs over the one connector call contract: its probes are calls the control plane makes in its own process (`runFortnoxCall`), opened by the company the connection is keyed on and the scope that owns it, and a stored connection's probe answers what the consent covers as a write of the connection's state, which the platform makes. Every Fortnox function is handed one connection instead of a `ScopeHost`: `bindFortnoxScope` takes a binding door, `sweepFortnoxLedger` and `pollFortnoxScope` the connection's door, `syncFortnoxScope`, `syncFortnoxSieFiles` and `syncFortnoxSupplierInvoices` the opened connection, `listFortnoxBindings`, `unbindFortnoxScope`, `fortnoxConnectionActivity` and `readFortnoxConsent` the connection's state, `probeFortnoxConnection` the credential and a `fetch`, and `fortnoxCredentialSummary` the stored credential. Bindings, cursors, holds, write-back tries, file ledgers, leases and the consent record keep their keys and shape. `@substrat-run/control-plane-api`'s keyed connector spec adds `probeWrites`, the prefix a probe may write, and a connection door's opener takes the scope that owns the connection.
- 96e37e5: A promote of a listed app to a new major is refused until each major is served by a script of its own (K-65, #3539): without one, a new major replaces what every install runs. It is refused whatever it changes, over a version that recorded its artifacts or not, with the reason `new_major_unserved` (kernel: `NEW_MAJOR_UNSERVED_REASON`), beside the `breaking_within_major` refusal. No acknowledgement passes it, and a private app's promote is not judged. The change that builds the serving script per major lifts it.
- d8fbc54: A listed app takes no breaking promote within its major (K-65, #3539). A promote of a listed app is ranked by the rules `substrat changeset` writes with, and one ranked major, or one that cannot be ranked, is refused unless its semver major is greater than the version it replaces. No acknowledgement passes it, and a private app's promote is not judged.
  `@substrat-run/model-view/bump` is the classifier, moved from the CLI so a host can import it; `@substrat-run/cli` re-exports it unchanged.
  `substrat push` carries the vertical's `model.json`, `openapi.json` and `PERMISSIONS.md` verbatim in the manifest's new optional `artifacts`, and leaves them out with a warning when the stored manifest would pass the size bound. The control plane keeps them for a listed vertical only.
  Kernel: `releaseWithinMajorRefusal`, `breakingWithinMajorRefusal`, `majorOf` and `releaseArtifactsOf`. Both hosts refuse in the unit that moves the channel, where the listing is read. Contract tests: `listedReleaseContractSuite`.
- 396fcb2: Mail-in is handed one connection instead of a `ScopeHost`. `acceptInboundMail` takes the platform's lookup of an address by its minted tag, `deliverInboundMail` and `sweepMailIn` one address's connection (its state, doors into its scope and a recorder of its uses), and `probeMailInConnection` its state. An address's life (`requestMailInAddress`, `rotateMailInAddress`, `revokeMailInAddress`, `mailInAddressOf`, `mailInStandingOf`, `listMailInAddresses`) takes one tenant's address book, through which the platform creates, grants and revokes the connection; the deps no longer carry an actor, and a request names no tenant. Addresses, messages, quotas and counts keep their keys and shape. `@substrat-run/control-plane-api` adds `mintedConnectionDoor`, `mintedConnectionsByAccount` and `mintedConnectionBook`, the doors for a provider whose connections the platform mints.
- bdb3bbc: Microsoft 365 runs over the one connector call contract: its probes and its channel-folder writes are calls the control plane makes in its own process (`runMicrosoft365Call`), and every function is handed one connection instead of a `ScopeHost`. A stored connection's probe carries its mail-verified rows as the call's state; a write is handed the connection's state live and the event's attachments as streams. `bindMicrosoft365Scope` takes a bind door, `syncMicrosoft365Scope` and `sweepMicrosoft365Files` the connection's door, `listMicrosoft365Bindings` and `unbindMicrosoft365Scope` its state, `probeMicrosoft365Connection` the opened connection, `microsoft365CredentialSummary` and `microsoft365Certificate` the credential, and the write dispatch the delivery's connection. `microsoft365MailSender` is replaced by `microsoft365Mail`, from which the platform builds the kernel's `MailSender`; `registerMicrosoft365FilesConnector` is gone, and `declareMicrosoft365FilesConnector` takes any host with `registerConnector`. Bindings, item rows, write ledgers and mail-verified rows keep their keys and shape. `@substrat-run/control-plane-api`'s opened first-party connection also hands its egress unrecorded beside the recorded one, with `recordUse`, for a connector that records one use for several requests.
- 752863f: Planima runs over the one connector call contract: its probes are calls the control plane makes in its own process, and its sweep answers in the `sweep-connection` role's shape. `sweepPlanimaConnection` reads every binding of a connection in one call and answers what each scope lands, and the platform lands it, writing each scope's cursor only once all its pages landed. Every Planima function is handed one connection instead of a `ScopeHost`: `bindPlanimaScope` takes a binding door, `listPlanimaBindings`, `unbindPlanimaScope` and `planimaConnectionActivity` take the connection's state, and `syncPlanimaScope` and `sweepPlanimaPlan` are replaced by `readPlanimaScope` and `sweepPlanimaConnection`. `@substrat-run/control-plane-api` adds `connectionBindingDoor`, `landConnectionSweep` and `sweepFirstPartyConnection`.
- 48153f0: A purge schedule of `trash: { purgeAfterDays }` can be due by its trashed rows rather than an hourly pass (#3540, K-69): a scope arms its one alarm for its earliest due row, and the alarm asks its sweeper to run that scope's purges. Behind `SUBSTRAT_PURGE_DUE=event` (bound at upload from `VERTICAL_PURGE_DUE`) and the pure host's `purgeDue: 'event'`, off by default.
- 5cbbec6: Scrive runs over the one connector call contract: its probes and dispatch are calls the control plane makes in its own process, and every Scrive function is handed one connection (its credential, a recorded `fetch`, its own state and the doors the call needs) instead of a `ScopeHost`. `registerScriveConnector(host, options)` is gone: a host that runs the connector registers `scriveRegistration(options)` through `registerFirstPartyConnector` from `@substrat-run/control-plane-api`, which also exports the connection doors (`firstPartyConnectionDoor`, `openFirstPartyConnection`, `deliveryConnectionOf`) the sweep, the callback and a reconcile are now handed.
- 47b178c: A listed app's new major is served from a script of its own, beside the major it supersedes (K-65, #3539 part 2). The control plane's promote uploads it as a fresh script, `<stem>_m<major>`, and records the script the app was served from as an earlier major, with its end date: 90 days after the new major's first serve, or the later date stated with `substrat promote --earlier-major-ends <date>` (`earlierMajorEndsAt`). Every install of the earlier major stays on its script, with its data, and dispatches under that version's outbound hosts, peer calls and stores; new installs are born on the new major. An app that never releases a second major keeps its one script and name. This lifts the `new_major_unserved` refusal for a version the control plane can serve that way; a release into an earlier major than prod's is refused with `earlier_major_release`.
  Contracts: `Vertical.earlierMajors`, `earlierMajor`, `MAJOR_END_MIN_DAYS`, and `VerticalServingState.earlier`. Kernel: `HostAdmin.promoteVersion`'s `servesMajors`, `setVerticalServing`'s `supersede`, `ServingPointer.earlier`, `majorEndsAt`, `majorEndRefusal`, `earlierMajorsOf`, `supersededMajorsJson`, `SCRIPT_SERVING_VERSION_SQL`, `ON_EARLIER_MAJOR_SQL`, `EARLIER_MAJOR_RELEASE_REASON`. Control-plane client: `promoteChannel`'s `earlierMajorEndsAt`. Control-plane API: `majorServingRefFor`.
- 7ed6a48: Shopify runs over the one connector call contract on WooCommerce's platform half, and a keyed connector may ask for its sweep's record to be written back only over the binding the pass read (`syncWrite: 'swap'`).
- a7adfc9: contracts: the store envelope's version 2 (K-67) adds the actor line after the operation: `app` or `person:<kid>:<hmac hex>` for the caller audience, `platform` for the platform audience. `verifyScopeStoreCall` accepts both versions, and signers still send version 1 unless told otherwise. `SCOPE_STORE_ACTOR_HEADER` names the header on which a store entry hands its driver the actor.
  control-plane-api: both store entries, TypeScript and Python, accept both versions and hand the driver a version 2 call's signed actor on `x-substrat-store-actor`. No header the caller sent reaches the driver, so a version 1 call arrives with no actor.
  control-plane: ships the uploader that gives a store script the entry that verifies both versions.
- 42eae04: Stripe runs over the one connector call contract: its probes are calls the control plane makes in its own process (`runStripeCall`), opened by the account the connection is keyed on, and every Stripe function is handed one connection instead of a `ScopeHost`. `createStripeCheckout` takes the chosen connection's door, `handleStripeCallback` and `sweepStripe` a door held to one connection id, `bindStripeScope` a binding door, `listStripeBindings`, `unbindStripeScope` and `stripeConnectionActivity` the connection's state, `probeStripeConnection` an opened credential and `stripeCredentialSummary` the credential itself. Checkouts, references and the webhook keep their keys and shape, and a payment is opened, heard, swept and landed as before. `@substrat-run/control-plane-api`'s connection state gains `swap` (`FirstPartyConnectionState`), and `firstPartyConnectionDoor`'s opener takes the account a keyed connection is opened by.
- 2590574: WooCommerce runs over the one connector call contract: the control plane hands it one opened connection per call and no `HostAdmin`, in process, and holds its bindings, its choice of connection and its landing-key wait itself (`keyedSweeper`, `keyedDispatch`, `keyedInspection`, `keyedBindings`).
- Updated dependencies [fd1e996]
- Updated dependencies [18dfdd1]
- Updated dependencies [03cfce7]
- Updated dependencies [eca063b]
- Updated dependencies [5a7c352]
- Updated dependencies [d99ca35]
- Updated dependencies [7585f4b]
- Updated dependencies [e359c69]
- Updated dependencies [b883c89]
- Updated dependencies [519ecf6]
- Updated dependencies [d3fd2fe]
- Updated dependencies [2ba3690]
- Updated dependencies [17f36dd]
- Updated dependencies [96e37e5]
- Updated dependencies [d8fbc54]
- Updated dependencies [396fcb2]
- Updated dependencies [e4efe22]
- Updated dependencies [ad571cd]
- Updated dependencies [bdb3bbc]
- Updated dependencies [c371644]
- Updated dependencies [752863f]
- Updated dependencies [48153f0]
- Updated dependencies [2997564]
- Updated dependencies [6eb94fa]
- Updated dependencies [5cbbec6]
- Updated dependencies [47b178c]
- Updated dependencies [7ed6a48]
- Updated dependencies [a7adfc9]
- Updated dependencies [42eae04]
- Updated dependencies [f1ace58]
- Updated dependencies [119da9c]
- Updated dependencies [2590574]
  - @substrat-run/contracts@0.217.0
  - @substrat-run/kernel@0.220.0
  - @substrat-run/adapter-cloudflare@0.220.0
  - @substrat-run/control-plane-api@0.220.0
  - @substrat-run/vertical-host@0.220.0
  - @substrat-run/connector-fortnox@0.12.0
  - @substrat-run/connector-mail-in@0.2.0
  - @substrat-run/connector-microsoft365@0.1.0
  - @substrat-run/connector-planima@0.4.0
  - @substrat-run/connector-scrive@0.17.0
  - @substrat-run/connector-stripe@0.1.0

## 0.19.21

### Patch Changes

- 8484742: Connectors: a provider consent round's signed state now has a dedicated key, `CONNECT_STATE_KEY`, set to the same value on the control plane and the dashboard. `signConnectState` and `verifyConnectState` take a `ConnectStateKeys` object (`connectStateKeysOf(env)` reads one from a worker's env), and refuse a key that is unset, shorter than 32 characters or equal to another secret the worker holds (`secrets.mjs check` and `push` refuse the same); consent rounds then answer "not configured" (503). The uploader never gives the key to a pushed vertical, and the deploy check refuses a vertical declaring a binding of that name. State minted before this release no longer verifies: a mailed connect link shows "no longer accepted", and its sender mints a new one. Set the key on both workers before deploying (`secrets/README.md`).
- Updated dependencies [9290962]
- Updated dependencies [8484742]
  - @substrat-run/kernel@0.219.0
  - @substrat-run/adapter-cloudflare@0.219.0
  - @substrat-run/control-plane-api@0.219.0
  - @substrat-run/vertical-host@0.219.0

## 0.19.20

### Patch Changes

- 0c989be: The delivery broker's dead letter can be seen and acted on (#3474). A team's owner or admin finds an app's undelivered messages under Data › Dead letter, with each message's content and the receiver's error, and can resend or discard each one. Platform staff see the same entries on the console's scope page, without content. The control plane decides who sees content: only the tenant's own credential gets it, and a staff read never does. A resend or discard writes an admin-log row (`resendBrokerDeadLetter`, `discardBrokerDeadLetter`), and a read writes an access row. vertical-host serves the doors at `/internal/broker/dead-letters` (plus `/resend` and `/discard`) when a deployment passes a `deliveryBroker`. A deployment without one answers 404. A new dashboard key, `dashboard:manage-dead-letters`, is held by owners and admins.
- 2f73fad: The control plane answers `GET /source-builds/toolchain` — the CLI and contracts versions the hosted builder builds with — and advertises it as the `source-builder-toolchain` platform feature, so a deploy can wait for the builder its release ships (#3503).
- da60535: The delivery broker in shadow beside the drain, and a switch that makes it the real path for a tenant (K-74, A5, #3471). Both switches are per tenant and off by default.
  A scope hands off only while the control plane tells it, on its wake's answer, that its tenant is in shadow or live; going on starts after what the scope already holds. In shadow the broker delivers every message to a recorder that keeps ids, types and times, never a body, and nothing else runs. Live, intents are also owed to a receiver that asks the platform's drain to run them; events keep their existing path. Which receivers a message is owed is fixed by the mode it was handed off under, so switching either way with messages in flight loses none and runs none twice.
  Kernel: `ShadowRecorder`, `compareDeliveries`, `liveIntentReceiver`, `receiversFor`, `witnessQueries`, `DELIVERY_HANDOFF_ENV`; `DeliveryBroker.handOff` takes the mode and the comparison window's start; step 5 of `BROKER_SCHEMA`.
  adapter-cloudflare: `definePlatformDeliveryBrokerDO`, registered by `defineScopeDO` for the class the platform supplies; `applyDeliveryMode`, `deliveryWitness` and `intentDeliveryState` on the scope; `SUBSTRAT_DELIVERY_HANDOFF=always` keeps the earlier behaviour for a script with no control plane. adapter-sqlite: `deliveryHandoff`, `applyDeliveryMode`, and the shadow options on `InProcessDeliveryBroker`.
  control-plane-api: the uploader supplies `SubstratDeliveryBrokerDO`, bound as `SUBSTRAT_DELIVERY_BROKER`, to a version whose kernel registers a broker, decided at push and recorded as `platformBroker`; `GET /delivery-broker/comparison` reads a tenant's comparison for staff. vertical-host answers it at `/internal/delivery-comparison`.
  The control plane reads `DELIVERY_BROKER_SHADOW` and `DELIVERY_BROKER_LIVE`. `brokerShadowContractSuite`, run by both adapters.
- 84d5a55: The platform-intent drain's check mode holds only the intents a scope's own wake has asked about since they were requested, and never holds in a scope that already holds half of the pending cap. Holding can then only delay an intent, never cause an operation to be refused. The kick coalescer's cleanup deletes only its own state.
- Updated dependencies [0c989be]
- Updated dependencies [dd02b09]
- Updated dependencies [2f73fad]
- Updated dependencies [da60535]
- Updated dependencies [33d7f4e]
- Updated dependencies [52f069d]
- Updated dependencies [facde08]
- Updated dependencies [80a2aa4]
- Updated dependencies [84d5a55]
- Updated dependencies [ac1eb7b]
  - @substrat-run/contracts@0.216.0
  - @substrat-run/kernel@0.218.0
  - @substrat-run/adapter-cloudflare@0.218.0
  - @substrat-run/vertical-host@0.218.0
  - @substrat-run/control-plane-api@0.218.0

## 0.19.19

### Patch Changes

- 508692d: `substrat dev` reaches real Workers AI through your `substrat login`: a project with `usesModels` gets a loopback relay over short-lived, workspace-scoped model access, and no Cloudflare token (#3420). The control plane issues that access and files each call on the workspace's model usage ledger; the client gains `issueModelAccess()`; the template's agent rules say so.
- d923f9b: The lake drain can seal each event's personal data under its subject's own key, so an erasure reaches the lake copy (#3464, K-37 limit 6). `drainScopeEvents` takes `sealEventPayloads`. With it set, every classified payload is sealed through `sealSubjectPayloads` in one call per batch, and ships in the backup cell's `{"__sealed": …}` shape, which contracts now publishes as `lakeSealedPayload`. A tombstoned subject's payload ships as `null`, and a seal that fails ships and stamps nothing. The control plane turns it on with `LAKE_PAYLOAD_SEAL=on`, which is off by default, for the pass and a scope's kicked drain alike. `createSubjectKeys` reads a batch's keys in one call (`SubjectKeyRecords.readMany`, which both adapters fill). It also re-reads after minting, so a sealer that loses the insert to another sealer uses the stored key, and one that loses to a shred refuses.
- 0516ad7: Workers observability volume is measured per app and installation (#3358): with `OBSERVABILITY_VOLUME_ROLLUP=on`, the daily cost rollup reads each day's log lines and spans per script from the telemetry query (`createObservabilityVolumeReader`), with the tenant and scope a stamped line names and the stored size in bytes, and records them as `log_events`, `log_bytes`, `span_events` and `span_bytes`. A line naming a scope the directory holds and that scope's own tenant is attributed to that installation (`line`); the rest goes to the app's owner. Measured, not billed yet.
- 5db4c15: Workers trace rates are a per-app setting (#3358): `HostAdmin.setVerticalTraceSampling` stores an app's rate for its serving script and for its preview scripts (`traceSampling`, `previewTraceSampling` on the registry row), its owner sets them from the dashboard's Settings → Tracing, and each upload declares the higher of the app's rate and the environment's default (`effectiveTraceSampling`; `VERTICAL_PREVIEW_TRACE_SAMPLING` joins `VERTICAL_TRACE_SAMPLING`). The egress report asks about the serving script too, and lists the scripts that recorded no span (`unobserved`, `spansRecorded`), so an untraced app reads as not observed rather than clean.
- 5f58671: A store-driver approval names the release's foundation version beside its schema (#3175). This is for a driver that rewrites its level-0 foundation in place when it wakes a store. `substrat store-driver approve` takes `--foundation <n>`, the approval records it and keeps it fixed for those bytes, and the approval result and `store-driver status` show it beside the current good release's. `substrat.selfcheck` may answer `foundation`, and the canary refuses a release whose reported foundation differs from the approved one. A rollout, rollback, return or script build that would lower the foundation a script runs is refused, as it is for the schema. A driver with no foundation leaves the field out.
- 1199e86: A backup, or a restore of a backup, whose scope stores take more than one request's budget (300 pages or 20 s) now goes on in a background job instead of refusing (#2854). `POST …/backups` answers 202 with the backup's `capturedAt` while the job writes the store pages and the manifest; asking again with `{ capturedAt }` answers the backup once it is done. `POST …/backups/:capturedAt/restore` answers 202 while the job stages the stores, and the call after it is done loads the scope and commits them. A reap's own backup and a restore of an uploaded dump still refuse past the budget. The API takes the job store as `storeMoveJobs`; the hosted control plane runs it in `ScopeCopyJobDO`.
- 41899ce: A WooCommerce connection writes back now: an app that emits `woocommerce.stock-set-requested` or `woocommerce.order-complete-requested` has the stock count set, or the order marked completed, at the store within seconds, and the record lands again as it now stands. The write goes through the store connection bound to the asking install only, and needs a Read/Write key; the dashboard's WooCommerce card says so.
- Updated dependencies [8565b2f]
- Updated dependencies [d818f4b]
- Updated dependencies [c1f350b]
- Updated dependencies [7e7e5af]
- Updated dependencies [66c2875]
- Updated dependencies [c4253aa]
- Updated dependencies [ad88c1a]
- Updated dependencies [d923f9b]
- Updated dependencies [ee22045]
- Updated dependencies [0516ad7]
- Updated dependencies [5db4c15]
- Updated dependencies [3cf8407]
- Updated dependencies [1c3b47f]
- Updated dependencies [5f58671]
- Updated dependencies [1199e86]
- Updated dependencies [cc4a402]
- Updated dependencies [7dcef43]
  - @substrat-run/model-providers@0.6.0
  - @substrat-run/vertical-host@0.217.0
  - @substrat-run/kernel@0.217.0
  - @substrat-run/adapter-cloudflare@0.217.0
  - @substrat-run/contracts@0.215.0
  - @substrat-run/control-plane-api@0.217.0

## 0.19.18

### Patch Changes

- 40c58f5: A connection's connector sweep can now run from that connection's own alarm instead of the scheduled pass (K-69, step 4.2 of the tenant-scale RFC). `defineConnectionSweepDO` is one object per connection that holds only its address and its alarm: each run sweeps the one connection and arms the next at its provider's interval, or at the time a crash back-off or poll interval ends. A revoked connection clears its object. The control plane's `CONNECTOR_SWEEP_OWNER` (`connection`, unset by default) hands the sweep to these objects. The pass then only checks that each live connection's object is armed (logged as `connector-wake-check`) and sweeps a connection itself only when its object cannot be reached. Attempt rows, crash back-off, per-connection budgets, landings and the operator's pause are unchanged. `runConnectorSweep` takes `connections`, to sweep only those, and `onNextAttempt`, which reports when a connection the sweep waited out is worth trying again.
- d23b8c9: The control plane's daily directory copy succeeds again. A copy that outgrew one scheduled pass was cut off and left its snapshot behind, and every later attempt then failed while dropping it and resetting the directory. The leftover is now dropped in its own steps, a copy longer than its budget pauses and the next pass resumes it, and a failed or cut-off copy is recorded as an ops failure. `DirectoryBackupStore.lastAttempt` now returns the attempt record, which can carry a paused copy.
- 84ad789: The directory lake's capture override can add data sets to the default (`+ops_failures,+sweep_runs`) instead of replacing it, so capturing one more data set for its backfill cannot stop a default's capture (K-70); a contract case holds every data set's capture and backfill on both adapters.
- 6da4d11: Ops failures, sweep runs and the model-usage ledger can read history before the directory's 35-day window from the lake (K-70), on the same switch as the admin log (`DIRECTORY_LAKE_READS`, off by default, with a compare mode).
- d6cd1a3: Ops failures and sweep runs may be pruned to the directory's 35-day window once the lake holds them (K-70), now that their history readers read the lake; the prune stays off unless `DIRECTORY_LAKE_PRUNE` names them and reads are on.
- c8e820f: A directory copy cut off part-way no longer makes every later copy fail and reset the control plane's directory. The snapshot it left behind was dropped inside the next copy's own transaction, which doubled that transaction until it failed. It is now dropped in separate steps before the next snapshot is taken.
- ccb4f66: K-68 (directory split), step 3b part 2: the dual-write also copies the registry's claims — a tenant's id and slug on create, a hostname on bind, released on delete, the slug freed and the id tombstoned on reap — through the intent-first crossing, recorded in the tenant's object beside the row that makes them. Still off unless `DIRECTORY_MIRROR` is set.
- f2b4111: K-68 (directory split), step 3b: the directory can dual-write every row to the object it is placed in after the split — its tenant's directory object or the registry — from an outbox the directory's own triggers fill, applied once per key and never backwards. Off unless `DIRECTORY_MIRROR` is set; nothing reads the objects yet.
- 44ba8aa: Peer-call answers can be read from the routing read model: the directory publishes an answer that dispatches once a router asks for it, and the router reads it memory → KV → the directory under its own `PEER_READ_MODEL` switch, off by default.
- Updated dependencies [40c58f5]
- Updated dependencies [d23b8c9]
- Updated dependencies [84ad789]
- Updated dependencies [6da4d11]
- Updated dependencies [d6cd1a3]
- Updated dependencies [c8e820f]
- Updated dependencies [ccb4f66]
- Updated dependencies [f2b4111]
- Updated dependencies [44ba8aa]
  - @substrat-run/kernel@0.216.0
  - @substrat-run/adapter-cloudflare@0.216.0
  - @substrat-run/control-plane-api@0.216.0
  - @substrat-run/vertical-host@0.216.0

## 0.19.17

### Patch Changes

- 291c401: The platform's own bookkeeping reads during a scheduled pass are recorded as one access-log row per pass instead of one per read (K-73, amends K-24; #3326), and the directory's access log now ships to the lake by default alongside the admin log.
- 27b025e: A hosted scope with work for the platform now wakes itself (K-69, step 4 of the tenant-scale RFC). After a commit that enqueues a platform intent or leaves an event unshipped, the scope arms its alarm and asks the control plane for its own drain, within seconds for an intent and within five minutes for the lake. While the work stays, it looks again on a back-off capped at 15 minutes. A scope with nothing pending arms nothing, so an idle scope costs no request. The control plane's `SCOPE_WAKE_PHASES` (`platform-requests`, `events`, unset by default) hands each phase to the scopes: the per-scope drain object then ships the scope's events to the lake too, and the scheduled pass only checks, leaving work younger than an hour to its scope and draining older work as before. Each check is logged as `scope-wake-check`. A kick to a `defineKickCoalescerDO` object may name what it wants, and its pass is handed the union (`KickWants`); a pass's `more` may name the part that had more. The scope's drain object uses it so a lake-only drain runs no intents. The kernel exports `drainScopeEvents`, the pass's event drain takes `eventDrainCheck`, and the intent drain takes `holdFrom` and reports `leftToScope`.
- 3e5e4f1: A control-plane directory whose `_substrat_sweep_runs` table predates its `request_id` column starts again. The table's dedupe index was created before the column was added, so every start failed with "no such column: request_id" and the column never arrived. The index is now created once the columns exist.
- Updated dependencies [291c401]
- Updated dependencies [5fd00d8]
- Updated dependencies [27b025e]
- Updated dependencies [3e5e4f1]
  - @substrat-run/kernel@0.215.0
  - @substrat-run/adapter-cloudflare@0.215.0
  - @substrat-run/connector-fortnox@0.11.0
  - @substrat-run/connector-planima@0.3.0
  - @substrat-run/connector-scrive@0.16.0
  - @substrat-run/control-plane-api@0.215.0
  - @substrat-run/vertical-host@0.215.0

## 0.19.16

### Patch Changes

- fdfcc48: A store can now connect its own Fortnox company. When each install of an app is a store that keeps its own books, the app starts the consent round from the store with `owner: 'scope'` (`requestConnectUrl`), and the round ends in that install's own connection, bound to that install alone, so each store lands only its own company's ledger. A re-consent of the same company from the same store rotates its connection, and the same company connected from another store is that store's own. The dashboard lists the connection on its install's Integrations tab, marked as its own, and disconnecting it stops only that store's sync. A Fortnox connection made from the dashboard or a connect link stays the tenant's, as before. In `@substrat-run/control-plane-api`, the connect-url relay takes `owner: 'scope'`, and `POST /tenants/:tenantId/connections/consented` stores and binds a scope's own round after verifying its signed state.
- d419e56: After a promote, a scope now asks for its provision reconcile on its next wake instead of waiting for the batched pass (K-69, step 5 of the tenant-scale RFC). The first time a scope object runs its migration pass on a version it has not asked about, it writes one `provision-reconcile` intent into its own journal, once per version, never from a copy, never after a failed migration, and never into a full journal. The response that woke it flags a drain, and the control plane reconciles the scope against the version it runs if the directory says it is behind, with the batched pass's own rule, reach and receipt. `PROVISION_RECONCILE_ON_WAKE=off` turns the handler into a no-op, and the batched pass (`PROVISION_RECONCILE_BATCH`) stays on beside it for now. Staff read how far a vertical's installs have come at `GET /verticals/:slug/reconcile-progress`, idle installs included, and the console shows it on the vertical's page. Contracts adds `PROVISION_RECONCILE_KIND`, `provisionReconcilePayload`, `provisionReconcileResult` and `reconcileProgressReading`. The kernel adds `provisionReconcileTarget` and `reconcileProgressOf`, and refuses `provision-reconcile` from module code. The control-plane API adds `provisionReconcileHandler`, `reconcileOnWakeEnabled`, `readReconcileProgress` and the staff client's `readReconcileProgress`.
- 6b08a73: The routing read model (#3395, K-72 proposed). With a `ROUTES` KV namespace bound, the control plane's directory publishes every route and every vertical's serving policy to it, captured by triggers in the same transaction as each change, reconciled by the scheduled pass and re-published after a restore. `createReadModelRouteResolver` reads memory → KV → the directory, and the router's `ROUTE_READ_MODEL` (`off` by default, `compare`, `on`) decides whether it does. Residency-pinned routes are never published (K-36).
- Updated dependencies [fdfcc48]
- Updated dependencies [d419e56]
- Updated dependencies [72300c5]
- Updated dependencies [6b08a73]
  - @substrat-run/contracts@0.214.0
  - @substrat-run/control-plane-api@0.214.0
  - @substrat-run/vertical-host@0.214.0
  - @substrat-run/connector-fortnox@0.10.0
  - @substrat-run/kernel@0.214.0
  - @substrat-run/adapter-cloudflare@0.214.0
  - @substrat-run/connector-bolagsverket@0.1.10
  - @substrat-run/connector-mail-in@0.1.51
  - @substrat-run/connector-microsoft365@0.0.75
  - @substrat-run/connector-planima@0.2.111
  - @substrat-run/connector-scrive@0.15.16
  - @substrat-run/connector-shopify@0.0.10
  - @substrat-run/connector-stripe@0.0.16
  - @substrat-run/connector-woocommerce@0.0.20
  - @substrat-run/model-providers@0.5.104

## 0.19.15

### Patch Changes

- 614fe7f: The directory's admin log ships to the lake by default wherever the directory lake's stream is bound (K-70); `DIRECTORY_LAKE_CAPTURE` becomes an override. The scheduled pass's log line now says what the directory outbox captured and shipped.
- b6ac54e: The directory can prune a captured data set to its 35-day window once the lake provably holds the rows (K-70), behind a switch that is off by default and only for data sets whose history is read from the lake.
- 86b1995: K-68 (directory split), step 3a: the directory registry and per-tenant directory object classes, created empty beside the existing directory, with the intent-first crossing helper (`runCrossing`), its one-database seam (`SqliteScopeHost.directoryObjects()`) and the crossing contract suite. Nothing routes traffic to them yet.
- Updated dependencies [3b46226]
- Updated dependencies [b6ac54e]
- Updated dependencies [86b1995]
  - @substrat-run/adapter-cloudflare@0.213.0
  - @substrat-run/contracts@0.213.0
  - @substrat-run/kernel@0.213.0
  - @substrat-run/control-plane-api@0.213.0
  - @substrat-run/connector-bolagsverket@0.1.9
  - @substrat-run/connector-fortnox@0.9.5
  - @substrat-run/connector-mail-in@0.1.50
  - @substrat-run/connector-microsoft365@0.0.74
  - @substrat-run/connector-planima@0.2.110
  - @substrat-run/connector-scrive@0.15.15
  - @substrat-run/connector-shopify@0.0.9
  - @substrat-run/connector-stripe@0.0.15
  - @substrat-run/connector-woocommerce@0.0.19
  - @substrat-run/model-providers@0.5.103
  - @substrat-run/vertical-host@0.213.0

## 0.19.14

### Patch Changes

- 7506838: The directory gets an outbox to the lake for its own logs and meters (K-70): capture per data set, off by default, written in the same transaction as each row, drained by the scheduled pass, and a dry-run-first backfill of the rows it already holds.
- f7dae19: The admin log and a tenant's export can read history before the directory's 35-day window from the lake (K-70), behind a switch that is off by default and has a compare mode; a staff read of the lake's directory table is recorded in the access log.
- 4b60af0: The control plane binds the directory lake's stream (K-70), so the directory's outbox can ship once its capture is switched on.
- Updated dependencies [7506838]
- Updated dependencies [f7dae19]
  - @substrat-run/kernel@0.212.0
  - @substrat-run/contracts@0.212.0
  - @substrat-run/adapter-cloudflare@0.212.0
  - @substrat-run/control-plane-api@0.212.0
  - @substrat-run/connector-bolagsverket@0.1.8
  - @substrat-run/connector-fortnox@0.9.4
  - @substrat-run/connector-mail-in@0.1.49
  - @substrat-run/connector-microsoft365@0.0.73
  - @substrat-run/connector-planima@0.2.109
  - @substrat-run/connector-scrive@0.15.14
  - @substrat-run/connector-shopify@0.0.8
  - @substrat-run/connector-stripe@0.0.14
  - @substrat-run/connector-woocommerce@0.0.18
  - @substrat-run/vertical-host@0.212.0
  - @substrat-run/model-providers@0.5.102

## 0.19.13

### Patch Changes

- 48f81c6: A hosted vertical's connector deliveries now go out within seconds of the commit, and a large backlog drains instead of being dead-lettered (#3365). Routed connector deliveries have a room of their own (`MAX_PENDING_CONNECTOR_DISPATCHES`), so module intents and sweep reports no longer take their slots. A delivery that finds the room full is no longer counted as an attempt. It stays due, and the scope asks for a drain. The control plane runs a kicked drain in a per-scope object (`PlatformDrainKickDO`) rather than the router's `waitUntil`. The drain re-lists and refills until the backlog is gone, and runs again while more remains. The scope's sweeper pass and a connection being connected or rotated each ask for a drain. Staff can re-drive a failed connector intent or a dead-lettered executor delivery with `POST /tenants/:t/scopes/:s/redrive`, audited as `redriveDelivery`.
- f2df1c8: The daily directory copy can read its append-only and log tables by reference instead of copying them into a snapshot first (`DIRECTORY_BACKUP_BY_REFERENCE`: `off` by default, `verify`, `on`), and every copy now records the directory's point-in-time-recovery bookmark.
- 7c0acd7: The Pipelines lake sink now sends each event's `delegation` (the app that acted for the person, or null). The live stream must be recreated from the current stream schema before this is deployed.
- d909214: A daily stale-scopes report finds the scopes nothing will clean up. Once a UTC day the platform sweep lists, from the directory alone: live scopes whose tenant is not active or whose vertical is gone, active primary scopes no hostname or peer binding reaches, scopes stuck provisioning, forks and previews with no expiry or past an expiry the GC has not reaped, and archived scopes with no archive date. It also lists active primary scopes with no routed request in 30 days, judged from the daily request rollup and only once the rollup covers the window. Each finding keeps when it was first and last seen. Staff read them at `GET /stale-scopes`, and the console lists them on the Scopes page. The report moves nothing. Contracts adds `staleScope`, `staleScopeTake`, `staleScopesReading` and `staleScopeFindingKind`. The kernel adds the `staleScopes` sweep option and the optional `HostAdmin.recordStaleScopes`, `listStaleScopes` and `listStaleScopeTakes`, which both adapters implement.
- d4b2c07: contracts: the wire envelope's version 2 (`substrat-wire/2`, K-66) adds the caller app, caller scope and actor lines. `verifyWireEnvelope` accepts both versions and refuses a version 2 caller row that does not fit its target (`caller`); signers still send version 1 unless told otherwise. `wireVerifiedCallerOf` reads what a verified version 2 call signed, and `wirePersonActor` binds an `onBehalf` token. The capability record's `envelope` may now be `2`.
  control-plane-api: the platform entry verifies both versions, hands a verified version 2 call's caller and actor to the vertical in the isolate (never a header), and writes the envelope version on its wire line. An upload records `envelope: 2`; the fleet walk reads an unrecorded script's version from its own entry.
  vertical-host: `/internal/vertical-invoke` refuses a call whose body disagrees with the caller and actor its verified version 2 envelope signs, a different `onBehalf` token included.
  control-plane: ships the uploader that gives every pushed version the entry that verifies both envelope versions.
  contract-tests: the capability record suite accepts `envelope: 2` and refuses a version no entry verifies.
- Updated dependencies [f059ec8]
- Updated dependencies [48f81c6]
- Updated dependencies [f2df1c8]
- Updated dependencies [7c0acd7]
- Updated dependencies [d909214]
- Updated dependencies [ae9dfd2]
- Updated dependencies [e50545c]
- Updated dependencies [d4b2c07]
  - @substrat-run/vertical-host@0.211.0
  - @substrat-run/contracts@0.211.0
  - @substrat-run/kernel@0.211.0
  - @substrat-run/adapter-cloudflare@0.211.0
  - @substrat-run/control-plane-api@0.211.0
  - @substrat-run/connector-bolagsverket@0.1.7
  - @substrat-run/connector-fortnox@0.9.3
  - @substrat-run/connector-mail-in@0.1.48
  - @substrat-run/connector-microsoft365@0.0.72
  - @substrat-run/connector-planima@0.2.108
  - @substrat-run/connector-scrive@0.15.13
  - @substrat-run/connector-shopify@0.0.7
  - @substrat-run/connector-stripe@0.0.13
  - @substrat-run/connector-woocommerce@0.0.17
  - @substrat-run/model-providers@0.5.101

## 0.19.12

### Patch Changes

- 5c87d2a: A preview's Cloudflare cost now reaches the team whose preview it is, back to the first day the cost rollup holds (#3353). A preview script copies data only through the directory's copy ledger, which records each copy before its data is written and outlives the script, so an object in a reaped preview script is charged to the one team the ledger names for it, as the new `copy` attribution. Rows the rollup stored without a team are attributed the same way with the next day it records. A script whose copies belong to more than one team, and a live script, stay unattributed, and a recorded object id still takes over.
- Updated dependencies [5c87d2a]
- Updated dependencies [9287e1d]
- Updated dependencies [512c5a8]
  - @substrat-run/contracts@0.210.0
  - @substrat-run/kernel@0.210.0
  - @substrat-run/adapter-cloudflare@0.210.0
  - @substrat-run/vertical-host@0.210.0
  - @substrat-run/control-plane-api@0.210.0
  - @substrat-run/connector-bolagsverket@0.1.6
  - @substrat-run/connector-fortnox@0.9.2
  - @substrat-run/connector-mail-in@0.1.47
  - @substrat-run/connector-microsoft365@0.0.71
  - @substrat-run/connector-planima@0.2.107
  - @substrat-run/connector-scrive@0.15.12
  - @substrat-run/connector-shopify@0.0.6
  - @substrat-run/connector-stripe@0.0.12
  - @substrat-run/connector-woocommerce@0.0.16
  - @substrat-run/model-providers@0.5.100

## 0.19.11

### Patch Changes

- fa85e62: Platform usage counts what it was missing (#3316). The entry the platform uploads in front of every vertical now names a scope's Durable Object when the vertical cannot, so a preview fork's rows are charged to the team whose preview it is rather than left unattributed. This holds for every script uploaded after the release: a vertical uploaded before it is attributed once it is pushed again, and a fork already reaped stays unattributed. The daily cost rollup also reads Cloudflare Containers usage — CPU, memory, disk and egress — and the builder labels each sandbox with the team it runs for, so builder time appears on that team's Billing page. Days already read before the release gain container rows only through the staff backfill (`POST /meters/cloudflare-costs/containers`).
- Updated dependencies [fa85e62]
- Updated dependencies [fdb06f6]
  - @substrat-run/contracts@0.209.0
  - @substrat-run/kernel@0.209.0
  - @substrat-run/control-plane-api@0.209.0
  - @substrat-run/oidc-rp@0.16.0
  - @substrat-run/connector-bolagsverket@0.1.5
  - @substrat-run/connector-fortnox@0.9.1
  - @substrat-run/connector-mail-in@0.1.46
  - @substrat-run/connector-microsoft365@0.0.70
  - @substrat-run/connector-planima@0.2.106
  - @substrat-run/connector-scrive@0.15.11
  - @substrat-run/connector-shopify@0.0.5
  - @substrat-run/connector-stripe@0.0.11
  - @substrat-run/connector-woocommerce@0.0.15
  - @substrat-run/adapter-cloudflare@0.209.0
  - @substrat-run/model-providers@0.5.99
  - @substrat-run/vertical-host@0.209.0

## 0.19.10

### Patch Changes

- 512bad5: The scheduled pass waits for its sweep-run and ops-failure writes before it returns, so the last connector sweep's outcome is no longer dropped and a healthy connection is no longer backed off as if its sweep had crashed.
- 188d7a2: Platform usage, priced (#3316): the Billing page shows per day what a team's apps used of the platform and what it would cost at the platform's price, by app and live or preview, marked not charged. The console shows staff each tenant's cost, markup and price per day, with its costliest verticals, its preview share and the unattributed residual.
- Updated dependencies [f1325d4]
- Updated dependencies [f1325d4]
- Updated dependencies [188d7a2]
  - @substrat-run/connector-fortnox@0.9.0
  - @substrat-run/contracts@0.208.0
  - @substrat-run/kernel@0.208.0
  - @substrat-run/adapter-cloudflare@0.208.0
  - @substrat-run/control-plane-api@0.208.0
  - @substrat-run/connector-bolagsverket@0.1.4
  - @substrat-run/connector-mail-in@0.1.45
  - @substrat-run/connector-microsoft365@0.0.69
  - @substrat-run/connector-planima@0.2.105
  - @substrat-run/connector-scrive@0.15.10
  - @substrat-run/connector-shopify@0.0.4
  - @substrat-run/connector-stripe@0.0.10
  - @substrat-run/connector-woocommerce@0.0.14
  - @substrat-run/model-providers@0.5.98
  - @substrat-run/vertical-host@0.208.0

## 0.19.9

### Patch Changes

- ef699c1: The scheduled pass runs the connector sweep after every other phase, and `CONNECTOR_SWEEP_PAUSED` pauses named connections' sweeps.
- 98e8423: Preview forks can copy less than all of prod (#3232). `substrat preview create --sample <n>` copies the newest n rows of each table, among those whose parents it copied, and the events, attachments, grants and links about them. `--max-rows <n>` counts the rows a fork would copy before it starts and refuses it above n, with the count and the largest tables; `--sample-over-cap <n>` copies that sample instead. The generated deploy workflow passes them from the `SUBSTRAT_PREVIEW_SAMPLE`, `SUBSTRAT_PREVIEW_MAX_ROWS` and `SUBSTRAT_PREVIEW_SAMPLE_OVER_CAP` repository variables; unset, a preview copies prod whole as before.
- Updated dependencies [ef699c1]
- Updated dependencies [ef699c1]
- Updated dependencies [98e8423]
  - @substrat-run/contracts@0.207.0
  - @substrat-run/kernel@0.207.0
  - @substrat-run/adapter-cloudflare@0.207.0
  - @substrat-run/vertical-host@0.207.0
  - @substrat-run/control-plane-api@0.207.0
  - @substrat-run/connector-bolagsverket@0.1.3
  - @substrat-run/connector-fortnox@0.8.5
  - @substrat-run/connector-mail-in@0.1.44
  - @substrat-run/connector-microsoft365@0.0.68
  - @substrat-run/connector-planima@0.2.104
  - @substrat-run/connector-scrive@0.15.9
  - @substrat-run/connector-shopify@0.0.3
  - @substrat-run/connector-stripe@0.0.9
  - @substrat-run/connector-woocommerce@0.0.13
  - @substrat-run/model-providers@0.5.97

## 0.19.8

### Patch Changes

- ec6c0ee: The access-log drain keeps going while a batch comes back full, up to eight batches a pass, so a backlog closes instead of growing (#3326).
- 5244ed9: The platform keeps what Cloudflare bills it for, per tenant, vertical and scope: a daily cost rollup reads each closed day of Workers CPU, Durable Object requests, rows read and written, storage write units and duration from Cloudflare's analytics, with the 95% confidence interval where a dataset is sampled, and attributes each row through the directory (a Durable Object to the scope whose object id the directory recorded, a script to its vertical, version and owner on that day). Quantities only, no price. Each scope's object id is learned from the script that holds its data (`/internal/scope-object-id`), and staff read the rollup at `GET /meters/cloudflare-costs` and load an older snapshot day at `POST /meters/cloudflare-costs/days`.
- ff7fc65: An app's installs can be paid into different Stripe accounts: the landing pass binds each install to one payment connection only (`ConnectionBinder.exclusive`), and a tenant chooses which on the app's Integrations tab (`PUT /tenants/:t/scopes/:s/connections/:provider/choice`).
- 03d8f69: The markup schedule (#3316): what a tenant is charged over cost is now data in the control plane, a default plus dated overrides per tenant, billed dimension and kind, set by staff and recorded in the admin log. Prices are computed at read with the decimal helpers; the model ledger and the builder studio price model calls from it, at today's 30%.
- 498e9a4: Model tokens are marked up 30% over the provider's list price, up from 20%, everywhere the platform prices them: the default margin on platform-provided model calls a vertical makes (`DEFAULT_MODEL_MARGIN_PERCENT`, still overridable with `MODEL_MARGIN_PERCENT`), the hosted code-review spend limit that counts at that rate, and the builder studio's Usage pane. The builder now computes its factor with the ledger's `marginFactor` instead of a second copy.
- 866be58: Model usage is reconciled against what Cloudflare saw (#1054). Each closed UTC day of the model usage ledger is compared, per tenant, scope and model, with AI Gateway's analytics (the five attribution keys ride as gateway metadata) and Workers AI's. Each row is matched, a discrepancy (fewer successful gateway requests than ledger lines, or a cost difference beyond $0.01 and 10%), ledger-only, or gateway-only. A gateway-only row is a call no ledger line accounts for: the model host never raised a `model-usage` intent. Gateway calls with no attribution, calls for a tenant this directory does not hold (another environment in the same account), and Workers AI calls that went through no gateway (estimated at $0.011 per 1,000 neurons) are totalled beside the rows. The ledger is never corrected from either source.

  - contracts: `modelReconciliationDay`, `modelReconciliationRow`, `modelReconciliationStatus` and `modelReconciliation`, and the `model-reconcile` sweep-run kind.
  - control-plane-api: `reconcileModelDay` (the fold), `createCfModelCostReader` (one GraphQL read per day; it refuses an answer at the 10,000-group ceiling rather than reconcile part of a day), `reconcileModelDays`, `runModelReconciliationPass`, and the staff-only `GET /model-usage/reconciliation?since=&until=` (closed UTC days, at most 14, computed on request; 501 without a cost reader).
  - control-plane: the scheduled pass reconciles each closed day once, two days a pass and seven days back. It files each gateway-only row, each discrepancy, and the day's no-gateway Workers AI total as staff ops-failure rows with no tenant (`sweep.model-reconcile`), and writes a `model-reconcile` sweep-run row per day. Production only, through the checked-in `MODEL_RECONCILIATION` var.
  - console: Sweep runs can filter to "Model reconciliation".

- a6146fc: A hosted scope object counts the SQLite rows each invocation writes and reads, by origin (the vertical's own operation, or a platform verb such as a preview fork's load, a migration pass, a drain or a sweep), into an Analytics Engine dataset the uploader binds, so platform work inside a tenant's scope can be told apart from the vertical's.
- Updated dependencies [ec6c0ee]
- Updated dependencies [5244ed9]
- Updated dependencies [ff7fc65]
- Updated dependencies [03d8f69]
- Updated dependencies [498e9a4]
- Updated dependencies [866be58]
- Updated dependencies [a23e0a1]
- Updated dependencies [a6146fc]
  - @substrat-run/kernel@0.206.0
  - @substrat-run/contracts@0.206.0
  - @substrat-run/adapter-cloudflare@0.206.0
  - @substrat-run/vertical-host@0.206.0
  - @substrat-run/control-plane-api@0.206.0
  - @substrat-run/connector-bolagsverket@0.1.2
  - @substrat-run/connector-fortnox@0.8.4
  - @substrat-run/connector-mail-in@0.1.43
  - @substrat-run/connector-microsoft365@0.0.67
  - @substrat-run/connector-planima@0.2.103
  - @substrat-run/connector-scrive@0.15.8
  - @substrat-run/connector-shopify@0.0.2
  - @substrat-run/connector-stripe@0.0.8
  - @substrat-run/connector-woocommerce@0.0.12
  - @substrat-run/model-providers@0.5.96

## 0.19.7

### Patch Changes

- dccd345: A Shopify shop can be connected from the dashboard with its myshopify.com address and the client ID and secret of a Dev Dashboard app installed on it. Its products and orders land in your app every quarter of an hour as `commerceChange` records, the same shape WooCommerce's land in, so one operation takes either store. Test connection names the shop, and says whether its orders reach back further than 60 days and whether they name the customer account. Read-only, and not yet verified against a real shop.
- Updated dependencies [dccd345]
- Updated dependencies [d7a79e5]
- Updated dependencies [af44e9e]
- Updated dependencies [3b8ba29]
- Updated dependencies [b83cf97]
- Updated dependencies [95a6184]
  - @substrat-run/contracts@0.205.0
  - @substrat-run/control-plane-api@0.205.0
  - @substrat-run/kernel@0.205.0
  - @substrat-run/adapter-cloudflare@0.205.0
  - @substrat-run/vertical-host@0.205.0
  - @substrat-run/connector-mail-in@0.1.42
  - @substrat-run/connector-microsoft365@0.0.66
  - @substrat-run/connector-shopify@0.0.1
  - @substrat-run/connector-woocommerce@0.0.11
  - @substrat-run/connector-bolagsverket@0.1.1
  - @substrat-run/connector-fortnox@0.8.3
  - @substrat-run/connector-planima@0.2.102
  - @substrat-run/connector-scrive@0.15.7
  - @substrat-run/connector-stripe@0.0.7
  - @substrat-run/model-providers@0.5.95

## 0.19.6

### Patch Changes

- d38eed2: A vertical can look an organisation number up in Bolagsverket's register: it emits `bolagsverket.organisation-lookup-requested`, declares a `connections` landing for `bolagsverket`, and the platform looks the number up with the tenant's connection and lands the answer through that operation within seconds.
- dd3c1ad: Connecting Microsoft 365 now asks how it signs in, as one explicit choice: a client secret (the quickest, and the default), a platform-generated certificate (the most secure: its private key never leaves the platform), or your own certificate. An empty client secret no longer quietly means "generate a certificate", and rotating starts on the method the connection uses, keeping a secret or key left empty. A client secret takes an optional end date, the one Entra shows, and the connection warns from 30 days before it. Your own certificate is its private key and the `.cer` your Entra admin already uploaded: checked to be one RSA pair, sealed with the connection, shown by thumbprint and end, never renewed by the platform, and warned about from 30 days before it ends; replace it with a new pair or switch to a generated certificate without stopping mail. `ConnectionCertificate` gains an optional `supplied` flag.
- Updated dependencies [d38eed2]
- Updated dependencies [dd3c1ad]
- Updated dependencies [0e9e717]
  - @substrat-run/connector-bolagsverket@0.1.0
  - @substrat-run/contracts@0.204.0
  - @substrat-run/connector-fortnox@0.8.2
  - @substrat-run/connector-mail-in@0.1.41
  - @substrat-run/connector-microsoft365@0.0.65
  - @substrat-run/connector-planima@0.2.101
  - @substrat-run/connector-scrive@0.15.6
  - @substrat-run/connector-stripe@0.0.6
  - @substrat-run/connector-woocommerce@0.0.10
  - @substrat-run/adapter-cloudflare@0.204.0
  - @substrat-run/control-plane-api@0.204.0
  - @substrat-run/kernel@0.204.0
  - @substrat-run/model-providers@0.5.94
  - @substrat-run/vertical-host@0.204.0

## 0.19.5

### Patch Changes

- Updated dependencies [f1f01b0]
  - @substrat-run/contracts@0.203.0
  - @substrat-run/connector-bolagsverket@0.0.26
  - @substrat-run/connector-fortnox@0.8.1
  - @substrat-run/connector-mail-in@0.1.40
  - @substrat-run/connector-microsoft365@0.0.64
  - @substrat-run/connector-planima@0.2.100
  - @substrat-run/connector-scrive@0.15.5
  - @substrat-run/connector-stripe@0.0.5
  - @substrat-run/connector-woocommerce@0.0.9
  - @substrat-run/adapter-cloudflare@0.203.0
  - @substrat-run/control-plane-api@0.203.0
  - @substrat-run/kernel@0.203.0
  - @substrat-run/model-providers@0.5.93
  - @substrat-run/vertical-host@0.203.0

## 0.19.4

### Patch Changes

- 7892b6b: A connection probe and a connection's activity can now say what its consent covers (`consent: { granted, missing, checkedAt }`). A non-empty `missing` means the connection needs a new consent round, not new keys.

  Fortnox reads the scopes each token mint names. A consent missing a scope the platform asks for shows as "needs re-consent", never as a refused credential. The probe reports it without refusing, and the sweep fails only the bindings that need the missing scopes, with a readable reason and no 403. `completeFortnoxConsent` returns `grantedScopes`, and its `financialYears` is `null` when the consent has no `bookkeeping` scope.

  The dashboard's connection view shows **Needs re-consent** with the missing scopes and a **Re-consent** button that starts the usual consent round. The consent callback names a shortfall, and passes it back to a vertical as `missing`.

- ef4631e: Mail-in addresses have abuse limits: `MAIL_IN_MAX_MESSAGES_PER_HOUR` (60) and `MAIL_IN_MAX_BYTES_PER_DAY` (250 MiB) per address, refused at SMTP time past either.
- d8530ae: An app's mail-in address in the dashboard: Settings → Integrations shows it with its counts, and a team owner or admin can get, replace or turn it off and set who may send. The control-plane API gains `GET`/`POST /tenants/:t/scopes/:s/mail-in` over a host-injected `mailIn` door, and contracts gain `mailInAddressAct` and `mailInStanding`.
- 44ce6fd: A managed tenant's sign-in client is registered once at its manager's auth server, keyed by its scope, so a retried `provision-tenant` reuses it. Deleting the tenant takes it off that auth server's account pages, and reaping it removes its client there too (#3261).
- 54fbd42: The model host takes `stream: true`: the reply is streamed and assembled into the same run and usage line, so an upstream that closes a long unstreamed call keeps a streamed one open; a stream that fails partway throws the provider's own error and records nothing. An OpenAI-compatible row asks for usage on a streamed call. The code review reader streams its call and has a higher output cap.
- ae93c40: The code review reader's S3 rule names each source and the artifacts it emits, and no longer flags a source change that ships its re-emitted artifacts.
- b59a4af: Code reviews are shown priced at zero beside what they would cost. The model-usage summary takes the scopes whose lines are zero-rated, and each row and the totals carry `zeroRatedCalls` and `zeroRatedUsd`, left out of `billedUsd`. A team's usage gains a `reviews` block (tokens, would-be cost, charged), which the dashboard's Billing page shows as "free in preview". The console's model-usage table shows the zero-rated amount.
- f642a08: An Auth Server install can ask the platform to register it for platform-provided social sign-in itself (#1544). Opening its Connections page asks when it holds no relay client or lacks a provider the relay serves, at most once an hour, and a "Set up platform sign-in" button asks on demand and shows what the platform answered. The platform reconciles only the calling install's own scope, and never rotates the secret of an install that says it already holds a client.
- Updated dependencies [7892b6b]
- Updated dependencies [ef4631e]
- Updated dependencies [d8530ae]
- Updated dependencies [44ce6fd]
- Updated dependencies [54fbd42]
- Updated dependencies [b59a4af]
- Updated dependencies [f642a08]
  - @substrat-run/contracts@0.202.0
  - @substrat-run/connector-fortnox@0.8.0
  - @substrat-run/control-plane-api@0.202.0
  - @substrat-run/vertical-host@0.202.0
  - @substrat-run/model-providers@0.5.92
  - @substrat-run/kernel@0.202.0
  - @substrat-run/adapter-cloudflare@0.202.0
  - @substrat-run/connector-bolagsverket@0.0.25
  - @substrat-run/connector-mail-in@0.1.39
  - @substrat-run/connector-microsoft365@0.0.63
  - @substrat-run/connector-planima@0.2.99
  - @substrat-run/connector-scrive@0.15.4
  - @substrat-run/connector-stripe@0.0.4
  - @substrat-run/connector-woocommerce@0.0.8

## 0.19.3

### Patch Changes

- 1f564fe: A `provision-tenant` request may name one of the manager's own team auth servers in `instance.signIn.issuer`. The platform then registers the new tenant's sign-in client there, delivers it as the tenant's `substrat:auth`, and lists the tenant on that auth server's account page for its members (#3202).
- e210618: Code reviews have a per-workspace daily spend limit. A review is refused before its model call once the workspace's reviews would cost more today than the limit, and an upload is answered `429` with `reason: review_spend_limit_reached`. Staff set the limit per workspace as the `review` entitlement's quota, in cents. The `rate_limited` problem document may now carry a `reason`.
- Updated dependencies [178ff5d]
- Updated dependencies [1f564fe]
- Updated dependencies [1f564fe]
- Updated dependencies [d64e270]
- Updated dependencies [e210618]
  - @substrat-run/control-plane-api@0.201.0
  - @substrat-run/contracts@0.201.0
  - @substrat-run/oidc-rp@0.15.0
  - @substrat-run/adapter-cloudflare@0.201.0
  - @substrat-run/connector-bolagsverket@0.0.24
  - @substrat-run/connector-fortnox@0.7.25
  - @substrat-run/connector-mail-in@0.1.38
  - @substrat-run/connector-microsoft365@0.0.62
  - @substrat-run/connector-planima@0.2.98
  - @substrat-run/connector-scrive@0.15.3
  - @substrat-run/connector-stripe@0.0.3
  - @substrat-run/connector-woocommerce@0.0.7
  - @substrat-run/kernel@0.201.0
  - @substrat-run/model-providers@0.5.91
  - @substrat-run/vertical-host@0.201.0

## 0.19.2

### Patch Changes

- b205207: A Stripe key for another account no longer has to be refused. The platform now tells Stripe connections apart by the account and mode Stripe names for the key, so a key for the same account replaces the old one, and a key for another account (or a live key beside a test one) becomes a second connection, listed on its own in the dashboard. A connection made before this holds no account and keeps the old rule until it is disconnected. In `@substrat-run/control-plane-api`, a connection inspector can declare `accountFromProbe`, and the connection upsert then takes the account from the provider's connect-time probe: the probe runs before the store, and a probe that cannot name the account stores nothing.
- 2c4a11d: A connector binding that fails a sweep, or a requested sync, is now filed as a pair under the pass's reference: a row for the connection's tenant carrying the app's scope, in the platform's words (with the connector's `said` when it gave one), and staff's row with the failure's own text (#3235). An app's Failures view and fleet health now include its own connector failures. A failure that names no scope stays staff's alone. kernel: `withheldOpsFailure` takes an optional `opening` for staff's row. control-plane: the failure digest pairs rows by scope too, so two bindings filed in the same instant stay apart.
- eb34bb2: kernel: `landingRefusalSaid` turns an app's own refusal of a connector's landing call into a line its tenant may read, and withholds everything else (#3235). control-plane: the WooCommerce sweep hands the pass that line for a binding its app refused. dashboard: a connection's failed sweep is written out under its run strip, not only in the tick's tooltip.
- ba8a290: A WooCommerce key for another store no longer replaces the store an app is connected to. The platform now tells WooCommerce connections apart by the store each key reads, named by the address the store gives itself, so a key for the same store replaces the old one and keeps the sync where it was, and a key for another store becomes a second connection, listed on its own in the dashboard. A connection made before this holds no store; a key for another store is refused there until it is disconnected.
- f648aa8: One WooCommerce product or order that cannot land no longer stops everything after it. A row the connector cannot read faithfully (a decimal-comma price, a stock count that is not a number) is skipped at once; any other failure on one record holds only its own walk, for three passes, before it is skipped too, and orders keep landing meanwhile. Skipped records are kept with their error, tried again hourly, and cleared when they land. The connection's activity reads "stalled at product 123" or "synced — 2 skipped", with each record's error. `listBindings({ …, health: true })` in `@substrat-run/vertical-host` answers each binding's health — the records it waits at and the ones it skipped — and lists the tenant's connections bound to the scope too, marked `owner: 'tenant'`. The `connectionBindingHealth` schema is in `@substrat-run/contracts`, and `ConnectionScopeBinding` in `@substrat-run/control-plane-client` may carry it.
- d16a696: A store can now connect its own WooCommerce shop. When each install of an app is a store with its own shop, the app connects the shop as that install's own connection and binds it on request, so each install receives only its own shop's products and orders, and never another store's customers. The dashboard lists such a connection on its own install's Integrations tab, marked as its own, and disconnecting it stops only that install's sync. In `@substrat-run/control-plane-api`, a connection inspector can declare `scopeOwned`, and the tenant's verify and credential routes then answer for a scope's own connection through it.
- Updated dependencies [53679f8]
- Updated dependencies [6811a2b]
- Updated dependencies [5f0276e]
- Updated dependencies [d08db0d]
- Updated dependencies [b205207]
- Updated dependencies [2c4a11d]
- Updated dependencies [20cdb03]
- Updated dependencies [d62a936]
- Updated dependencies [d93c0de]
- Updated dependencies [eb34bb2]
- Updated dependencies [12ea0e6]
- Updated dependencies [bd3e907]
- Updated dependencies [ba8a290]
- Updated dependencies [f648aa8]
- Updated dependencies [d16a696]
  - @substrat-run/contracts@0.200.0
  - @substrat-run/control-plane-api@0.200.0
  - @substrat-run/kernel@0.200.0
  - @substrat-run/adapter-cloudflare@0.200.0
  - @substrat-run/vertical-host@0.200.0
  - @substrat-run/connector-scrive@0.15.2
  - @substrat-run/connector-woocommerce@0.0.6
  - @substrat-run/connector-bolagsverket@0.0.23
  - @substrat-run/connector-fortnox@0.7.24
  - @substrat-run/connector-mail-in@0.1.37
  - @substrat-run/connector-microsoft365@0.0.61
  - @substrat-run/connector-planima@0.2.97
  - @substrat-run/connector-stripe@0.0.2
  - @substrat-run/model-providers@0.5.90

## 0.19.1

### Patch Changes

- d338fe4: A tenant created through `provision-tenant` gets the default hostname `<tenant-slug>-<vertical>.global.<base domain>`, with the scope id's last six characters appended when another app holds that name. The request's result records it as `hostname`.
- 1227128: Your app can take payments through your own Stripe account. Connect Stripe from the dashboard with a restricted key; Test connection names the account and says whether it is live or test mode. A connection stays on that account and mode: a new key for the same one replaces the old, and a key for another account, or a live key replacing a test one, is refused and is connected as a new connection. Your app's worker calls `requestCheckout()` from `@substrat-run/vertical-host` to open a hosted checkout and sends the buyer to Stripe's page. The outcome lands back through the operation your app declares, as a `paymentChange`, a new provider-neutral payment shape in `@substrat-run/contracts`. Stripe's webhook only prompts the platform to read the outcome back from Stripe, and a regular pass catches anything a webhook missed. One reference is never charged twice, and a preview never charges anyone.
- Updated dependencies [d338fe4]
- Updated dependencies [d338fe4]
- Updated dependencies [cdd061a]
- Updated dependencies [1227128]
  - @substrat-run/control-plane-api@0.199.0
  - @substrat-run/contracts@0.199.0
  - @substrat-run/vertical-host@0.199.0
  - @substrat-run/adapter-cloudflare@0.199.0
  - @substrat-run/connector-bolagsverket@0.0.22
  - @substrat-run/connector-fortnox@0.7.23
  - @substrat-run/connector-mail-in@0.1.36
  - @substrat-run/connector-microsoft365@0.0.60
  - @substrat-run/connector-planima@0.2.96
  - @substrat-run/connector-scrive@0.15.1
  - @substrat-run/connector-stripe@0.0.1
  - @substrat-run/connector-woocommerce@0.0.5
  - @substrat-run/kernel@0.199.0
  - @substrat-run/model-providers@0.5.89

## 0.19.0

### Minor Changes

- e52951e: A builder can start a code review of a vertical its workspace owns once staff grant the workspace the `review` entitlement: `substrat review upload` names the vertical (`--slug`, default the project's) and prints the record with `--json`, and `substrat review <id>` and `list` read the workspace's reviews. A workspace has at most five reviews in progress and fifty in a 30-day window, and a review's model usage is metered to it. `review` joins `PLATFORM_ENTITLEMENT_KEYS`, so no vertical can declare it.

### Patch Changes

- f2ef2be: Tenant tokens can carry an `issuerConfig` claim (`POST /tenant-tokens` takes `issuerConfig: true`), and with `requireIssuerConfigClaim` on, `/configure` refuses the issuer-only config keys (delegations, places, resources, redirects, an app's `substrat:auth`) from a tenant credential minted without it, with a 403 naming the prefix (#3177). The dashboard mints with the claim. The control plane's `CONFIGURE_REQUIRE_ISSUER_CLAIM` switch ships off: turn it on once this dashboard is deployed, so no isolate is still holding a token minted before it.
- Updated dependencies [e52951e]
- Updated dependencies [a7d4147]
- Updated dependencies [f57381d]
- Updated dependencies [f57381d]
- Updated dependencies [db1b0df]
- Updated dependencies [344f406]
- Updated dependencies [f57381d]
- Updated dependencies [70d8dc5]
- Updated dependencies [67d3b63]
- Updated dependencies [f57381d]
- Updated dependencies [d957538]
- Updated dependencies [f2ef2be]
- Updated dependencies [e52951e]
- Updated dependencies [f57381d]
  - @substrat-run/contracts@0.198.0
  - @substrat-run/kernel@0.198.0
  - @substrat-run/adapter-cloudflare@0.198.0
  - @substrat-run/vertical-host@0.198.0
  - @substrat-run/oidc-rp@0.14.0
  - @substrat-run/control-plane-api@0.198.0
  - @substrat-run/connector-scrive@0.15.0
  - @substrat-run/connector-bolagsverket@0.0.21
  - @substrat-run/connector-fortnox@0.7.22
  - @substrat-run/connector-mail-in@0.1.35
  - @substrat-run/connector-microsoft365@0.0.59
  - @substrat-run/connector-planima@0.2.95
  - @substrat-run/connector-woocommerce@0.0.4
  - @substrat-run/model-providers@0.5.88

## 0.18.34

### Patch Changes

- 199be8c: control-plane-api: a connector dispatch or bind waits for a sweep writing the same scope's state, so the two can no longer push it over the cap together; a call that outlives its lease has its answer dropped, never written.
  control-plane: a scope record a router kick could not read is logged.
  router: the kick flags are no longer handed back to the caller; the intent flag's value is an internal scope id.
- e879389: A router kick drains the routed scope and the scope its response names, never a preview or a fork.
- 52ed903: A seeded preview's sign-in picker accepts the pick again: its page no longer sends `no-referrer`, which made the browser post `Origin: null` and the picker refuse every person.
- f3c4166: A seeded preview can be signed into inside the builder studio's preview pane (#3145). The pane's new "Sign in as…" menu lists the preview's people; choosing one has the control plane mint a one-time ticket for the signed-in person, which the frame redeems without rendering any page of the persona issuer. A deployment whose issuer is a persona issuer (`isPersonaIssuer`, a seeded preview and nothing else) now sets its sign-in cookies `SameSite=None; Secure; Partitioned`, so they survive the studio's cross-site frame; every other install keeps `Lax`/`Strict`. A seeded preview picks this up when it is pushed again on the released `vertical-auth`.
- 8c43424: Review runner: a ledger line still unwritten when a review job ends is retried until the review expires, instead of being dropped.
- Updated dependencies [199be8c]
- Updated dependencies [f3c4166]
  - @substrat-run/control-plane-api@0.197.1
  - @substrat-run/contracts@0.197.1
  - @substrat-run/kernel@0.197.1
  - @substrat-run/adapter-cloudflare@0.197.1
  - @substrat-run/vertical-host@0.197.1

## 0.18.33

### Patch Changes

- 361c67b: The builder studio can run a preview on a copy of the installed app's production data, beside the sample-data one (#3108). A fork of production data asked for by a credential that names a person, as the studio's and the dashboard's do, now needs that person to be the app's owner, or to hold every role the owner holds in the app itself. `GET /verticals/:slug/previews/fork-check` says whether a fork would be admitted and why not, and the studio's membership read carries the login's principal in each team.
- Updated dependencies [7b93798]
- Updated dependencies [2fd76c2]
- Updated dependencies [361c67b]
  - @substrat-run/kernel@0.197.0
  - @substrat-run/adapter-cloudflare@0.197.0
  - @substrat-run/vertical-host@0.197.0
  - @substrat-run/contracts@0.197.0
  - @substrat-run/control-plane-api@0.197.0
  - @substrat-run/connector-bolagsverket@0.0.20
  - @substrat-run/connector-fortnox@0.7.21
  - @substrat-run/connector-mail-in@0.1.34
  - @substrat-run/connector-microsoft365@0.0.58
  - @substrat-run/connector-planima@0.2.94
  - @substrat-run/connector-scrive@0.14.103
  - @substrat-run/connector-woocommerce@0.0.3
  - @substrat-run/model-providers@0.5.87

## 0.18.32

### Patch Changes

- 2c64f1a: A seeded preview of a deployment that predates `/internal/seed-world` is `unseeded`, with a note naming the vertical-host to push with, instead of failing preview create with "the input did not parse".
- 77ce7f0: A WooCommerce store can be connected from the dashboard with its URL and a Read REST API key. Its products and orders land in your app every quarter of an hour, through the operation the app declares, as `commerceChange` records: a provider-neutral commerce shape in `@substrat-run/contracts`, so another store platform's connector can feed the same operation. Test connection tells a wrong address from a wrong key and names the store. Read-only; stock, deletes and write-back are not in this release.
- Updated dependencies [12933eb]
- Updated dependencies [8757b2c]
- Updated dependencies [2c64f1a]
- Updated dependencies [77ce7f0]
  - @substrat-run/contracts@0.196.0
  - @substrat-run/control-plane-api@0.196.0
  - @substrat-run/connector-bolagsverket@0.0.19
  - @substrat-run/connector-fortnox@0.7.20
  - @substrat-run/connector-mail-in@0.1.33
  - @substrat-run/connector-microsoft365@0.0.57
  - @substrat-run/connector-planima@0.2.93
  - @substrat-run/connector-scrive@0.14.102
  - @substrat-run/connector-woocommerce@0.0.2
  - @substrat-run/adapter-cloudflare@0.196.0
  - @substrat-run/kernel@0.196.0
  - @substrat-run/model-providers@0.5.86
  - @substrat-run/vertical-host@0.196.0

## 0.18.31

### Patch Changes

- 7ce7202: A clean-room preview created with `seed: true` holds the version's sample world, and anyone on the team signs in to it by picking a persona at the control plane's persona issuer (#3108). The builder studio's Run asks for one. A version that declares no world gets an `unseeded` preview, which `preview create` marks.
- Updated dependencies [7ce7202]
  - @substrat-run/contracts@0.195.0
  - @substrat-run/control-plane-api@0.195.0
  - @substrat-run/connector-bolagsverket@0.0.18
  - @substrat-run/connector-fortnox@0.7.19
  - @substrat-run/connector-mail-in@0.1.32
  - @substrat-run/connector-microsoft365@0.0.56
  - @substrat-run/connector-planima@0.2.92
  - @substrat-run/connector-scrive@0.14.101
  - @substrat-run/adapter-cloudflare@0.195.0
  - @substrat-run/kernel@0.195.0
  - @substrat-run/model-providers@0.5.85
  - @substrat-run/vertical-host@0.195.0

## 0.18.30

### Patch Changes

- Updated dependencies [7d95a78]
- Updated dependencies [a86a5e7]
- Updated dependencies [0dab770]
  - @substrat-run/kernel@0.194.0
  - @substrat-run/control-plane-api@0.194.0
  - @substrat-run/connector-fortnox@0.7.18
  - @substrat-run/adapter-cloudflare@0.194.0
  - @substrat-run/contracts@0.194.0
  - @substrat-run/vertical-host@0.194.0
  - @substrat-run/connector-bolagsverket@0.0.17
  - @substrat-run/connector-mail-in@0.1.31
  - @substrat-run/connector-microsoft365@0.0.55
  - @substrat-run/connector-planima@0.2.91
  - @substrat-run/connector-scrive@0.14.100
  - @substrat-run/model-providers@0.5.84

## 0.18.29

### Patch Changes

- Updated dependencies [0ed73dd]
- Updated dependencies [15e97c6]
  - @substrat-run/contracts@0.193.0
  - @substrat-run/kernel@0.193.0
  - @substrat-run/adapter-cloudflare@0.193.0
  - @substrat-run/vertical-host@0.193.0
  - @substrat-run/control-plane-api@0.193.0
  - @substrat-run/connector-bolagsverket@0.0.16
  - @substrat-run/connector-fortnox@0.7.17
  - @substrat-run/connector-mail-in@0.1.30
  - @substrat-run/connector-microsoft365@0.0.54
  - @substrat-run/connector-planima@0.2.90
  - @substrat-run/connector-scrive@0.14.99
  - @substrat-run/model-providers@0.5.83

## 0.18.28

### Patch Changes

- Updated dependencies [316c847]
- Updated dependencies [d272d9b]
  - @substrat-run/connector-fortnox@0.7.16
  - @substrat-run/kernel@0.192.0
  - @substrat-run/connector-bolagsverket@0.0.15
  - @substrat-run/connector-mail-in@0.1.29
  - @substrat-run/connector-microsoft365@0.0.53
  - @substrat-run/connector-planima@0.2.89
  - @substrat-run/connector-scrive@0.14.98
  - @substrat-run/adapter-cloudflare@0.192.0
  - @substrat-run/control-plane-api@0.192.0
  - @substrat-run/vertical-host@0.192.0
  - @substrat-run/contracts@0.192.0
  - @substrat-run/model-providers@0.5.82

## 0.18.27

### Patch Changes

- Updated dependencies [5464d57]
- Updated dependencies [ca94c35]
- Updated dependencies [86e51bd]
- Updated dependencies [86e51bd]
  - @substrat-run/kernel@0.191.0
  - @substrat-run/adapter-cloudflare@0.191.0
  - @substrat-run/vertical-host@0.191.0
  - @substrat-run/connector-bolagsverket@0.0.14
  - @substrat-run/connector-fortnox@0.7.14
  - @substrat-run/connector-mail-in@0.1.28
  - @substrat-run/connector-microsoft365@0.0.52
  - @substrat-run/connector-planima@0.2.88
  - @substrat-run/connector-scrive@0.14.97
  - @substrat-run/control-plane-api@0.191.0
  - @substrat-run/contracts@0.191.0
  - @substrat-run/model-providers@0.5.81

## 0.18.26

### Patch Changes

- Updated dependencies [de51bee]
  - @substrat-run/contracts@0.190.0
  - @substrat-run/connector-bolagsverket@0.0.13
  - @substrat-run/connector-fortnox@0.7.13
  - @substrat-run/connector-mail-in@0.1.26
  - @substrat-run/connector-microsoft365@0.0.51
  - @substrat-run/connector-planima@0.2.87
  - @substrat-run/connector-scrive@0.14.96
  - @substrat-run/adapter-cloudflare@0.190.0
  - @substrat-run/control-plane-api@0.190.0
  - @substrat-run/kernel@0.190.0
  - @substrat-run/model-providers@0.5.80
  - @substrat-run/vertical-host@0.190.0

## 0.18.25

### Patch Changes

- Updated dependencies [dde9f11]
- Updated dependencies [c1f40c2]
- Updated dependencies [4e3086b]
- Updated dependencies [3632ef6]
- Updated dependencies [c1f40c2]
- Updated dependencies [1da4079]
  - @substrat-run/vertical-host@0.189.0
  - @substrat-run/control-plane-api@0.189.0
  - @substrat-run/contracts@0.189.0
  - @substrat-run/kernel@0.189.0
  - @substrat-run/adapter-cloudflare@0.189.0
  - @substrat-run/connector-bolagsverket@0.0.12
  - @substrat-run/connector-fortnox@0.7.12
  - @substrat-run/connector-mail-in@0.1.25
  - @substrat-run/connector-microsoft365@0.0.50
  - @substrat-run/connector-planima@0.2.86
  - @substrat-run/connector-scrive@0.14.95
  - @substrat-run/model-providers@0.5.79

## 0.18.24

### Patch Changes

- Updated dependencies [8bbd127]
- Updated dependencies [da48705]
  - @substrat-run/kernel@0.188.0
  - @substrat-run/adapter-cloudflare@0.188.0
  - @substrat-run/vertical-host@0.188.0
  - @substrat-run/contracts@0.188.0
  - @substrat-run/control-plane-api@0.188.0
  - @substrat-run/connector-bolagsverket@0.0.11
  - @substrat-run/connector-fortnox@0.7.11
  - @substrat-run/connector-mail-in@0.1.24
  - @substrat-run/connector-microsoft365@0.0.49
  - @substrat-run/connector-planima@0.2.85
  - @substrat-run/connector-scrive@0.14.94
  - @substrat-run/model-providers@0.5.78

## 0.18.23

### Patch Changes

- Updated dependencies [c31c3d6]
- Updated dependencies [86f40c2]
  - @substrat-run/contracts@0.187.0
  - @substrat-run/kernel@0.187.0
  - @substrat-run/adapter-cloudflare@0.187.0
  - @substrat-run/vertical-host@0.187.0
  - @substrat-run/connector-bolagsverket@0.0.10
  - @substrat-run/connector-fortnox@0.7.10
  - @substrat-run/connector-mail-in@0.1.23
  - @substrat-run/connector-microsoft365@0.0.48
  - @substrat-run/connector-planima@0.2.84
  - @substrat-run/connector-scrive@0.14.93
  - @substrat-run/control-plane-api@0.187.0
  - @substrat-run/model-providers@0.5.77

## 0.18.22

### Patch Changes

- Updated dependencies [589ae99]
- Updated dependencies [5ece1dc]
- Updated dependencies [179b4ae]
- Updated dependencies [aba7e34]
- Updated dependencies [6a3b322]
  - @substrat-run/contracts@0.186.0
  - @substrat-run/vertical-host@0.186.0
  - @substrat-run/control-plane-api@0.186.0
  - @substrat-run/connector-bolagsverket@0.0.9
  - @substrat-run/connector-fortnox@0.7.9
  - @substrat-run/connector-mail-in@0.1.22
  - @substrat-run/connector-microsoft365@0.0.47
  - @substrat-run/connector-planima@0.2.83
  - @substrat-run/connector-scrive@0.14.92
  - @substrat-run/adapter-cloudflare@0.186.0
  - @substrat-run/kernel@0.186.0
  - @substrat-run/model-providers@0.5.76

## 0.18.21

### Patch Changes

- Updated dependencies [cffd8d7]
- Updated dependencies [7c04a4e]
  - @substrat-run/contracts@0.185.0
  - @substrat-run/kernel@0.185.0
  - @substrat-run/adapter-cloudflare@0.185.0
  - @substrat-run/control-plane-api@0.185.0
  - @substrat-run/connector-bolagsverket@0.0.8
  - @substrat-run/connector-fortnox@0.7.8
  - @substrat-run/connector-mail-in@0.1.21
  - @substrat-run/connector-microsoft365@0.0.46
  - @substrat-run/connector-planima@0.2.82
  - @substrat-run/connector-scrive@0.14.91

## 0.18.20

### Patch Changes

- Updated dependencies [770654c]
- Updated dependencies [f1bd46f]
  - @substrat-run/adapter-cloudflare@0.184.0
  - @substrat-run/contracts@0.184.0
  - @substrat-run/control-plane-api@0.184.0
  - @substrat-run/connector-bolagsverket@0.0.7
  - @substrat-run/connector-fortnox@0.7.7
  - @substrat-run/connector-mail-in@0.1.20
  - @substrat-run/connector-microsoft365@0.0.45
  - @substrat-run/connector-planima@0.2.81
  - @substrat-run/connector-scrive@0.14.90
  - @substrat-run/kernel@0.184.0

## 0.18.19

### Patch Changes

- Updated dependencies [6a85238]
- Updated dependencies [405d856]
- Updated dependencies [c17ba1a]
- Updated dependencies [aa567d3]
  - @substrat-run/control-plane-api@0.183.0
  - @substrat-run/kernel@0.183.0
  - @substrat-run/adapter-cloudflare@0.183.0
  - @substrat-run/contracts@0.183.0
  - @substrat-run/connector-bolagsverket@0.0.6
  - @substrat-run/connector-fortnox@0.7.6
  - @substrat-run/connector-mail-in@0.1.19
  - @substrat-run/connector-microsoft365@0.0.44
  - @substrat-run/connector-planima@0.2.80
  - @substrat-run/connector-scrive@0.14.89

## 0.18.18

### Patch Changes

- Updated dependencies [ab2cbdd]
  - @substrat-run/contracts@0.182.0
  - @substrat-run/connector-bolagsverket@0.0.5
  - @substrat-run/connector-fortnox@0.7.5
  - @substrat-run/connector-mail-in@0.1.18
  - @substrat-run/connector-microsoft365@0.0.43
  - @substrat-run/connector-planima@0.2.79
  - @substrat-run/connector-scrive@0.14.88
  - @substrat-run/adapter-cloudflare@0.182.0
  - @substrat-run/control-plane-api@0.182.0
  - @substrat-run/kernel@0.182.0

## 0.18.17

### Patch Changes

- Updated dependencies [c797d27]
- Updated dependencies [3cbbe62]
- Updated dependencies [4808495]
  - @substrat-run/adapter-cloudflare@0.181.0
  - @substrat-run/contracts@0.181.0
  - @substrat-run/connector-bolagsverket@0.0.4
  - @substrat-run/connector-fortnox@0.7.4
  - @substrat-run/connector-mail-in@0.1.17
  - @substrat-run/connector-microsoft365@0.0.42
  - @substrat-run/connector-planima@0.2.78
  - @substrat-run/connector-scrive@0.14.87
  - @substrat-run/control-plane-api@0.181.0
  - @substrat-run/kernel@0.181.0

## 0.18.16

### Patch Changes

- Updated dependencies [fd7be61]
- Updated dependencies [810378a]
  - @substrat-run/contracts@0.180.0
  - @substrat-run/kernel@0.180.0
  - @substrat-run/adapter-cloudflare@0.180.0
  - @substrat-run/control-plane-api@0.180.0
  - @substrat-run/connector-bolagsverket@0.0.3
  - @substrat-run/connector-fortnox@0.7.3
  - @substrat-run/connector-mail-in@0.1.16
  - @substrat-run/connector-microsoft365@0.0.41
  - @substrat-run/connector-planima@0.2.77
  - @substrat-run/connector-scrive@0.14.86

## 0.18.15

### Patch Changes

- Updated dependencies [372d13d]
- Updated dependencies [f45974b]
- Updated dependencies [4d7817b]
- Updated dependencies [1784e1c]
- Updated dependencies [994a35f]
  - @substrat-run/control-plane-api@0.179.0
  - @substrat-run/contracts@0.179.0
  - @substrat-run/adapter-cloudflare@0.179.0
  - @substrat-run/kernel@0.179.0
  - @substrat-run/connector-bolagsverket@0.0.2
  - @substrat-run/connector-fortnox@0.7.2
  - @substrat-run/connector-mail-in@0.1.15
  - @substrat-run/connector-microsoft365@0.0.40
  - @substrat-run/connector-planima@0.2.76
  - @substrat-run/connector-scrive@0.14.85

## 0.18.14

### Patch Changes

- Updated dependencies [5c62ade]
- Updated dependencies [578b967]
- Updated dependencies [dff2043]
- Updated dependencies [a2549b7]
- Updated dependencies [251a62b]
- Updated dependencies [6984d2a]
- Updated dependencies [251a62b]
- Updated dependencies [251a62b]
  - @substrat-run/contracts@0.178.0
  - @substrat-run/kernel@0.178.0
  - @substrat-run/adapter-cloudflare@0.178.0
  - @substrat-run/control-plane-api@0.178.0
  - @substrat-run/connector-bolagsverket@0.0.1
  - @substrat-run/connector-fortnox@0.7.1
  - @substrat-run/connector-mail-in@0.1.14
  - @substrat-run/connector-microsoft365@0.0.39
  - @substrat-run/connector-planima@0.2.75
  - @substrat-run/connector-scrive@0.14.84

## 0.18.13

### Patch Changes

- Updated dependencies [8ccf734]
- Updated dependencies [1b2892a]
- Updated dependencies [e3f681a]
- Updated dependencies [90ca456]
- Updated dependencies [90ca456]
- Updated dependencies [3c97959]
- Updated dependencies [fafa51e]
- Updated dependencies [2d70912]
- Updated dependencies [0afb860]
- Updated dependencies [90ca456]
- Updated dependencies [90ca456]
- Updated dependencies [de5ea61]
  - @substrat-run/contracts@0.177.0
  - @substrat-run/control-plane-api@0.177.0
  - @substrat-run/kernel@0.177.0
  - @substrat-run/adapter-cloudflare@0.177.0
  - @substrat-run/connector-fortnox@0.7.0
  - @substrat-run/connector-mail-in@0.1.13
  - @substrat-run/connector-microsoft365@0.0.38
  - @substrat-run/connector-planima@0.2.74
  - @substrat-run/connector-scrive@0.14.83

## 0.18.12

### Patch Changes

- Updated dependencies [74b0e7a]
- Updated dependencies [1e8abe0]
- Updated dependencies [3630807]
- Updated dependencies [e1ce6d8]
- Updated dependencies [1509a1b]
- Updated dependencies [ab8f9c2]
- Updated dependencies [94c39f8]
- Updated dependencies [3630807]
- Updated dependencies [8d5d1a2]
- Updated dependencies [be155c1]
  - @substrat-run/contracts@0.176.0
  - @substrat-run/connector-fortnox@0.6.0
  - @substrat-run/control-plane-api@0.176.0
  - @substrat-run/kernel@0.176.0
  - @substrat-run/adapter-cloudflare@0.176.0
  - @substrat-run/connector-mail-in@0.1.12
  - @substrat-run/connector-microsoft365@0.0.37
  - @substrat-run/connector-planima@0.2.73
  - @substrat-run/connector-scrive@0.14.82

## 0.18.11

### Patch Changes

- Updated dependencies [37e3153]
- Updated dependencies [ac9be30]
  - @substrat-run/contracts@0.175.0
  - @substrat-run/kernel@0.175.0
  - @substrat-run/adapter-cloudflare@0.175.0
  - @substrat-run/control-plane-api@0.175.0
  - @substrat-run/connector-fortnox@0.5.8
  - @substrat-run/connector-mail-in@0.1.11
  - @substrat-run/connector-microsoft365@0.0.36
  - @substrat-run/connector-planima@0.2.72
  - @substrat-run/connector-scrive@0.14.81

## 0.18.10

### Patch Changes

- Updated dependencies [b40e34d]
- Updated dependencies [b8b837b]
  - @substrat-run/control-plane-api@0.174.0
  - @substrat-run/contracts@0.174.0
  - @substrat-run/adapter-cloudflare@0.174.0
  - @substrat-run/connector-fortnox@0.5.7
  - @substrat-run/connector-mail-in@0.1.10
  - @substrat-run/connector-microsoft365@0.0.35
  - @substrat-run/connector-planima@0.2.71
  - @substrat-run/connector-scrive@0.14.80
  - @substrat-run/kernel@0.174.0

## 0.18.9

### Patch Changes

- Updated dependencies [77318c1]
- Updated dependencies [6e52001]
  - @substrat-run/kernel@0.173.0
  - @substrat-run/adapter-cloudflare@0.173.0
  - @substrat-run/control-plane-api@0.173.0
  - @substrat-run/connector-fortnox@0.5.6
  - @substrat-run/connector-mail-in@0.1.9
  - @substrat-run/connector-microsoft365@0.0.34
  - @substrat-run/connector-planima@0.2.70
  - @substrat-run/connector-scrive@0.14.79
  - @substrat-run/contracts@0.173.0

## 0.18.8

### Patch Changes

- Updated dependencies [743f077]
- Updated dependencies [e8e51ba]
- Updated dependencies [76a1de6]
- Updated dependencies [279c6f3]
- Updated dependencies [06c306f]
- Updated dependencies [da655bf]
  - @substrat-run/control-plane-api@0.172.0
  - @substrat-run/contracts@0.172.0
  - @substrat-run/kernel@0.172.0
  - @substrat-run/adapter-cloudflare@0.172.0
  - @substrat-run/connector-fortnox@0.5.5
  - @substrat-run/connector-mail-in@0.1.8
  - @substrat-run/connector-microsoft365@0.0.33
  - @substrat-run/connector-planima@0.2.69
  - @substrat-run/connector-scrive@0.14.78

## 0.18.7

### Patch Changes

- Updated dependencies [82c1993]
- Updated dependencies [2c7b3a7]
- Updated dependencies [e3f11a8]
  - @substrat-run/control-plane-api@0.171.0
  - @substrat-run/contracts@0.171.0
  - @substrat-run/adapter-cloudflare@0.171.0
  - @substrat-run/connector-fortnox@0.5.4
  - @substrat-run/connector-mail-in@0.1.7
  - @substrat-run/connector-microsoft365@0.0.32
  - @substrat-run/connector-planima@0.2.68
  - @substrat-run/connector-scrive@0.14.77
  - @substrat-run/kernel@0.171.0

## 0.18.6

### Patch Changes

- Updated dependencies [f0e000d]
- Updated dependencies [0bc0f4a]
  - @substrat-run/contracts@0.170.0
  - @substrat-run/control-plane-api@0.170.0
  - @substrat-run/connector-fortnox@0.5.3
  - @substrat-run/connector-mail-in@0.1.6
  - @substrat-run/connector-microsoft365@0.0.31
  - @substrat-run/connector-planima@0.2.67
  - @substrat-run/connector-scrive@0.14.76
  - @substrat-run/adapter-cloudflare@0.170.0
  - @substrat-run/kernel@0.170.0

## 0.18.5

### Patch Changes

- Updated dependencies [9e6412c]
- Updated dependencies [77d504f]
- Updated dependencies [fb2de85]
- Updated dependencies [d371c2c]
  - @substrat-run/contracts@0.169.0
  - @substrat-run/kernel@0.169.0
  - @substrat-run/adapter-cloudflare@0.169.0
  - @substrat-run/control-plane-api@0.169.0
  - @substrat-run/connector-fortnox@0.5.2
  - @substrat-run/connector-mail-in@0.1.5
  - @substrat-run/connector-microsoft365@0.0.30
  - @substrat-run/connector-planima@0.2.66
  - @substrat-run/connector-scrive@0.14.75

## 0.18.4

### Patch Changes

- Updated dependencies [e34da92]
  - @substrat-run/contracts@0.168.0
  - @substrat-run/kernel@0.168.0
  - @substrat-run/control-plane-api@0.168.0
  - @substrat-run/adapter-cloudflare@0.168.0
  - @substrat-run/connector-fortnox@0.5.1
  - @substrat-run/connector-mail-in@0.1.4
  - @substrat-run/connector-microsoft365@0.0.29
  - @substrat-run/connector-planima@0.2.65
  - @substrat-run/connector-scrive@0.14.74

## 0.18.3

### Patch Changes

- Updated dependencies [280f175]
- Updated dependencies [7653ce4]
  - @substrat-run/contracts@0.167.0
  - @substrat-run/kernel@0.167.0
  - @substrat-run/control-plane-api@0.167.0
  - @substrat-run/connector-fortnox@0.5.0
  - @substrat-run/connector-planima@0.2.64
  - @substrat-run/connector-mail-in@0.1.3
  - @substrat-run/connector-microsoft365@0.0.28
  - @substrat-run/connector-scrive@0.14.73
  - @substrat-run/adapter-cloudflare@0.167.0

## 0.18.2

### Patch Changes

- Updated dependencies [9499b29]
  - @substrat-run/contracts@0.166.0
  - @substrat-run/control-plane-api@0.166.0
  - @substrat-run/adapter-cloudflare@0.166.0
  - @substrat-run/connector-fortnox@0.4.68
  - @substrat-run/connector-mail-in@0.1.2
  - @substrat-run/connector-microsoft365@0.0.27
  - @substrat-run/connector-planima@0.2.63
  - @substrat-run/connector-scrive@0.14.72
  - @substrat-run/kernel@0.166.0

## 0.18.1

### Patch Changes

- Updated dependencies [7df34ee]
  - @substrat-run/contracts@0.165.0
  - @substrat-run/control-plane-api@0.165.0
  - @substrat-run/adapter-cloudflare@0.165.0
  - @substrat-run/connector-fortnox@0.4.67
  - @substrat-run/connector-mail-in@0.1.1
  - @substrat-run/connector-microsoft365@0.0.26
  - @substrat-run/connector-planima@0.2.62
  - @substrat-run/connector-scrive@0.14.71
  - @substrat-run/kernel@0.165.0

## 0.18.0

### Minor Changes

- 3225234: Inbound mail (#2611). A scope can have an address on the platform's receiving subdomain (`in.substrat.run`) that mail is forwarded to, and each message lands through the operation its vertical declares (`connections: [{ provider: 'mail-in', operation, permission }]`), with attachment bytes stored on the entity that operation answers. Each address is its own `mail-in` connection: granted the declared key on its one scope, rotatable (mail in flight moves to the new address) and revocable, and the actor of everything a delivery writes. Unknown or revoked addresses, messages over 25 MiB and senders off an address's allowlist are refused at SMTP time; an allowlisted sender must be proven by DMARC/DKIM for `From:` or SPF for the envelope, read from the receiving MX's own stamp only. Accepted mail is stored before the SMTP answer, deduplicated on `Message-ID`, delivered straight away and retried by the connector pass, and dead-lettered after eight attempts. contracts: `mailInChange`, `mailInMessageAnswer`, `mailInAddress`, the relay shapes and limits. vertical-host: `mailInAddress` asks for, reads, rotates or revokes the scope's address from the vertical's worker (a proven caller is required).
- 1e5a5af: Vertical-defined connectors (D-64, proposed). A vertical can define its own connector, named `<namespace>.<name>`, and ship it with `substrat push`. The platform keeps the credential, the bindings, the connector's state and the sweep schedule, and runs the provider code in the vertical's own worker through the router, so the vertical's declared `outbound` hosts bound it. vertical-host: `defineConnectors`, `declareConnectorEvents` and `runConnectorCall` under `@substrat-run/vertical-host/connectors`; `mountPlatformSurface({ connectors })` serves `/internal/connector-probe` and `/internal/connector-call`. kernel: `ConnectionContext`, `ScopedConnectionContext` and `ConnectorRefusal`, the capability a connector is handed instead of `HostAdmin`; the connector and landing passes take `sweeperFor` / `binderFor` fallbacks. contracts: `connectionProvider` accepts one dot; the declaration, call and binding schemas; `deployManifest.connectors`, `permissionRegistry.connectors` and `pushedConnectorProblems`; the wire gate admits the router on the two connector paths. control-plane-api: the vertical connector sweeper, binder, inspector and dispatch handler, and the push routes refuse a connector grant the registry does not declare or reserves. cli: `substrat.connectors` is read, validated and pushed, and a connector's standing grants join the permission registry and its digest. router: the `ConnectorCalls` entrypoint. control-plane: the `CONNECTOR_CALLS` binding and the fallbacks at every connector lookup. dashboard: an app offers the connectors its vertical declares.

### Patch Changes

- Updated dependencies [170078f]
- Updated dependencies [3225234]
- Updated dependencies [0e2bc1c]
- Updated dependencies [0b19237]
- Updated dependencies [57ecdda]
- Updated dependencies [2ade7ea]
- Updated dependencies [af79679]
- Updated dependencies [a3160e2]
- Updated dependencies [1e5a5af]
  - @substrat-run/contracts@0.164.0
  - @substrat-run/control-plane-api@0.164.0
  - @substrat-run/connector-mail-in@0.1.0
  - @substrat-run/kernel@0.164.0
  - @substrat-run/adapter-cloudflare@0.164.0
  - @substrat-run/connector-scrive@0.14.70
  - @substrat-run/connector-fortnox@0.4.66
  - @substrat-run/connector-microsoft365@0.0.25
  - @substrat-run/connector-planima@0.2.61

## 0.17.2

### Patch Changes

- Updated dependencies [ad35e20]
- Updated dependencies [6d1f0c7]
- Updated dependencies [1a5f2e5]
- Updated dependencies [60eb041]
- Updated dependencies [4301004]
- Updated dependencies [2eedfee]
  - @substrat-run/kernel@0.163.0
  - @substrat-run/adapter-cloudflare@0.163.0
  - @substrat-run/control-plane-api@0.163.0
  - @substrat-run/contracts@0.163.0
  - @substrat-run/connector-fortnox@0.4.65
  - @substrat-run/connector-microsoft365@0.0.24
  - @substrat-run/connector-planima@0.2.60
  - @substrat-run/connector-scrive@0.14.69

## 0.17.1

### Patch Changes

- Updated dependencies [c880a1c]
- Updated dependencies [3310b4d]
- Updated dependencies [c077363]
- Updated dependencies [7d71f13]
  - @substrat-run/adapter-cloudflare@0.162.0
  - @substrat-run/kernel@0.162.0
  - @substrat-run/connector-microsoft365@0.0.23
  - @substrat-run/connector-scrive@0.14.68
  - @substrat-run/contracts@0.162.0
  - @substrat-run/control-plane-api@0.162.0
  - @substrat-run/connector-fortnox@0.4.64
  - @substrat-run/connector-planima@0.2.59

## 0.17.0

### Minor Changes

- 14ce171: The fleet walk (RFC wire-signing, follow-on 4): a key listed, rotated, dropped or withdrawn now reaches every deployed script, not only the ones an upload happens to reach. A version's own script, the one a preview is routed to, is uploaded once at its push, and until now nothing rewrote its key lists.

  `@substrat-run/control-plane-api` adds `POST /wire-auth/walk`. It brings each script the registry names (each vertical's serving script and every version's own script) to what the control plane's settings give now: both public key lists, the script's own name and `dual`, or none of them. It changes only those four settings, through the runtime's script-settings endpoint (`createWfpWireSettingsApi`, passed as the new `wireSettings` option), without uploading the script again. Every other binding goes back as it was read, and a secret is never read or sent. The walk is run by a person: it takes a staff sign-in, never a service token, and does a dry run unless the body says `apply: true`. Each pass walks at most `limit` scripts and answers the cursor the next one starts from. A script whose record already says it carries what is given is not read, so where the rollout was never set a pass makes no call to the runtime; a confirming pass (`confirm: true`) reads every recorded script instead, and ends every walk before a key is dropped. A script with no record is read back first: one that runs without the platform's entry is skipped (`no-entry`), never given lists or recorded as verifying. One script's failure is recorded as an operational failure (`wire-walk`) when the pass applies, and the pass goes on; a dry run files nothing and releases nothing, and a vertical deleted since it was listed is passed over. When the read after an update differs, or the served version moved under it, the script is held. Its record carries `walkHold`, naming the bindings that differed, never a value, and stating only what is so: the record as it stands when the hold is written, or for a script with no record a new `withheld: 'unverified'` that claims no lists. A script the walk wrote and could not confirm is never left without a hold. Later passes leave it alone until a person names it in `release` or an upload of it writes a fresh record. The walk is not to be run while a push or promote of the same vertical is in flight. `wireUploadGiven` and `wireEntryOf` split `wireUploadFor`, so a walked script and an uploaded one are given the same.

  `@substrat-run/contracts` adds the record's optional `walkHold`, the `unverified` reason (only beside a hold), and the `walkWireAuth` admin action. `@substrat-run/kernel` adds the optional `HostAdmin.recordWireWalk`, which writes one `walkWireAuth` row per pass, and its `WireWalkAudit` entry. A capability record is now written only for a vertical the registry holds: `recordWireAuth` refuses any other slug as `not_found`, in the same directory transaction as the write, so a later registrant of a slug never reads a record of an upload made before it held the slug. Every upload records after its vertical is registered, so this refuses only a write that raced the vertical's delete, and the uploader reports that as its operational failure. Both adapters implement it, and `@substrat-run/contract-tests` holds them to it, a directory restore included. The dashboard's admin log reads the new action as "walked wire auth".

### Patch Changes

- 7d34c2c: A platform intent's journal no longer carries text from beyond the scope that raised it (#2556, after #2554). The scope's vertical reads that journal (`lastError`). Three intents can fail with text that belongs to another deployment or another tenant: a peer call answered by the target vertical's deployment, and `provision-tenant` and `set-entitlements` once they act on the managed tenant and its deployment. For those, the journal now says what failed and at which step, under the platform's own reference, for example `the call to 'crm' (operation 'customer/list') did not complete at its deployment (reference <ulid>)`. The failure's text goes to a staff-only ops-failure row under the same reference. The journaled attribution keeps its origin and code, but no longer a permission key read from that text.

  - **A pass that leaves the intent pending** files staff's row once per intent and sentence (`stage` `transient`). The row opens with the sentence the scope was told (`platform intent <id> pending (<sentence>): <text>`), after the upstream marker. The marker is read from the failure's own text alone, because a sentence can quote the caller's input (a peer call's operation). Marker spellings in the opening are neutralised. A later pass whose sentence is the one its previous settle journaled reuses that reference for 24 hours, after one ledger read by the reference confirms the row, and files nothing. So a stuck intent reaches the staff digest once a day, not on every pass. A pass that fails at a different step journals a different sentence, so it files its own row under a new reference. If the ledger cannot be read, the pass files anew and leaves staff a `transient-lookup` note naming the reference it could not confirm.
  - **A terminal settle or the attempt ceiling** files the pair it already filed (#2554), and the journal names that pair's reference.
  - **Every other refusal** the platform writes about the scope's own tenant (an undeclared peer, a target that is not installed, a refused payload) is journaled as before. The one exception is `set-entitlements` finding no deployment for the managed scope. It now names the payload's own ids (`no deployment is bound for scope <id> of tenant <id>`), not the vertical that scope runs.

  The tenant slug refusal no longer names the tenant that holds the slug, on either adapter: `tenant slug '<slug>' is already taken (slugs are unique)`. Subject erasure reaches the new staff row as it reaches a pair. In the kernel, `withheldStaffFailure` builds that row. It takes an optional `opening`. In contracts, `withUpstreamReference(raw, opening?)` puts that opening after the marker, `neutralUpstreamMarkers` neutralises marker spellings, and `withoutUpstreamReference` reads a staff row's text past its marker.

- Updated dependencies [d52ad61]
- Updated dependencies [7d34c2c]
- Updated dependencies [1e7e16e]
- Updated dependencies [8bb7be5]
- Updated dependencies [2dfc19b]
- Updated dependencies [5279112]
- Updated dependencies [91a5ea1]
- Updated dependencies [5d2db6c]
- Updated dependencies [9f67833]
- Updated dependencies [81a07aa]
- Updated dependencies [14ce171]
  - @substrat-run/adapter-cloudflare@0.161.0
  - @substrat-run/kernel@0.161.0
  - @substrat-run/contracts@0.161.0
  - @substrat-run/control-plane-api@0.161.0
  - @substrat-run/connector-fortnox@0.4.63
  - @substrat-run/connector-microsoft365@0.0.22
  - @substrat-run/connector-planima@0.2.58
  - @substrat-run/connector-scrive@0.14.67

## 0.16.0

### Minor Changes

- 8e8af88: Attachment bytes beside the storage gauge (#2501). The stored gauge measured scope databases only. The scheduled pass now also reads what each due scope's attachment rows sum to, in the same attempt, and keeps it as its own day row, with the database sample's rules: the day's latest reading, and thirteen months of days. A scope reap keeps them until retention, as it keeps the scope's database days (#2515). A reaped tenant and a deleted fork forget them. `/meters` serves it as `storage.attachments {bytes, sampled}`, beside `bytes`, never in it: the basis stays the scope databases, and attachments stay in `excluded`. The figure is what each scope's rows record, not what the blob store holds: an orphan blob no row names is not in it, and a fork or snapshot that is itself a stored scope counts its copied rows again, though they name the parent's blobs.

  - contracts: `storageGauge.attachments`.
  - kernel: `ATTACHMENT_BYTES_SQL`, the `_substrat_scope_attachment_storage` table in `SCOPE_STORAGE_DDL`, `listScopeAttachmentStorageRows`, `attachments` on a storage reading, and the storage phase's optional `readAttachments`, bounded by `storeReadTimeoutMs` like the store read. A deployment that cannot read attachment bytes (`StorageReadUnsupported`) is neither a failure nor a size of 0. A failed attachment read keeps the database sample and the store reading, and is the scope's error. Also the optional `HostAdmin.scopeAttachmentBytes`, the co-located read, access-logged.
  - adapter-sqlite, adapter-cloudflare: the table, the co-located read, and the scope DO's `attachmentBytes`. contract-tests holds both adapters to them, from an upload to `/meters`.
  - vertical-host: `GET /internal/attachment-size`, behind the same platform gate as every `/internal` route, answering 501 on a host without `attachmentSizeLocal`.
  - control-plane-api: `VerticalClient.attachmentSize`.
  - control-plane: the storage phase reads attachment bytes through the deployment that holds each scope, found once per scope for both reads.

  No existing retention changes.

- dc3b911: Meters 1 and 2, kept daily (#2501). `/meters` recomputes its reading on every call, so a past day's reading was gone. The platform sweep now keeps one row per (UTC day, tenant), taken by the first pass of the day: the tenant's status and whether it is billable, its scopes by effective status, the same counts split by vertical, and every grant (key, plan, expiry) with whether it was live at the snapshot's instant.

  - contracts: `meterDay`, `meterDayVertical`, `meterDayGrant`, `meterDayTake` (the record of a day, with `failingSince`/`failingCount` while a run of failures lasts) and `meterDaysReading`.
  - kernel: `METER_DAYS_DDL` and its statements, and the sweep's opt-in `meterSnapshot` phase. One directory transaction reads the tenants, their scopes and their grants, folds them with `foldMeterReading` and writes the day, so a kept day follows the same billable rule as `/meters`. A reaped tenant has no row. The first pass of the day takes it, and the later passes of the day do nothing. It runs after the scheduled work, just before the request rollup and the access-log drain, with a 30-second deadline. A failed attempt writes nothing and the next pass of the day tries again. A run of identical failures, across midnight too, reaches `report.errors` once, and the report's `streak` carries it on every pass until a snapshot is taken. Options that would misconfigure it are refused. Also four optional `HostAdmin` methods (`recordMeterDay`, `listMeterDays`, `listMeterDayTakes`, `pruneMeterDays`). The snapshots prune by the request rollup's horizon, `BILLING_ROLLUP_RETENTION_MONTHS`, still `null`, so nothing is pruned.
  - adapter-sqlite, adapter-cloudflare: the two directory tables, created on start, and the methods. contract-tests holds both adapters to them.
  - control-plane-api: the staff-only `GET /meters/days` (by default the 31 days ending today, narrowed with `tenantId`, with the record of each day) and `readMeterDays` on the staff client.
  - control-plane: the scheduled pass takes the day's snapshot, and its log line names the day taken and a failing run (error, start, attempts) on every pass it lasts.

  No existing retention changes.

- 69868f3: Daily request rollup, kept for billing (#2501). The platform sweep now reads each closed UTC day of the router's Analytics Engine request datapoints and keeps one row per (day, tenant, vertical, scope) in the directory before the datapoints age out: the total routed, and its split by status class and 429s. Every count is an estimate (`sum(_sample_interval)`), marked `estimated: true` on every row.

  - contracts: `requestDay` (the total and its split, with the split held inside the total), `requestRollupDay` (with `saturated`, and `failingSince`/`failingCount` while a run of failures lasts), `requestRollupReading`, a strict `utcDay`, and `ROUTER_REQUEST_POINT`, the router datapoint's published ordinals.
  - kernel: `REQUEST_ROLLUP_DDL` and its statements, `RequestRollupSaturated`, and the sweep's `requestRollup` phase. It runs after the scheduled work, just before the access-log drain, and reads one closed day per query, oldest unread first, at most seven a pass, up to 88 days back. Each read has a 30-second deadline. A failed read writes nothing, is retried after an hour, and ends the pass's reads. A run of identical failures reaches `report.errors` once, and the report's `streak` carries it on every pass until a read succeeds, including the passes between retries, which take it from the newest attempt on record. A saturated day (more groups than one read answers) is recorded `saturated` and not read again, and the days after it go on. Options that would corrupt the history are refused. Also four optional `HostAdmin` methods (`recordRequestDay`, `listRequestDays`, `listRequestRollupDays`, `pruneRequestDays`), and `BILLING_ROLLUP_RETENTION_MONTHS`, `null` until a billing horizon is set, so nothing is pruned.
  - adapter-sqlite, adapter-cloudflare: the two directory tables, created on start, and the methods. contract-tests holds both adapters to them.
  - control-plane-api: `createRouterRequestDayReader` (asks one row past the 50,000-group ceiling, refuses only above it), the staff-only `GET /meters/requests` (by default the 31 days ending today), and `readRequestRollup` on the staff client.
  - control-plane: the scheduled pass runs the rollup when the Analytics Engine credential and `ROUTER_ANALYTICS_DATASET` are set, and its log line names days read, a failing run (error, start, attempts) on every pass it lasts, between retries too, and saturated days.

  No existing retention changes.

- 5f75359: The router and the control plane can sign what they send a deployed vertical (RFC wire-signing, step 2, the signers). Each is off until its own `WIRE_SIGN` setting is exactly `on`, and off it sends exactly what it sent before. On, the router puts a `route` envelope beside the legacy headers on every request it dispatches to a deployment, and a router `call` envelope on every peer invocation; the control plane puts a `call` envelope on every call it makes to a deployment. Each attempt is signed afresh. A signer whose key is missing or will not import never fails a request: it goes with its legacy headers, and the signer's log line says why, never the key. A call whose body is streamed (the connector attachment upload's streamed route) is not signed in this version: it goes with its legacy header, its body unread, counted `skipped`. No deployment is given key lists yet, so an envelope is carried and ignored, and every deployed vertical is served as before.

  `@substrat-run/contracts/wire-signing` gains `wireSignerOf` (a signer's whole decision: `null` while its flag is off; on, sign each request or hand it back whole with the reason it could not), `signWireRequest` (a fresh envelope on a request about to be sent, every other header kept, a call's exact body bound), `wireSigningOn` (the `sign` flag's one reading), `wireSigningKeyOf` (a signer's key, imported once per isolate), and `WIRE_UNSIGNED_HEADERS` with `wireUnsignedHeadersOf`: the field-coverage sample and a peer call's parent request id, listed by name as carrying no authority. It also gains `WireClaimsError`, which the encoder now throws for the claims it refuses (`canonicalWireEnvelope`, `signWireEnvelope`): a subclass of `Error` with the messages unchanged. A signer counts only that refusal as reason `claims`, and any other failure, a body that cannot be read included, as `error`. When an envelope alone admits a request, the platform's entry now hands each of these on, on its own kind of request and only when its value passes its reader's own check, and still drops every other unsigned `x-substrat-*` header.

  `@substrat-run/control-plane-api` gains `platformSignedFetch`: the `fetch` a `VerticalClient` for one deployment is given, which is the caller's own while the flag is off and signs every call for that deployment while it is on.

  The key tool gains the wire's two issuers as `pnpm wire-keys`, with a standby key per issuer (runbook `secrets/wire-keys.md`). Its `rotate --drop` refuses to print a list that would leave the key in use with no standby beside it, unless `--without-standby` is passed.

- bc629db: The control plane's uploads can give a deployed vertical what its entry needs to verify a signed envelope (RFC wire-signing, step 2, the uploader). Both uploads, a version's push and the in-place serve a promote does, give the script they go to the router's and the control plane's public key lists, its own name and the state `dual`, as plain configuration each upload rewrites, but only the deployments the control plane's new `WIRE_KEYS_ROLLOUT` setting names: none while it is unset or `off`, one vertical's as a canary (`canary:<vertical>`), or every one (`fleet`). A setting it cannot read gives none and says why in the error log. The lists are checked before they are given, by the function the entry loads them with, and lists it would refuse are not given; the log names the problem, never a key. No upload gives a state other than `dual`. Unset, every upload is exactly what it was before.

  Every upload also records what it gave, or why it gave nothing: the capability record a readiness report will read (RFC §7). `@substrat-run/contracts` gains `wireUploadSettings` and `WIRE_UPLOAD_STATE` on its `wire-signing` subpath, and the `wireAuthRecord` and `deploymentWireAuth` schemas and the `recordWireAuth` admin action. `@substrat-run/kernel` gains the optional `HostAdmin.recordWireAuth` (audited) and `listWireAuth` (access-logged, a page at a time by script name with the `ListPage` convention), with the directory table both adapters build (`DEPLOYMENT_WIRE_AUTH_DDL`); a vertical's records are removed with it. Both adapters implement them, and `@substrat-run/contract-tests` holds them to one contract, including a refused write or admin row rolling the record back. `@substrat-run/control-plane-api`'s `createControlPlaneApi` takes the settings as `wireUpload`.

### Patch Changes

- Updated dependencies [ab4cc69]
- Updated dependencies [8e8af88]
- Updated dependencies [f0b5904]
- Updated dependencies [763957c]
- Updated dependencies [361136b]
- Updated dependencies [581a697]
- Updated dependencies [2519c08]
- Updated dependencies [dc3b911]
- Updated dependencies [a283098]
- Updated dependencies [95bdb79]
- Updated dependencies [26db572]
- Updated dependencies [5554dad]
- Updated dependencies [279f8e8]
- Updated dependencies [c304fbd]
- Updated dependencies [69868f3]
- Updated dependencies [6b49305]
- Updated dependencies [5147141]
- Updated dependencies [53e9071]
- Updated dependencies [a06e284]
- Updated dependencies [8a979fb]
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
  - @substrat-run/adapter-cloudflare@0.160.0
  - @substrat-run/contracts@0.160.0
  - @substrat-run/kernel@0.160.0
  - @substrat-run/control-plane-api@0.160.0
  - @substrat-run/connector-scrive@0.14.66
  - @substrat-run/connector-microsoft365@0.0.21
  - @substrat-run/connector-fortnox@0.4.62
  - @substrat-run/connector-planima@0.2.57

## 0.15.22

### Patch Changes

- Updated dependencies [6aad0fb]
  - @substrat-run/contracts@0.159.0
  - @substrat-run/kernel@0.159.0
  - @substrat-run/control-plane-api@0.159.0
  - @substrat-run/connector-fortnox@0.4.61
  - @substrat-run/connector-microsoft365@0.0.20
  - @substrat-run/connector-planima@0.2.56
  - @substrat-run/connector-scrive@0.14.65
  - @substrat-run/adapter-cloudflare@0.159.0

## 0.15.21

### Patch Changes

- @substrat-run/adapter-cloudflare@0.158.0
- @substrat-run/control-plane-api@0.158.0
- @substrat-run/contracts@0.158.0
- @substrat-run/kernel@0.158.0
- @substrat-run/connector-fortnox@0.4.60
- @substrat-run/connector-microsoft365@0.0.19
- @substrat-run/connector-planima@0.2.55
- @substrat-run/connector-scrive@0.14.64

## 0.15.20

### Patch Changes

- d0af665: Let a vertical's owning team enable or disable transactional email in the dashboard under Settings → Permissions. Check app-management access before changes and registry ownership at the control plane; retain staff overrides and keep deploys from changing the grant. Explain the dashboard action when email delivery is refused.
- Updated dependencies [d0af665]
- Updated dependencies [156febd]
  - @substrat-run/control-plane-api@0.157.0
  - @substrat-run/contracts@0.157.0
  - @substrat-run/adapter-cloudflare@0.157.0
  - @substrat-run/connector-fortnox@0.4.59
  - @substrat-run/connector-microsoft365@0.0.18
  - @substrat-run/connector-planima@0.2.54
  - @substrat-run/connector-scrive@0.14.63
  - @substrat-run/kernel@0.157.0

## 0.15.19

### Patch Changes

- Updated dependencies [8bbf7e9]
- Updated dependencies [c368f6e]
- Updated dependencies [c5052f9]
- Updated dependencies [b9c526f]
- Updated dependencies [55a4dae]
- Updated dependencies [741fb2e]
- Updated dependencies [1344288]
  - @substrat-run/kernel@0.156.0
  - @substrat-run/adapter-cloudflare@0.156.0
  - @substrat-run/control-plane-api@0.156.0
  - @substrat-run/contracts@0.156.0
  - @substrat-run/connector-fortnox@0.4.58
  - @substrat-run/connector-microsoft365@0.0.17
  - @substrat-run/connector-planima@0.2.53
  - @substrat-run/connector-scrive@0.14.62

## 0.15.18

### Patch Changes

- 10b7e03: Fixes to the same-pass second drain (#2431):

  - **No intent is tried twice in one pass.** `drainPlatformRequestsFn` now takes options. The sweep always passes them, and on the second drain of a scope it passes `skip`: the ids the first drain reported as `attempted`. `drainScopePlatformRequests` takes the same two as options. It leaves skipped intents alone, so they are neither run nor settled, and it fills `attempted` with the ids it dispatches. Before, an intent a first drain left pending was tried again by the second drain, spending two of its 100 attempts in one pass. `attempted` is required in what a `drainPlatformRequestsFn` returns (`[]` when it tried nothing), so a fn that leaves it out fails to compile instead of having its intents tried twice.
  - **Totals count each intent once.** A second drain now reports only new intents, so its `drained`, `done`, `failed` and `pending` add to the first drain's. Only `unsettleable`, which every listing reports in full, is replaced.
  - **`unreachable` again counts scopes no drain reached.** A second drain that reached no deployment changes no count. It lands in `errors`, saying that what the schedules enqueued waits for the next pass. `tallyPlatformDrain` is the one place a drain's answer is read, and it filters the per-scope unsettleable list only for a second drain.
  - **Purge-horizon runs report their requests.** On Cloudflare, they report the deliveries their events route to the platform, as an invoke's tail does. On the node host, they report what each purge enqueued.
  - **The supplied scope sweeper is quiet on routine passes.** It again logs only a pass that failed. A pass whose schedules merely enqueued platform requests is routine, and its count stays in the pass report.

- Updated dependencies [6933146]
- Updated dependencies [35bdba2]
- Updated dependencies [10b7e03]
  - @substrat-run/contracts@0.155.0
  - @substrat-run/kernel@0.155.0
  - @substrat-run/adapter-cloudflare@0.155.0
  - @substrat-run/control-plane-api@0.155.0
  - @substrat-run/connector-fortnox@0.4.57
  - @substrat-run/connector-microsoft365@0.0.16
  - @substrat-run/connector-planima@0.2.52
  - @substrat-run/connector-scrive@0.14.61

## 0.15.17

### Patch Changes

- 1872bb7: An Auth Server install now gets platform-provided social sign-in without anyone registering anything: GitHub (and later Google and Apple) through the platform's social relay at `id.substrat.net`, offered on the install's **Sign-in providers** screen as a switch that starts off (#1544).

  **Auth Server.** A new platform delivery, `substrat:social-relay`, carries the install's client at the relay and the providers the relay serves. Each provider becomes a `<provider>-relay` sign-in provider, created switched off.

  - A later delivery keeps the operator's three decisions (enabled, creates accounts, trusted email) and replaces only what the platform owns.
  - A provider of the operator's own under the same id is never touched. One configured against the relay by hand is adopted.
  - A provider the relay stops serving is switched off.
  - On the screen, these providers say "provided by Substrat". They show the switches and no credential form, and cannot be removed, only switched off.
  - A delivery without a secret keeps the one held. When none is held, `/internal/configure` answers 409 `social_relay_secret_needed`.

  **Control plane.** `socialRelay` on `createControlPlaneApi` reconciles one install's client at the relay:

  - It reads the relay's live providers and builds callbacks from the install's active hostnames. A custom domain counts only once Cloudflare reports it verified, asked at that moment.
  - It ensures the client under `scope:<scope id>` and delivers the entry. The secret is rotated only when the install answers that it holds none.
  - It runs when a hostname of an Auth Server install becomes active, through the bind, verify and status routes and the hostname sweep (`reconcilePendingHostnames` takes `onActivated`). That covers install time and every custom domain.
  - Two staff-only routes, `POST /tenants/:t/scopes/:s/social-relay` and `POST /social-relay/reconcile`, reconcile one install or all of them, for example after the relay gains a provider.
  - The worker reaches the relay through a `SOCIAL_RELAY` service binding, with `SOCIAL_RELAY_ORIGIN` set per environment.

  **Relay.** New endpoints:

  - `GET /providers` lists the providers it can serve, with their endpoints.
  - `PUT /internal/clients/by-ref/:ref` ensures one client per install, returning the secret only on create.
  - `POST /internal/clients/:id/secret` rotates a client's secret.
  - A client now takes up to 64 redirect URIs.
  - A disabled client stays disabled through any reconcile.

- Updated dependencies [bf18880]
- Updated dependencies [34c4455]
- Updated dependencies [34c4455]
- Updated dependencies [1872bb7]
  - @substrat-run/contracts@0.154.0
  - @substrat-run/kernel@0.154.0
  - @substrat-run/adapter-cloudflare@0.154.0
  - @substrat-run/control-plane-api@0.154.0
  - @substrat-run/connector-fortnox@0.4.56
  - @substrat-run/connector-microsoft365@0.0.15
  - @substrat-run/connector-planima@0.2.51
  - @substrat-run/connector-scrive@0.14.60

## 0.15.16

### Patch Changes

- Updated dependencies [b31e047]
- Updated dependencies [1a064a0]
  - @substrat-run/control-plane-api@0.153.0
  - @substrat-run/kernel@0.153.0
  - @substrat-run/adapter-cloudflare@0.153.0
  - @substrat-run/connector-fortnox@0.4.55
  - @substrat-run/connector-microsoft365@0.0.14
  - @substrat-run/connector-planima@0.2.50
  - @substrat-run/connector-scrive@0.14.59
  - @substrat-run/contracts@0.153.0

## 0.15.15

### Patch Changes

- Updated dependencies [2a3ddc2]
- Updated dependencies [482e9b7]
- Updated dependencies [38ce88d]
- Updated dependencies [ac38ed5]
  - @substrat-run/adapter-cloudflare@0.152.0
  - @substrat-run/contracts@0.152.0
  - @substrat-run/control-plane-api@0.152.0
  - @substrat-run/connector-fortnox@0.4.54
  - @substrat-run/connector-microsoft365@0.0.13
  - @substrat-run/connector-planima@0.2.49
  - @substrat-run/connector-scrive@0.14.58
  - @substrat-run/kernel@0.152.0

## 0.15.14

### Patch Changes

- Updated dependencies [8273013]
- Updated dependencies [4efc88d]
- Updated dependencies [9c3a275]
- Updated dependencies [a667881]
- Updated dependencies [f614b00]
- Updated dependencies [a00c87a]
  - @substrat-run/contracts@0.151.0
  - @substrat-run/kernel@0.151.0
  - @substrat-run/adapter-cloudflare@0.151.0
  - @substrat-run/control-plane-api@0.151.0
  - @substrat-run/connector-fortnox@0.4.53
  - @substrat-run/connector-microsoft365@0.0.12
  - @substrat-run/connector-planima@0.2.48
  - @substrat-run/connector-scrive@0.14.57

## 0.15.13

### Patch Changes

- 57700ea: The orphan-attachment sweep's dry-run-first rule is now held by the scope's own storage, so it holds whoever asks for a pass.

  **What is recorded.** A dry run records the ids it listed (at most 1,000, `ORPHAN_SWEEP_LICENCE_CAP`) in a new spine table, `_substrat_attachment_sweep_licence`, stamped with the host's clock. It writes only when that set differs from the one held, or the one held is older than half the window, so a scope whose orphans stay the same moves no write revision on every pass. A dry run that lists nothing clears the record. A dry run the restore fence holds lists nothing and leaves the record as it was. A destructive pass also takes every licensed id its listing no longer holds out of the record, so a record with nothing left to delete sends the scope back to a dry run instead of holding it until it expires. A destructive pass that cannot bring the record up to date afterwards still returns its report, marked `consumeFailed`; the phase counts it, and the deployment's log line names it.

  **The rule.** A destructive pass is refused with `conflict`, reason `orphan_sweep_unlicensed` (`ORPHAN_SWEEP_UNLICENSED`), unless the scope holds such a record from the last seven days (`ORPHAN_SWEEP_DRY_RUN_WINDOW_MS`). The refusal comes before anything is listed. The pass deletes only ids the record lists, and each id it deletes leaves the record, so one dry run can license several passes that work through a backlog. Every other guard of the pass still applies to each listed id.

  **Loads.** A dump never carries the record, and every restore, carry or fork drops it, so a loaded scope's next pass is a dry run.

  **The control plane's phase.** It keeps its admin-log rule, which still guards deployments pushed before this change. When a scope refuses a destructive pass for want of its own record, the phase dry-runs it in the same visit and counts it in `awaitingDryRun`. `OrphanAttachmentOutcome` gains `{ unlicensed }` for that answer. `OrphanSweepScope` gains `license`, `licensed` and `consume`.

- Updated dependencies [6b22e85]
- Updated dependencies [57700ea]
- Updated dependencies [52cc41f]
- Updated dependencies [9024575]
- Updated dependencies [5f77e74]
  - @substrat-run/oidc-rp@0.13.0
  - @substrat-run/kernel@0.150.0
  - @substrat-run/adapter-cloudflare@0.150.0
  - @substrat-run/control-plane-api@0.150.0
  - @substrat-run/contracts@0.150.0
  - @substrat-run/connector-fortnox@0.4.52
  - @substrat-run/connector-microsoft365@0.0.11
  - @substrat-run/connector-planima@0.2.47
  - @substrat-run/connector-scrive@0.14.56

## 0.15.12

### Patch Changes

- af096c6: The platform now runs the orphan-attachment sweep on its scheduled pass. The sweep is off until the platform turns it on, and it runs as a dry run before it deletes anything.

  **The phase.** `runPlatformSweep` takes `orphanAttachments: { mode, sweepScopeFn, batch?, rng? }`. Left unset, the phase is skipped. Each pass visits at most `batch` active primary scopes (default 25). The window starts at a random point in the id order and wraps around, so every scope is reached over enough passes. The report counts three standing conditions apart, and none of them is an error:

  - scopes the pass may not judge (`refused`);
  - deployments built before the pass existed (`unsupported`);
  - deployments that hold no attachment store for the tenant (`noStore`).

  **A delete needs a dry run of the same scope first.** In `delete` mode a scope is swept for real only when the admin log holds a dry-run row for it from the last seven days. Any other scope gets a dry run instead. Every pass that finds or deletes an orphan writes a `sweepOrphanAttachments` admin-log row (`admin.recordOrphanSweep`). The row carries the counts and every key deleted, or every key a pass would delete.

  **The control plane decides before any deployment judges.** For each scope it checks four things in its own directory: the scope is active and primary, it is bound to a vertical, its tenant is active, and every copy-ledger entry for it is `done`. Only then does it call `POST /internal/attachment-sweep` on the script the directory routes the scope to: its serving script, else its bound version's. There is no fallback to another script, and the control plane never asks its own host. The route requires `dryRun` and `copiesSettled: true`. It also requires `expectedVersionId`: the version the directory says runs on that script. A script deployed as another version refuses the pass, and so does one that carries no version identity when the pass is destructive. The route takes no instant from the body, and it answers 501 on a host built before it. A destructive pass writes its own log line in the deployment, with the scope, the counts and the deleted keys.

  **A deployment with no attachment store answers so.** A pass whose deployment holds no attachment store for the tenant now returns `bucket: 'none'`, after every refusal the scope's copy makes, instead of failing. It does so only when the scope holds no attachment row either. A scope that holds files but has no store has a missing store binding, and its pass still fails. A store that held nothing answers without the marker.

  The control plane's mode is `ORPHAN_ATTACHMENT_SWEEP`, with the values `off` (the default), `dry-run` and `delete`, and its window size is `ORPHAN_ATTACHMENT_SWEEP_BATCH`. `docs/architecture/orphan-attachment-sweep.md` has the rollout.

  The dashboard's activity view reads the new admin-log rows as "swept orphan attachments".

- d6ba289: Scope stores: a key revocation or a store entry fix now reaches every store script without a push (#2309).

  - **Control plane:** what the platform builds every store script from (both key lists, the entry, its verifier and the compatibility flags) is one digest, `storePlatformFingerprint`. The scheduled pass rebuilds every existing store script whose build is older than it, at the release the script already runs, and never moves a script to another release or creates one. Each pass walks a bounded number of scripts (`STORE_REBUILD_SUBREQUESTS`, default 500 subrequests, 5 a script) from a per-driver cursor and resumes there on the next pass. It runs under the shared hold a push takes, so a rollout or rollback excludes it and a paused rollout keeps its scripts where they are. A script it could not rebuild is retried on every pass and recorded as an ops failure. A finished walk is walked again a day later. A walk that finished within an hour of new lists appearing is walked again after that hour and reads as `settling` until then, because a control plane still serving the older lists during a deploy can upload a script after the walk read it. The window is `STORE_REBUILD_SETTLE_MINUTES` (60 by default), and status prints when the lists were first walked towards and when the next automatic walk is. Only a walk that began after the window proves the fleet current. `substrat store-driver rebuild --deploy-finished` lets a person attest that no control-plane deploy is rolling out, so the walk that run starts proves it once done; the attestation is audited. A re-walk at lists already proved reads `current (re-verifying)` until a script fails. A vertical whose stores cannot be named is walked by its script's name, so it counts as a failure only if its script exists and cannot be rebuilt.
  - **API and CLI:** `GET /store-drivers/:driver` adds `rebuild`: whether every script is current, and the scripts that may not be. `POST /store-drivers/:driver/rebuild` runs a pass now, for a person only (as the other release writes), audited as `rebuildStoreDriver`. `substrat store-driver rebuild --driver <driver>` calls it, and `store-driver status` prints the rebuild's state.
  - **Kernel and adapters:** a `store_driver_rebuilds` directory table and three `HostAdmin` methods (`storeDriverRebuild`, `claimStoreDriverRebuild`, `advanceStoreDriverRebuild`), plus `recordStoreDriverRebuildRun` for the audit row. The row's lease keeps two passes from walking one driver at once. A new fingerprint restarts the walk.
  - **Runbook:** `secrets/store-keys.md` says how long the rebuild takes for a fleet size. It also says that an old key counts as revoked only once `store-driver status` reads `scripts: current`.

- Updated dependencies [98f09fe]
- Updated dependencies [0292dc0]
- Updated dependencies [b190e40]
- Updated dependencies [eda31d1]
- Updated dependencies [5aaf0f5]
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
  - @substrat-run/adapter-cloudflare@0.149.0
  - @substrat-run/control-plane-api@0.149.0
  - @substrat-run/contracts@0.149.0
  - @substrat-run/connector-microsoft365@0.0.10
  - @substrat-run/oidc-rp@0.12.0
  - @substrat-run/connector-fortnox@0.4.51
  - @substrat-run/connector-planima@0.2.46
  - @substrat-run/connector-scrive@0.14.55

## 0.15.11

### Patch Changes

- 00253e0: A scope-store call carries an Ed25519 signature over the audience, the key id, the store script, the object name, the operation, the body, the issue time and a nonce (#2287). The router signs audience `caller` and the control plane signs audience `platform`, each with its own key. A store script holds only public keys, a list per audience so a key can rotate, and checks every call with `verifyScopeStoreCall`. A public key listed for both audiences, or spelled in non-canonical base64url, is refused (`scopeStorePublicKeysFrom`). `PlatformScopeStoreDispatch.hmacKey` is now `platformKey`, a PKCS8 Ed25519 key. The name-only `signScopeStoreName` / `verifyScopeStoreName` and the `./scope-store-mac` subpath are removed.
- a9cbb6d: A scope-store kind's release is stored, canaried and rolled out by a person (#2300). `substrat store-kind upload` stores a kind's package under its sha256, before or after its pin lands; `rollout` canaries a pinned release on the platform's own object through every reserved operation, then moves every vertical that declared the kind, holding the kind against pushes while it does; `rollback` returns to the immediately previous good release. A failure returns the verticals already moved. Each pin now names the `schema` its release migrates to, and no move lowers it.
- 7f8c6bf: Export, wipe, erasure and the meter reach every scope-store binding any version of the vertical has declared (#2286), so an object under a binding a later version dropped is still reached, whatever moved the scope off the version that declared it. A restore still imports only what the destination's running version declares, and the router still admits only that version's bindings.

  `@substrat-run/kernel` adds `HostAdmin.verticalScopeStores`: every binding any version of a vertical declared, with its kind, read by its keys from a directory record (`VERTICAL_SCOPE_STORES_DDL`), with no per-version work once the vertical is indexed. `publishVersion` keeps that record in the transaction that inserts the version, and refuses (`conflict`, 409 at the push) a version that declares an existing binding as another kind, judged against every older version, or one binding twice: a binding keeps its kind for the life of its vertical. A vertical whose versions were stored before the record is indexed by its first read or publish. `@substrat-run/adapter-sqlite` and `@substrat-run/adapter-cloudflare` keep the record, and `@substrat-run/contract-tests` holds both to it.

  `@substrat-run/control-plane-api` adds `runningVersionStoresOf`, the running version's stores alone; `scopeStoresOf` is now the union. A backup, a full pull or a fork's export leaves out a binding only an earlier version declared when its export is empty, and refuses (409) one that still holds data, naming the binding: declare it again in a version the scope runs, or reap the scope without a backup.

- d175d87: A scope is taken out of routing before its stores are wiped (#2285). The snapshot delete, the preview reap and the sweeper's snapshot reap first decide every refusal they can (the reap claim, a copy the platform cannot reach, stores that cannot be named), then unbind every hostname of the scope, then wipe its stores, then delete it. `HostAdmin.unbindHostname` takes an optional owner, and the unroute passes it: a hostname is removed only while its row still names that tenant and scope, decided by the delete itself, so a name rebound to another scope meanwhile stays bound there. A refused reap leaves the scope routed and untouched.

  Subject erasure is fenced against a bind, a promote, a rollback or a serving re-upload that lands while the stores are erased. `@substrat-run/kernel` adds `SubjectErasureFence` and one shared claim (`SUBJECT_ERASURE_CLAIM_SQL`): it requires the scope's bound version, serving pin, erasure epoch, copy inventory and the serving pointer's exact (ref, version) pair to still be what the erasure read. `finalizeSubjectShred` takes it as `expected`, and `shredSubject` takes it as an optional `fence`, so the direct arm claims the same way, and a moved scope answers 412 with the key kept. `@substrat-run/adapter-sqlite` and `@substrat-run/adapter-cloudflare` take that claim, and `@substrat-run/contract-tests` holds both to it. `@substrat-run/control-plane-api` adds `unrouteScope`, `claimScopeScriptReap` and `drainScopeScriptCopies`.

- 1bf5425: When a vertical declares a scope store, its store script is put in place before the vertical itself is uploaded, on a push and on a serve (#2210). The script is a Python worker. Its entry checks the envelope with the same verifier the JavaScript entry uses.

  A store kind's registration now pins its releases as D-63 requires: each release is pinned by the sha256 of its bundle (`storeKindReleaseDigest`, which also covers the module the entry imports) and by the source commit it was built from. Module names in a release are printable ASCII. Every upload re-hashes the bytes it is about to send and refuses bytes that are not pinned. A push or a serve never moves a store script to another release. If the platform's entry or a key list changed, a push or serve rebuilds the script at the release it already runs. A kind with no release to run is refused.

  A release's modules must sit in one `kind_<name>/` package. A store upload failure is recorded as an ops failure and stops the vertical's upload.

- Updated dependencies [ad3ca19]
- Updated dependencies [c4a0352]
- Updated dependencies [c4a0352]
- Updated dependencies [226f45a]
- Updated dependencies [f855218]
- Updated dependencies [24ae42f]
- Updated dependencies [a8b0842]
- Updated dependencies [58f90ca]
- Updated dependencies [00253e0]
- Updated dependencies [a9cbb6d]
- Updated dependencies [03cd8e7]
- Updated dependencies [6b558f3]
- Updated dependencies [7f8c6bf]
- Updated dependencies [d175d87]
- Updated dependencies [1bf5425]
  - @substrat-run/contracts@0.148.0
  - @substrat-run/adapter-cloudflare@0.148.0
  - @substrat-run/kernel@0.148.0
  - @substrat-run/control-plane-api@0.148.0
  - @substrat-run/oidc-rp@0.11.1
  - @substrat-run/connector-fortnox@0.4.50
  - @substrat-run/connector-microsoft365@0.0.9
  - @substrat-run/connector-planima@0.2.45
  - @substrat-run/connector-scrive@0.14.54

## 0.15.10

### Patch Changes

- 23840a7: The hosted storage sweep reads each scope's store sizes through the vertical, on the same daily pass as the scope database.
- b4bb938: A restore re-erases tombstoned subjects from scope stores without ever refusing the restore. The replay reads the target scope's erasure marks and, when the source is a scope of the same tenant on this host, the source's too. When the source is unknown (another host's backup, an upload, a deleted snapshot), the restore still lands and returns `storeErasureIncomplete: true` with `storeErasureSourceUnknown: true`; the restore route answers `incomplete` and `sourceUnknown`. The result is present only when `storeErasuresReplayed > 0` or `storeErasureIncomplete`; absent means no erasure had to be replayed and none is missing, which is also what `restoreScope` returned before. The kernel exports `replayStoreErasures`, which both adapters and the control plane use. A hosted snapshot reports its fork's replay on its answer the same way. The restore route refuses, before any write, a dump store whose binding the destination's version does not declare or whose kind differs. The control plane now names a scope's stores from the version its script runs, through one resolver, `scopeStoresOf`, used for backup, full pull, the full tenant export, snapshot, reap, restore, erasure and the sweep. Before, an install on the serving pin was backed up, reaped, restored and erased without its store. The router's route read applies the same rule, and gives a scope pinned to a script other than the current serving one no store. A store list that cannot be resolved refuses with 503 once a store kind is registered (`mayHoldScopeStores` in contracts), and a hosted control plane with no route to the store scripts refuses rather than skips (`unreachablePlatformScopeStores`). A store-call validator is no longer duplicated: the store-call request uses contracts' `storeOperationName`, which also refuses whitespace other than a space. An orchestrated shred with no platform path to the stores no longer hands the host an empty erasure list, so a host with co-located stores erases them in the finalize, as its direct shred does. A vertical no longer serves `/internal/scope-store-sizes`, `/internal/scope-store-erase`, `/internal/scope-store-export` or `/internal/scope-store-import`, and `VerticalClient` loses `scopeStoreSizes`, `scopeStoreErase`, `scopeStoreExport` and `scopeStoreImport`: the control plane signs the object name and calls the store script itself, for size, erase, export, import and wipe, so the vertical holds neither the store namespace nor the key.
- Updated dependencies [7322e07]
- Updated dependencies [9926c53]
- Updated dependencies [7a1ab65]
- Updated dependencies [8ff761c]
- Updated dependencies [873d117]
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
  - @substrat-run/connector-fortnox@0.4.49
  - @substrat-run/contracts@0.147.0
  - @substrat-run/kernel@0.147.0
  - @substrat-run/adapter-cloudflare@0.147.0
  - @substrat-run/control-plane-api@0.147.0
  - @substrat-run/connector-microsoft365@0.0.8
  - @substrat-run/connector-planima@0.2.44
  - @substrat-run/connector-scrive@0.14.53

## 0.15.9

### Patch Changes

- Updated dependencies [381f120]
- Updated dependencies [a55d75e]
- Updated dependencies [56b0af0]
  - @substrat-run/contracts@0.146.0
  - @substrat-run/kernel@0.146.0
  - @substrat-run/adapter-cloudflare@0.146.0
  - @substrat-run/control-plane-api@0.146.0
  - @substrat-run/connector-fortnox@0.4.48
  - @substrat-run/connector-microsoft365@0.0.7
  - @substrat-run/connector-planima@0.2.43
  - @substrat-run/connector-scrive@0.14.52

## 0.15.8

### Patch Changes

- Updated dependencies [e786ff0]
- Updated dependencies [f49cc49]
- Updated dependencies [6aaf822]
- Updated dependencies [bb4f18d]
- Updated dependencies [2c75a0d]
- Updated dependencies [55d60cf]
- Updated dependencies [48e9503]
- Updated dependencies [5554b23]
- Updated dependencies [3782c4c]
- Updated dependencies [fac4f0a]
  - @substrat-run/contracts@0.145.0
  - @substrat-run/kernel@0.145.0
  - @substrat-run/adapter-cloudflare@0.145.0
  - @substrat-run/control-plane-api@0.145.0
  - @substrat-run/connector-fortnox@0.4.47
  - @substrat-run/connector-microsoft365@0.0.6
  - @substrat-run/connector-planima@0.2.42
  - @substrat-run/connector-scrive@0.14.51

## 0.15.7

### Patch Changes

- Updated dependencies [e47eb53]
- Updated dependencies [835409e]
- Updated dependencies [f84eb3a]
- Updated dependencies [e286f87]
- Updated dependencies [f6d671b]
- Updated dependencies [134e6c2]
- Updated dependencies [6dc8097]
  - @substrat-run/adapter-cloudflare@0.144.0
  - @substrat-run/contracts@0.144.0
  - @substrat-run/kernel@0.144.0
  - @substrat-run/control-plane-api@0.144.0
  - @substrat-run/connector-fortnox@0.4.46
  - @substrat-run/connector-microsoft365@0.0.5
  - @substrat-run/connector-planima@0.2.41
  - @substrat-run/connector-scrive@0.14.50

## 0.15.6

### Patch Changes

- dfb653b: An operator can revoke a capability on a hosted scope (part of #1686). Before this, the platform's `revokeCapability` refused every scope served by a vertical's own deployment, so a leaked link share could be seen in the console but not stopped.

  - `HostAdmin.revokeCapability` on the shared control plane now reaches the deployment that serves the scope, through a new `capabilityDelegation` option on `CloudflareScopeHost`. The admin log row stays on the control plane, and the record names the operator as its revoker. With no delegation configured, a hosted scope is still refused `unavailable`.
  - `HostAdmin.revokeCapability` is audited intent-then-outcome on both adapters, as the kill switches are (kernel `auditedCapabilityRevoke`; `revokeCapability` joins `AUDITED_CHANGE_ACTIONS`). An intent row lands before anything is revoked. Then the outcome is one of:

    - `applied`, with the record as it stood;
    - `refused`, when the scope holds no such capability, or the deployment refused or predates the route;
    - nothing yet, when the answer was lost or named another capability. The scheduled settle then closes the intent as `unknown`.

    So a revoke that landed is never missing from the admin log.

  - `provesNothingChanged` now lives in `@substrat-run/contracts`. `@substrat-run/control-plane-client` re-exports it unchanged.
  - `mountPlatformSurface` mounts `POST /internal/capabilities/revoke`, behind the platform secret like the rest of `/internal/*`. It answers `{ before }`: the record as it stood, or `null` when the scope holds no such capability. That answer is never a 404, because a 404 is how a deployment built before this route says so. `VerticalScopeHost` gains `revokeCapabilityLocal`.
  - **Breaking:** `CloudflareScopeHost.revokeCapabilityLocal` now returns the record as it stood (`CapabilityRecord | null`) instead of a boolean. A check against `null` still works. A check of `=== true` does not.
  - `VerticalClient.revokeCapability` makes the call. A deployment built before the route answers 501 "redeploy the vertical", and nothing is revoked. An answer lost in transit is a 502 that says to read the capabilities before retrying.
  - The control-plane API gains `POST /tenants/:t/scopes/:s/capabilities/:id/revoke`, staff only like the capability read, with `revokeCapability` on the staff client. It answers 204, and again for a capability already revoked. It answers 404 for a capability the scope does not hold.
  - `contracts` gains `capabilityRevokeRequest` and `capabilityRevokeAnswer`.
  - The console's Capabilities card has a Revoke button, with a confirm, on every capability still acting: live ones, and used-up ones whose sessions keep acting until they expire.

- 6c44d57: The control plane refuses to supply a scope sweeper to a bundle that registers no scope host for it (#1646).

  The platform's sweeper runs the host a vertical's `mountPlatformSurface` registers. A bundle built on a `@substrat-run/vertical-host` from before that registration, or one that never mounts `mountPlatformSurface`, registers no host and never fills the sweeper's list of scopes. Its schedules would never run, and nothing would log an error. `substrat push` already refused this when it could find the installed vertical-host. The push route now refuses it too (422), so the check also covers a push with `--allow-unswept-schedules`, a vertical-host the CLI could not resolve, and a push from an older CLI. The fix is to update `@substrat-run/vertical-host`, or to export your own `defineScopeSweeperDO` class bound as a store. Promote, re-serve and rollback still reuse the decision recorded at push, so none of them can refuse.

  New exports: `PLATFORM_SWEEP_HOST_KEY` (contracts) and `SCOPE_SWEEP_HOST_KEY` (vertical-host), the global registry key. A test holds them equal. Removed from vertical-host's package entry: `registeredScopeSweepHost`, the read half, which only the platform's own sweeper calls. A vertical that read the slot would have carried the key without registering a host.

- 9454e61: **Breaking:** `ctx.platformRequests` now returns `PlatformRequestEntry[]` instead of `PlatformRequest[]`. A journal row whose id, kind, status, attempts or time does not decode comes back as an `UndecodablePlatformRequest` beside the other rows, where it used to make the whole read throw (#1637).

  This is `minor` rather than `major` because the fixed group is 0.x. In 0.x semver, a minor bump is where a breaking change goes, and `major` would mint 1.0.0. Every package in the fixed group moves to the same version.

  **What a vertical changes.** Narrow before reading any other field:

  ```ts
  import { isUndecodablePlatformRequest } from "@substrat-run/contracts";

  for (const r of ctx.platformRequests({ kind: "connector:scrive" })) {
    if (isUndecodablePlatformRequest(r)) continue; // or show r.decodeError
    r.status; // 'pending' | 'done' | 'failed', as before
  }
  ```

  The variant names the row without carrying it, in the same grammar as `withheldEvent`. It holds the five identity columns as they are stored, as text (`null` for SQL NULL), and `decodeError` names every column that did not decode. It carries no payload, requester, result or error text. A healthy journal never returns one. Only a restored dump can hold such a row, because `ctx.sql` refuses writes to `_substrat_*` tables.

  - **Reads:** `ScopeHost.listPlatformRequests` and `listPlatformRequestHistory`, the vertical-host routes and `VerticalClient` return the same union.
  - **Drain:** it never runs a handler on the variant.
    - When the stored id is still an id, the drain settles the row `failed` (`validation_failed`, platform origin), as it already does for a row whose JSON did not decode.
    - When the stored id is not an id, nothing can settle the row. The drain leaves it pending, reports it as `PlatformDrainReport.unsettleable` and drains the rest of the queue past it.
    - That row keeps one of the scope's 32 pending slots until an operator repairs it.
  - **Sweep:** `platformRequestDrainTotals` gains `unsettleable`, defaulted to 0 so stored rows still parse. While the count is above zero, the fleet `platform-request` sweep row is `failed`, and `PlatformSweepReport.platformRequestUnsettleable` names each scope, logged in the `platform-sweep` line.
  - **Dashboard:** the integration drawer shows such a row as **Unreadable**, with the columns that broke. It used to show an empty list.
  - **Kernel internals:** `rowDecoder` gains `finishOr`, and `platformRequestOf` returns the union.

- Updated dependencies [e55e06c]
- Updated dependencies [bc2d0e1]
- Updated dependencies [7eb1b3c]
- Updated dependencies [7eb1b3c]
- Updated dependencies [e55e06c]
- Updated dependencies [dfb653b]
- Updated dependencies [f1c6c9a]
- Updated dependencies [6c44d57]
- Updated dependencies [9454e61]
  - @substrat-run/contracts@0.143.0
  - @substrat-run/kernel@0.143.0
  - @substrat-run/control-plane-api@0.143.0
  - @substrat-run/adapter-cloudflare@0.143.0
  - @substrat-run/connector-fortnox@0.4.45
  - @substrat-run/connector-microsoft365@0.0.4
  - @substrat-run/connector-planima@0.2.40
  - @substrat-run/connector-scrive@0.14.49

## 0.15.5

### Patch Changes

- c78098a: **Breaking:** the kernel no longer exports the host-side code it deprecated in 0.136.0 (part of #1978). The code now lives in its new homes. If you still import one of these names from `@substrat-run/kernel`, import it from the package below; it is the same function.

  - **`@substrat-run/vertical-host`**: `invocationLog`, `withInvocationLog`, `invocationStampOf`, `fieldCoverageArmed`, `INVOCATION_RECORD_KEY`, `readRoutedNode`, `RouterAssertionError`, `kickFlags`, `assertPlatformCall`, `PlatformCallError`, and the types `InvocationLogContext`, `InvocationRecord`, `InvocationStamp`, `ModuleWorker`, `IncomingRequest`, `RoutedNode`, `HeaderReader` and `ReadRoutedNodeOptions`.
  - **`@substrat-run/adapter-cloudflare`**: `analyticsEngineConnectorCallRecorder`, `CONNECTOR_CALL_DATA_POINT_LAYOUT`, `connectorCallDataPoint` and `AnalyticsEngineDatasetLike`.
  - **`@substrat-run/control-plane-api`**: `isTerminalDispatchFailure`, `isTerminalProviderError`, `providerErrorStatus` and `RETRYABLE_CLIENT_STATUSES`.
  - **`@substrat-run/contracts/wire-auth`**, a new subpath: `assertPlatformCall` and `PlatformCallError`, defined here now because the control plane and the social relay check platform calls too. `@substrat-run/vertical-host` re-exports both, so a vertical's import is unchanged. The subpath also exports `secretMatches`, the constant-time compare behind both platform-call and router-assertion checks. It now compares in time independent of the presented value, with the same results as before.
  - **`@substrat-run/contracts`**: `invocationLevelOf`, `InvocationLevel`, `LIVE_MODE_HEADER`, `LiveRefusal`, `PLATFORM_SECRET_HEADER`, `PLATFORM_REQUEST_HEADER`, `EXPORTED_EVENTS_HEADER` and `CONNECTOR_ATTACHMENT_RECORD_HEADER`.

  Two deprecations are withdrawn, and these names stay in the kernel:

  - **The invocation line's shape** (`InvocationLogLine`, `OutputFieldsReport`) stays, beside `invocationLine`, because the scope host writes the consumer and schedule lines with it. `@substrat-run/vertical-host` still re-exports both types. The kernel also gains two subpaths that import nothing at run time, for code bundled in front of every vertical: `@substrat-run/kernel/invocation-line` and `@substrat-run/kernel/ulid`.
  - **`isUpgradeRequest`** stays beside the `LiveReadSurface` contract, because the hosted adapter's live-read door uses it too. `@substrat-run/vertical-host` still re-exports it.

  Nothing a deployed vertical sends, reads or logs changes. The entry module the platform uploads in front of every vertical is now built from `@substrat-run/vertical-host`, and its code is the same.

- Updated dependencies [6a81de3]
- Updated dependencies [c78098a]
- Updated dependencies [65305a1]
- Updated dependencies [c56bb34]
  - @substrat-run/contracts@0.142.0
  - @substrat-run/kernel@0.142.0
  - @substrat-run/adapter-cloudflare@0.142.0
  - @substrat-run/control-plane-api@0.142.0
  - @substrat-run/connector-fortnox@0.4.44
  - @substrat-run/connector-microsoft365@0.0.3
  - @substrat-run/connector-planima@0.2.39
  - @substrat-run/connector-scrive@0.14.48

## 0.15.4

### Patch Changes

- Updated dependencies [48be1e6]
- Updated dependencies [51bb25b]
- Updated dependencies [ae43f7a]
- Updated dependencies [018fdec]
- Updated dependencies [6a05977]
- Updated dependencies [a7c6652]
  - @substrat-run/contracts@0.141.0
  - @substrat-run/kernel@0.141.0
  - @substrat-run/control-plane-api@0.141.0
  - @substrat-run/adapter-cloudflare@0.141.0
  - @substrat-run/connector-fortnox@0.4.43
  - @substrat-run/connector-microsoft365@0.0.2
  - @substrat-run/connector-planima@0.2.38
  - @substrat-run/connector-scrive@0.14.47

## 0.15.3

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
  - @substrat-run/adapter-cloudflare@0.140.0
  - @substrat-run/contracts@0.140.0
  - @substrat-run/control-plane-api@0.140.0
  - @substrat-run/adapter-email@0.3.0
  - @substrat-run/oidc-rp@0.11.0
  - @substrat-run/connector-fortnox@0.4.42
  - @substrat-run/connector-microsoft365@0.0.1
  - @substrat-run/connector-planima@0.2.37
  - @substrat-run/connector-scrive@0.14.46

## 0.15.2

### Patch Changes

- Updated dependencies [d62f6fb]
- Updated dependencies [98492af]
- Updated dependencies [2a505df]
- Updated dependencies [ec25a00]
- Updated dependencies [4a14c92]
- Updated dependencies [d55b4cd]
- Updated dependencies [48bf765]
  - @substrat-run/kernel@0.139.0
  - @substrat-run/adapter-cloudflare@0.139.0
  - @substrat-run/contracts@0.139.0
  - @substrat-run/control-plane-api@0.139.0
  - @substrat-run/connector-fortnox@0.4.41
  - @substrat-run/connector-planima@0.2.36
  - @substrat-run/connector-scrive@0.14.45

## 0.15.1

### Patch Changes

- Updated dependencies [d5739ca]
- Updated dependencies [50ce5e0]
- Updated dependencies [59972cb]
- Updated dependencies [6476e71]
- Updated dependencies [d08b9b1]
- Updated dependencies [f33b1c3]
- Updated dependencies [bc6cc57]
- Updated dependencies [921dfa3]
- Updated dependencies [2e6133e]
  - @substrat-run/adapter-cloudflare@0.138.0
  - @substrat-run/kernel@0.138.0
  - @substrat-run/contracts@0.138.0
  - @substrat-run/control-plane-api@0.138.0
  - @substrat-run/connector-fortnox@0.4.40
  - @substrat-run/connector-planima@0.2.35
  - @substrat-run/connector-scrive@0.14.44

## 0.15.0

### Minor Changes

- b2f8c86: An email address counts as an identifier only when the issuer verified it, and this is now the default (#1359).

  - New in `@substrat-run/oidc-rp`: `identifyEmail(env, user)`. It returns `{ email }` when `emailVerified` is `true`. Otherwise it returns `{ email: null, refused }`, where `refused` is `'unverified'` (the issuer said `false`), `'unasserted'` (no claim) or `'no-email'`. `emailRefusalMessage(refused)` gives the sentence to show the person, and `emailRefusalOf(user)` returns the reason without applying the break-glass. `sessionClaims` and `userFromClaims` are now exported: they are the session's own claim encoder and decoder, for code that carries a session inside a token of its own.
  - The Console's staff roster, the builder studio's staff check, and the Dashboard's invite accept, owner-row heal and support identity all use `identifyEmail`. They need no configuration.
  - A new team's owner row in the Dashboard stores the owner's address only if it is verified. Otherwise the row's email is empty and the Members view shows "address not verified". The row is keyed by principal, so membership itself is unaffected.
  - A sign-in whose address is refused still works. It just isn't anyone by address. The control plane's 401 now says why: "sign in again" for a session that carries no claim, and "verify your address" for one the issuer marked unverified.
  - `OIDC_REQUIRE_EMAIL_VERIFIED` is removed, since the rule it switched on is now the default. The only way to turn it off is `OIDC_ALLOW_UNVERIFIED_EMAIL="true"`, a deployment-wide variable. While it is set, every isolate logs a warning the first time it reads the setting, and every admitted address is logged by `sub`.
  - The CLI login broker now carries `email_verified` into the session it gives the CLI, using that encoder and decoder. Before this, a CLI session never had the claim.
  - Sessions signed in before the claim existed carry none, so they are refused until the person signs in again. Sessions last at most seven days.

### Patch Changes

- Updated dependencies [b2f8c86]
- Updated dependencies [7559e1a]
- Updated dependencies [21055d5]
- Updated dependencies [b641075]
- Updated dependencies [7adf5c7]
- Updated dependencies [1c411fc]
- Updated dependencies [fcb587d]
  - @substrat-run/oidc-rp@0.10.0
  - @substrat-run/contracts@0.137.0
  - @substrat-run/kernel@0.137.0
  - @substrat-run/control-plane-api@0.137.0
  - @substrat-run/adapter-cloudflare@0.137.0
  - @substrat-run/connector-fortnox@0.4.39
  - @substrat-run/connector-planima@0.2.34
  - @substrat-run/connector-scrive@0.14.43

## 0.14.0

### Minor Changes

- 7a28aea: The platform supplies the scope sweeper that runs a vertical's declared schedules (#1902).

  A vertical that declares `schedules` no longer has to export `defineScopeSweeperDO`, bind a `SWEEPER` store, or call `noteScope`/`forgetScope` from its platform hooks. When a version declares schedules and its worker entry exports no sweeper, the uploader adds one: the class `SweeperDO`, bound as `SWEEPER`, its migration, and the platform entry's re-export of it. The class is generated from `defineScopeSweeperDO` into `platform-entry.generated.ts` (`pnpm lint:platform-entry --check`).

  - `mountPlatformSurface` registers the `hostFor` it is given, which is the host the supplied sweeper runs. It adds a scope to the supplied sweeper's roster after provision and reconcile, and removes it after delete-scope, when the upload sets `SUBSTRAT_SCOPE_SWEEPER`. New exports: `registerScopeSweepHost`, `registeredScopeSweepHost`, `platformSweeperOf`, `PLATFORM_SWEEPER_VAR`.
  - `substrat push` reads the entry's own sweeper classes from source and sends them as the manifest's new `sweeperClasses` (`[]` for none). The push route decides from that declaration, never from the bundle's bytes, and decides once: the answer is recorded with the version (the stored manifest's `platformSweeper`), and promote, re-serve and backout reuse it without re-deciding, so they can never refuse over it. A version pushed before this keeps exactly what it had. An own sweeper is kept, and the push is refused (422) if no binding names it. The platform's names, bound to something else, are refused rather than overwritten. A push from an older CLI falls back to the conventional names (`SWEEPER` bound to `SweeperDO` is the vertical's own, neither means none), and refuses a half-match.
  - Every control-plane response carries `x-substrat-platform-features: scope-sweeper` (`PLATFORM_FEATURES_HEADER`, `PLATFORM_FEATURE_SCOPE_SWEEPER` in contracts). Before uploading a version that leaves the sweeper to the platform, `substrat push` checks for it, and refuses when the control plane does not list it, since an older control plane would accept the version and never run its schedules.
  - A vertical that drops its own `SweeperDO` keeps the same Durable Object namespace on its serving script, so its roster and its armed alarm carry over and the in-place migration is empty.
  - The push gate (and `lint:schedule-sweeper`) no longer refuses "no sweeper". It refuses an own sweeper nothing binds, the platform's names taken, or an installed `@substrat-run/vertical-host` too old to register the host.
  - `defineScopeSweeperDO` checks ids with a pattern instead of the contracts schemas, so the supplied module carries no zod.
  - The `npm create substrat` template still wires its own sweeper, which keeps working unchanged. It drops it once a control plane carrying this is live, since `substrat push` refuses to leave the sweeper to a control plane that does not supply one.

- 7418e7e: Previews and forks are inert: a scope that is not primary causes no outbound effects (#2005).

  A fork, a snapshot and a preview of either kind still run their code and commit their writes, but nothing they ask for leaves them. One predicate decides it, `isPrimaryScope`, and every outbound door applies it:

  - The platform-intent drain settles a non-primary scope's own intents `failed`, attributed to the platform, with the new `INERT_SCOPE_REASON`, and runs no handler. The settle lands no ops-failure row. `model-usage` and `sweep-runs` still land, because they record something that already happened. `drainScopePlatformRequests` now takes a `PlatformDrainContext`, which requires the scope's `kind` and `forkedFrom`, and decides from them.
  - Executor and connector dispatch, on both adapters (the emitting call's tail and `drainDue`), journals a non-primary scope's deliveries terminal with the same reason and never runs the handler. `ExecutorDrainReport` gains an optional `inert` count. A CP-less hosted vertical, which has no directory, reads the scope's own copy-origin row instead. Every copy now holds that row, an empty copy included. Every carry onto a non-primary scope marks it (`restoreScope`'s `markCopy`). The new staff route `POST /scopes/mark-copies` (`pnpm scopes:mark-copies`; paged, resumable, dry run, admin-logged as `markScopeCopy`) marks copies made before the row existed, suspended and archived ones included, through the vertical's new `/internal/mark-copy`. Reactivating a copy marks it first. Each marker request carries the directory's classification (`scopeLineage`), and the vertical refuses to mark a primary. `POST /tenants/:t/scopes/:s/clear-copy-mark` (staff, logged as `clearScopeCopyMark`) clears a mistaken mark on an install, through `/internal/clear-copy-mark`.
  - `RouteTarget` gains `primary` (defaulted to `true` for a resolver that predates it). `RouteTarget` also gains `hostnames`, the scope's active hostnames, defaulted to `[]`. The router hands all of it, with the hostname the dispatch serves, to the egress worker. The worker refuses every third-party subrequest from a non-primary scope, and every write to another platform app, metering both as `inert`. Reads of other apps, any request to a hostname of the copy's own scope, and the relay still pass, and each of them leaves with `redirect: 'manual'`, so a redirect cannot carry a copy past the rule.
  - The sweep's schedule and freshness phases filter on `isPrimaryScope`, so a clean-room preview no longer fires its schedules.
  - Previews and forks cannot send email or change a tenant's connections: the email relay, the connection relay (including the route a consent round's callback stores through) and connect-url refuse a non-primary scope with a 403.
  - `isPrimaryScopeRow` answers the same predicate over a raw directory row.

### Patch Changes

- 3ed9e9d: Host-side exports start moving out of the kernel (part of #1978). Every existing import keeps working: the kernel still exports each one for this release, as the same binding, and marks it `@deprecated` with its new home.

  - **Header names** move to `@substrat-run/contracts`: `PLATFORM_SECRET_HEADER`, `PLATFORM_REQUEST_HEADER`, `EXPORTED_EVENTS_HEADER`, `CONNECTOR_ATTACHMENT_RECORD_HEADER`, `LIVE_MODE_HEADER` and the `LiveRefusal` type. They are importable from the package root and from a new `@substrat-run/contracts/wire-headers` subpath, which imports nothing.
  - **`@substrat-run/vertical-host`** now exports `invocationLog`, `withInvocationLog`, `invocationStampOf`, `INVOCATION_RECORD_KEY`, `readRoutedNode`, `RouterAssertionError`, `assertPlatformCall`, `PlatformCallError`, `kickFlags`, `isUpgradeRequest` and their types. Import them from there.
  - **`@substrat-run/adapter-cloudflare`** now exports the Analytics Engine connector-call recorder: `analyticsEngineConnectorCallRecorder`, `CONNECTOR_CALL_DATA_POINT_LAYOUT`, `connectorCallDataPoint` and `AnalyticsEngineDatasetLike`. The neutral recorder interface stays in the kernel.
  - **`@substrat-run/control-plane-api`** now exports `isTerminalDispatchFailure`, `isTerminalProviderError`, `providerErrorStatus` and `RETRYABLE_CLIENT_STATUSES`.
  - `invocationLevelOf` and `InvocationLevel` were already defined in `@substrat-run/contracts`. The kernel's copies of those exports are deprecated in favour of contracts.

  The scaffold template and the demos now import from the new homes. Nothing a deployed vertical sends, reads or logs changes.

- Updated dependencies [1af2d47]
- Updated dependencies [fb1f624]
- Updated dependencies [4fdad69]
- Updated dependencies [4964eb8]
- Updated dependencies [30c2cda]
- Updated dependencies [b9b3b82]
- Updated dependencies [3ed9e9d]
- Updated dependencies [cdf32ab]
- Updated dependencies [7a28aea]
- Updated dependencies [0c7699d]
- Updated dependencies [7418e7e]
- Updated dependencies [18069f9]
- Updated dependencies [01bf5d4]
  - @substrat-run/kernel@0.136.0
  - @substrat-run/adapter-cloudflare@0.136.0
  - @substrat-run/control-plane-api@0.136.0
  - @substrat-run/contracts@0.136.0
  - @substrat-run/connector-fortnox@0.4.38
  - @substrat-run/connector-planima@0.2.33
  - @substrat-run/connector-scrive@0.14.42

## 0.13.53

### Patch Changes

- Updated dependencies [8267b83]
- Updated dependencies [1dca2da]
- Updated dependencies [3328549]
- Updated dependencies [04f105e]
- Updated dependencies [8c64633]
- Updated dependencies [5d41454]
  - @substrat-run/kernel@0.135.0
  - @substrat-run/contracts@0.135.0
  - @substrat-run/adapter-cloudflare@0.135.0
  - @substrat-run/control-plane-api@0.135.0
  - @substrat-run/connector-fortnox@0.4.37
  - @substrat-run/connector-planima@0.2.32
  - @substrat-run/connector-scrive@0.14.41

## 0.13.52

### Patch Changes

- Updated dependencies [176fe60]
- Updated dependencies [6f7c650]
- Updated dependencies [f5689cc]
- Updated dependencies [6f7c650]
- Updated dependencies [4347933]
- Updated dependencies [4347933]
- Updated dependencies [1addd27]
- Updated dependencies [560eec4]
  - @substrat-run/kernel@0.134.0
  - @substrat-run/adapter-cloudflare@0.134.0
  - @substrat-run/control-plane-api@0.134.0
  - @substrat-run/contracts@0.134.0
  - @substrat-run/connector-fortnox@0.4.36
  - @substrat-run/connector-planima@0.2.31
  - @substrat-run/connector-scrive@0.14.40

## 0.13.51

### Patch Changes

- Updated dependencies [8a32578]
- Updated dependencies [c74c091]
- Updated dependencies [a08c42e]
- Updated dependencies [a128e65]
- Updated dependencies [6416ce9]
  - @substrat-run/kernel@0.133.0
  - @substrat-run/adapter-cloudflare@0.133.0
  - @substrat-run/contracts@0.133.0
  - @substrat-run/control-plane-api@0.133.0
  - @substrat-run/connector-fortnox@0.4.35
  - @substrat-run/connector-planima@0.2.30
  - @substrat-run/connector-scrive@0.14.39

## 0.13.50

### Patch Changes

- Updated dependencies [56952c5]
  - @substrat-run/control-plane-api@0.132.0
  - @substrat-run/adapter-cloudflare@0.132.0
  - @substrat-run/contracts@0.132.0
  - @substrat-run/kernel@0.132.0
  - @substrat-run/connector-fortnox@0.4.34
  - @substrat-run/connector-planima@0.2.29
  - @substrat-run/connector-scrive@0.14.38

## 0.13.49

### Patch Changes

- Updated dependencies [012b2c8]
- Updated dependencies [56091f8]
- Updated dependencies [e5c21fc]
  - @substrat-run/contracts@0.131.0
  - @substrat-run/kernel@0.131.0
  - @substrat-run/adapter-cloudflare@0.131.0
  - @substrat-run/control-plane-api@0.131.0
  - @substrat-run/connector-fortnox@0.4.33
  - @substrat-run/connector-planima@0.2.28
  - @substrat-run/connector-scrive@0.14.37

## 0.13.48

### Patch Changes

- Updated dependencies [65a0690]
- Updated dependencies [b53ecff]
- Updated dependencies [8236531]
  - @substrat-run/kernel@0.130.0
  - @substrat-run/adapter-cloudflare@0.130.0
  - @substrat-run/contracts@0.130.0
  - @substrat-run/connector-fortnox@0.4.32
  - @substrat-run/connector-planima@0.2.27
  - @substrat-run/connector-scrive@0.14.35
  - @substrat-run/control-plane-api@0.130.0

## 0.13.47

### Patch Changes

- Updated dependencies [b213bfc]
- Updated dependencies [6f532ef]
  - @substrat-run/contracts@0.129.0
  - @substrat-run/kernel@0.129.0
  - @substrat-run/adapter-cloudflare@0.129.0
  - @substrat-run/connector-fortnox@0.4.31
  - @substrat-run/connector-planima@0.2.26
  - @substrat-run/connector-scrive@0.14.34
  - @substrat-run/control-plane-api@0.129.0

## 0.13.46

### Patch Changes

- Updated dependencies [260fb5a]
- Updated dependencies [4a53af7]
- Updated dependencies [4ba2a52]
- Updated dependencies [f79e8ba]
- Updated dependencies [ba75c81]
  - @substrat-run/contracts@0.128.0
  - @substrat-run/kernel@0.128.0
  - @substrat-run/adapter-cloudflare@0.128.0
  - @substrat-run/control-plane-api@0.128.0
  - @substrat-run/connector-fortnox@0.4.30
  - @substrat-run/connector-planima@0.2.25
  - @substrat-run/connector-scrive@0.14.33

## 0.13.45

### Patch Changes

- Updated dependencies [2f1e5f5]
- Updated dependencies [b6248b0]
  - @substrat-run/kernel@0.127.0
  - @substrat-run/control-plane-api@0.127.0
  - @substrat-run/connector-fortnox@0.4.29
  - @substrat-run/connector-planima@0.2.24
  - @substrat-run/connector-scrive@0.14.32
  - @substrat-run/adapter-cloudflare@0.127.0
  - @substrat-run/contracts@0.127.0

## 0.13.44

### Patch Changes

- 491dbb8: The tenant log reads now scale with traffic rather than with views (#1877). The request histogram, facet counts and log patterns are computed from cubes: counts for one app script and one span, grouped by tenant and every facet. Each closed span is counted once and kept, in a new `ObservabilityCacheDO` with one object per script, and only the open span is read live, so later viewers of any tenant read counts without a query. Every tenant log read is also scoped to the app's own scripts, which bounds what a query scans and counts only lines the app's script wrote. A telemetry timeout now reaches the caller as a 504 saying so. The routes and their response shapes are unchanged.
- Updated dependencies [491dbb8]
- Updated dependencies [6d57761]
- Updated dependencies [c78e713]
- Updated dependencies [5fdd720]
- Updated dependencies [e1526a0]
  - @substrat-run/control-plane-api@0.126.0
  - @substrat-run/contracts@0.126.0
  - @substrat-run/kernel@0.126.0
  - @substrat-run/adapter-cloudflare@0.126.0
  - @substrat-run/connector-fortnox@0.4.28
  - @substrat-run/connector-planima@0.2.23
  - @substrat-run/connector-scrive@0.14.31

## 0.13.43

### Patch Changes

- Updated dependencies [e8d4860]
- Updated dependencies [9ebacee]
- Updated dependencies [a3be733]
  - @substrat-run/contracts@0.125.0
  - @substrat-run/kernel@0.125.0
  - @substrat-run/adapter-cloudflare@0.125.0
  - @substrat-run/connector-fortnox@0.4.27
  - @substrat-run/connector-planima@0.2.22
  - @substrat-run/connector-scrive@0.14.30
  - @substrat-run/control-plane-api@0.125.0

## 0.13.42

### Patch Changes

- Updated dependencies [90d0f02]
- Updated dependencies [a469e04]
- Updated dependencies [ee686d2]
- Updated dependencies [ec342ef]
- Updated dependencies [02942e0]
- Updated dependencies [0f5b61c]
- Updated dependencies [931b8d6]
- Updated dependencies [558f103]
- Updated dependencies [45421e8]
  - @substrat-run/kernel@0.124.0
  - @substrat-run/adapter-cloudflare@0.124.0
  - @substrat-run/control-plane-api@0.124.0
  - @substrat-run/contracts@0.124.0
  - @substrat-run/connector-fortnox@0.4.26
  - @substrat-run/connector-planima@0.2.21
  - @substrat-run/connector-scrive@0.14.29

## 0.13.41

### Patch Changes

- 30b09c6: A module switched off with the schedule kill switch now stays off, without a gap, when its scope's storage is wiped or restored from an older backup dump. Before, the scope was re-provisioned first and the switch was put back in a second call, and a scheduled run could land in between. Now the reconcile, provision or dump restore that brings the scope back also switches the recorded modules off, in the same step. This applies only to the scope being provisioned or restored. It does not cover a point-in-time rewind of a scope (#1819): the module can still run until the platform's next sweep. A vertical gets this once it is redeployed on this release. Until then the platform still switches those modules off after the call, as it did before.
- Updated dependencies [f56e9eb]
- Updated dependencies [6b3cb45]
- Updated dependencies [ae19d01]
- Updated dependencies [30b09c6]
- Updated dependencies [970c9e5]
- Updated dependencies [d423d10]
- Updated dependencies [bd8f408]
- Updated dependencies [3b28c46]
  - @substrat-run/contracts@0.123.0
  - @substrat-run/kernel@0.123.0
  - @substrat-run/adapter-cloudflare@0.123.0
  - @substrat-run/control-plane-api@0.123.0
  - @substrat-run/connector-fortnox@0.4.25
  - @substrat-run/connector-planima@0.2.20
  - @substrat-run/connector-scrive@0.14.28

## 0.13.40

### Patch Changes

- Updated dependencies [0803833]
- Updated dependencies [c8554a1]
- Updated dependencies [c074320]
- Updated dependencies [1e326dd]
- Updated dependencies [bcb538f]
- Updated dependencies [3a3338d]
  - @substrat-run/contracts@0.122.0
  - @substrat-run/kernel@0.122.0
  - @substrat-run/adapter-cloudflare@0.122.0
  - @substrat-run/control-plane-api@0.122.0
  - @substrat-run/oidc-rp@0.9.1
  - @substrat-run/connector-fortnox@0.4.24
  - @substrat-run/connector-planima@0.2.19
  - @substrat-run/connector-scrive@0.14.27

## 0.13.39

### Patch Changes

- a235648: Cross-vertical events now reach hosted verticals, and arrive in seconds rather than at the next sweep (#1705).

  `@substrat-run/vertical-host`'s platform surface gains three platform-secret-gated routes: `POST /internal/exported-events` (the producer's release after a watermark), `GET /internal/import-state` (the consumer's imports and watermarks) and `POST /internal/import-events` (a batch, applied under the watermark's compare-and-set). They call three new optional `VerticalScopeHost` members: `exportedEventsLocal`, `importStateLocal` and `importEventsLocal`. A host without them answers 501, naming the redeploy.

  `@substrat-run/adapter-cloudflare` implements the three far ends. Before answering, each proves the scope was provisioned in this deployment for this tenant, and refuses `conflict` otherwise. A CP-less deployment has no directory, and an unprovisioned Durable Object would answer with a plausible empty result. The coordinator also fires the new `ScopeStubOptions.onExportedEvents` when an invoke commits an exported type.

  `@substrat-run/control-plane-api` adds `VerticalClient.exportedEvents`, `importState` and `importEvents`. A deployment that predates the routes (a 404, or its SPA shell) is a 501 that says to redeploy, so it is never an empty answer. It also adds `hostedCrossVerticalReach`, the control plane's reach for the phase. That reach decides which scopes to call from the version registry, so a fleet with no importer makes no `/internal` call. A consumer's `imports` reach the registry only from `substrat` CLI **0.34.0** on. A version pushed by an older CLI reads as importing nothing, and its scopes are not asked until it is pushed again. A version the registry cannot answer for (an unknown version, an unparseable manifest, or a scope bound to no version) keeps its scopes as candidates. They are asked once per sweep tick, never on a kick, and it is reported.

  `@substrat-run/kernel` adds `EXPORTED_EVENTS_HEADER`, `ScopeStubOptions.onExportedEvents`, and `kickFlags(setHeader)`, which returns both kick callbacks for a worker to spread into `getScope`'s options. It also adds `runCrossVerticalFrom`, which runs one producer's outgoing edges for the router kick; `registryImportCandidates`, the registry-backed narrowing; and a `{ from }` hint on `CrossVerticalReach.candidates`. `@substrat-run/adapter-sqlite` fires `onExportedEvents` too. `@substrat-run/contracts` adds `importsOfManifestJson`, which answers `none`, `imports` or `unreadable`. The adapter-cloudflare host adds `versionImports`, the unaudited registry read the narrowing uses.

  `@substrat-run/contract-tests`: a `VerticalEventsFixture` may pass a `transport` and an `afterInstall`, which is how the suite now also runs over the hosted transport on workerd.

  The scaffold's worker wires both flags with `kickFlags`, so its responses also carry `x-substrat-exported-events`. The router passes that flag on its drain kick. The control plane then asks the producer's kick coalescer, a new `CrossVerticalKickDO`, one per producer scope, built with adapter-cloudflare's new `defineKickCoalescerDO`. The coalescer runs at most one pass per `CROSS_VERTICAL_KICK_WINDOW_MS` (5 s) per producer, plus one trailing pass per burst, fleet-wide. The control plane's wrangler config gains a `v2` migration for the class. The control plane runs the phase on its scheduled sweep, with `CROSS_VERTICAL_CONSUMERS_PER_PASS` as the per-pass cap (`0` pauses).

- 6fc9950: Cross-vertical events gain a replay lever, an edge-health view, a payload-schema rule in CI, and a promote refusal (#1705).

  **The replay lever.** `HostAdmin.moveImportCursor(actor, tenantId, scopeId, move)` moves a consumer's watermark on the edge from one producer vertical. `mode: 'replay'` re-delivers after a point (`after: null` is the whole history). It needs `acknowledge: 'rerun-handlers'`, because every importing handler runs again, and anything they send or call outside the app happens again (`REPLAY_EFFECT`). `mode: 'skip'` passes events over up to a point (`through: 'now'`). It needs `acknowledge: 'skip-events'`, and a later replay can reach back to what it skipped. A replay moves the replayed range's delivery and journal rows into the new spine table `_substrat_import_replays`, under the act's `replayId`, rather than deleting them. The producer is resolved from the directory in the consumer's tenant, never taken from the caller. `@substrat-run/control-plane-api` serves it as `POST /tenants/:t/scopes/:s/import-cursor` to staff and to the tenant's own credential, and refuses a missing acknowledgement in those words. `@substrat-run/vertical-host` adds `POST /internal/import-cursor` (optional `importCursorLocal`, 501 when absent), and `VerticalClient.importCursorMove` reaches it. On the control plane, `CloudflareScopeHostOptions.importCursorDelegation` routes the move to the deployment serving the scope.

  **Edge health.** `crossVerticalHealth(host, { actor, tenantId, crossVertical })` reads every edge of one tenant live, through the sweep's own reach: `caught-up`, `behind` (with the oldest waiting event's lag), `paused` (by the producer's grant or the consumer's door), `unresolved`, or `unavailable` when a side could not be asked. `unavailable` never renders as healthy. Each edge carries its last delivering sweep pass and the last one that did not deliver. `GET /tenants/:t/cross-vertical/edges` serves it. The dashboard shows it per app, and the console per scope, both with the lever behind a ticked acknowledgement.

  **D-22 for exported events.** `exportedEventSchemasOf(operations, eventsExportedBy(…))` derives each exported type's payload as JSON Schema, and `emitModel(…, { exports })` carries it in `model.json` (omitted when empty, so no existing model changes). `pnpm lint:export-schemas --base <ref>` compares it with the merge-base. At an unchanged schemaVersion it refuses a removed, retyped, newly required or no-longer-required field, and a schemaVersion that went down. A base the checkout lacks is exit 2, never read as a new file. CI runs it on every PR and push.

  **The promote refusal.** `promoteVersion` refuses a version that drops or re-versions an exported (type, schemaVersion) the outgoing version promised and a running consumer imports, unless acknowledged with `exportBreak` (`substrat promote --ack-export-break`). The refusal counts the break and names no tenant. `HostAdmin.promotionImpact` lists the affected apps, and the promote route returns that list with a 409: a confined caller sees its own tenant's apps and a count of the rest. `@substrat-run/contracts` adds `exportsOfManifestJson` and `exportBreak`.

- 48fea30: The schedule kill switch (#1666) is now recorded in the directory as well as in the scope,
  so a switch survives a wiped or restored scope, and the fleet can be asked what is off.

  The directory keeps one row per (tenant, scope, module) in a new `_substrat_system_switches`
  table: the position the switch was last moved to, who moved it, why, and when. `revokeFromSystem`
  writes it after the scope's switch held; `restoreToSystem` writes it before the scope moves,
  and puts it back if the move fails. Both adapters build the table from one kernel fragment,
  `SYSTEM_SWITCHES_DDL`, and backfill it once from the admin log, from the latest applied
  `revokeFromSystem` / `restoreToSystem` per module, on the run that creates it.

  `GET /system-switches` (staff and the service token only) is the fleet read: every scope with a
  module switched off, paged by `operationId`, filterable by tenant, scope, module and vertical,
  with `position=on` or `position=all` for the rest. `HostAdmin.listSystemSwitches` is the read
  underneath it.

  When the scope and the record disagree, OFF wins from either side, and the record never turns
  anything on. `HostAdmin.reassertSystemSwitches` switches every module the record holds `off` back
  off on one scope, after provisioning's seat, so the grants a wiped scope just had seated are the
  ones it tombstones and a later `restoreToSystem` gives them back. It runs after a CP-full
  `provisionScope`, after every hosted reconcile (the sweep, the repair route and the
  set-entitlements drain), and after a staff restore. For a hosted scope it reaches the deployment
  over the existing `/internal/system-switch` route, so no vertical needs redeploying. It is audited
  as a new `reassertSystemSwitch` admin action, only when something moved.

  The per-scope status read (`GET /tenants/:t/scopes/:s/system-grants`) gains `recorded` on each
  entry, the directory's position beside the scope's own, and now also lists a module the record
  holds that a wiped scope no longer reports, as `ungranted`.

  `HostAdmin.listSystemSwitches` and `HostAdmin.reassertSystemSwitches` are required members: any
  `HostAdmin` implementation outside this repository needs both.

- Updated dependencies [fcfbbc3]
- Updated dependencies [a3216e6]
- Updated dependencies [a235648]
- Updated dependencies [6fc9950]
- Updated dependencies [48fea30]
- Updated dependencies [a6f4db1]
- Updated dependencies [45b927e]
- Updated dependencies [f890c1b]
  - @substrat-run/control-plane-api@0.121.0
  - @substrat-run/connector-scrive@0.14.26
  - @substrat-run/connector-fortnox@0.4.23
  - @substrat-run/connector-planima@0.2.18
  - @substrat-run/contracts@0.121.0
  - @substrat-run/kernel@0.121.0
  - @substrat-run/adapter-cloudflare@0.121.0

## 0.13.38

### Patch Changes

- Updated dependencies [a82ab51]
- Updated dependencies [96e0ad5]
- Updated dependencies [1de077d]
  - @substrat-run/control-plane-api@0.120.0
  - @substrat-run/adapter-cloudflare@0.120.0
  - @substrat-run/kernel@0.120.0
  - @substrat-run/contracts@0.120.0
  - @substrat-run/connector-fortnox@0.4.22
  - @substrat-run/connector-planima@0.2.17
  - @substrat-run/connector-scrive@0.14.25

## 0.13.37

### Patch Changes

- a9cfc4a: The schedule kill switch (#1666) gets a status read: "is this module switched off on
  this scope?", without the scope's own SQL console.

  `GET /tenants/:t/scopes/:s/system-grants` (staff/service only) answers, per module the
  scope holds or has ever held system authority for, `on` / `off` / `ungranted` — the
  kernel's `systemScheduleState`, the SAME predicate `runDueSchedules` gates on, so the
  read and the runner cannot disagree — and, while `off`, who switched it off, when, and
  why, from the admin log's `intent` row for the `revokeFromSystem` still in force.

  `@substrat-run/kernel` adds `HostAdmin.systemGrantsStatus` (a required member — every
  `HostAdmin` implementation, in or out of tree, needs one) and exports the enumerator it
  is built from, `systemGrantsStatus`, plus its `SystemGrantsEntry` shape. `@substrat-run/contracts`
  adds the two wire schemas: `systemScheduleEntry` (the bare position, no audit join — what a
  vertical's own deployment can honestly answer for itself) and `systemGrantsStatusEntry`
  (that plus `switchedOff`, the control plane's own answer).

  For a hosted scope the read is delegated to the deployment serving it, exactly the way
  `revokeFromSystem`/`restoreToSystem` delegate the write: `SystemSwitchDelegation` gains a
  `status` method (`@substrat-run/adapter-cloudflare`), and `@substrat-run/vertical-host`'s
  `mountPlatformSurface` adds `GET /internal/system-grants` against a new OPTIONAL
  `VerticalScopeHost.systemGrantsStatusLocal` — a deployment built before this ships still
  satisfies the interface, and the route answers 501, which `@substrat-run/control-plane-api`'s
  new `VerticalClient.systemGrantsStatus` reports as "redeploy the vertical", the same
  skew handling `systemSwitch` already gives the write (a 404, an SPA shell, or a 200 of
  the wrong shape are all read as "this deployment predates the route", never a wrong `on`).

  The admin-log join (who/when/why) happens only on the control plane — a vertical's own
  deployment holds no admin log to join against, so `/internal/system-grants` and
  `systemGrantsStatusLocal` answer the bare position (`systemScheduleEntry`) only.

- 8009cd1: A deployed vertical can now call another vertical of the same tenant. The platform says which app is calling, so the caller holds no credential (#1706, part 2: the hosted transport). Part 1 built the door; this is the path to it.

  **What a vertical author writes.** The caller declares who it calls, in package.json:

  ```json
  { "substrat": { "calls": ["acme/crm"] } }
  ```

  and calls it from its harness:

  ```ts
  const result = await peerClient("acme/crm").invoke("customer/list", {
    limit: 50,
  });
  ```

  There is no address, no token and no outbound-allowlist entry. What the caller may then DO is the target's own `peers` declaration, which its permission diff reviews.

  **How the platform knows who is calling.** The call goes to one reserved address, `peer.substrat.internal`, which is in no DNS zone:

  - the **egress worker** — which every dispatched `fetch` passes through — recognises that address before its outbound policy and hands the call to the router, with the caller taken from the dispatch parameters the router set when it dispatched the caller. Nothing in the request contributes to it, and the body is strict, so it cannot carry one;
  - the **router**'s `PeerCalls` entrypoint (reachable only through a service binding, never over its public `fetch`) resolves the target in the caller's own tenant and dispatches the target's `/internal/vertical-invoke`;
  - a call made where egress cannot see it — from inside a Durable Object, which outbound workers do not intercept — **fails to resolve** instead of leaving the isolate. That is why the address is unroutable rather than real.

  **Module code reaches a peer asynchronously.** An operation, a consumer or a schedule runs inside the scope's Durable Object, where module code has no network by rule. It enqueues a `peer-invoke` platform intent instead (`ctx.requestPlatform`), and the control plane's drain delivers it with the caller taken from the scope it found the row in. At-least-once, with the intent id as the idempotency key.

  **The gates, on both legs:**

  - the caller's declared `substrat.calls` (a version pushed before the declaration carries `null` and is unenforced, exactly as a pre-#303 `outbound` is);
  - the caller is a live, primary instance of the vertical it claims — never a preview, and the refusal names the local broker as the way to test the edge;
  - the target resolves to exactly one primary, active instance **in the caller's tenant**, never guessed when a tenant runs two;
  - a synchronous chain is bounded by `PEER_CALL_DEPTH_MAX`, its own constant, deliberately not shared with #1705's event hop cap.

  **Contract additions.** `@substrat-run/contracts` adds `peer-transport.ts` (`PEER_CALL_HOST`, `PEER_CALL_URL`, `isPeerCallHost`, `PEER_CALL_DEPTH_MAX`, `peerCallRequest`, `peerCaller`, `callsDeclares` and the refusal messages) and the `peer-invoke` intent kind with its payload. The deploy manifest, `RouteTarget` and the version record each gain `calls` beside `outbound`, lifted from the stored manifest by `callsOfManifestJson`. `@substrat-run/vertical-host` exports `peerClient`; `@substrat-run/control-plane-api` adds `VerticalClient.verticalInvoke` and `peerInvokeHandler`; the Cloudflare adapter adds `createPeerCallResolver` and the directory's `peerCallTarget` read.

  **Operators:** the egress worker needs its new `PEER_CALLS` binding to the router's `PeerCalls` entrypoint, and the router now deploys from `src/index.ts` (which exports both the fetch handler and that entrypoint). Without the binding, peer calls are refused — never passed through.

  The console scope page and dashboard app page now show incoming peer access and offer cut-off/restore controls with an audited reason. Hosted switch/status calls delegate to the deployment holding the grants. The dashboard also discloses outgoing targets after installation, keeping missing targets, refused access and unreadable status distinct. `peersDeclaredBy` derives peer permissions from the model's operations. The architecture guide includes an executable local call/cut-off/restore example and operator rollout steps.

  Instance binding when a tenant runs multiple active targets remains excluded, tracked in #1720; ambiguous calls are refused.

- b080e0f: A per-PR preview of an app that signs in at one of the team's auth servers now has a login
  (#1704). A fork copies the app's data and none of its delivered config, and every push binds a
  new version whose config store starts empty. The app's `substrat:auth` holds a client secret
  the platform never stores or reads back, so it can't be copied. Instead, each `preview create`
  (and each push to the preview) gives the preview **a client of its own** at that auth server
  and delivers it as the preview's `substrat:auth`, along with the shared-issuer marker. The
  app's own client is never changed and never learns a preview's callback. Reaping the preview,
  by `preview delete`, `--refresh` or TTL expiry, deletes its client.

  `@substrat-run/contracts` adds the protocol between the control plane and the auth server
  (`preview-client.ts`): three platform-gated routes, `POST /internal/preview-client/check`,
  `POST /internal/preview-client` and `DELETE /internal/preview-client`, with their request and
  response schemas. Every redirect URI on that wire must be `https:`: loopback is refused, since
  both ends are hosted and previews don't exist in local dev. It also adds `oidcCallbackUrl` / `OIDC_CALLBACK_PATH`, and `previewAuth`, the
  `auth` field of `preview create`'s answer.

  `@substrat-run/control-plane-api` adds `VerticalClient.checkPreviewClient` /
  `mintPreviewClient` / `retirePreviewClients`. A deployment that predates the routes (a 404, the
  auth server's JSON 501 fallback, or an SPA shell) reads as "redeploy the auth server", never as
  "the app does not sign in there". It also adds `wirePreviewAuth`, `retireAllPreviewClients` and
  `retireClientsOfReapedScope`. The previews routes answer `auth` and `notes` on create, and
  `callbackUrl` on every listed row.

  `@substrat-run/demo-auth-server` implements the three routes. An install claims an app only on
  a binding **the platform** wrote there (a #1670 places row or a #1619 resource row), together
  with a live client redirecting to the app's callback. Open DCR can forge a callback match on
  its own, so a match alone is not enough. The route refuses a call for any tenant but its own.
  The client is registered through the plugin's own dynamic registration and recorded in a new
  `preview_client` table. Deletes select from that table only, so no delete can reach a client
  it did not mint for that preview.

  `@substrat-run/cli`'s `preview create` prints what happened to the login. For an app on an
  external issuer it prints the preview's callback, and it says that no login config was
  delivered. It also says that per-install Env settings are not carried over.

- Updated dependencies [bc6a6bb]
- Updated dependencies [bb10d6d]
- Updated dependencies [84b5fe2]
- Updated dependencies [929ec09]
- Updated dependencies [29ec599]
- Updated dependencies [a9cfc4a]
- Updated dependencies [2c65b67]
- Updated dependencies [8009cd1]
- Updated dependencies [bb882cf]
- Updated dependencies [b080e0f]
- Updated dependencies [e7113ea]
  - @substrat-run/kernel@0.119.0
  - @substrat-run/adapter-cloudflare@0.119.0
  - @substrat-run/contracts@0.119.0
  - @substrat-run/control-plane-api@0.119.0
  - @substrat-run/connector-scrive@0.14.24
  - @substrat-run/connector-fortnox@0.4.21
  - @substrat-run/connector-planima@0.2.16

## 0.13.36

### Patch Changes

- Updated dependencies [030fafd]
- Updated dependencies [56a931b]
- Updated dependencies [429cc84]
  - @substrat-run/contracts@0.118.0
  - @substrat-run/kernel@0.118.0
  - @substrat-run/adapter-cloudflare@0.118.0
  - @substrat-run/connector-fortnox@0.4.20
  - @substrat-run/connector-planima@0.2.15
  - @substrat-run/connector-scrive@0.14.23
  - @substrat-run/control-plane-api@0.118.0

## 0.13.35

### Patch Changes

- 4ef164c: A promote of a listed vertical now re-runs provisioning on its installs, so what a new
  version's `onProvision` sets up reaches the installs that already existed.

  The sweep's provision reconcile (#1172) compared a scope's receipt with its bound version. A
  listed vertical's promote re-serves every install in place but moves none of their version
  pointers, which belong to each tenant and move when that tenant presses Update. So the phase
  never saw those installs: a new service principal, a site registration or a place on the
  sweeper roster never reached them. The phase now compares against the version that RUNS on
  the scope (`runningVersionOf`): for a scope on its vertical's serving script, the version
  the script serves. Tenants' version pointers are not touched, so Update is still offered.

  - **Paced.** At most `provisionReconcileBatch` scopes per pass, default 50, set on the
    control plane as `PROVISION_RECONCILE_BATCH` (`0` pauses the phase). The rest are reported
    as `deferred` and reached on later passes. Each pass starts its window at a random point
    in the behind set (`provisionReconcileRng` injects it), so installs that fail every time
    cannot keep healthy ones waiting.
  - **Forks never.** The phase keeps only primary scopes, via the now-exported
    `isPrimaryScope`: no `forkedFrom`, and not `kind: 'preview'`. A PR preview is a restored
    copy of production data.
  - **`unsupported` apart from `failed`.** A vertical with no `/internal/reconcile` answers 501. `reconcileScopeFn` may resolve `'unsupported'` for it, which is counted, reported with
    up to 50 scope ids, not marked and not listed as an error.
  - **The receipt names what ran.** A reconcile records the version of the deployment it
    actually reached (`versionReachedAt`, from the rung of the resolution ladder that chose
    it). The console's **Re-run provisioning** records that. The sweep passes
    `reconcileScopeFn` the version it will record (`expected`), and the control plane refuses
    to reconcile through a deployment that runs anything else. If the serving ref doesn't
    resolve and the ladder falls back to the bound version's deployment, the scope never looks
    repaired while the served version's hook has not run.

- 105a4c3: A scope's schedules now have an off switch that holds. `HostAdmin.revokeFromSystem` turns
  one module's scheduled work off on one scope, and `restoreToSystem` turns it back on. Both
  take a required `reason`. Each call writes two admin-log rows, its intent first and then
  its outcome, paired by the `operationId` the call answers with. A repeat call is logged
  too. Staff reach them over HTTP as `DELETE` and `POST` on
  `/tenants/:tenantId/scopes/:scopeId/system-grants`, with the body `{ moduleId, reason }`.

  - **Module-wide, on one scope.** Schedules share permissions, so switching off one schedule
    or one permission would either switch off its siblings too or make it fail on every pass.
  - **Nothing fires while it is off.** `runDueSchedules` reports each schedule as `skipped`,
    with `switchedOff: true` on the report. It is never `failed`, and the cadence clock is left
    alone, so a due schedule fires on the first pass after the restore.
  - **It is a kill switch, not a pause.** The module's `system:` grants on the scope are
    revoked too, so a job run acting with that authority is denied by its own check.
  - **Restore is the lever; a grant is not.** The off position is its own marker tuple. While
    it is off, `grantToSystem` for the module on that scope is refused (409 `conflict`), and a
    reconcile seats none of the module's system grants, not even one a newer version declares.
    A restore gives back exactly what the switch took. A grant revoked separately before the
    switch was pulled stays revoked.
  - **Provisioning's seat is now `seatScopeTuple`**, which replaces the `SEAT_SCOPE_TUPLE_SQL`
    constant (unreleased) because it binds the subject twice.
  - **Hosted scopes.** The switch is moved in the vertical's own deployment, over the new
    platform-secret `/internal/system-switch` route. A deployment built before that route
    answers with a 501 that says to redeploy, and nothing is switched. A transport failure or a
    5xx from the vertical is reported as a failure, because the switch may have moved.

- 224c9f6: The dashboard now holds a credential that can only reach your own team, and the platform refuses anything else.

  Until now the dashboard presented one platform-wide credential to the control plane and narrowed itself to your team in its own code. The narrowing was real, and it was a promise the dashboard made about itself: nothing on the other side checked it, so it held exactly as long as every one of the dashboard's ninety-odd calls named the right team.

  It is now a property of the credential. The control plane mints a **tenant token** per team, the dashboard presents that, and the plane refuses a request that names another team — in the path, in a query, in a body, or in the tenant header a caller sends alongside. Routes the dashboard does not use are refused outright rather than reachable, and routes whose answer is a fact about a vertical or a hostname are narrowed by who owns it. The reads that used to return the whole fleet and get filtered in the dashboard — invocation metrics, log lines — are narrowed before they leave the plane, so another team's numbers no longer cross the seam at all.

  The platform credential stays for exactly one thing: asking the plane to mint that per-team token. Minting is refused to a tenant token itself, so a credential can never widen its own reach.

  What has **not** changed is who an action is recorded as: the admin log still names the dashboard rather than the person who clicked. The tenant token carries no actor at all, so nothing about it can change that; naming your own admin is a separate change to what an audit row may hold.

  **Operators:** set `TENANT_TOKEN_SECRET` on the control plane (a dedicated value — not the push-token secret, not the platform secret) and deploy it **before** the dashboard. A dashboard pointed at a plane that cannot mint says so rather than falling back to the old credential.

- 1f223f5: One malformed event or denial row no longer hides a whole list, or stops the work queued behind it.

  A row whose JSON would not parse used to throw out of every list it appeared in. That covered an
  entity's history and timeline, the walks that explain why something happened, the denial log and
  its summary. Worse, it covered the event deliveries themselves, where one bad event halted every
  event of its type behind it on every pass. Module code cannot write such a row, but a restore
  replays a dump's rows verbatim, so a dump from another world or one edited by hand was enough.

  **The reads return it, and say so.** A history, timeline, cause-walk, invocation, denial-log or
  denial-summary row that does not decode now comes back beside all the others. It carries a new
  optional `decodeError` naming every column that failed, and those fields come back empty: the
  actor as `{ system: 'undecodable' }`, a JSON field as `null`. That is what tells an unreadable
  payload from an erased one. Every value still satisfies the published schema. A row whose own id,
  type or time is corrupt has no honest empty value and is still refused, as before.

  A denial whose permission key is malformed is listed, not refused. That row can come from a
  module that cast a bad key into a permission check, not only from a dump, and the log is where
  you go to find out why. Its permission reads as `undecodable:permission`, and `decodeError` quotes
  the key it actually checked. A healthy row carries no `decodeError` at all, so a clean list reads
  exactly as it did.

  **The work skips it, and keeps going.** An event that does not decode is dead-lettered for each
  consumer and executor it was due for, with the columns that failed as the error. Its handlers are
  never called with it, and the events behind it are delivered. An executor gives up on such an event
  on the first attempt, since decoding the same stored text again cannot succeed. The Tier-2 drain
  steps over the row too. It is never shipped in a guessed-at form, because the lake cannot take a
  row back, and it is never stamped as drained, because it never left. The events behind it still
  ship. The sweep reports the skipped event ids on every pass, and `readHistory` still returns the
  event with its `decodeError`. That event is missing from the lake until the row is repaired.

  The platform also checks every event against the published schema itself, just before it
  ships to the lake. An app deployed on an older version sends its events unchecked, so this is
  what keeps a malformed one out of the lake whichever version the app runs. An event that fails
  is treated exactly like a skipped row: not shipped, not stamped, and counted in the report.

- Updated dependencies [6504a99]
- Updated dependencies [aabc227]
- Updated dependencies [fb37a3e]
- Updated dependencies [df5bf46]
- Updated dependencies [44299a1]
- Updated dependencies [4ef164c]
- Updated dependencies [d7eb089]
- Updated dependencies [269fa7a]
- Updated dependencies [1df078d]
- Updated dependencies [105a4c3]
- Updated dependencies [a8c2c64]
- Updated dependencies [02c181a]
- Updated dependencies [0f13c41]
- Updated dependencies [224c9f6]
- Updated dependencies [2fa5147]
- Updated dependencies [1f223f5]
  - @substrat-run/contracts@0.117.0
  - @substrat-run/kernel@0.117.0
  - @substrat-run/adapter-cloudflare@0.117.0
  - @substrat-run/control-plane-api@0.117.0
  - @substrat-run/connector-fortnox@0.4.19
  - @substrat-run/connector-planima@0.2.14
  - @substrat-run/connector-scrive@0.14.22

## 0.13.34

### Patch Changes

- e99332e: `redrainEvents` can now answer how many rows a window holds without reopening any of them: `countOnly: true` on its input, absent everywhere else, so the verb behaves exactly as before for every caller that does not ask. The count is UNBOUNDED where the reopen is batched at `REDRAIN_BATCH` — an aggregate materialises no rows, so it answers for the whole window in one call rather than the first batch of it.

  A count leaves an **access-log** row, because it is a `HostAdmin` read and K-24 takes all reads rather than a chosen subset — the window it named and the number it found, so "who counted this tenant's outbox" has an answer. What it writes no row in is the **admin** log: those two receipts exist because a reopen is a second egress of a tenant's payloads, and a row claiming a redrain on a scope that was only counted would be a false statement in the log that is the evidence.

  The transport keeps the two apart by PATH rather than by a flag, at both hops where the peer is deployed on its own clock: `POST /tenants/:tenantId/scopes/:scopeId/redrain-count` on the control plane and `POST /internal/redrain-count` on a vertical. A `countOnly` field on the existing routes would be stripped by an older deployment's Zod boundary, which would then reopen the window and answer with a number shaped exactly like the count that was asked for. A path it does not serve refuses instead, with the rows untouched.

  `pnpm lake:redrain --drained-before=… --dry-run` therefore prints real per-scope totals and a fleet total, in place of the paragraph saying it could not know (#1545).

- Updated dependencies [70c1dc7]
- Updated dependencies [93710da]
- Updated dependencies [b9d6a7b]
- Updated dependencies [ebe283f]
- Updated dependencies [b935471]
- Updated dependencies [77f0c1d]
- Updated dependencies [72d3736]
- Updated dependencies [70c1dc7]
- Updated dependencies [93710da]
- Updated dependencies [b9d6a7b]
- Updated dependencies [ebe283f]
- Updated dependencies [e22db55]
- Updated dependencies [a67c59b]
- Updated dependencies [45d2f15]
- Updated dependencies [e99332e]
- Updated dependencies [1c55458]
- Updated dependencies [0b993ff]
  - @substrat-run/adapter-cloudflare@0.116.0
  - @substrat-run/control-plane-api@0.116.0
  - @substrat-run/contracts@0.116.0
  - @substrat-run/kernel@0.116.0
  - @substrat-run/connector-fortnox@0.4.18
  - @substrat-run/connector-planima@0.2.13
  - @substrat-run/connector-scrive@0.14.21

## 0.13.33

### Patch Changes

- Updated dependencies [1a6fe4d]
  - @substrat-run/contracts@0.115.0
  - @substrat-run/kernel@0.115.0
  - @substrat-run/adapter-cloudflare@0.115.0
  - @substrat-run/control-plane-api@0.115.0
  - @substrat-run/connector-fortnox@0.4.17
  - @substrat-run/connector-planima@0.2.12
  - @substrat-run/connector-scrive@0.14.20

## 0.13.32

### Patch Changes

- Updated dependencies [f58aa74]
  - @substrat-run/contracts@0.114.0
  - @substrat-run/kernel@0.114.0
  - @substrat-run/adapter-cloudflare@0.114.0
  - @substrat-run/control-plane-api@0.114.0
  - @substrat-run/connector-fortnox@0.4.16
  - @substrat-run/connector-planima@0.2.11
  - @substrat-run/connector-scrive@0.14.19

## 0.13.31

### Patch Changes

- Updated dependencies [c146761]
- Updated dependencies [c3c92e9]
- Updated dependencies [2fc7187]
- Updated dependencies [450f971]
- Updated dependencies [876b958]
- Updated dependencies [7e6f925]
  - @substrat-run/contracts@0.113.0
  - @substrat-run/kernel@0.113.0
  - @substrat-run/adapter-cloudflare@0.113.0
  - @substrat-run/control-plane-api@0.113.0
  - @substrat-run/connector-fortnox@0.4.15
  - @substrat-run/connector-planima@0.2.10
  - @substrat-run/connector-scrive@0.14.18

## 0.13.30

### Patch Changes

- c2c93b3: Fixes a prod deploy broken by templating the account ids out of the wrangler config.

  `preflight-migrations.mjs` reads the wrangler config and then shells out to `wrangler d1 execute` with the package directory as its cwd — so wrangler auto-discovers `wrangler.jsonc`, which since the previous change carries `"database_id": "${CF_D1_AUTH_DB_ID}"`. The placeholder matches no database, and the check failed with `could not read migration state`, a message that says nothing about the actual cause. It ran _before_ the generator in the deploy chain, so the resolved config did not exist yet.

  The generator now runs first and preflight reads the file it produced, passing it on to wrangler so the subprocess cannot re-discover the template. Callers whose config carries no placeholders — the dashboard — pass nothing and keep auto-discovery.

  A missing `--config` is a hard failure rather than a silent skip: the caller asked for that file, and a deploy that checked no migrations because a generated config was absent is exactly the failure this check exists to catch.

## 0.13.29

### Patch Changes

- a5d24f7: The Tier-2 drain reaches the deployment that actually holds a scope's outbox (#1334).

  The shared control plane's own `SCOPE` namespace is the module-less placeholder — a hosted scope's events live in its vertical's dispatch deployment. So a drain over the platform's own namespace, which is what binding the sink alone would have run, constructs one empty placeholder DO per active scope per tick, writes an access row for each, and ships nothing: from the lake's side, a fleet with no events.

  `CloudflareScopeHost` gains an `eventDrainDelegation` option on the model of `connectorDelegation`: when it is set, `readUndrainedEvents` and `markEventsDrained` go to the serving deployment, and the access row and the `drainEvents` admin receipt are written on the platform host either way, so an auditor cannot tell which branch served a read from the row it left (K-24). The far end is two new required members of `VerticalScopeHost` — `undrainedEventsLocal` and `markEventsDrainedLocal`, both implemented by the adapter — behind `GET /internal/undrained-events` and `POST /internal/mark-drained` on the platform-gated surface, with `VerticalClient.undrainedEvents` / `markEventsDrained` as the calls. The read is bounded at the door (a `limit` above 1000 is a 400), and the stamp carries the platform's instant through so its receipt and the rows agree.

  The control plane wires the delegation beside the connector one and binds the sink only when it can also reach a vertical: a deployment without `DISPATCH` / `PLATFORM_SECRET` keeps the drain phase skipped rather than running it over placeholders. A scope whose vertical has no serving deployment is recorded as an `event-drain` error for that scope and stepped over — silence is the failure mode this seam exists to remove, so it is not answered with "nothing".

- a5d24f7: The committed wrangler configs no longer name any account-specific id, and the control plane drains its scopes' events to Tier 2.

  This repo is public and forkable, and two kinds of value sit in a worker's bindings. A **name** — `substrat-verticals`, `substrat-scope-backups` — is portable: a fork keeping it creates its own resource under that name and works. An **opaque id** is not. A `database_id` addresses exactly one account, so a fork inherited a config pointing at somebody else's database.

  The three ids now live in `secrets/platform.<env>.env` beside the secrets, and `tools/wrangler-config.mjs` substitutes them into a gitignored `wrangler.generated.jsonc` that deploys point at. Values resolve from `process.env` first and the env file second, which is what lets one tool serve both paths — CI holds them as GitHub Actions variables, a local `cf:deploy` reads the file. The generator refuses to emit a config containing an unresolved placeholder, because a `${…}` reaching `wrangler deploy` is not an error wrangler can explain: `database_id` would simply be a string matching no database.

  `pnpm lint:wrangler-config` keeps it true, and judges shape rather than a list of known values — anything looking like a UUID or a 32-hex id fails, so pasting a _new_ id back in is caught too.

  The control plane also binds the Tier-2 event stream and passes `eventSink` to the platform sweep, so the drain phase that has been implemented on both adapters finally has somewhere to ship. Unbound it stays skipped, which keeps a self-host that ships nowhere a supported deployment.

  That binding is carried in `wrangler.deploy.json` and spliced in at a marker rather than living in the committed config, because `wrangler.jsonc` is also what the workers vitest pool parses, and the catalog pins that pool's wrangler to 4.44 — which predates the `pipelines[].stream` shape and rejects the whole config on sight. It is not only a workaround: a test plane must not hold the Tier-2 stream either, since writing into the lake that answers audit is exactly what a test deploy should not be able to do.

- Updated dependencies [c697b15]
- Updated dependencies [db6a96f]
- Updated dependencies [221f94a]
- Updated dependencies [a5d24f7]
- Updated dependencies [55d7da4]
- Updated dependencies [f4d12b7]
- Updated dependencies [d22eb68]
- Updated dependencies [5dde6a5]
  - @substrat-run/contracts@0.112.0
  - @substrat-run/kernel@0.112.0
  - @substrat-run/adapter-cloudflare@0.112.0
  - @substrat-run/control-plane-api@0.112.0
  - @substrat-run/connector-fortnox@0.4.14
  - @substrat-run/connector-planima@0.2.9
  - @substrat-run/connector-scrive@0.14.17

## 0.13.28

### Patch Changes

- Updated dependencies [f08bfc4]
- Updated dependencies [aaafae3]
- Updated dependencies [1b2506c]
- Updated dependencies [39d1236]
  - @substrat-run/contracts@0.111.0
  - @substrat-run/kernel@0.111.0
  - @substrat-run/adapter-cloudflare@0.111.0
  - @substrat-run/control-plane-api@0.111.0
  - @substrat-run/connector-fortnox@0.4.13
  - @substrat-run/connector-planima@0.2.8
  - @substrat-run/connector-scrive@0.14.16

## 0.13.27

### Patch Changes

- Updated dependencies [a195037]
- Updated dependencies [8758949]
- Updated dependencies [d05689d]
- Updated dependencies [44e13d2]
- Updated dependencies [0257dbd]
- Updated dependencies [cb88aa1]
  - @substrat-run/contracts@0.110.0
  - @substrat-run/control-plane-api@0.110.0
  - @substrat-run/kernel@0.110.0
  - @substrat-run/adapter-cloudflare@0.110.0
  - @substrat-run/connector-fortnox@0.4.12
  - @substrat-run/connector-planima@0.2.7
  - @substrat-run/connector-scrive@0.14.15

## 0.13.26

### Patch Changes

- Updated dependencies [7aa3ea5]
- Updated dependencies [6999cad]
- Updated dependencies [1e175ce]
- Updated dependencies [4fc7db2]
- Updated dependencies [bb942a5]
- Updated dependencies [00c0f8d]
- Updated dependencies [5200b90]
- Updated dependencies [62f4e87]
- Updated dependencies [c22e0f3]
  - @substrat-run/contracts@0.109.0
  - @substrat-run/kernel@0.109.0
  - @substrat-run/adapter-cloudflare@0.109.0
  - @substrat-run/control-plane-api@0.109.0
  - @substrat-run/adapter-email@0.2.1
  - @substrat-run/oidc-rp@0.9.0
  - @substrat-run/connector-fortnox@0.4.11
  - @substrat-run/connector-planima@0.2.6
  - @substrat-run/connector-scrive@0.14.14

## 0.13.25

### Patch Changes

- Updated dependencies [5e80e5f]
- Updated dependencies [719f993]
- Updated dependencies [9ee7ed7]
- Updated dependencies [aab2e11]
- Updated dependencies [0a8a3b0]
- Updated dependencies [5cf7ae4]
- Updated dependencies [44b53e4]
  - @substrat-run/kernel@0.108.0
  - @substrat-run/adapter-cloudflare@0.108.0
  - @substrat-run/control-plane-api@0.108.0
  - @substrat-run/oidc-rp@0.8.0
  - @substrat-run/contracts@0.108.0
  - @substrat-run/connector-fortnox@0.4.10
  - @substrat-run/connector-planima@0.2.5
  - @substrat-run/connector-scrive@0.14.13

## 0.13.24

### Patch Changes

- Updated dependencies [bf9490a]
- Updated dependencies [4a6c4c3]
- Updated dependencies [2ffed76]
  - @substrat-run/kernel@0.107.0
  - @substrat-run/adapter-cloudflare@0.107.0
  - @substrat-run/contracts@0.107.0
  - @substrat-run/control-plane-api@0.107.0
  - @substrat-run/oidc-rp@0.7.0
  - @substrat-run/connector-fortnox@0.4.9
  - @substrat-run/connector-planima@0.2.4
  - @substrat-run/connector-scrive@0.14.12

## 0.13.23

### Patch Changes

- Updated dependencies [2956182]
  - @substrat-run/kernel@0.106.0
  - @substrat-run/adapter-cloudflare@0.106.0
  - @substrat-run/connector-fortnox@0.4.8
  - @substrat-run/connector-planima@0.2.3
  - @substrat-run/connector-scrive@0.14.11
  - @substrat-run/control-plane-api@0.106.0
  - @substrat-run/contracts@0.106.0

## 0.13.22

### Patch Changes

- Updated dependencies [b282e1c]
- Updated dependencies [2338a8b]
- Updated dependencies [5201683]
  - @substrat-run/adapter-cloudflare@0.105.0
  - @substrat-run/kernel@0.105.0
  - @substrat-run/control-plane-api@0.105.0
  - @substrat-run/connector-fortnox@0.4.7
  - @substrat-run/connector-planima@0.2.2
  - @substrat-run/connector-scrive@0.14.10
  - @substrat-run/contracts@0.105.0

## 0.13.21

### Patch Changes

- Updated dependencies [dd999a9]
  - @substrat-run/contracts@0.104.0
  - @substrat-run/adapter-cloudflare@0.104.0
  - @substrat-run/connector-fortnox@0.4.6
  - @substrat-run/connector-scrive@0.14.9
  - @substrat-run/control-plane-api@0.104.0
  - @substrat-run/kernel@0.104.0

## 0.13.20

### Patch Changes

- Updated dependencies [0c548db]
- Updated dependencies [dc9995c]
- Updated dependencies [dcde11e]
- Updated dependencies [eebb055]
- Updated dependencies [adf6bfb]
  - @substrat-run/control-plane-api@0.103.0
  - @substrat-run/contracts@0.103.0
  - @substrat-run/kernel@0.103.0
  - @substrat-run/adapter-cloudflare@0.103.0
  - @substrat-run/connector-fortnox@0.4.5
  - @substrat-run/connector-scrive@0.14.8

## 0.13.19

### Patch Changes

- 46051ee: Connecting Fortnox from the dashboard works on the hosted platform. Every consent
  round ended in "the exchange with Fortnox failed" while the same round passed
  locally: the callback handed the connector the bare global `fetch`, the connector
  calls it as a method, and the Workers runtime refuses that (`Illegal invocation`)
  before the code exchange is ever sent — Node's fetch does not, which is why nothing
  local saw it.

  The kernel now exports `globalFetch`, the runtime's fetch as a `FetchLike` — an arrow
  over the global, so the receiver is never in play, and the one place the structural
  cast lives. Every host default (`options.fetch ?? globalFetch` in both adapters) and every
  connector handoff (the control plane's probes
  and sweep, the dashboard's consent callback) uses it, and a new `lint:bound-fetch`
  gate refuses the bare global handed on in any spelling, since no suite can reproduce
  the refusal. The custom-hostname provisioner keeps its DOM-typed `FetchFn` — a real
  `fetch` is not assignable to `FetchLike` under strict TypeScript, so an injected
  DOM-typed fetch must not need a cast there — and its default is the bound global, which
  is that type with no conversion.

- Updated dependencies [46051ee]
- Updated dependencies [e7115b2]
- Updated dependencies [3e67ebe]
- Updated dependencies [de6d680]
  - @substrat-run/kernel@0.102.0
  - @substrat-run/adapter-cloudflare@0.102.0
  - @substrat-run/control-plane-api@0.102.0
  - @substrat-run/contracts@0.102.0
  - @substrat-run/connector-fortnox@0.4.4
  - @substrat-run/connector-scrive@0.14.7

## 0.13.18

### Patch Changes

- Updated dependencies [b61c4d5]
- Updated dependencies [306b893]
  - @substrat-run/contracts@0.101.0
  - @substrat-run/kernel@0.101.0
  - @substrat-run/adapter-cloudflare@0.101.0
  - @substrat-run/control-plane-api@0.101.0
  - @substrat-run/connector-fortnox@0.4.3
  - @substrat-run/connector-scrive@0.14.6

## 0.13.17

### Patch Changes

- Updated dependencies [fcd2047]
- Updated dependencies [0cd3055]
- Updated dependencies [4b159da]
- Updated dependencies [d1a5a58]
- Updated dependencies [374ea2e]
- Updated dependencies [8912fb8]
- Updated dependencies [6b3e466]
  - @substrat-run/control-plane-api@0.100.0
  - @substrat-run/adapter-cloudflare@0.100.0
  - @substrat-run/contracts@0.100.0
  - @substrat-run/kernel@0.100.0
  - @substrat-run/connector-fortnox@0.4.2
  - @substrat-run/connector-scrive@0.14.5

## 0.13.16

### Patch Changes

- Updated dependencies [e398034]
- Updated dependencies [28a82c0]
- Updated dependencies [d124e9a]
- Updated dependencies [8e29866]
- Updated dependencies [02793d9]
  - @substrat-run/contracts@0.99.0
  - @substrat-run/control-plane-api@0.99.0
  - @substrat-run/kernel@0.99.0
  - @substrat-run/adapter-cloudflare@0.99.0
  - @substrat-run/connector-fortnox@0.4.1
  - @substrat-run/connector-scrive@0.14.4

## 0.13.15

### Patch Changes

- Updated dependencies [b5a6ca0]
  - @substrat-run/connector-fortnox@0.4.0

## 0.13.14

### Patch Changes

- Updated dependencies [05de166]
- Updated dependencies [07203fb]
- Updated dependencies [ee70af5]
  - @substrat-run/adapter-cloudflare@0.98.0
  - @substrat-run/contracts@0.98.0
  - @substrat-run/kernel@0.98.0
  - @substrat-run/control-plane-api@0.98.0
  - @substrat-run/connector-scrive@0.14.3

## 0.13.13

### Patch Changes

- Updated dependencies [9fcfebc]
- Updated dependencies [59121f6]
  - @substrat-run/contracts@0.97.0
  - @substrat-run/kernel@0.97.0
  - @substrat-run/control-plane-api@0.97.0
  - @substrat-run/connector-scrive@0.14.2
  - @substrat-run/adapter-cloudflare@0.97.0

## 0.13.12

### Patch Changes

- Updated dependencies [db5a3da]
- Updated dependencies [a4704de]
  - @substrat-run/contracts@0.96.0
  - @substrat-run/kernel@0.96.0
  - @substrat-run/adapter-cloudflare@0.96.0
  - @substrat-run/control-plane-api@0.96.0
  - @substrat-run/oidc-rp@0.6.0
  - @substrat-run/connector-scrive@0.14.1

## 0.13.11

### Patch Changes

- Updated dependencies [b5e5dcb]
- Updated dependencies [f065a84]
- Updated dependencies [7bf77df]
- Updated dependencies [50e2f81]
  - @substrat-run/connector-scrive@0.14.0
  - @substrat-run/contracts@0.95.0
  - @substrat-run/control-plane-api@0.95.0
  - @substrat-run/adapter-cloudflare@0.95.0
  - @substrat-run/kernel@0.95.0

## 0.13.10

### Patch Changes

- Updated dependencies [692cb92]
- Updated dependencies [c9f3bac]
- Updated dependencies [e6dbb7b]
- Updated dependencies [04e4d68]
- Updated dependencies [24b6855]
- Updated dependencies [568ba88]
- Updated dependencies [1fc01d3]
- Updated dependencies [35147a9]
- Updated dependencies [35147a9]
  - @substrat-run/contracts@0.94.0
  - @substrat-run/adapter-cloudflare@0.94.0
  - @substrat-run/control-plane-api@0.94.0
  - @substrat-run/kernel@0.94.0
  - @substrat-run/connector-scrive@0.13.10

## 0.13.9

### Patch Changes

- Updated dependencies [722c2cc]
- Updated dependencies [df4ffd1]
- Updated dependencies [0a536b7]
  - @substrat-run/contracts@0.93.0
  - @substrat-run/kernel@0.93.0
  - @substrat-run/adapter-cloudflare@0.93.0
  - @substrat-run/control-plane-api@0.93.0
  - @substrat-run/connector-scrive@0.13.9

## 0.13.8

### Patch Changes

- Updated dependencies [7843c4f]
  - @substrat-run/contracts@0.92.0
  - @substrat-run/adapter-cloudflare@0.92.0
  - @substrat-run/connector-scrive@0.13.8
  - @substrat-run/control-plane-api@0.92.0
  - @substrat-run/kernel@0.92.0

## 0.13.7

### Patch Changes

- Updated dependencies [75bd27c]
  - @substrat-run/control-plane-api@0.91.0
  - @substrat-run/contracts@0.91.0
  - @substrat-run/connector-scrive@0.13.7
  - @substrat-run/adapter-cloudflare@0.91.0
  - @substrat-run/kernel@0.91.0

## 0.13.6

### Patch Changes

- Updated dependencies [ec1f8e8]
- Updated dependencies [3561f7f]
  - @substrat-run/contracts@0.90.0
  - @substrat-run/kernel@0.90.0
  - @substrat-run/adapter-cloudflare@0.90.0
  - @substrat-run/connector-scrive@0.13.6
  - @substrat-run/control-plane-api@0.90.0

## 0.13.5

### Patch Changes

- Updated dependencies [c601b68]
- Updated dependencies [2352a3b]
- Updated dependencies [4f612fc]
  - @substrat-run/contracts@0.89.0
  - @substrat-run/kernel@0.89.0
  - @substrat-run/adapter-cloudflare@0.89.0
  - @substrat-run/control-plane-api@0.89.0
  - @substrat-run/connector-scrive@0.13.5

## 0.13.4

### Patch Changes

- Updated dependencies [e401927]
- Updated dependencies [04c61c1]
- Updated dependencies [d4c66ac]
- Updated dependencies [cabd449]
- Updated dependencies [6d71731]
- Updated dependencies [7cce6cd]
- Updated dependencies [1c1f23c]
- Updated dependencies [b3c362d]
  - @substrat-run/contracts@0.88.0
  - @substrat-run/kernel@0.88.0
  - @substrat-run/adapter-cloudflare@0.88.0
  - @substrat-run/control-plane-api@0.88.0
  - @substrat-run/connector-scrive@0.13.4

## 0.13.3

### Patch Changes

- Updated dependencies [b2dac1e]
  - @substrat-run/contracts@0.87.0
  - @substrat-run/connector-scrive@0.13.3
  - @substrat-run/adapter-cloudflare@0.87.0
  - @substrat-run/control-plane-api@0.87.0
  - @substrat-run/kernel@0.87.0

## 0.13.2

### Patch Changes

- Updated dependencies [257e033]
  - @substrat-run/control-plane-api@0.86.0
  - @substrat-run/contracts@0.86.0
  - @substrat-run/kernel@0.86.0
  - @substrat-run/adapter-cloudflare@0.86.0
  - @substrat-run/connector-scrive@0.13.2

## 0.13.1

### Patch Changes

- Updated dependencies [812c323]
  - @substrat-run/control-plane-api@0.85.0
  - @substrat-run/contracts@0.85.0
  - @substrat-run/kernel@0.85.0
  - @substrat-run/adapter-cloudflare@0.85.0
  - @substrat-run/connector-scrive@0.13.1

## 0.13.0

### Minor Changes

- 946dd47: A delivery refused before egress stops being captioned as the provider's refusal.

  A `connector:<provider>` dispatch crosses two authorities. On the way to the bytes it calls back
  into the VERTICAL — opening the bound attachment, invoking the return-path operation — and that
  call is checked against the connection's grants. Only once those pass does anything reach the
  provider. Both ends refuse by throwing, both landed in the same `lastError` string, and nothing
  recorded which was which.

  So the drain asked `isTerminalProviderError`, which reads a bare numeric `status` — and every
  `SubstratError` carries one from the problem catalog. A `permission denied: protocol:read` raised
  inside the vertical answered `true`, and the delivery was journaled as _"a client error the
  provider will refuse identically on retry"_. Scrive never received that request. The integration
  drawer then captioned it _"what Scrive said, in full"_, and directly above it rendered the grant
  list that did not contain `protocol:read` — both halves of the diagnosis on one screen, inches
  apart, with nothing saying one was the other's answer. The operator went to audit their Scrive
  account, pressed **Test connection** (which passes, because the credential is fine), and concluded
  the platform was broken.

  ## Terminality and attribution are different questions

  `isTerminalDispatchFailure` decides whether to retry and is deliberately blind to who refused: our
  own `validation_failed` is as final as the provider's 409, and both statuses come from the same
  structural read. `isTerminalProviderError` now answers only "may this be quoted as the provider's
  words", and one of ours never may.

  **No delivery changed its retry behaviour.** That part was never wrong, and moving it would have
  been a silent semantics change smuggled into a bug fix — a permission denial still settles terminal
  on the first attempt rather than burning a hundred drain passes. What changed is what is _said_
  about it.

  ## The attribution is a value, not a sentence

  `PlatformRequestFailure` (`origin`, `code`, `permission`) is journaled beside `lastError` in the
  scope's own spine, so no reader parses prose to learn who refused. `origin: 'unknown'` is a real
  answer — a socket that never opened is not the provider's refusal either — and NULL is a different
  fact again: nobody classified this row, rather than somebody classifying it as unattributable. The
  column is additive and nullable, so an intent settled by an older control plane reads as
  unrecorded rather than acquiring an origin nobody decided.

  ## A `ControlPlaneError` is always ours

  It is constructed in exactly one place — a call _we_ made to the vertical's `/internal` surface came
  back non-2xx — so whatever status it carries is the vertical's answer to the platform, never the
  provider's to us. This is the rule that fixes the reported failure, and it is why the correction
  lands in the control plane alone: a 403 raised by a deployment that predates this change is still
  attributed correctly, with no vertical redeploy in the path.

  The permission key is read from the structured field when it survived the hop, and recovered from
  the kernel-authored `permission denied: <key>` message when it did not — applied ONLY to a failure
  already attributed to us, so a provider echoing the phrase can never be re-read as our own refusal.
  Nothing parses prose to decide the origin.

  ## The drawer joins what it was already rendering

  A failed delivery naming a permission absent from the connection's live grants now says so where
  the failure is. When the key IS held the sentence is deliberately not written — that is a different
  bug, and guessing at it would rebuild the wall this removes. The panel-level caption no longer
  claims the provider's voice for deliveries it cannot attribute; it says less instead of guessing.

  **Permission diff:** none. No permission key, role or grant changes.

  **Migration diff:** one nullable spine column (`_substrat_platform_requests.last_failure`), added by
  the same attempt-and-tolerate `ALTER` both adapters already use for `authorization` and
  `revoked_at`. No module migration. The pending-intent read in both adapters also adopts
  `PLATFORM_REQUEST_COLUMNS`, which it had duplicated — that duplication is what the constant exists
  to prevent, and it drifted the moment a column was added.

  Closes #841 steps 1 and 2. Step 3 was declined with #726 (the repair is a reconcile, not a button)
  and step 4 shipped there as `lint:connector-grants`.

### Patch Changes

- Updated dependencies [716a9df]
- Updated dependencies [5b7fbc0]
- Updated dependencies [892d611]
- Updated dependencies [946dd47]
- Updated dependencies [fabe51d]
- Updated dependencies [7c58211]
  - @substrat-run/contracts@0.84.0
  - @substrat-run/kernel@0.84.0
  - @substrat-run/adapter-cloudflare@0.84.0
  - @substrat-run/control-plane-api@0.84.0
  - @substrat-run/connector-scrive@0.13.0

## 0.12.0

### Minor Changes

- 15df906: Updating a permission on an existing connection no longer means re-typing a working credential.

  The entry above this one closed three quarters of #726 and said plainly that this quarter was
  not built. This is that quarter.

  A connection's grants could only ever be written **alongside a credential**. Both writing doors —
  the dashboard's connect flow and the tenant relay — write the secret and then loop `grants`, so
  the remedy for "a capability is missing" was "re-submit your Scrive credential", on a rotation
  path that, done wrong, replaces a working one. And the #592 reconcile did not help, though it
  looked like it should: it gathers grants that **already exist** as directory rows and delivers
  them to scopes. It repairs a dropped _delivery_; it never creates a grant that was never made.

  So `protocol:attach` sat missing on a live connection for months (#716) with no proportionate way
  to add it — and once the read-back landed, the situation was that an operator could finally _see_
  the problem and still had only the disproportionate repair.

  ## Heal first, gather second

  `reconcileConnectionGrants` runs before the gather on both the reconcile route and
  provision-instance, so no path can forget it. A key the connector declares and the connection
  does not hold is granted **tenant-wide** — materialized per scope by the existing #592 machinery,
  so it reaches installs that do not exist yet — and the lever that applies it is the one operators
  already reach for, the idempotent re-provision. A connector that declares a new grant delivers it
  on the next reconcile.

  Best-effort by contract: healing reaches the directory, and a failure there must never take down
  the reconcile it rides on. A bad pass leaves exactly the behaviour that shipped before it existed.

  ## Why this is not the button that was declined

  The distinction is the whole reason this one is legitimate, so it is worth stating rather than
  assuming.

  A grant-only write route would let a person add an arbitrary permission to a connection from a
  console: an authority decision, taken by someone, with no tenant principal behind it — precisely
  the laundering `connections.md` §3.5.1 forbids.

  This decides nothing. It materializes a requirement the **connector declared in code**, exactly
  as a module's declared schedules are projected as `system:<moduleId>` grants at provisioning. No
  one chose it, so there is no act to attribute, and the platform actor on `grantedBy` is honest
  rather than a stand-in for a person. What a connection may do still follows from a declaration
  that lands in a diff — it simply no longer needs a credential to deliver.

  ## A floor, never a ceiling

  Declared keys are granted; nothing is ever revoked. A connection may legitimately hold more than
  its connector declares — a second connector on the same provider, a key granted for a path not
  modelled here — and a reconcile that pruned to the declaration would revoke authority nobody
  asked it to touch, on every tenant at once the day a declaration shrinks. `lint:connector-grants`
  checks that same floor against the dashboard's catalog, so the two cannot drift apart in the
  direction that matters.

  The trade that buys, stated rather than hidden: a key that stops being declared is not cleaned
  up. `protocol:read` — needed by nothing since the per-dispatch capability — stays on connections
  already granted it. Harmless, visible in the read-back, and deliberate.

  ## Verified against a real host, not a mock directory

  The load-bearing assertion is that the healed grant is **enforced**, so it is made through the
  scope's own read-back rather than the directory's list: a row nobody delivers is the #592 failure
  mode in reverse, and asserting on the list would have passed for it. Around that: the grant
  reaches a later install, a second pass changes nothing, a key the declaration does not name
  survives, a working scope-targeted grant is not shadowed by a tenant-wide twin, nothing outside
  the declaration's (tenant, vertical, provider) is touched, and a host that declares no connectors
  behaves exactly as before. The route-level test drives the whole path and checks the credential
  comes out untouched.

- ca3377d: A connection's grants become readable, and a connector's per-dispatch read stops being a standing one.

  Every other authority in this model is inspectable from where a vertical sits: the permission
  surface is diffed at promote, role tuples are readable from the scope, entitlements and identity
  links are projected and read back locally. A connection's grants were the exception — write-only
  from the deployment, readable only with staff access to the control plane — and they are the
  authority behind the one actor that is not a person.

  That blind spot has a cost on the record. `protocol:attach` was missing from a live Scrive
  connection for months, failing the sealed-copy landing into a `skipped` reason nobody reads, on
  a path whose whole purpose is to bring a legal signature home. It was found by a human reading a
  diff on an unrelated PR (#716). There was no read that could have surfaced it and no alarm that
  would have.

  ## The read

  `ScopeHost.connectionGrantsInScope(tenantId, scopeId)` answers from the scope's **own delivered
  tuples** — the rows the permission checker itself walks — so what it returns is what would
  actually be enforced there, including a scope whose delivery is behind the directory. The
  directory's view is a different fact and stays on `HostAdmin`. `conn.grants()` narrows it to one
  connection inside a dispatch, so a connector can assert its preconditions at the top of a
  delivery instead of meeting a missing grant as a refusal several calls later.

  Both tuple stores are read, and getting that wrong was the near-miss. A scope check consults
  tenant-level tuples too (rule-2 inheritance), and the two adapters split them differently: the
  pure adapter keeps tenant-wide grants in the directory, while a Cloudflare scope holds _projected_
  tenant tuples in its DO and _live_ ones in the control plane. Reading only the scope's own table
  reports a tenant-wide grant absent while it is being enforced — a read-back that disagrees with
  the checker is worse than none, because it is the read an operator would believe. The contract
  suite pins the agreement against real evaluation via the probe operation, not against the rows
  the query happened to select.

  ## The per-dispatch capability (#726 remedy B)

  The check site is entity-aware and the grant site is not. `attachments.open` asks
  `ctx.check(gate.read, { entityType, entityId })`; `connectionGrant.node` is `{ tenantId, scopeId }`
  with no entity leg, so a connection could only ever hold a permission scope-wide. The narrow
  question was being answered by the one model that could not answer it narrowly.

  And the read a signing connector makes is per-dispatch by nature. The event names one
  `documentAttachmentId`; `bindDocument` already refuses to bind an attachment owned by anything
  but the instance being signed; `openAttachment` takes an id rather than a search. So the
  authority becomes the delivery:

  > A connector dispatch may open attachments owned by the entity the delivered event names.

  Nothing new had to be invented to carry it — both facts were already kernel-stamped, and both
  adapters already tracked the delivery as ambient dispatch state (`causedBy`). The entity is
  **derived, never asserted by the caller**: what crosses the hosted `/internal` seam is an event
  id the serving deployment resolves against its own outbox. The platform runs the connector and
  can name any delivery; it cannot name an entity.

  There is no fallback to the permission check, on either a mismatch or an unresolvable id.
  "We could not resolve the delivery, so check the grant instead" is how a narrowing becomes a
  no-op — and a grant would re-widen exactly what this narrows, since `protocol:read` is not a
  keyhole: it also gates `protocol/get`, `list-templates` and `list-for-entity`, none of which a
  connector sending one named document reaches.

  `protocol:read` accordingly leaves the dashboard's Scrive catalog. There is no grant to hold, so
  there is none to miss.

  ## The declaration, and the gate that makes it load-bearing

  Three lists described one fact and nothing checked that they agreed: the connector declared what
  it needed in prose, the dashboard's catalog hardcoded what it would grant, and a vertical passed
  a third list with its own upsert. They did disagree — the catalog still read
  `['protocol:record-signature', 'protocol:attach']` after connector-scrive 0.9.0 shipped needing
  more, so no tenant connecting through the dashboard could be granted what the connector
  required, and that surfaced as an avtal failing to reach Scrive (#841).

  `SCRIVE_CONNECTION_GRANTS` puts the requirement where the knowledge is. `pnpm
lint:connector-grants` (new CI step) fails when no dashboard door can carry one. Standing grants
  only, deliberately: per-dispatch reads are authorized by the delivery now, so they belong in
  neither list; what remains is the return path, which runs top-level with no delivered event
  behind it. It checks a floor rather than an equality, so tightening a connector's needs never
  reds the repo on a stale extra.

  ## What did NOT get built, and why

  No grant-only write route — a button adding a missing grant without re-submitting a working
  credential. It is declined and recorded in `connections.md` §3.5.2: it would hand-patch drift a
  declaration should prevent, put the repair in a console nobody diffs, and ask a tenant to decide
  something that is the vertical's requirement rather than their choice. §3.5.1's law then holds by
  construction — there is no act to launder if there is no act.

  What replaces it is **not in this change**, and the doc says so rather than implying otherwise.
  The right repair is reconcile-to-target — compute the grant set from the declaration, then grant
  and revoke directory rows to match, exactly as `setEntitlementsHandler` already does for a managed
  tenant's entitlements — after which a missing grant is fixed by a push. Today the reconcile only
  delivers grants that ALREADY exist as directory rows (`listConnectionGrants`); it creates none. So
  an existing connection missing a standing grant is now _visible_ and still repairable only through
  the credential upsert. Closed here: the per-dispatch read needs no grant at all, a NEW connection
  gets what the connector declares, and a declaration no door can carry is a red.

  ## Three tests changed behaviour rather than breaking

  That change is the substance, so each was rewritten to pin the new rule from both sides rather
  than deleted:

  - The connector sends the bound document **holding no read grant at all** — and refuses an
    attachment the delivery does not name **while holding the key**.
  - The invariant those tests were really protecting — send NOTHING rather than the wrong paper —
    moves onto the failure that can still happen: a binding whose bytes are gone still
    dead-letters rather than substituting the attestation sheet.
  - The `/internal` seam test now asserts the delivery is carried through, because a dropped
    `eventId` would silently fall back to the grant check — which looks like it works, right up
    until the grant is the one that was removed.

### Patch Changes

- Updated dependencies [15df906]
- Updated dependencies [ca3377d]
  - @substrat-run/control-plane-api@0.83.0
  - @substrat-run/contracts@0.83.0
  - @substrat-run/kernel@0.83.0
  - @substrat-run/adapter-cloudflare@0.83.0
  - @substrat-run/connector-scrive@0.12.0

## 0.11.18

### Patch Changes

- Updated dependencies [885ccf8]
- Updated dependencies [31ab573]
- Updated dependencies [75925a2]
  - @substrat-run/contracts@0.82.0
  - @substrat-run/control-plane-api@0.82.0
  - @substrat-run/adapter-cloudflare@0.82.0
  - @substrat-run/connector-scrive@0.11.9
  - @substrat-run/kernel@0.82.0

## 0.11.17

### Patch Changes

- Updated dependencies [9cfb99d]
  - @substrat-run/contracts@0.81.0
  - @substrat-run/kernel@0.81.0
  - @substrat-run/adapter-cloudflare@0.81.0
  - @substrat-run/connector-scrive@0.11.8
  - @substrat-run/control-plane-api@0.81.0

## 0.11.16

### Patch Changes

- Updated dependencies [4dc28f4]
- Updated dependencies [83b0ca3]
  - @substrat-run/control-plane-api@0.80.0
  - @substrat-run/contracts@0.80.0
  - @substrat-run/connector-scrive@0.11.7
  - @substrat-run/adapter-cloudflare@0.80.0
  - @substrat-run/kernel@0.80.0

## 0.11.15

### Patch Changes

- Updated dependencies [48ddee6]
- Updated dependencies [43d67cb]
- Updated dependencies [bb32545]
- Updated dependencies [87ec6f2]
  - @substrat-run/contracts@0.79.0
  - @substrat-run/adapter-cloudflare@0.79.0
  - @substrat-run/kernel@0.79.0
  - @substrat-run/control-plane-api@0.79.0
  - @substrat-run/oidc-rp@0.5.1
  - @substrat-run/connector-scrive@0.11.6

## 0.11.14

### Patch Changes

- Updated dependencies [d3c6d31]
  - @substrat-run/contracts@0.78.0
  - @substrat-run/connector-scrive@0.11.5
  - @substrat-run/adapter-cloudflare@0.78.0
  - @substrat-run/control-plane-api@0.78.0
  - @substrat-run/kernel@0.78.0

## 0.11.13

### Patch Changes

- Updated dependencies [cbc4538]
  - @substrat-run/contracts@0.77.0
  - @substrat-run/connector-scrive@0.11.4
  - @substrat-run/adapter-cloudflare@0.77.0
  - @substrat-run/control-plane-api@0.77.0
  - @substrat-run/kernel@0.77.0

## 0.11.12

### Patch Changes

- @substrat-run/control-plane-api@0.76.0
- @substrat-run/contracts@0.76.0
- @substrat-run/kernel@0.76.0
- @substrat-run/adapter-cloudflare@0.76.0
- @substrat-run/connector-scrive@0.11.3

## 0.11.11

### Patch Changes

- Updated dependencies [89c2113]
  - @substrat-run/kernel@0.75.0
  - @substrat-run/adapter-cloudflare@0.75.0
  - @substrat-run/connector-scrive@0.11.2
  - @substrat-run/control-plane-api@0.75.0
  - @substrat-run/contracts@0.75.0

## 0.11.10

### Patch Changes

- Updated dependencies [f8bf35e]
  - @substrat-run/contracts@0.74.0
  - @substrat-run/connector-scrive@0.11.1
  - @substrat-run/adapter-cloudflare@0.74.0
  - @substrat-run/control-plane-api@0.74.0
  - @substrat-run/kernel@0.74.0

## 0.11.9

### Patch Changes

- Updated dependencies [3b8533d]
  - @substrat-run/contracts@0.73.0
  - @substrat-run/connector-scrive@0.11.0
  - @substrat-run/adapter-cloudflare@0.73.0
  - @substrat-run/control-plane-api@0.73.0
  - @substrat-run/kernel@0.73.0

## 0.11.8

### Patch Changes

- Updated dependencies [f869541]
- Updated dependencies [f869541]
- Updated dependencies [19fb697]
- Updated dependencies [f869541]
- Updated dependencies [717600e]
- Updated dependencies [46b1cac]
- Updated dependencies [9208b4e]
  - @substrat-run/kernel@0.72.0
  - @substrat-run/adapter-cloudflare@0.72.0
  - @substrat-run/contracts@0.72.0
  - @substrat-run/control-plane-api@0.72.0
  - @substrat-run/connector-scrive@0.10.0

## 0.11.7

### Patch Changes

- Updated dependencies [ce44df8]
- Updated dependencies [ce44df8]
  - @substrat-run/contracts@0.71.0
  - @substrat-run/connector-scrive@0.9.3
  - @substrat-run/adapter-cloudflare@0.71.0
  - @substrat-run/control-plane-api@0.71.0
  - @substrat-run/kernel@0.71.0

## 0.11.6

### Patch Changes

- Updated dependencies [9bb7975]
  - @substrat-run/contracts@0.70.0
  - @substrat-run/connector-scrive@0.9.2
  - @substrat-run/adapter-cloudflare@0.70.0
  - @substrat-run/control-plane-api@0.70.0
  - @substrat-run/kernel@0.70.0

## 0.11.5

### Patch Changes

- Updated dependencies [17a82ec]
  - @substrat-run/contracts@0.69.0
  - @substrat-run/connector-scrive@0.9.1
  - @substrat-run/adapter-cloudflare@0.69.0
  - @substrat-run/control-plane-api@0.69.0
  - @substrat-run/kernel@0.69.0

## 0.11.4

### Patch Changes

- Updated dependencies [60789c8]
- Updated dependencies [aaf41b8]
- Updated dependencies [a05cd4d]
- Updated dependencies [b9dbda9]
- Updated dependencies [4eb532b]
  - @substrat-run/contracts@0.68.0
  - @substrat-run/kernel@0.68.0
  - @substrat-run/adapter-cloudflare@0.68.0
  - @substrat-run/control-plane-api@0.68.0
  - @substrat-run/connector-scrive@0.9.0

## 0.11.3

### Patch Changes

- Updated dependencies [5601fa9]
- Updated dependencies [81a8c62]
- Updated dependencies [746a885]
- Updated dependencies [c8f665c]
- Updated dependencies [ee95fd6]
  - @substrat-run/contracts@0.67.0
  - @substrat-run/connector-scrive@0.8.2
  - @substrat-run/kernel@0.67.0
  - @substrat-run/adapter-cloudflare@0.67.0
  - @substrat-run/control-plane-api@0.67.0

## 0.11.2

### Patch Changes

- Updated dependencies [954668b]
- Updated dependencies [2d0a2d0]
  - @substrat-run/kernel@0.66.0
  - @substrat-run/adapter-cloudflare@0.66.0
  - @substrat-run/connector-scrive@0.8.1
  - @substrat-run/control-plane-api@0.66.0
  - @substrat-run/contracts@0.66.0

## 0.11.1

### Patch Changes

- Updated dependencies [edd764c]
  - @substrat-run/connector-scrive@0.8.0

## 0.11.0

### Minor Changes

- f151676: feat: the `builder` entitlement gates the studio + the console Members view

  Granting someone the builder studio no longer means granting them the control
  plane — and access follows the team, not an email list. The studio's gate is
  now: platform staff OR membership in a tenant holding the `builder`
  entitlement (granted per tenant in the console like any SKU; expiry applied at
  read, so a lapsed trial closes the studio). The CP's identity-tenants lookup
  returns each membership flagged with the entitlement; the studio resolves
  teams once per request, dispatches only into usable ones, and serves a proper
  HTML denied page for browsers (JSON for API callers) with a federated
  switch-account link. The studio-wide `/api/usage` rollup becomes staff-only
  (it is cross-team until metering is per-team) and the SPA hides the Usage tab
  for non-staff via a new `staff` flag on `/api/me`.

  The console's "Members" nav item graduates from Planned to a real view: the
  staff roster with grant/revoke/re-grant over new staff-gated `/api/members*`
  routes on the CP worker. Grants record the acting staff member (`added_by`,
  CP migration 0003); a re-granted staff member keeps their actor so admin-log
  history stays attributed; revoking the last active staff member is refused.
  Design record: builder-studio.md §15.

## 0.10.0

### Minor Changes

- 2d8568f: feat(builder): team-scoped studio — slug URLs, team picker, per-team DOs

  The hosted studio partitions by team (= tenant, dashboard-teams.md). The URL's
  first segment is the team slug (`builder.substrat.net/<team-slug>`, the
  dashboard's scheme verbatim); every API call names its team via
  `x-substrat-tenant`; and each team gets its own BuilderAgent DO
  (`idFromName(tenantId)`), so projects, history, and names partition by tenant.
  Membership is resolved from the shared control plane's identity directory via a
  new service-token-gated `POST /internal/builder/identity-tenants` over a
  service binding. The staff roster remains as an AND-gate until the builder
  entitlement flag exists on plans; the pre-teams shared `'studio'` instance is
  deliberately abandoned, not migrated. Design record: builder-studio.md §14.

## 0.9.3

### Patch Changes

- Updated dependencies [daae585]
  - @substrat-run/contracts@0.65.0
  - @substrat-run/connector-scrive@0.7.1
  - @substrat-run/adapter-cloudflare@0.65.0
  - @substrat-run/control-plane-api@0.65.0
  - @substrat-run/kernel@0.65.0

## 0.9.2

### Patch Changes

- Updated dependencies [c19e371]
- Updated dependencies [6ac51d1]
- Updated dependencies [6ac51d1]
- Updated dependencies [181e69b]
  - @substrat-run/contracts@0.64.0
  - @substrat-run/kernel@0.64.0
  - @substrat-run/adapter-cloudflare@0.64.0
  - @substrat-run/control-plane-api@0.64.0
  - @substrat-run/connector-scrive@0.7.0
  - @substrat-run/oidc-rp@0.5.0

## 0.9.1

### Patch Changes

- Updated dependencies [5e71e1c]
  - @substrat-run/kernel@0.63.0
  - @substrat-run/adapter-cloudflare@0.63.0
  - @substrat-run/control-plane-api@0.63.0
  - @substrat-run/connector-scrive@0.6.1
  - @substrat-run/contracts@0.63.0

## 0.9.0

### Minor Changes

- 39807d7: feat: connecting an integration means verified, not stored — and every probe names the provider environment it asked

  **The write path was still claiming more than it knew.** Upserting a credential wrote the row and
  reported success; the console said "Connected", which was a statement about our own database. The
  first evidence the provider disagreed arrived on the next dispatch or sweep — after a signature
  request had already failed.

  The relay now checks the candidate credential with the provider _before_ any write:

  - **Refused** (the provider answers 401/403) → `422`, and nothing is stored. The order is the
    whole point on a rotation: writing first would replace a working credential with a broken one.
    The provider's own message rides the response, so the connect dialog keeps what was typed and
    says what is wrong instead of "couldn't save".
  - **Unreachable** (timeout, 5xx, DNS) → stored, reported unverified. Deliberately _not_ a refusal:
    rejecting during a provider outage would make it look like every tenant's keys had gone bad, and
    would block the rotation someone is attempting because things are broken. `ConnectionProbe.refused`
    is what separates a provider speaking about the credential from a provider that did not answer.
  - **Accepted** → stored, and the successful pre-flight is recorded as health, so a just-verified
    connection reads "last used just now" rather than "connected, not used yet" — the same empty
    claim in different words.

  Both write paths get the gate: the dashboard's connect and a vertical's own admin screen through
  `/internal/connections/upsert`. A provider with no candidate probe registered behaves exactly as
  before — the check is available, never assumed.

  `probeScriveSecret` tests a secret that is not stored yet (no connection opened, no health written
  against the live one), and `ScriveApiError` carries the HTTP status so a 401 is _classified_ rather
  than inferred from a message string.

  **Every probe also names the environment it asked.** A production credential sent to Scrive's
  testbed returns 401 — byte-for-byte what a mistyped key returns — so a verify result that does not
  say which Scrive it called sends an operator to check the wrong thing. It is now the first fact on
  both the success and the failure answer: `production (scrive.com)`, `testbed (api-testbed.scrive.com)`,
  or the bare host.

### Patch Changes

- f136a6d: fix: the deployed control plane was talking to Scrive's TESTBED — set `SCRIVE_BASE_URL` explicitly in both environments

  `SCRIVE_BASE_URL` was set nowhere: not in `wrangler.jsonc`, not in the platform secrets. So the
  connector fell back to its own default, `https://api-testbed.scrive.com`, in production. A tenant
  connecting a real Scrive credential got a 401 from the testbed — and a 401 is exactly what a
  mistyped key looks like, so the failure pointed at the customer instead of at the config.

  Both environments now state it: production `https://scrive.com` (the API lives under `/api/v2` on
  the main host — `api.scrive.com`, which an old comment in `worker.ts` recommended, has no DNS
  record at all), TEST `https://api-testbed.scrive.com`. Stated rather than defaulted, because an
  unset var here does not mean "unconfigured", it means "silently pointed at the wrong provider".

  Requires a control-plane deploy to take effect.

- Updated dependencies [39807d7]
  - @substrat-run/contracts@0.62.0
  - @substrat-run/connector-scrive@0.6.0
  - @substrat-run/control-plane-api@0.62.0
  - @substrat-run/adapter-cloudflare@0.62.0
  - @substrat-run/kernel@0.62.0

## 0.8.0

### Minor Changes

- ee491fc: feat: the Integrations detail actually tells you something — which credential is loaded, and the provider's own archive (not just what we sent)

  Three gaps left by #605's first pass, all found by using the screen:

  **"Manage" opened an empty form.** On the account-level Integrations page, a connected provider's
  primary button still went to the connect dialog with four blank fields — which reads as "your
  credentials are gone". It now opens the detail; rotating is one click further in, where replacing
  a credential belongs.

  **Nothing showed which credential was loaded.** The store's write-only rule is right, but with no
  view at all "connected" and "connected with a mistyped token" looked identical, and the only
  repair on offer was to paste all four fields again blind. `GET /tenants/:t/connections/:id/credential`
  now answers a reduced view, produced by the connector — the only party that knows which of its
  fields are identifiers (Scrive's own UI calls two of the four "credentials identifier") and which
  are secrets. Identifiers come back whole; secrets come back as a bullet run plus their last four
  characters, and anything shorter than eight characters is masked entirely rather than mostly
  revealed. Enough to tell two credentials apart by eye, never enough to sign a request. There is
  still no reveal and no edit-in-place: replacing a credential is rotation.

  **Activity only showed our own dispatches.** The ledger is complete for what this platform sent
  and blind to everything else in the provider account — including documents someone created in
  Scrive's own UI, and anything sent before the connection existed. `GET …/activity?source=provider`
  lists the provider's archive instead, marking which rows came from this app (via the
  `substrat_instance` tag the connector already sets). Neither view is a superset of the other, so
  `source` travels in the answer, and the detail view offers both. Unlike the ledger read, the
  provider read refuses rather than degrading on a provider failure: an empty list would read as
  "the account is empty", which is a lie an operator would act on.

  The honesty banner and page subtitle now say what is actually true about what a console can see.

### Patch Changes

- Updated dependencies [ee491fc]
  - @substrat-run/contracts@0.61.0
  - @substrat-run/connector-scrive@0.5.0
  - @substrat-run/control-plane-api@0.61.0
  - @substrat-run/adapter-cloudflare@0.61.0
  - @substrat-run/kernel@0.61.0

## 0.7.0

### Minor Changes

- 92e9e03: feat: an integration becomes something you can interrogate — verify a credential against the provider, and read what the connection has actually done

  Connecting Scrive was a leap of faith. The stored credential was never checked (a typo surfaced
  days later as a failed signing dispatch), and afterwards the only trace of an outbound call was
  health — one line, last-write-wins — because `openConnection` is deliberately unaudited: a row
  per outbound HTTP call would drown the log that matters. Everything else lived in the platform
  worker's logs, which a tenant cannot see.

  Two provider-agnostic reads close that. `POST /tenants/:t/connections/:id/verify` asks the
  provider to accept the credential right now and answers whose account it is; a refused key is a
  `200 { ok: false, error }` carrying the provider's own words, because "this feature is disabled"
  and "invalid credentials" send an operator to different places. `GET …/activity` serves the
  connector's dispatch ledger — the only durable record that a call ever happened — with `?live=1`
  joining the provider's current state, and a `live` flag so a console never presents the platform's
  record as the provider's truth.

  Both dispatch through host-injected `connectionInspectors`, keyed by provider (the `sweepers`
  idiom), so `control-plane-api` still imports no connector and an unwired provider 501s honestly.
  The activity view is the connector's own **projection**, never a raw ledger row: Scrive's rows
  carry the callback capability token, so redaction is structural rather than remembered.

  The Scrive connector gains `getProfile` and `listDocuments` (both verified against the live
  testbed — `/api/v2/getprofile`, not `/api/v2/user/getprofile`), `probeScriveConnection`, and
  `scriveConnectionActivity`. The dashboard's Integrations surfaces get a Details view: health,
  the live grants the connection holds (the readable blast radius), the activity list, and a
  Test connection action. Verifying is itself a use, so it refreshes health too.

### Patch Changes

- Updated dependencies [92e9e03]
- Updated dependencies [3ee5903]
  - @substrat-run/contracts@0.60.0
  - @substrat-run/connector-scrive@0.4.0
  - @substrat-run/control-plane-api@0.60.0
  - @substrat-run/adapter-cloudflare@0.60.0
  - @substrat-run/kernel@0.60.0

## 0.6.1

### Patch Changes

- 1fab6f7: fix: serve-in-place recovers missing asset bytes from the archive script — promoting an asset-carrying version works (closes #578)

  The byteless re-serve at promote bet on the runtime's asset store being deduped
  namespace-wide; it dedupes PER SCRIPT, so the stable serving script's upload
  session reported every hash missing that the push had just uploaded to the
  version's archive script — and every promote of an asset-carrying version 502'd
  at the "no bytes" guard, with a remedy (re-push) that could never reach the
  stable script's store. A vertical that adopted #340 native assets could never
  promote again.

  The fix is #578's option 1, symmetric with #286 module recovery: the archive
  script is the bundle store for assets exactly as for modules.

  - `uploadAssets` (wfp.ts) takes an optional `recoverContent` hook: when a bucket
    wants a hash the upload carries no bytes for, the bytes are fetched back on
    demand and verified against the manifest's content-address before uploading
    under it (D-44: what is trusted is the bytes; what is verified is the key) —
    the fetch is only paid when per-script dedupe actually misses.
  - `createControlPlaneApi` gains the host-injected `fetchVerticalAsset` seam (the
    asset twin of `fetchVerticalModules`); `serveVersionInPlace` binds it to the
    promoted version's archive ref.
  - The control-plane worker implements the seam over the `DISPATCH` binding —
    assets are served by the runtime's edge without invoking the worker, so a
    plain dispatch fetch of the path returns the bytes (redirects from
    `html_handling` followed by hand, against the same script).
  - The "no bytes" refusal now says what recovery attempted and keeps the re-push
    remedy only because it is now real: a fresh push mints a fresh archive script
    the next promote recovers from.

- Updated dependencies [1fab6f7]
- Updated dependencies [eda5d01]
  - @substrat-run/control-plane-api@0.59.0
  - @substrat-run/contracts@0.59.0
  - @substrat-run/kernel@0.59.0
  - @substrat-run/adapter-cloudflare@0.59.0
  - @substrat-run/connector-scrive@0.3.3

## 0.6.0

### Minor Changes

- daab0d5: feat(control-plane): the connection relay — a tenant admin connects a provider from the vertical's own UI

  `POST /internal/connections/upsert` (connections.md §3.5.2), mirroring the email relay
  (#303): a hosted CP-less vertical permission-checks the act with its own `ctx.check`,
  returns the pasted credential as a harness-side effect, and the harness POSTs it to the
  control plane, which re-derives the vertical from its own scope record (the shared
  `PLATFORM_SECRET` never says which vertical), seals the secret with the platform's
  `SecretBox`, and applies any requested `grantToConnection` grants on the calling scope.
  Upserts are keyed (tenant, vertical, provider, externalAccountRef): a live connection is
  rotated **in place**, so the connection id — and every grant tuple keyed on it — survives
  rotation, making credential rotation self-serve. Attribution follows §3.5.1 on both paths:
  `createdBy` on create, and a new additive `opts.rotatedBy` on
  `HostAdmin.updateConnectionSecret` that lands in the audit metadata on rotate — the tenant
  principal, never laundered into the platform actor. New contracts:
  `connectionRelayRequest` / `connectionRelayResult`; new export
  `relayConnectionUpsert` from `@substrat-run/control-plane-api`.

### Patch Changes

- Updated dependencies [daab0d5]
- Updated dependencies [778f48a]
  - @substrat-run/contracts@0.58.0
  - @substrat-run/kernel@0.58.0
  - @substrat-run/adapter-cloudflare@0.58.0
  - @substrat-run/control-plane-api@0.58.0
  - @substrat-run/connector-scrive@0.3.2

## 0.5.32

### Patch Changes

- Updated dependencies [c9911ea]
  - @substrat-run/contracts@0.57.0
  - @substrat-run/connector-scrive@0.3.1
  - @substrat-run/adapter-cloudflare@0.57.0
  - @substrat-run/control-plane-api@0.57.0
  - @substrat-run/kernel@0.57.0

## 0.5.31

### Patch Changes

- 4eb90ca: feat: outbound connector dispatch rides platform-requests — a CP-less vertical's connector runs end to end (#574 phase 3, closes #574)

  Phases 1 and 2 gave a hosted vertical the platform-run sweep and the
  platform-terminated webhook ingress; outbound dispatch still ran nowhere — a
  connector registered on a CP-less host would throw into dead-letters, because
  the connection directory, the sealed credential, and sanctioned egress are all
  platform-side. This closes the loop:

  - **The vertical half** (`adapter-cloudflare`): on a CP-less host, `drainDue`
    routes each connector delivery onto the platform-requests surface instead of
    running the handler. A new ScopeDO verb enqueues the `connector:<provider>`
    intent (the kernel-stamped event embedded fat, `executorId` for attribution)
    and journals the delivery as routed in one atomic step, so a crash can never
    re-route or lose one; backpressure refuses before any write and the delivery
    retries on its own backoff. The inline drain reports routed deliveries
    through `onPlatformRequests`, so the response carries the router-kick header
    and dispatch latency collapses from sweep-cadence to seconds.
  - **The platform half**: `ScopeHost` gains `dispatchConnector` (both adapters)
    — execute ONE routed delivery with this host's directory, credential, and
    egress, no journal (the intent row is the journal). `control-plane-api` adds
    `connectorDispatchHandler`, which parses the routed payload, refuses an event
    whose kernel stamps disagree with the drained scope (terminal), and runs the
    connector; a throw settles `pending` and retries under the attempt ceiling.
  - **Contracts**: `connectorDispatchKind(provider)` / `connectorDispatchPayload`
    — the shared vocabulary between the routing host and the drain.
  - **Kernel**: `ConnectorOptions.provider` (defaults to the registration id) and
    `ExecutorDrainReport.routedToPlatform`.
  - **The control plane** registers `connector:scrive` in its drain-handler map,
    running the SAME `scriveConnector` closure a self-host registers — with the
    callback URL now minted as `PLATFORM_CP_URL` + `scriveCallbackPath(ref)`, so
    the capability URL terminates on the phase-2 ingress.
  - **Meridian's CF worker** registers the connector (routing needs the
    registration; the handler never runs there) and flags
    `x-substrat-platform-request` on invokes that enqueued intents.

  Self-host (node/SQLite) keeps its in-process wiring untouched; the connector
  itself does not fork.

- 1fa4bd0: feat: the connector write-back seam — the platform runs the connector pass for CP-less verticals (#574 phase 1)

  A CP-less dispatch vertical cannot run a connector: the connection directory and
  its sealed secrets live platform-side, and a pushed script must never hold them.
  This lands the approved shape's first phase — the shared control plane runs the
  connector pass FOR dispatch verticals, and the vertical opens one narrow
  write-back door:

  - `vertical-host` mounts three platform-secret-gated verbs:
    `/internal/connector-invoke` (one operation, invoked as the connection),
    `/internal/connector-attachment` (the multipart bytes leg), and
    `/internal/connector-grant` (delivery of the scope-local `connection:<id>`
    grant tuple). Authorization happens in the scope's own DO against that
    delivered tuple — the platform cannot skip the permission check.
  - `CloudflareScopeHost` gains the far-end local methods
    (`connectorInvokeLocal` / `connectorAttachmentUploadLocal` /
    `connectorGrantLocal`) and a `connectorDelegation` option for the platform
    end: with it set, `getConnectorScope().invoke`, `getConnectorAttachments()`
    upload, and scope-level `grantToConnection` ride the delegation to the
    deployment actually serving the scope instead of touching the control plane's
    own module-less scope namespace. Directory gates (live connection,
    tenant/vertical match) still run platform-side before every delegated call.
  - `VerticalClient` speaks the three verbs (`connectorInvoke`,
    `connectorUploadAttachment`, `connectorGrant`).
  - The control plane wires the delegation into its host, seals/opens connection
    credentials with a new `SECRET_BOX_KEY` secret (base64 of 32 bytes, the
    dashboard's exact convention; canonical name `CP_SECRET_BOX_KEY` in
    secrets.mjs), and registers the Scrive sweeper on its scheduled
    `runPlatformSweep` pass — the poll floor now covers hosted verticals'
    connections. `SCRIVE_BASE_URL` selects the provider environment (default:
    testbed).

  Phase 2 (webhook ingress terminating on the platform) and phase 3 (outbound
  dispatch riding platform-requests) follow.

- e6bc94d: feat: the Scrive webhook ingress terminates on the platform (#574 phase 2, #96)

  For a CP-less dispatch vertical the callback capability URL has nowhere to land:
  the dispatch ledger the token verifies against lives in the control plane's
  directory, out of any pushed script's reach — PR #573 deliberately stopped short
  of mounting the ingress there. Phase 2 puts the door where the ledger is:

  - The CP worker mounts `SCRIVE_CALLBACK_ROUTE`
    (`/hooks/scrive/:connectionId/:instanceId/:token`). Unauthenticated by design —
    Scrive signs nothing, so the per-dispatch minted token is the entire
    authentication, compared in constant time against the ControlPlaneDO-held
    ledger row.
  - On a match the same `reconcileScriveDispatch` the sweep runs re-reads the
    provider's truth (the callback body is never read, let alone trusted) and
    records it back through the vertical's `/internal/connector-*` surface — the
    phase-1 write-back seam. Push collapses the poll floor's latency; it never
    replaces it.
  - Every rejection is one uniform 404 with the reason only logged, so the
    response is no oracle for probing which instances exist, and nothing short of
    a verified token causes provider egress. A post-verification failure answers
    500 so Scrive retries.

  Phase 3 (outbound dispatch via platform-requests) closes #574.

- Updated dependencies [4eb90ca]
- Updated dependencies [1fa4bd0]
- Updated dependencies [b8bdb9d]
- Updated dependencies [336352b]
- Updated dependencies [c1faa15]
  - @substrat-run/contracts@0.56.0
  - @substrat-run/kernel@0.56.0
  - @substrat-run/adapter-cloudflare@0.56.0
  - @substrat-run/control-plane-api@0.56.0
  - @substrat-run/connector-scrive@0.3.0

## 0.5.30

### Patch Changes

- Updated dependencies [8cd5039]
- Updated dependencies [512822b]
  - @substrat-run/control-plane-api@0.55.0
  - @substrat-run/contracts@0.55.0
  - @substrat-run/kernel@0.55.0
  - @substrat-run/adapter-cloudflare@0.55.0

## 0.5.29

### Patch Changes

- a16a3d4: fix(vertical-host,control-plane): a platform fault answers 502, and the control plane keeps its own logs (#559)

  The `/internal/*` error envelope defaulted every unrecognized throw to 400 — so a
  Cloudflare DO SQLite storage fault (`internal error; reference = <id>`) crossed the
  control plane's verbatim passthrough and reached CI dressed as "you sent a bad
  request", unresolvable by anyone but Cloudflare support and invisible to every
  retry convention that (correctly) refuses to retry a 4xx. The envelope now
  recognizes infrastructure-fault shapes — workerd's `retryable`/`overloaded` flags,
  the redacted DO SQLite message, DO resets — answers 502 with the message intact,
  and logs `vertical-host.platform-fault` structured so the vertical's observability
  keeps stage + reference queryable. App errors that merely mention "internal error"
  mid-sentence stay 400; explicit HTTPException statuses stay authoritative.

  The control-plane worker also gains `observability: enabled` (prod and env.test):
  its own `deploy.upload.failed` / `control-plane.unhandled` diagnostics previously
  existed only in a live `wrangler tail`.

- Updated dependencies [b387919]
- Updated dependencies [6ecb3c9]
- Updated dependencies [fa81319]
  - @substrat-run/contracts@0.54.0
  - @substrat-run/kernel@0.54.0
  - @substrat-run/adapter-cloudflare@0.54.0
  - @substrat-run/control-plane-api@0.54.0

## 0.5.28

### Patch Changes

- Updated dependencies [0148b77]
- Updated dependencies [88e2efa]
  - @substrat-run/control-plane-api@0.53.0
  - @substrat-run/adapter-cloudflare@0.53.0
  - @substrat-run/contracts@0.53.0
  - @substrat-run/kernel@0.53.0

## 0.5.27

### Patch Changes

- Updated dependencies [0e45268]
  - @substrat-run/contracts@0.52.0
  - @substrat-run/adapter-cloudflare@0.52.0
  - @substrat-run/control-plane-api@0.52.0
  - @substrat-run/kernel@0.52.0

## 0.5.26

### Patch Changes

- Updated dependencies [9f28da1]
  - @substrat-run/control-plane-api@0.51.0
  - @substrat-run/contracts@0.51.0
  - @substrat-run/kernel@0.51.0
  - @substrat-run/adapter-cloudflare@0.51.0

## 0.5.25

### Patch Changes

- Updated dependencies [fa85dd8]
- Updated dependencies [0061325]
- Updated dependencies [5063d1c]
- Updated dependencies [d7d8fa9]
  - @substrat-run/control-plane-api@0.50.0
  - @substrat-run/adapter-cloudflare@0.50.0
  - @substrat-run/contracts@0.50.0
  - @substrat-run/kernel@0.50.0

## 0.5.24

### Patch Changes

- Updated dependencies [5ad59c5]
- Updated dependencies [a13c8fb]
- Updated dependencies [00ff102]
- Updated dependencies [f11a961]
- Updated dependencies [9c7987b]
  - @substrat-run/control-plane-api@0.49.0
  - @substrat-run/contracts@0.49.0
  - @substrat-run/adapter-cloudflare@0.49.0
  - @substrat-run/kernel@0.49.0

## 0.5.23

### Patch Changes

- Updated dependencies [791e4fd]
  - @substrat-run/contracts@0.48.0
  - @substrat-run/kernel@0.48.0
  - @substrat-run/adapter-cloudflare@0.48.0
  - @substrat-run/control-plane-api@0.48.0

## 0.5.22

### Patch Changes

- Updated dependencies [6a7b4a8]
- Updated dependencies [a90dec0]
- Updated dependencies [0e48b8f]
- Updated dependencies [3fcf34b]
  - @substrat-run/kernel@0.47.0
  - @substrat-run/adapter-cloudflare@0.47.0
  - @substrat-run/control-plane-api@0.47.0
  - @substrat-run/contracts@0.47.0
  - @substrat-run/adapter-email@0.2.0

## 0.5.21

### Patch Changes

- Updated dependencies [b94f735]
  - @substrat-run/control-plane-api@0.46.0
  - @substrat-run/contracts@0.46.0
  - @substrat-run/kernel@0.46.0
  - @substrat-run/adapter-cloudflare@0.46.0

## 0.5.20

### Patch Changes

- Updated dependencies [846af24]
  - @substrat-run/contracts@0.45.0
  - @substrat-run/adapter-cloudflare@0.45.0
  - @substrat-run/control-plane-api@0.45.0
  - @substrat-run/kernel@0.45.0

## 0.5.19

### Patch Changes

- Updated dependencies [3246681]
  - @substrat-run/kernel@0.44.0
  - @substrat-run/adapter-cloudflare@0.44.0
  - @substrat-run/control-plane-api@0.44.0
  - @substrat-run/contracts@0.44.0

## 0.5.18

### Patch Changes

- 0d802b7: The test control plane never drained platform-intents. Wrangler does not carry
  the top-level `triggers` into a named environment, so `substrat-control-plane-test`
  (deployed by CI on every green push to main) shipped with NO cron — its scheduled
  pass, and with it the platform-intent drain, never ran. A `provision-tenant` intent
  enqueued against a test-hosted scope sat `pending, attempts=0` forever (#444). Add the
  same `*/15` `triggers` block to `env.test` that prod already carries. Separately, the
  scheduled pass now logs `platformRequests` totals whenever there is drain activity
  (drained/failed/still-pending), so a drain that silently never converges leaves a trace
  in the tail instead of being invisible.

## 0.5.17

### Patch Changes

- Updated dependencies [d3c0b16]
  - @substrat-run/adapter-cloudflare@0.43.0
  - @substrat-run/contracts@0.43.0
  - @substrat-run/kernel@0.43.0
  - @substrat-run/control-plane-api@0.43.0

## 0.5.16

### Patch Changes

- Updated dependencies [b0355b4]
- Updated dependencies [b0355b4]
  - @substrat-run/kernel@0.42.0
  - @substrat-run/adapter-cloudflare@0.42.0
  - @substrat-run/control-plane-api@0.42.0
  - @substrat-run/contracts@0.42.0

## 0.5.15

### Patch Changes

- Updated dependencies [653a592]
- Updated dependencies [e9c7bd0]
- Updated dependencies [e3cd3cd]
- Updated dependencies [1f51134]
- Updated dependencies [d222905]
  - @substrat-run/control-plane-api@0.41.0
  - @substrat-run/adapter-cloudflare@0.41.0
  - @substrat-run/contracts@0.41.0
  - @substrat-run/kernel@0.41.0

## 0.5.14

### Patch Changes

- Updated dependencies [3a0eaa4]
- Updated dependencies [d96269e]
- Updated dependencies [3c77f64]
- Updated dependencies [d59a515]
- Updated dependencies [b82d40f]
  - @substrat-run/adapter-cloudflare@0.40.0
  - @substrat-run/kernel@0.40.0
  - @substrat-run/contracts@0.40.0
  - @substrat-run/control-plane-api@0.40.0

## 0.5.13

### Patch Changes

- Updated dependencies [3cf4e3b]
  - @substrat-run/contracts@0.39.0
  - @substrat-run/adapter-cloudflare@0.39.0
  - @substrat-run/control-plane-api@0.39.0
  - @substrat-run/kernel@0.39.0

## 0.5.12

### Patch Changes

- Updated dependencies [5afb162]
  - @substrat-run/contracts@0.38.0
  - @substrat-run/kernel@0.38.0
  - @substrat-run/adapter-cloudflare@0.38.0
  - @substrat-run/control-plane-api@0.38.0

## 0.5.11

### Patch Changes

- Updated dependencies [705b806]
- Updated dependencies [8869413]
  - @substrat-run/control-plane-api@0.37.0
  - @substrat-run/contracts@0.37.0
  - @substrat-run/kernel@0.37.0
  - @substrat-run/adapter-cloudflare@0.37.0

## 0.5.10

### Patch Changes

- Updated dependencies [20343bb]
- Updated dependencies [c8c0624]
  - @substrat-run/control-plane-api@0.36.0
  - @substrat-run/contracts@0.36.0
  - @substrat-run/kernel@0.36.0
  - @substrat-run/adapter-cloudflare@0.36.0

## 0.5.9

### Patch Changes

- Updated dependencies [c200778]
- Updated dependencies [17eec41]
  - @substrat-run/control-plane-api@0.35.0
  - @substrat-run/contracts@0.35.0
  - @substrat-run/adapter-cloudflare@0.35.0
  - @substrat-run/kernel@0.35.0

## 0.5.8

### Patch Changes

- Updated dependencies [ab637f0]
  - @substrat-run/contracts@0.34.0
  - @substrat-run/kernel@0.34.0
  - @substrat-run/adapter-cloudflare@0.34.0
  - @substrat-run/control-plane-api@0.34.0

## 0.5.7

### Patch Changes

- Updated dependencies [0b9220e]
- Updated dependencies [6d3429e]
  - @substrat-run/control-plane-api@0.33.0
  - @substrat-run/contracts@0.33.0
  - @substrat-run/kernel@0.33.0
  - @substrat-run/adapter-cloudflare@0.33.0

## 0.5.6

### Patch Changes

- Updated dependencies [c0b3464]
- Updated dependencies [99af6b6]
- Updated dependencies [070f4dc]
  - @substrat-run/control-plane-api@0.32.0
  - @substrat-run/contracts@0.32.0
  - @substrat-run/kernel@0.32.0
  - @substrat-run/adapter-cloudflare@0.32.0

## 0.5.5

### Patch Changes

- fbf0704: Multi-scope Manyfold: archive a site.

  Rounds out scope management (create + switch were already there) with **archive**, reusing the
  platform-intent mechanism — archiving a scope is a platform action the sandbox-clean vertical can't
  do itself, so it's another intent kind:

  - **contracts:** `archive-scope` kind + `archiveScopePayload` (`{ scopeId }`).
  - **control-plane-api:** `archiveScopeHandler` — the drained scope proves the tenant; the target
    must be under that same tenant and run the same vertical (verified against the directory), then
    `host.admin.archiveScope`. Idempotent (an already-archived/absent target is a no-op success).
  - **control-plane worker:** registers `archive-scope` alongside `provision-sibling` in the drain.
  - **vertical-auth:** `IdentityDO.forgetSite` drops a site from the per-tenant registry.
  - **Manyfold:** a `manyfold/archive-site` op (`content:manage-sites` — no new permission) enqueues
    the intent; `POST /api/sites/:slug/archive` runs it as the caller, then optimistically drops the
    site from the registry so the switcher updates immediately.
  - **Manyfold app:** an admin-only **Archive** control next to the switcher (shown only when the
    tenant has more than one site); it archives the current site and switches away.

  Tested: the handler archives its target + is idempotent + refuses a cross-vertical target;
  `forgetSite` drops a site; the `archive-site` op enqueues an `archive-scope` intent and an author is
  denied. Refs #358.

- fa8feb9: Router kick: drain a scope's platform-intents in seconds, not at the next sweep.

  The last piece of the platform-intents latency story. A vertical enqueues an intent and
  flags it on the response with `x-substrat-platform-request`; the router — the one hop that
  already knows the resolved `(tenant, scope)` — pings the control plane to drain that scope
  immediately, collapsing the ~2-min periodic-sweep delay to seconds.

  - **control-plane:** the per-scope drain the sweep ran inline is extracted to a module-level
    `drainOneScope(env, tenant, scope)` (serving-ref → bound-version → prod ladder, the same
    `provision-sibling` + `archive-scope` handlers). A new platform-secret-gated
    `POST /internal/drain-scope` runs it on demand. Identity stays inherent: the body only
    _names_ which scope to drain; the tenant/vertical are re-derived from this directory's own
    record, so a caller with the global secret can at most accelerate a scope's own pending
    work. An unconfigured secret **refuses** (fails closed), never bypasses.
  - **router:** after dispatch, when the response carries `x-substrat-platform-request`, the
    router `ctx.waitUntil`s a best-effort kick to `/internal/drain-scope` over a new
    `CONTROL_PLANE_KICK` service binding (prod → `substrat-control-plane`, test → its `-test`
    peer), presenting the global `PLATFORM_SECRET`. Out of band and best-effort by design: the
    user's response is returned untouched, and a missing/failed/unconfigured kick simply falls
    back to the durable sweep — latency, never correctness.

  The sweep remains the reliability backstop; the kick is pure latency. Tested: the router
  kicks the _resolved_ node (not caller-supplied) with the secret when flagged, does not kick
  otherwise, and never throws when unconfigured; the control-plane endpoint fails closed when
  no secret is bound. Refs #358.

- 0e9eba7: Platform intents, Phase C (periodic trigger): drain intents on the platform sweep.

  `runPlatformSweep` gains an injected `drainPlatformRequestsFn` option (mirroring `reapScopeFn`):
  when supplied, a new phase enumerates active scopes and drains each one's pending platform intents,
  summing per-scope counts into a new `platformRequestTotals` report field (and recording per-scope
  failures under a new `'platform-request'` error kind — one failure never sinks the pass). Unset ⇒
  the phase is skipped. It is injected because the kernel can't reach a vertical's scope DO (it lives
  in the vertical's own deployment); the control plane supplies the fn.

  The control-plane worker's scheduled sweep now wires it: for each active scope it resolves the
  serving `VerticalClient` (the same serving-script → bound-version → prod ladder the API uses) and
  runs Phase B2's `drainScopePlatformRequests` with the `provision-sibling` handler. So a Manyfold
  site request enqueued via `ctx.requestPlatform` is picked up and provisioned within a sweep cycle.

  This is the PERIODIC trigger (~2-min cadence, the reliability backstop). The low-latency router
  kick and the vertical's `/internal/platform-requests` endpoints (which expose the drain to the
  platform) land in Phase D alongside the Manyfold end-to-end. Refs #358.

- Updated dependencies [fbf0704]
- Updated dependencies [0d79662]
- Updated dependencies [41d01f6]
- Updated dependencies [50d9260]
- Updated dependencies [0e9eba7]
  - @substrat-run/contracts@0.31.0
  - @substrat-run/control-plane-api@0.31.0
  - @substrat-run/kernel@0.31.0
  - @substrat-run/adapter-cloudflare@0.31.0

## 0.5.4

### Patch Changes

- 3aa9cde: Default custom-hostname DCV to HTTP (single-CNAME issuance).

  Cloudflare-for-SaaS certificate validation now defaults to the `http` method instead of
  `txt`. A tenant binding a custom domain publishes a **single** record — the routing CNAME —
  and Cloudflare serves the validation token at its edge once the CNAME is live, so issuance is
  hands-off (nothing for the platform to serve). The method is overridable per environment via
  `CF_SAAS_SSL_METHOD` on the control-plane worker; set it to `txt` for the previous two-record
  flow that can validate before the CNAME resolves. The dashboard's Domains preview mock is
  refreshed to the single-record shape and the `cname.substrat.run` routing target.

- Updated dependencies [49db0a1]
- Updated dependencies [a698959]
- Updated dependencies [67be7c7]
- Updated dependencies [866c46d]
- Updated dependencies [91a60e2]
  - @substrat-run/control-plane-api@0.30.0
  - @substrat-run/contracts@0.30.0
  - @substrat-run/kernel@0.30.0
  - @substrat-run/adapter-cloudflare@0.30.0

## 0.5.3

### Patch Changes

- Updated dependencies [a650d52]
- Updated dependencies [c64bdf8]
  - @substrat-run/control-plane-api@0.29.0
  - @substrat-run/adapter-cloudflare@0.29.0
  - @substrat-run/contracts@0.29.0
  - @substrat-run/kernel@0.29.0

## 0.5.2

### Patch Changes

- Updated dependencies [d696b78]
  - @substrat-run/control-plane-api@0.28.0
  - @substrat-run/adapter-cloudflare@0.28.0
  - @substrat-run/contracts@0.28.0
  - @substrat-run/kernel@0.28.0

## 0.5.1

### Patch Changes

- Updated dependencies [6901c16]
  - @substrat-run/contracts@0.27.0
  - @substrat-run/kernel@0.27.0
  - @substrat-run/adapter-cloudflare@0.27.0
  - @substrat-run/control-plane-api@0.27.0

## 0.5.0

### Minor Changes

- 2bdd22b: Custom-hostname issuance end-to-end + registrable-suffix (PSL) enforcement (#305).

  Binding a custom domain to a surface is no longer a bare `pending` row that a human flips
  to `active` by hand. The control plane now drives Cloudflare for SaaS through the real
  lifecycle — `pending → verifying → active | failed` — and enforces the registrable-suffix
  isolation D-35 has always specified but never checked in code.

  - **A `CustomHostnameProvisioner` seam** (`packages/control-plane-api/src/custom-hostnames.ts`)
    wraps the Cloudflare `custom_hostnames` API in pure web-standard `fetch`, injected into
    `createControlPlaneApi` exactly like the WfP uploader — so the transport holds no
    Cloudflare credential and the builder never holds one (D-34). Binding a **custom** domain
    calls `create` (→ `verifying`, storing the DNS records the tenant must publish); a
    **platform** mint under `PLATFORM_BASE_DOMAINS` rides the wildcard cert and goes straight
    to `active` with no per-hostname call.

  - **A scheduled reconcile pass** (`reconcilePendingHostnames`, wired into the control-plane
    worker's `scheduled()`) polls every `verifying` domain to `active`/`failed` and retries
    any stuck `pending` custom bind — issuance self-heals without a human. A new
    `POST /hostnames/:hostname/verify` route (and `substrat hostnames verify`, and the
    dashboard's _Check again_) re-polls on demand.

  - **New `@substrat-run/psl`** vendors the Public Suffix List + the canonical matching
    algorithm (no runtime fetch, web-standard only). `resolveCookieDomain` now rejects a
    cookie whose Domain is a public suffix (`co.uk`, `pages.dev`) — a real guard where the old
    label-count check waved multi-level suffixes through — and `bindHostname` refuses a custom
    domain that is a bare public suffix.

  - **Contract + storage.** `hostnameBinding` gains `customHostnameId` and `validationRecords`
    (additively, defaulting to null/[]), plus a `verifying` status and a `dnsRecord` shape. Both
    adapters get the two columns (additive ALTER), a `setHostnameIssuance` writer, and a
    `status` filter on `listHostnames` (index-backed) for the reconcile pass.

  - **The dashboard Domains view is wired to the live control plane** (`/api/domains`): list,
    add a custom domain (shows the DNS records to publish), _Check again_, and remove — no more
    mock rows. Removing a custom domain releases the Cloudflare custom hostname.

  Absent a SaaS zone (dev / self-host), a custom bind records `pending` and issuance simply
  does not run — existing behavior is unchanged until `CF_SAAS_ZONE_ID` is configured.

### Patch Changes

- Updated dependencies [2bdd22b]
- Updated dependencies [03839ec]
  - @substrat-run/contracts@0.26.0
  - @substrat-run/kernel@0.26.0
  - @substrat-run/control-plane-api@0.26.0
  - @substrat-run/adapter-cloudflare@0.26.0

## 0.4.0

### Minor Changes

- e612b98: Reap archived scopes (§4.4): free the Durable Object storage that Cloudflare never
  garbage-collects. Deleting an app archives its scope — a tombstone-only transition that
  keeps the directory row but leaves the scope DO holding every byte forever. This adds a
  terminal `reaped` state past `archived`: `reapScope` wipes the DO's storage while keeping
  the directory row (audit history + burned slug), the one irreversible scope transition, so
  it only ever leaves `archived`, `getScope` fails closed on it, and its slug is released for
  reuse. Delivered two ways over one seam — the storage wipe reaches the vertical's own
  deployment (a hosted scope's DO is CP-less) via the same `deleteScope` dispatch the snapshot
  GC uses: a staff-only `POST /tenants/:t/scopes/:s/reap` (armed in the console behind a
  type-the-slug dialog, since there is no restore), and a `runPlatformSweep` phase that reaps
  scopes archived longer than `SCOPE_RETENTION_DAYS` — opt-in and unset by default, because
  the reap cannot be undone. Both adapters gain an additive `archived_at` column (stamped on
  archive, cleared on unarchive) to age the sweep, and their `(tenant_id, slug)` unique index
  becomes partial on the live statuses so a retained tombstone never blocks the slug reuse the
  pre-check already intends — closing a latent gap where archived slugs could not actually be
  reclaimed.
- f0df69a: Tenant delete with a grace window (§4.8, #36): reclaim a deleted tenant's data instead of
  stranding it forever. `deleting` was a dead status — written once (a dashboard team-delete)
  and never consumed, so a tenant marked for deletion kept every byte. This finishes the
  lifecycle as the tenant analogue of §4.4's scope reap.

  `tenantStatus` gains a terminal `reaped` past `deleting`, and the `tenants` row gains a
  `deletingAt` timestamp (stamped on entering `deleting`, cleared on un-delete) so the grace
  window can be aged. `deleting` stays a reversible pause — every scope already fails `getScope`
  closed under a non-active tenant, so nothing is destroyed until a reap, and an un-delete (→
  `active`) restores the tenant whole. `reapTenant` (new on `HostAdmin`, directory-side only)
  clears the tenant's PII/config directory rows — identities and identity pools, membership
  tuples, roles, entitlements, orgs — and flips the row to a `reaped` tombstone, keeping the
  `tenants` row (burned slug + history) and `_substrat_admin_log` whole. It refuses any tenant
  not in `deleting`; `reaped` is unreachable via `setTenantStatus`.

  Delivered over one seam, two ways: a staff-only `POST /tenants/:t/reap` ("reap now", armed in
  the console behind a type-the-slug dialog, refused with 409 unless the tenant is `deleting`),
  and a `runPlatformSweep` phase that reaps tenants whose `deletingAt` is older than
  `TENANT_RETENTION_DAYS` — opt-in and unset by default, because the reap is irreversible. The
  per-scope byte-wipe runs above the kernel: the reaper archives-if-needed then reaps each scope
  through the existing `reapScopeFn` seam (so the control plane's orchestrated per-scope wipe
  applies for free), then clears the directory via `reapTenant`.

  Also settles #36's retention question: the admin log is the compliance witness (bokföringslagen
  §5.3) and is deliberately **never swept** — no TTL. The bound against dumping an ever-growing
  table lives on the read surface instead: `GET /admin-log` now defaults a page size (the
  in-process `auditLog` stays unbounded, so an internal caller that wants everything still gets it,
  and `nextCursor` walks the whole log).

  Full-tenant export (GDPR Art. 20 portability) is intentionally out of scope here — the per-scope
  `exportScope` seam it builds on already exists.

### Patch Changes

- Updated dependencies [487db9a]
- Updated dependencies [e612b98]
- Updated dependencies [caedb1c]
- Updated dependencies [f0df69a]
  - @substrat-run/control-plane-api@0.25.0
  - @substrat-run/contracts@0.25.0
  - @substrat-run/kernel@0.25.0
  - @substrat-run/adapter-cloudflare@0.25.0

## 0.3.8

### Patch Changes

- Updated dependencies [72b1128]
- Updated dependencies [92d1aa1]
- Updated dependencies [1cfce31]
- Updated dependencies [aa503c2]
- Updated dependencies [5a3ef82]
- Updated dependencies [d4bf108]
- Updated dependencies [4c275df]
- Updated dependencies [d4bf108]
- Updated dependencies [b06730e]
  - @substrat-run/contracts@0.24.0
  - @substrat-run/kernel@0.24.0
  - @substrat-run/adapter-cloudflare@0.24.0
  - @substrat-run/control-plane-api@0.24.0

## 0.3.7

### Patch Changes

- Updated dependencies [6a86837]
  - @substrat-run/contracts@0.23.0
  - @substrat-run/adapter-cloudflare@0.23.0
  - @substrat-run/control-plane-api@0.23.0
  - @substrat-run/kernel@0.23.0

## 0.3.6

### Patch Changes

- Updated dependencies [bc6d0fa]
  - @substrat-run/contracts@0.22.0
  - @substrat-run/kernel@0.22.0
  - @substrat-run/adapter-cloudflare@0.22.0
  - @substrat-run/control-plane-api@0.22.0

## 0.3.5

### Patch Changes

- Updated dependencies [3354e26]
  - @substrat-run/adapter-cloudflare@0.21.0
  - @substrat-run/control-plane-api@0.21.0
  - @substrat-run/contracts@0.21.0
  - @substrat-run/kernel@0.21.0

## 0.3.4

### Patch Changes

- Updated dependencies [d18d788]
- Updated dependencies [a39a024]
  - @substrat-run/contracts@0.20.0
  - @substrat-run/kernel@0.20.0
  - @substrat-run/adapter-cloudflare@0.20.0
  - @substrat-run/control-plane-api@0.20.0

## 0.3.3

### Patch Changes

- Updated dependencies [b4a6bee]
- Updated dependencies [83aa7fd]
  - @substrat-run/contracts@0.19.0
  - @substrat-run/adapter-cloudflare@0.19.0
  - @substrat-run/kernel@0.19.0
  - @substrat-run/control-plane-api@0.19.0

## 0.3.2

### Patch Changes

- Updated dependencies [d18a247]
  - @substrat-run/contracts@0.18.0
  - @substrat-run/kernel@0.18.0
  - @substrat-run/adapter-cloudflare@0.18.0
  - @substrat-run/control-plane-api@0.18.0

## 0.3.1

### Patch Changes

- Updated dependencies [983c06d]
  - @substrat-run/control-plane-api@0.17.0
  - @substrat-run/contracts@0.17.0
  - @substrat-run/kernel@0.17.0
  - @substrat-run/adapter-cloudflare@0.17.0

## 0.3.0

### Minor Changes

- 0caa0a9: Account switching actually works: force past the IdP SSO cookie and the browser session.

  Before this, "sign in as a different account" was impossible: `/api/auth/logout` only
  cleared the app's own `sb_session` cookie, the IdP's SSO cookie survived, and the next
  authorize round-trip silently re-authenticated the old user — no typed email could win.
  The CLI broker added a second layer: `substrat login` reused any live browser session
  without ever showing a login screen.

  **oidc-rp**: `/api/auth/login` now passes through an allowlisted `prompt`
  (`login` | `select_account`) so the IdP re-prompts past its SSO session, and
  `/api/auth/logout?federated` chains through the issuer's `end_session_endpoint`
  (RP-initiated logout, discovery-driven; local-only remains the default so other apps
  on the shared IdP session keep theirs).

  **control-plane**: the CLI login broker accepts `fresh=1` — it skips the live browser
  session and bounces through `/api/auth/login?prompt=login`, stripping `fresh` from the
  returnTo so the post-login bounce uses the new session instead of looping.

  **cli**: `substrat login --fresh` requests exactly that flow, and
  `substrat workspaces` lists your workspaces (an alias of `whoami`).

### Patch Changes

- Updated dependencies [b23c0a7]
- Updated dependencies [b2ab362]
- Updated dependencies [0caa0a9]
- Updated dependencies [81e9408]
  - @substrat-run/contracts@0.16.0
  - @substrat-run/kernel@0.16.0
  - @substrat-run/adapter-cloudflare@0.16.0
  - @substrat-run/control-plane-api@0.16.0
  - @substrat-run/oidc-rp@0.4.0

## 0.2.0

### Minor Changes

- 297e057: Observability, views 1–3 of design/observability.md — piggyback Cloudflare, stamp
  what only we know:

  - **Seam + Cloudflare reader** (`control-plane-api`): a provider-neutral
    `ObservabilityReader` contract (service/namespace vocabulary, never
    script/dispatch-namespace) with `createCfObservabilityReader` as the injected
    Cloudflare implementation (GraphQL invocation analytics + the Workers
    Observability telemetry query API) — the `DeployVerticalFn`/`wfp.ts` pattern, so
    an APM/OTel backend can slot in behind identical routes later. Two staff-only
    proxy routes: `GET /observability/metrics` and `GET /observability/logs`
    (501 when no backend is configured; deliberately not in `BUILDER_ROUTES`).
  - **Router**: one Analytics Engine datapoint per resolved request — index
    `tenantId`, blobs `(vertical, scope, surface, statusClass, rayId)`, doubles
    `(durationMs, status)` — plus a structured JSON log line with the same fields.
    The router is the only place that knows which tenant a request belonged to;
    written now so tenant-keyed history accrues before any tenant-facing read path
    exists. Metering never fails a request, and error paths are counted.
  - **WfP uploads**: pushed verticals get `observability: { enabled: true }`, so
    builder logs exist to query.
  - **Console**: an Observability fleet view — per-service invocations, error
    rates, CPU quantiles, and a row-click recent-logs panel.
  - **Dashboard**: a Traffic panel on the Verticals view showing the team's own
    deployed versions (requests/errors/CPU + recent logs). Owner-narrowing lives in
    `TenantNarrowedControlPlane`: metrics rows are filtered to owned deployment
    refs and mapped back to (vertical, version); a logs query for an unowned ref
    answers `[]` without ever reaching the plane.

  Deploy notes: the control plane's `CF_API_TOKEN` additionally needs **Account
  Analytics: Read** and **Workers Observability: Read**; the router redeploy picks
  up the `substrat_router` AE dataset binding (auto-created on first write).

### Patch Changes

- Updated dependencies [7ed3015]
- Updated dependencies [cd32011]
- Updated dependencies [297e057]
- Updated dependencies [d93e690]
- Updated dependencies [ec89a88]
  - @substrat-run/control-plane-api@0.15.0
  - @substrat-run/adapter-cloudflare@0.15.0
  - @substrat-run/contracts@0.15.0
  - @substrat-run/oidc-rp@0.3.0
  - @substrat-run/kernel@0.15.0

## 0.1.2

### Patch Changes

- e6f6f6c: ci: auto-deploy the platform apps — a changeset release deploys them to prod
  (gated on `changesets.published`), and every green push to main deploys to a
  shared test env (gated on `TEST_ENV_READY` until the test resources exist).
  Adds `[env.test]` wrangler blocks + `cf:deploy:test` scripts and makes the
  migration preflight `--env`-aware.
- Updated dependencies [f4ad677]
- Updated dependencies [6a7768a]
- Updated dependencies [1022c15]
- Updated dependencies [1022c15]
- Updated dependencies [1022c15]
- Updated dependencies [1022c15]
- Updated dependencies [a1c7649]
  - @substrat-run/control-plane-api@0.14.0
  - @substrat-run/contracts@0.14.0
  - @substrat-run/adapter-cloudflare@0.14.0
  - @substrat-run/kernel@0.14.0

## 0.1.1

### Patch Changes

- 6abbce9: **Standardize the deploy script name to `cf:deploy` across all deployable workspaces.** control-plane,
  router, and docs used `deploy`, which collides with pnpm's built-in `deploy` command (`pnpm deploy` →
  `ERR_PNPM_NOTHING_TO_DEPLOY`, needing `pnpm run deploy`). They now use `cf:deploy` — matching dashboard,
  the demos, and the external-vertical example — so `pnpm cf:deploy` just works. Docs references updated.
- Updated dependencies [2add91f]
- Updated dependencies [b1af840]
- Updated dependencies [fa0707c]
- Updated dependencies [74c9d7b]
  - @substrat-run/oidc-rp@0.2.0
  - @substrat-run/adapter-cloudflare@0.13.0
  - @substrat-run/kernel@0.13.0
  - @substrat-run/contracts@0.13.0
  - @substrat-run/control-plane-api@0.13.0

## 0.1.0

### Minor Changes

- 1dff2bd: **Builder writes — self-serve deploy, end to end (builder-plane.md Phase 3).** A tenant user
  can now `substrat login`, `push`, and `promote` their own verticals without staff, and the
  control plane forms the `<tenantSlug>/<name>` id they never type. This makes the Phase-2
  authz mechanism live.

  - **Prefixed vertical ids (`verticalSlug`)** — a new contracts brand allows an optional single
    `<tenantSlug>/` prefix; the registry schemas use it. A builder pushes a **bare** `--slug`;
    the control plane prepends their authenticated tenant's slug, so two tenants can each own a
    `helpdesk` with **no global claim race** (Vercel-style non-scarce namespace). Platform
    verticals stay bare. `deploymentRefFor` already flattens the `/`; hostnames never carry it.
  - **The live builder reader** (`oidcBuilderReader`, control-plane worker) — the same signed
    session the CLI/console carries resolves via the shared identity directory to the tenants a
    user belongs to, narrowed to the selected one → a `(actor, tenantId, tenantSlug)` builder
    principal. **No vetting roster**: self-serve is the point; a user with no workspace is
    declined (sign up in the dashboard first). The audited actor is a stable
    `PlatformActorId` derived from the OIDC subject.
  - **`effectiveSlug`** threads the prefix through every builder vertical route
    (`control-plane-api`), so ownership, filtering and dispatch all key on the real id.
  - **`GET /api/auth/whoami`** — the session's user + the tenants it can build for. The CLI
    calls it on `login` to store a default workspace (prompting when there are several).
  - **CLI** — `substrat whoami`; `substrat promote <slug> --channel dev|staging --version <id>`
    (a builder self-serves non-prod; prod + admission stay staff, model B); `--tenant` /
    `SUBSTRAT_TENANT` / a stored default, sent as `x-substrat-tenant` with a browser session.

  Scope: no auto-bootstrap of a workspace from the CLI (a builder signs up once in the
  dashboard, then the CLI just works) — flagged as a follow-up.

  Verified: control-plane-api (71) incl. the reworked builder matrix under prefixing (each
  tenant gets its own namespace, no collision), control-plane worker (17) incl. a live
  end-to-end builder path (bare push → `acme-co/helpdesk`, whoami, fail-closed no-workspace),
  adapter suites (147 + 153) and `pnpm -r typecheck` all pass.

- cc5f2ca: **`substrat login` — a real browser login for the CLI (loopback OAuth, no change to the issuer).**

  `substrat login` now pops the browser and authenticates you as yourself — the `wrangler login` / `gh auth login` experience — instead of pasting a shared token. The CLI never talks to the issuer directly: it logs in **through the control plane**, which already brokers OIDC sign-in for the console, and gets back the same signed session it issues to a browser.

  - **The flow (PKCE, CLI ↔ control plane):** the CLI starts a localhost server, opens `…/api/auth/cli?port&state&challenge`; the broker signs the user in (bouncing through the existing `/api/auth/login` if there's no session yet, via a new same-origin `returnTo`) and redirects to `127.0.0.1:PORT/callback?code`; the CLI exchanges `code + verifier` for the session token. The token never transits a URL — only the PKCE-bound `code` does — and the exchange fails without the matching verifier.
  - **`@substrat-run/oidc-rp`**: exports `mintSession` (refactored out of `completeLogin`), `signEphemeral`/`verifyEphemeral`, `pkceS256`, and `safePath`; `mountOidcRoutes` honours a validated same-origin `returnTo`.
  - **`apps/control-plane`**: `oidcStaffBearerReader` accepts the session as `Authorization: Bearer` (the same `verifySession`, the **same staff roster** gate as the cookie); `cli-auth.ts` mounts the broker routes. Pushes are attributed to the **human**, not a shared actor. **The issuer registration is unchanged** and continues to redirect to the console.
  - **`@substrat-run/cli`**: the loopback `login` flow (default); `login --token` / `SUBSTRAT_SERVICE_TOKEN` still stores a service credential for CI. `push` sends whichever the config resolves — a bearer session (per-human) or `x-service-token` (service actor).

  Verified: oidc-rp, control-plane, dashboard and cli typecheck; a new workerd test drives the whole broker end-to-end — the PKCE round-trip issues a bearer the deploy surface accepts, a wrong verifier is refused (400), and a valid session for a non-rostered user is refused (401, fail closed).

- b4420fb: **Console/control-plane staff sign-in moves from per-app Better Auth to OIDC.**

  Second app in the platform's auth consolidation (the Dashboard was the pilot). The
  OIDC relying party is now a shared package — `@substrat-run/oidc-rp` — so the
  security-critical verifier (Authorization-Code + PKCE, ID-token/JWKS verification,
  signed session cookie; jose + Web Crypto, no `node:*`) is written once and mounted
  identically by both apps via `mountOidcRoutes`.

  - **control-plane worker**: `/api/auth/login → /callback → /logout` (+ `/session`
    for the console) replace the Better Auth handler. Staff authentication is now an
    OIDC session reduced to the provider-agnostic `StaffSessionReader` — exactly the
    seam the old code predicted. The **staff roster stays** the authorization gate
    (`staff_actor` in D1); OIDC only proves the email, so a signed-in user who isn't
    rostered still gets nothing (fails closed). Dropped `nodejs_compat` and the
    Better Auth D1 _schema_ (the roster D1 remains). All OIDC config is secrets —
    nothing environment-specific is checked in.
  - **console SPA**: sign-in is a redirect into the OIDC flow (no password field);
    `getSession` polls `/api/auth/session`; sign-out redirects to `/api/auth/logout`.
  - The `#47` public-signup-gated-by-roster test is removed — under OIDC the control
    plane has no signup surface at all, so the hole cannot exist; a guard test asserts
    no sign-up endpoint is exposed.

  The dev harness (`control-plane-api/dev/server.mts`) keeps Better Auth for the
  optional real-auth-in-dev toggle; the primary local path is the dev actor, which is
  unaffected.

- 0de890b: **The platform injects `PLATFORM_SECRET` + `ROUTER_SECRET` into every pushed vertical.**

  A pushed vertical needs the platform's shared secrets to _verify_ inbound calls — `PLATFORM_SECRET` to accept the control plane's `/internal/provision` (K-31), `ROUTER_SECRET` to trust the router-asserted node (K-27). But `wrangler secret put` can't target a WfP dispatch-namespace script, so there was no clean way to set them per-vertical. And they aren't the builder's secrets — they're the platform's.

  - **`createWfpUploader` gains `injectSecrets`** — a name→value map added as `secret_text` bindings on every uploaded script. Injected server-side, _after_ the §4 sandbox check on the vertical's declared bindings (the platform is granting verification secrets, not the vertical reaching for a platform binding). Empty values are skipped.
  - **The control plane passes `env.PLATFORM_SECRET` + `env.ROUTER_SECRET`** into the uploader, so a pushed vertical is provisionable + servable with zero per-vertical secret setup.

  Set both on the control plane, redeploy, and re-push a vertical — it comes up holding the secrets it needs. Verified: control-plane-api suites pass, including new tests that the secrets land as `secret_text` bindings beside the vertical's own, and that an unset one is skipped.

### Patch Changes

- 847b506: **The Dashboard provisions REAL, reachable apps — the tenant-narrowed authority seam (dashboard.md §4/§6).**

  M0 ran apps inside the Dashboard's own deployment and bound hostnames in its own directory, so nothing it created was reachable through the router. This wires the production path: the Dashboard provisions on the SHARED control plane the router reads, narrowed to the caller's own tenant.

  - **The §4 seam** (`apps/dashboard/src/authority.ts`, new) — `TenantNarrowedControlPlane`: the control-plane API over an injected `fetch` (a service binding to `substrat-control-plane`), with `tenantId` **pinned at construction** from the caller's dashboard node. The tenant is not a parameter of any method, so operation code cannot name another — cross-tenant is impossible by construction (the #97 move). Machine auth is a shared `SERVICE_TOKEN` → the control plane's service actor. Unit-tested: pins the tenant on every route, tolerates idempotent conflicts, surfaces real failures.
  - **`createApp` gains a connected mode** (`provision.ts`): when a control-plane seam is present it mirrors the operator console's proven create-instance sequence — `provisionScope` (directory row) → `provisionInstance` (the vertical creates the scope + grants entitlements + assigns the owner) → `activateScope` → bind `<slug>.global.substrat.run` — so the app is a real vertical instance the router resolves. Absent the seam it keeps the M0 embedded path (tests, standalone). The permission check ("can they?") runs the same in both, first.
  - **The worker** builds the seam from a new `CONTROL_PLANE_SVC` service binding + `CP_SERVICE_TOKEN` secret, pinned to the caller's tenant; falls back to embedded when unbound.
  - **Reaching a vertical**: the control plane + router resolve verticals **dynamically** through the WfP dispatch namespace (`resolveVertical`/`verticalFor` → `env.DISPATCH.get(deploymentRef)`); the dashboard's connected `createApp` pins the scope to the prod version (`bindScopeVersion`) so dispatch is dynamic — no per-vertical service binding, no redeploy. `demos/callout`'s `CONTROL_PLANE_URL` is neutralized (calls go over the service binding; only the `/api` path is used).

  Steps 3–4 (router, `*.global.substrat.run` DNS + ACM cert) were already live; this is step 5 — the tenant-narrowed provisioning seam. Requires a deploy of the control plane + dashboard (`CP_SERVICE_TOKEN` = the control plane's `SERVICE_TOKEN`). A vertical is instantiable once it's pushed + promoted into the dispatch namespace; making Callout the first genuinely isolated, CP-less vertical is tracked in `docs/architecture/scope-local-permissions.md`. Verified in code (10/10 dashboard tests, typecheck, boundary-lint, wrangler dry-runs).

- Updated dependencies [05291fa]
- Updated dependencies [73c0cdb]
- Updated dependencies [1dff2bd]
- Updated dependencies [cc5f2ca]
- Updated dependencies [7070588]
- Updated dependencies [66e752b]
- Updated dependencies [cedaf1a]
- Updated dependencies [097a3aa]
- Updated dependencies [0de890b]
- Updated dependencies [d5a7d5e]
- Updated dependencies [66e752b]
- Updated dependencies [aa786b7]
- Updated dependencies [d83f521]
- Updated dependencies [0ae7d0f]
- Updated dependencies [518ea07]
- Updated dependencies [0572a3b]
  - @substrat-run/control-plane-api@0.12.0
  - @substrat-run/contracts@0.12.0
  - @substrat-run/adapter-cloudflare@0.12.0
  - @substrat-run/oidc-rp@0.1.0
  - @substrat-run/kernel@0.12.0

## 0.0.7

### Patch Changes

- Updated dependencies [a277bb7]
- Updated dependencies [7e17b16]
- Updated dependencies [858912e]
- Updated dependencies [e4db6ed]
- Updated dependencies [e4db6ed]
  - @substrat-run/adapter-cloudflare@0.11.0
  - @substrat-run/kernel@0.11.0
  - @substrat-run/contracts@0.11.0
  - @substrat-run/control-plane-api@0.11.0

## 0.0.6

### Patch Changes

- Updated dependencies [9c1f0bb]
- Updated dependencies [113160a]
- Updated dependencies [3fb38da]
- Updated dependencies [2becfd5]
- Updated dependencies [d881f75]
  - @substrat-run/contracts@0.10.0
  - @substrat-run/kernel@0.10.0
  - @substrat-run/adapter-cloudflare@0.10.0
  - @substrat-run/control-plane-api@0.10.0

## 0.0.5

### Patch Changes

- Updated dependencies [27872cc]
  - @substrat-run/kernel@0.9.0
  - @substrat-run/adapter-cloudflare@0.9.0
  - @substrat-run/control-plane-api@0.9.0
  - @substrat-run/contracts@0.9.0

## 0.0.4

### Patch Changes

- Updated dependencies [c9fe555]
  - @substrat-run/control-plane-api@0.8.0
  - @substrat-run/contracts@0.8.0
  - @substrat-run/kernel@0.8.0
  - @substrat-run/adapter-cloudflare@0.8.0

## 0.0.3

### Patch Changes

- Updated dependencies [017bb83]
- Updated dependencies [c54637b]
- Updated dependencies [8c48c93]
- Updated dependencies [33fb5dd]
- Updated dependencies [ad89a9d]
  - @substrat-run/control-plane-api@0.7.0
  - @substrat-run/contracts@0.7.0
  - @substrat-run/kernel@0.7.0
  - @substrat-run/adapter-cloudflare@0.7.0

## 0.0.2

### Patch Changes

- Updated dependencies [ea3c5de]
  - @substrat-run/control-plane-api@0.6.0
  - @substrat-run/contracts@0.6.0
  - @substrat-run/kernel@0.6.0
  - @substrat-run/adapter-cloudflare@0.6.0

## 0.0.1

### Patch Changes

- Updated dependencies [54c6583]
  - @substrat-run/control-plane-api@0.5.0
  - @substrat-run/contracts@0.5.0
  - @substrat-run/kernel@0.5.0
  - @substrat-run/adapter-cloudflare@0.5.0
