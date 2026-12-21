# @substrat-run/demo-auth-server

## 0.24.0

### Minor Changes

- aa357ed: An issuer watches its storage and its traffic, and at half of either limit logs a warning and keeps a flag. It switches nothing.
- b64eff7: A new shared issuer can keep its people in partitions, behind a switch that is off for every issuer and that only the platform turns on, for an issuer holding nobody yet. Signing out revokes the session's access tokens there too.

### Patch Changes

- Updated dependencies [489f482]
- Updated dependencies [e9c85d9]
- Updated dependencies [a663d11]
- Updated dependencies [49fc167]
- Updated dependencies [df42c04]
- Updated dependencies [3035ad1]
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
- Updated dependencies [61d6764]
- Updated dependencies [3a5d040]
- Updated dependencies [62b9d50]
- Updated dependencies [2c3aed4]
- Updated dependencies [1ae03c8]
- Updated dependencies [8cac15a]
  - @substrat-run/contracts@0.268.0
  - @substrat-run/kernel@0.274.0
  - @substrat-run/adapter-cloudflare@0.274.0
  - @substrat-run/vertical-host@0.274.0

## 0.23.10

### Patch Changes

- Updated dependencies [fd2bd5f]
- Updated dependencies [35ec5b7]
- Updated dependencies [0f90784]
- Updated dependencies [51beb9f]
- Updated dependencies [d2f45f6]
- Updated dependencies [7262273]
- Updated dependencies [5234ee7]
- Updated dependencies [263da43]
- Updated dependencies [3426f20]
- Updated dependencies [1cd2aa7]
- Updated dependencies [d73b88c]
- Updated dependencies [2b77211]
- Updated dependencies [d00921f]
- Updated dependencies [543d2f2]
  - @substrat-run/contracts@0.267.0
  - @substrat-run/kernel@0.273.0
  - @substrat-run/vertical-host@0.273.0
  - @substrat-run/adapter-cloudflare@0.273.0

## 0.23.9

### Patch Changes

- f40cff6: Removing or switching off a sign-in provider (or BankID) is refused while an application would be left with no way to sign in, and the refusal names the applications. An application nobody can sign in to is marked in the list.
- b06c167: "Switch user" reaches the provider: when an application asks for a fresh sign-in, GitHub, Google and Microsoft show their account chooser, and an OpenID Connect provider is asked to sign the person in again. An ordinary sign-in is unchanged.
- Updated dependencies [9d2744b]
- Updated dependencies [5e96143]
- Updated dependencies [30a9eb0]
- Updated dependencies [345574d]
- Updated dependencies [345574d]
  - @substrat-run/contracts@0.266.0
  - @substrat-run/oidc-rp@0.17.0
  - @substrat-run/kernel@0.272.0
  - @substrat-run/adapter-cloudflare@0.272.0
  - @substrat-run/vertical-host@0.272.0

## 0.23.8

### Patch Changes

- fc97662: Bind first-administrator setup to the installing account and validate initial credentials at delivery.
- 90675b6: Back up installed issuers after KV or alarm use by excluding runtime tables from exports and table browsing. Preserve issuer indexes and fail the whole export if an issuer table cannot be read.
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
- Updated dependencies [126ac06]
- Updated dependencies [4f2c4fe]
- Updated dependencies [caa692f]
- Updated dependencies [5d4144b]
- Updated dependencies [c00fc0c]
- Updated dependencies [69cc2ac]
- Updated dependencies [fce5762]
- Updated dependencies [6b3df3e]
- Updated dependencies [aae44b9]
- Updated dependencies [3bcad30]
  - @substrat-run/adapter-cloudflare@0.271.0
  - @substrat-run/contracts@0.265.0
  - @substrat-run/kernel@0.271.0
  - @substrat-run/vertical-host@0.271.0

## 0.23.7

### Patch Changes

- Updated dependencies [05217cb]
- Updated dependencies [fd59c8d]
- Updated dependencies [c29549e]
- Updated dependencies [7250c66]
- Updated dependencies [c0e7cef]
- Updated dependencies [5603d00]
- Updated dependencies [d6aa6cf]
- Updated dependencies [3816de8]
- Updated dependencies [fc055b6]
- Updated dependencies [ae542e2]
- Updated dependencies [72945ae]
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
- Updated dependencies [dc88b71]
  - @substrat-run/kernel@0.270.0
  - @substrat-run/contracts@0.264.0
  - @substrat-run/adapter-cloudflare@0.270.0
  - @substrat-run/vertical-host@0.270.0

## 0.23.6

### Patch Changes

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
  - @substrat-run/contracts@0.263.0
  - @substrat-run/kernel@0.269.0
  - @substrat-run/vertical-host@0.269.0

## 0.23.5

### Patch Changes

- Updated dependencies [7004cec]
- Updated dependencies [982b7b0]
- Updated dependencies [59d7da9]
- Updated dependencies [e093f4c]
  - @substrat-run/kernel@0.268.0
  - @substrat-run/adapter-cloudflare@0.268.0
  - @substrat-run/contracts@0.262.0
  - @substrat-run/vertical-host@0.268.0

## 0.23.4

### Patch Changes

- Updated dependencies [fca8335]
  - @substrat-run/contracts@0.261.0
  - @substrat-run/adapter-cloudflare@0.267.0
  - @substrat-run/kernel@0.267.0
  - @substrat-run/vertical-host@0.267.0

## 0.23.3

### Patch Changes

- Updated dependencies [652548f]
- Updated dependencies [c721713]
- Updated dependencies [edaa457]
- Updated dependencies [864118e]
- Updated dependencies [8631549]
- Updated dependencies [8597299]
- Updated dependencies [ba7cf2d]
  - @substrat-run/adapter-cloudflare@0.266.0
  - @substrat-run/kernel@0.266.0
  - @substrat-run/contracts@0.260.0
  - @substrat-run/vertical-host@0.266.0

## 0.23.2

### Patch Changes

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
  - @substrat-run/contracts@0.259.0
  - @substrat-run/vertical-host@0.265.0

## 0.23.1

### Patch Changes

- Updated dependencies [7af9a6c]
- Updated dependencies [a5f5d90]
- Updated dependencies [96b2ad3]
- Updated dependencies [6b4d98f]
- Updated dependencies [1d8617a]
- Updated dependencies [72e41d4]
- Updated dependencies [142f702]
- Updated dependencies [4f0820d]
  - @substrat-run/adapter-cloudflare@0.264.0
  - @substrat-run/kernel@0.264.0
  - @substrat-run/vertical-host@0.264.0
  - @substrat-run/contracts@0.258.0

## 0.23.0

### Minor Changes

- 49ab03a: D-94: archiving a plugin built for a scope turns its sign-in client off at the tenant's auth-servers, and restoring it turns it on again. `PATCH /internal/managed-client` pauses and resumes a client the platform registered: paused, it signs nobody in, its tokens are gone and no account page lists the app. The archive happens first; when an auth-server cannot be told the route answers 502, and the same request repeated finishes it.

### Patch Changes

- Updated dependencies [6589d68]
- Updated dependencies [29a41f3]
- Updated dependencies [60d1432]
- Updated dependencies [b7f9408]
- Updated dependencies [3e69f72]
- Updated dependencies [22d1df9]
- Updated dependencies [882e9e1]
- Updated dependencies [68e95a6]
- Updated dependencies [31df219]
- Updated dependencies [7671d2c]
- Updated dependencies [4ec7854]
- Updated dependencies [6114b0b]
- Updated dependencies [fe62bde]
- Updated dependencies [f370abb]
- Updated dependencies [5e57633]
- Updated dependencies [49ab03a]
  - @substrat-run/contracts@0.257.0
  - @substrat-run/kernel@0.263.0
  - @substrat-run/adapter-cloudflare@0.263.0
  - @substrat-run/vertical-host@0.263.0

## 0.22.52

### Patch Changes

- Updated dependencies [aeb700e]
- Updated dependencies [dc3b321]
- Updated dependencies [8be7d9e]
- Updated dependencies [244f40a]
- Updated dependencies [244f40a]
  - @substrat-run/kernel@0.262.0
  - @substrat-run/adapter-cloudflare@0.262.0
  - @substrat-run/vertical-host@0.262.0
  - @substrat-run/contracts@0.256.0

## 0.22.51

### Patch Changes

- Updated dependencies [59da625]
- Updated dependencies [75c84cd]
- Updated dependencies [38662bd]
- Updated dependencies [22a9c68]
- Updated dependencies [7e21262]
- Updated dependencies [b2e6275]
- Updated dependencies [dedb9ef]
- Updated dependencies [b2e6275]
- Updated dependencies [d34a5e0]
- Updated dependencies [2929c27]
- Updated dependencies [35d913f]
- Updated dependencies [3b74595]
- Updated dependencies [975c855]
- Updated dependencies [2224604]
- Updated dependencies [91068a5]
- Updated dependencies [b18c31a]
- Updated dependencies [47e9645]
- Updated dependencies [c383787]
- Updated dependencies [7124849]
- Updated dependencies [2eedf53]
- Updated dependencies [7b57e9a]
- Updated dependencies [7885317]
  - @substrat-run/kernel@0.261.0
  - @substrat-run/adapter-cloudflare@0.261.0
  - @substrat-run/contracts@0.255.0
  - @substrat-run/vertical-host@0.261.0

## 0.22.50

### Patch Changes

- Updated dependencies [cd15762]
- Updated dependencies [1240470]
- Updated dependencies [f633fe3]
- Updated dependencies [a325431]
- Updated dependencies [841b22d]
- Updated dependencies [5e7e2de]
- Updated dependencies [80065ec]
- Updated dependencies [b5437b5]
- Updated dependencies [8c78b04]
- Updated dependencies [831784f]
- Updated dependencies [964b962]
- Updated dependencies [99644ce]
- Updated dependencies [38d1f87]
- Updated dependencies [79ac887]
- Updated dependencies [98c2d06]
- Updated dependencies [1159002]
- Updated dependencies [ce2b854]
- Updated dependencies [21ae836]
- Updated dependencies [195d1ac]
- Updated dependencies [415223a]
- Updated dependencies [676c789]
- Updated dependencies [b5437b5]
- Updated dependencies [b5437b5]
- Updated dependencies [c334e0d]
- Updated dependencies [009a25d]
- Updated dependencies [973c160]
- Updated dependencies [34680c0]
- Updated dependencies [ca86112]
- Updated dependencies [1159002]
- Updated dependencies [7aad3ed]
- Updated dependencies [1aec389]
- Updated dependencies [b5437b5]
- Updated dependencies [00060eb]
- Updated dependencies [b5437b5]
- Updated dependencies [dbc41d1]
- Updated dependencies [e793a5b]
- Updated dependencies [54e7cb4]
- Updated dependencies [9c1ea2b]
- Updated dependencies [ee65aed]
- Updated dependencies [2d3255b]
- Updated dependencies [a0a232a]
- Updated dependencies [a6510fd]
  - @substrat-run/contracts@0.254.0
  - @substrat-run/kernel@0.260.0
  - @substrat-run/adapter-cloudflare@0.260.0
  - @substrat-run/vertical-host@0.260.0

## 0.22.49

### Patch Changes

- Updated dependencies [be34991]
- Updated dependencies [49ca6ab]
- Updated dependencies [6791e31]
- Updated dependencies [eb0693a]
- Updated dependencies [3b54b18]
- Updated dependencies [ab0c3aa]
- Updated dependencies [3c42929]
- Updated dependencies [6ce4608]
- Updated dependencies [88d77e5]
- Updated dependencies [16bd071]
- Updated dependencies [e326f84]
  - @substrat-run/contracts@0.253.0
  - @substrat-run/vertical-host@0.259.0
  - @substrat-run/kernel@0.259.0
  - @substrat-run/adapter-cloudflare@0.259.0

## 0.22.48

### Patch Changes

- Updated dependencies [d6cd8c2]
- Updated dependencies [586b68e]
- Updated dependencies [9b4fb38]
- Updated dependencies [95ead02]
- Updated dependencies [b423028]
- Updated dependencies [19905f2]
- Updated dependencies [de3d6a1]
- Updated dependencies [6c06d47]
- Updated dependencies [d89bf7f]
- Updated dependencies [bc9631f]
- Updated dependencies [5b27b96]
  - @substrat-run/kernel@0.258.0
  - @substrat-run/adapter-cloudflare@0.258.0
  - @substrat-run/contracts@0.252.0
  - @substrat-run/vertical-host@0.258.0

## 0.22.47

### Patch Changes

- Updated dependencies [f44afc9]
- Updated dependencies [89b0727]
- Updated dependencies [22ca6c0]
- Updated dependencies [00afcf5]
- Updated dependencies [8d5c776]
- Updated dependencies [cb9640e]
  - @substrat-run/contracts@0.251.0
  - @substrat-run/kernel@0.257.0
  - @substrat-run/adapter-cloudflare@0.257.0
  - @substrat-run/vertical-host@0.257.0

## 0.22.46

### Patch Changes

- Updated dependencies [c354da5]
- Updated dependencies [a0dce40]
- Updated dependencies [7a8debb]
- Updated dependencies [b1e5c87]
- Updated dependencies [7307a8e]
- Updated dependencies [08d3799]
- Updated dependencies [2896605]
- Updated dependencies [91b625f]
- Updated dependencies [60e2c97]
- Updated dependencies [f6146e5]
- Updated dependencies [5c65b13]
  - @substrat-run/adapter-cloudflare@0.256.0
  - @substrat-run/contracts@0.250.0
  - @substrat-run/kernel@0.256.0
  - @substrat-run/vertical-host@0.256.0

## 0.22.45

### Patch Changes

- Updated dependencies [3d0fd7a]
- Updated dependencies [7849297]
- Updated dependencies [1ac9295]
- Updated dependencies [3a30ce0]
- Updated dependencies [677cd85]
- Updated dependencies [129bd24]
- Updated dependencies [67748af]
- Updated dependencies [0e7930c]
- Updated dependencies [e077e27]
- Updated dependencies [598be9e]
- Updated dependencies [54e9ba1]
- Updated dependencies [fafebb0]
- Updated dependencies [85d9a95]
- Updated dependencies [9ec8648]
- Updated dependencies [252161a]
- Updated dependencies [d040d6a]
- Updated dependencies [e6ec6c9]
  - @substrat-run/contracts@0.249.0
  - @substrat-run/kernel@0.255.0
  - @substrat-run/adapter-cloudflare@0.255.0
  - @substrat-run/vertical-host@0.255.0

## 0.22.44

### Patch Changes

- Updated dependencies [e10c654]
- Updated dependencies [2fd5b6f]
  - @substrat-run/kernel@0.254.0
  - @substrat-run/adapter-cloudflare@0.254.0
  - @substrat-run/contracts@0.248.0
  - @substrat-run/vertical-host@0.254.0

## 0.22.43

### Patch Changes

- Updated dependencies [2af1c05]
- Updated dependencies [2b7a4dc]
- Updated dependencies [5b670f6]
- Updated dependencies [af3f2f3]
- Updated dependencies [c223c24]
  - @substrat-run/contracts@0.247.0
  - @substrat-run/kernel@0.253.0
  - @substrat-run/adapter-cloudflare@0.253.0
  - @substrat-run/vertical-host@0.253.0

## 0.22.42

### Patch Changes

- Updated dependencies [d504f6a]
  - @substrat-run/contracts@0.246.0

## 0.22.41

### Patch Changes

- Updated dependencies [5054c19]
- Updated dependencies [353ad2b]
  - @substrat-run/contracts@0.245.0
  - @substrat-run/kernel@0.252.0
  - @substrat-run/adapter-cloudflare@0.252.0
  - @substrat-run/vertical-host@0.252.0

## 0.22.40

### Patch Changes

- f650b58: Calls as the person between a team's apps, over MCP (#3360, one-model §5.6). A delegation grant may name the person's own keys (`permissions: 'own'`, `OWN_KEYS`) instead of a key list: the call may do whatever the person holds in the host, and a tool with no single leading key stays refused to it on the MCP endpoint, as to every delegation. The form reaches the MCP channel only; a peer call carries a key list. New, behind the issuer's `MCP_PERSON_EXCHANGE` setting (off by default) and the dev issuer's `personExchange` option: an app trades a person's bearer at its own MCP endpoint for a five-minute token to another app's MCP endpoint, where that app delegates to it on both the `mcp` and the `peer` channel. The token carries the MCP client the person was using, so the host holds the call to that client's policy (`AuthSubject.client`) and its history names it (`delegationStamp.client`). Kernel: `ScopeDelegation` gains `ownKeys` and `client`.
- Updated dependencies [88eafb3]
- Updated dependencies [7c6b266]
- Updated dependencies [8d25208]
- Updated dependencies [ec0b09a]
- Updated dependencies [87cefa0]
- Updated dependencies [072f479]
- Updated dependencies [5f8679a]
- Updated dependencies [4cf9780]
- Updated dependencies [7740fd7]
- Updated dependencies [f650b58]
- Updated dependencies [a397e9c]
- Updated dependencies [5b732ab]
- Updated dependencies [9ea4990]
- Updated dependencies [1b1a5e5]
  - @substrat-run/contracts@0.244.0
  - @substrat-run/kernel@0.251.0
  - @substrat-run/vertical-host@0.251.0
  - @substrat-run/adapter-cloudflare@0.251.0

## 0.22.39

### Patch Changes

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
  - @substrat-run/vertical-host@0.250.0

## 0.22.38

### Patch Changes

- Updated dependencies [3c421d6]
- Updated dependencies [49dde95]
- Updated dependencies [5b35ebd]
- Updated dependencies [6a054a9]
- Updated dependencies [04a3c2d]
- Updated dependencies [f676c00]
- Updated dependencies [7ce32ea]
- Updated dependencies [539bd9d]
- Updated dependencies [e04d5dc]
- Updated dependencies [5bb84bc]
- Updated dependencies [5409069]
- Updated dependencies [0dbdf1d]
- Updated dependencies [e14e07d]
- Updated dependencies [211a6f6]
- Updated dependencies [913465f]
- Updated dependencies [f76a56d]
  - @substrat-run/contracts@0.242.0
  - @substrat-run/adapter-cloudflare@0.249.0
  - @substrat-run/kernel@0.249.0
  - @substrat-run/vertical-host@0.249.0

## 0.22.37

### Patch Changes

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
- Updated dependencies [fa4b20b]
- Updated dependencies [bdb5e58]
- Updated dependencies [a960fd0]
- Updated dependencies [0f46b43]
  - @substrat-run/contracts@0.241.0
  - @substrat-run/kernel@0.248.0
  - @substrat-run/vertical-host@0.248.0
  - @substrat-run/adapter-cloudflare@0.248.0

## 0.22.36

### Patch Changes

- Updated dependencies [46f1028]
- Updated dependencies [7ada012]
- Updated dependencies [a656ccd]
- Updated dependencies [059f0e6]
- Updated dependencies [a61976d]
- Updated dependencies [fe741d0]
  - @substrat-run/contracts@0.240.0
  - @substrat-run/vertical-host@0.247.0
  - @substrat-run/kernel@0.247.0
  - @substrat-run/adapter-cloudflare@0.247.0

## 0.22.35

### Patch Changes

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
  - @substrat-run/vertical-host@0.246.0

## 0.22.34

### Patch Changes

- Updated dependencies [f7f9233]
- Updated dependencies [713e5a1]
- Updated dependencies [e3a6b75]
- Updated dependencies [3cfd5e1]
- Updated dependencies [443e50b]
- Updated dependencies [f7f9233]
- Updated dependencies [53795e9]
- Updated dependencies [79bc39d]
- Updated dependencies [b5b3fdf]
- Updated dependencies [ff595ca]
- Updated dependencies [edebe33]
- Updated dependencies [679a1a1]
- Updated dependencies [ee54a04]
- Updated dependencies [bfd7658]
- Updated dependencies [3b08edb]
  - @substrat-run/adapter-cloudflare@0.245.0
  - @substrat-run/kernel@0.245.0
  - @substrat-run/contracts@0.238.0
  - @substrat-run/vertical-host@0.245.0

## 0.22.33

### Patch Changes

- Updated dependencies [df6a191]
- Updated dependencies [9e97cf9]
- Updated dependencies [dbb7b4f]
- Updated dependencies [83cae6e]
  - @substrat-run/contracts@0.237.0
  - @substrat-run/adapter-cloudflare@0.244.0
  - @substrat-run/vertical-host@0.244.0
  - @substrat-run/kernel@0.244.0

## 0.22.32

### Patch Changes

- Updated dependencies [a32f2d7]
- Updated dependencies [e15f2ae]
- Updated dependencies [b9b96c4]
  - @substrat-run/kernel@0.243.0
  - @substrat-run/contracts@0.236.0
  - @substrat-run/vertical-host@0.243.0
  - @substrat-run/adapter-cloudflare@0.243.0

## 0.22.31

### Patch Changes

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
  - @substrat-run/adapter-cloudflare@0.242.0
  - @substrat-run/contracts@0.235.0
  - @substrat-run/vertical-host@0.242.0
  - @substrat-run/kernel@0.242.0

## 0.22.30

### Patch Changes

- Updated dependencies [dc779dc]
- Updated dependencies [0cd0ce5]
- Updated dependencies [dbb0db4]
- Updated dependencies [de4e1b6]
- Updated dependencies [cf6b19a]
- Updated dependencies [cf6b19a]
- Updated dependencies [a0bcbf3]
- Updated dependencies [6330a09]
- Updated dependencies [227a670]
- Updated dependencies [b317e75]
- Updated dependencies [7c081e4]
- Updated dependencies [fe47c84]
  - @substrat-run/adapter-cloudflare@0.241.0
  - @substrat-run/contracts@0.234.0
  - @substrat-run/vertical-host@0.241.0
  - @substrat-run/kernel@0.241.0

## 0.22.29

### Patch Changes

- @substrat-run/adapter-cloudflare@0.240.0
- @substrat-run/kernel@0.240.0
- @substrat-run/vertical-host@0.240.0

## 0.22.28

### Patch Changes

- Updated dependencies [afbf6a0]
- Updated dependencies [469e099]
  - @substrat-run/contracts@0.233.0
  - @substrat-run/adapter-cloudflare@0.239.0
  - @substrat-run/kernel@0.239.0
  - @substrat-run/vertical-host@0.239.0

## 0.22.27

### Patch Changes

- Updated dependencies [354b35d]
- Updated dependencies [96a37a4]
- Updated dependencies [1c447c8]
  - @substrat-run/kernel@0.238.0
  - @substrat-run/adapter-cloudflare@0.238.0
  - @substrat-run/contracts@0.232.0
  - @substrat-run/vertical-host@0.238.0

## 0.22.26

### Patch Changes

- 5df48d4: Give a selected Auth Server deployment a live mail broker behind an off-by-default control-plane setting. The broker reads mail intent status and kicks the existing sender through a service binding. Addresses and sign-in material stay in the issuer's journal.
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
- Updated dependencies [eb876b3]
- Updated dependencies [c6dc32b]
- Updated dependencies [c08b4b2]
- Updated dependencies [fedc0b9]
- Updated dependencies [f51992b]
- Updated dependencies [e8470fd]
  - @substrat-run/adapter-cloudflare@0.237.0
  - @substrat-run/kernel@0.237.0
  - @substrat-run/contracts@0.231.0
  - @substrat-run/vertical-host@0.237.0

## 0.22.25

### Patch Changes

- Updated dependencies [aa83d58]
- Updated dependencies [da38438]
- Updated dependencies [572cde1]
  - @substrat-run/contracts@0.230.0
  - @substrat-run/kernel@0.236.0
  - @substrat-run/adapter-cloudflare@0.236.0
  - @substrat-run/vertical-host@0.236.0

## 0.22.24

### Patch Changes

- Updated dependencies [3c6fc24]
- Updated dependencies [ac408ee]
- Updated dependencies [450c0c7]
- Updated dependencies [8b9ef34]
- Updated dependencies [521a201]
- Updated dependencies [9398f79]
- Updated dependencies [f57b9ba]
- Updated dependencies [560f4b5]
- Updated dependencies [4277fa5]
- Updated dependencies [b1c3a12]
- Updated dependencies [3a2e290]
  - @substrat-run/contracts@0.229.0
  - @substrat-run/kernel@0.235.0
  - @substrat-run/adapter-cloudflare@0.235.0
  - @substrat-run/vertical-host@0.235.0

## 0.22.23

### Patch Changes

- Updated dependencies [8b0e3a1]
- Updated dependencies [e047994]
- Updated dependencies [771d729]
  - @substrat-run/adapter-cloudflare@0.234.0
  - @substrat-run/kernel@0.234.0
  - @substrat-run/contracts@0.228.0
  - @substrat-run/vertical-host@0.234.0

## 0.22.22

### Patch Changes

- Updated dependencies [4ff7ea5]
  - @substrat-run/adapter-cloudflare@0.233.0
  - @substrat-run/kernel@0.233.0
  - @substrat-run/vertical-host@0.233.0

## 0.22.21

### Patch Changes

- Updated dependencies [918f7dc]
  - @substrat-run/kernel@0.232.0
  - @substrat-run/adapter-cloudflare@0.232.0
  - @substrat-run/vertical-host@0.232.0

## 0.22.20

### Patch Changes

- b4c4557: `prompt=select_account` (an app's "switch user") opens the sign-in screen even when someone is signed in, and returns to the app as whoever signs in, instead of ending on `unsupported_prompt_select_account`.
- Updated dependencies [4b04443]
- Updated dependencies [e273102]
- Updated dependencies [0bb7447]
- Updated dependencies [65ad95f]
- Updated dependencies [a434960]
  - @substrat-run/kernel@0.231.0
  - @substrat-run/adapter-cloudflare@0.231.0
  - @substrat-run/contracts@0.227.0
  - @substrat-run/vertical-host@0.231.0

## 0.22.19

### Patch Changes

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
  - @substrat-run/contracts@0.226.0
  - @substrat-run/adapter-cloudflare@0.230.0
  - @substrat-run/kernel@0.230.0
  - @substrat-run/vertical-host@0.230.0

## 0.22.18

### Patch Changes

- Updated dependencies [6611c38]
- Updated dependencies [c5e1e81]
- Updated dependencies [7560d7e]
- Updated dependencies [7973d74]
- Updated dependencies [a55feb3]
- Updated dependencies [c5172a4]
  - @substrat-run/kernel@0.229.0
  - @substrat-run/adapter-cloudflare@0.229.0
  - @substrat-run/contracts@0.225.0
  - @substrat-run/vertical-host@0.229.0

## 0.22.17

### Patch Changes

- Updated dependencies [2234c6e]
  - @substrat-run/kernel@0.228.0
  - @substrat-run/adapter-cloudflare@0.228.0
  - @substrat-run/vertical-host@0.228.0

## 0.22.16

### Patch Changes

- Updated dependencies [9fb1665]
- Updated dependencies [8803a2e]
- Updated dependencies [7d29b73]
- Updated dependencies [f35dee5]
  - @substrat-run/contracts@0.224.0
  - @substrat-run/kernel@0.227.0
  - @substrat-run/vertical-host@0.227.0
  - @substrat-run/adapter-cloudflare@0.227.0

## 0.22.15

### Patch Changes

- Updated dependencies [ac7d2b2]
- Updated dependencies [057f0f6]
- Updated dependencies [0014341]
- Updated dependencies [4672ad5]
- Updated dependencies [74f641d]
- Updated dependencies [21c6884]
- Updated dependencies [ded5691]
- Updated dependencies [2bb922f]
  - @substrat-run/contracts@0.223.0
  - @substrat-run/adapter-cloudflare@0.226.0
  - @substrat-run/vertical-host@0.226.0
  - @substrat-run/kernel@0.226.0

## 0.22.14

### Patch Changes

- Updated dependencies [1641e0e]
- Updated dependencies [1b5e68b]
- Updated dependencies [2a1ff59]
- Updated dependencies [4679062]
  - @substrat-run/contracts@0.222.0
  - @substrat-run/kernel@0.225.0
  - @substrat-run/vertical-host@0.225.0
  - @substrat-run/adapter-cloudflare@0.225.0

## 0.22.13

### Patch Changes

- a7b79c7: The Auth Server's mail journal is compared with its delivery broker in shadow (#3695): the drain's pending read tells a deployment its broker mode (`listPlatformRequests` takes it), the issuer hands each new mail intent to its broker with ids and times only, and its deployment answers the staff comparison at `/internal/delivery-comparison`. `@substrat-run/adapter-cloudflare/delivery-broker` exports the broker class on its own, for a deployment that runs no scope object.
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
  - @substrat-run/kernel@0.224.0
  - @substrat-run/vertical-host@0.224.0
  - @substrat-run/adapter-cloudflare@0.224.0

## 0.22.12

### Patch Changes

- Updated dependencies [5d5f3ed]
- Updated dependencies [289cd2f]
- Updated dependencies [1aa89fd]
- Updated dependencies [0092dbe]
- Updated dependencies [1c6cc6c]
- Updated dependencies [46c93a4]
  - @substrat-run/contracts@0.220.0
  - @substrat-run/kernel@0.223.0
  - @substrat-run/connector-microsoft365@0.2.0
  - @substrat-run/vertical-host@0.223.0

## 0.22.11

### Patch Changes

- 2d5929c: The platform build refuses a release whose `model.json`, `openapi.json` or `PERMISSIONS.md` is not what its source emits, naming the file, its first differing line and the fix (D-76). `substrat surface [--check]` re-emits the three files, and `renderPermissionsMd` renders `PERMISSIONS.md` at the model-emit version a vertical pins.
- Updated dependencies [53a581f]
- Updated dependencies [06cf84b]
- Updated dependencies [69c325b]
- Updated dependencies [f8dc58a]
- Updated dependencies [7bea491]
- Updated dependencies [cf0db46]
- Updated dependencies [232fb4b]
- Updated dependencies [fadc634]
- Updated dependencies [06d2e26]
- Updated dependencies [6430df5]
- Updated dependencies [652bcd2]
- Updated dependencies [0b9b689]
- Updated dependencies [d7e511e]
- Updated dependencies [7c1076e]
- Updated dependencies [fdfac61]
- Updated dependencies [f4e617e]
- Updated dependencies [7511bed]
  - @substrat-run/contracts@0.219.0
  - @substrat-run/kernel@0.222.0
  - @substrat-run/vertical-host@0.222.0

## 0.22.10

### Patch Changes

- 96c9732: A hosted Auth Server asks for its mail by writing (#3374, decision (e)): password resets, verification mail, invitations and sign-in codes are intents in the issuer's own journal, which the platform's drain sends and clears once each settles. Platform sign-in's self-heal no longer presents the shared credential: the control plane accepts the caller the dispatch proves instead.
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
  - @substrat-run/contracts@0.218.0
  - @substrat-run/vertical-host@0.221.0

## 0.22.9

### Patch Changes

- Updated dependencies [fd1e996]
- Updated dependencies [18dfdd1]
- Updated dependencies [03cfce7]
- Updated dependencies [eca063b]
- Updated dependencies [5a7c352]
- Updated dependencies [d99ca35]
- Updated dependencies [7585f4b]
- Updated dependencies [519ecf6]
- Updated dependencies [d3fd2fe]
- Updated dependencies [2ba3690]
- Updated dependencies [96e37e5]
- Updated dependencies [d8fbc54]
- Updated dependencies [e4efe22]
- Updated dependencies [ad571cd]
- Updated dependencies [c371644]
- Updated dependencies [48153f0]
- Updated dependencies [2997564]
- Updated dependencies [6eb94fa]
- Updated dependencies [47b178c]
- Updated dependencies [a7adfc9]
- Updated dependencies [f1ace58]
- Updated dependencies [119da9c]
  - @substrat-run/contracts@0.217.0
  - @substrat-run/kernel@0.220.0
  - @substrat-run/vertical-host@0.220.0

## 0.22.8

### Patch Changes

- Updated dependencies [9290962]
  - @substrat-run/kernel@0.219.0
  - @substrat-run/vertical-host@0.219.0

## 0.22.7

### Patch Changes

- Updated dependencies [0c989be]
- Updated dependencies [dd02b09]
- Updated dependencies [2f73fad]
- Updated dependencies [da60535]
- Updated dependencies [33d7f4e]
- Updated dependencies [facde08]
- Updated dependencies [80a2aa4]
- Updated dependencies [ac1eb7b]
  - @substrat-run/contracts@0.216.0
  - @substrat-run/kernel@0.218.0
  - @substrat-run/vertical-host@0.218.0

## 0.22.6

### Patch Changes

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
- Updated dependencies [1c3b47f]
- Updated dependencies [5f58671]
- Updated dependencies [cc4a402]
- Updated dependencies [7dcef43]
  - @substrat-run/vertical-host@0.217.0
  - @substrat-run/kernel@0.217.0
  - @substrat-run/contracts@0.215.0

## 0.22.5

### Patch Changes

- Updated dependencies [40c58f5]
- Updated dependencies [84ad789]
  - @substrat-run/kernel@0.216.0
  - @substrat-run/vertical-host@0.216.0

## 0.22.4

### Patch Changes

- Updated dependencies [291c401]
- Updated dependencies [27b025e]
  - @substrat-run/kernel@0.215.0
  - @substrat-run/vertical-host@0.215.0

## 0.22.3

### Patch Changes

- Updated dependencies [fdfcc48]
- Updated dependencies [d419e56]
- Updated dependencies [72300c5]
  - @substrat-run/contracts@0.214.0
  - @substrat-run/vertical-host@0.214.0
  - @substrat-run/kernel@0.214.0

## 0.22.2

### Patch Changes

- Updated dependencies [b6ac54e]
- Updated dependencies [86b1995]
  - @substrat-run/contracts@0.213.0
  - @substrat-run/kernel@0.213.0
  - @substrat-run/vertical-host@0.213.0

## 0.22.1

### Patch Changes

- Updated dependencies [7506838]
- Updated dependencies [f7dae19]
  - @substrat-run/kernel@0.212.0
  - @substrat-run/contracts@0.212.0
  - @substrat-run/vertical-host@0.212.0

## 0.22.0

### Minor Changes

- 47d9057: An issuer can delete what has expired: sessions, OAuth access and refresh tokens, sign-in challenges and client-assertion markers, once each is past its expiry plus a grace (`PRUNE_GRACE_HOURS`, 24 by default). Off unless `PRUNE_EXPIRED` is set: `count` logs what would be deleted and deletes nothing, `on` deletes in small batches from the issuer's own timer. A session is kept while any token still names it, and a refresh token while an access token or its rotation window does. Adds `expires_at` indexes to those tables, built once on the first start after the deploy.

### Patch Changes

- Updated dependencies [f059ec8]
- Updated dependencies [48f81c6]
- Updated dependencies [f2df1c8]
- Updated dependencies [d909214]
- Updated dependencies [ae9dfd2]
- Updated dependencies [e50545c]
- Updated dependencies [d4b2c07]
  - @substrat-run/vertical-host@0.211.0
  - @substrat-run/contracts@0.211.0
  - @substrat-run/kernel@0.211.0

## 0.21.0

### Minor Changes

- f2e9fa3: An install can draw its sign-in screens inside its own HTML page, a Liquid page template written the way Auth0's Universal Login page templates are: `{%- auth0:head -%}` and `{%- auth0:widget -%}` plus the application, branding, language, screen, tenant and signed-in person to print. Set it on the console's Branding page, with a live preview of each screen in both languages, or through `/api/v2/branding/templates/universal-login`. A template that does not render on every screen is refused on save, and one that fails when a page is opened falls back to the built-in page. See `PAGE-TEMPLATES.md`.

### Patch Changes

- Updated dependencies [5c87d2a]
- Updated dependencies [9287e1d]
  - @substrat-run/contracts@0.210.0
  - @substrat-run/kernel@0.210.0
  - @substrat-run/vertical-host@0.210.0

## 0.20.0

### Minor Changes

- 29f25bc: "Require email verification" is now a setting of the Username-Password connection, saved on the connection from its Settings tab, rather than the issuer-wide `REQUIRE_EMAIL_VERIFICATION` environment setting. An issuer that set the environment setting keeps its behaviour: it is read until the connection has a value of its own, and the Settings tab says when that is happening. The environment setting is deprecated.
- fdb06f6: Invite links open sign-up with the address filled in (#3345).
  - `@substrat-run/demo-auth-server`: `prompt=create` and `screen_hint=signup` open "Create account", and the request now resumes to the application after sign-up or sign-in instead of returning to sign-up.
  - `@substrat-run/demo-auth-server-app`: `login_hint` pre-fills the sign-in, identifier-first and sign-up forms. With sign-up closed, the sign-in form says so.
  - `@substrat-run/oidc-rp`: `beginLogin` and `/api/auth/login` accept `prompt=create`, sent only to an issuer that advertises it, with `screen_hint=signup`.
  - `@substrat-run/vertical-auth`: `mountMemberInvites` hands `send` a `signInUrl` for the invite mail, and `/api/auth/login` forwards `prompt=create`.

### Patch Changes

- c1192a7: Deleting a user works again for anyone who had signed in to an app: it no longer fails halfway. Their sessions, refresh tokens and consents end at once; an access token an API verifies by itself stays valid until it expires. Both Remove buttons ask first.
- Updated dependencies [fa85e62]
- Updated dependencies [fdb06f6]
  - @substrat-run/contracts@0.209.0
  - @substrat-run/kernel@0.209.0
  - @substrat-run/oidc-rp@0.16.0
  - @substrat-run/vertical-host@0.209.0

## 0.19.3

### Patch Changes

- d51de8b: A machine application's Scopes list shows each checkbox beside its scope name, instead of boxes in the middle of the row and wrapped names at the right edge.
- Updated dependencies [188d7a2]
  - @substrat-run/contracts@0.208.0
  - @substrat-run/kernel@0.208.0
  - @substrat-run/vertical-host@0.208.0

## 0.19.2

### Patch Changes

- Updated dependencies [ef699c1]
- Updated dependencies [ef699c1]
- Updated dependencies [98e8423]
  - @substrat-run/contracts@0.207.0
  - @substrat-run/kernel@0.207.0
  - @substrat-run/vertical-host@0.207.0

## 0.19.1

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
  - @substrat-run/vertical-host@0.206.0

## 0.19.0

### Minor Changes

- 5608227: An Auth Server can now require a verified email address before a password signs anyone in: the new `REQUIRE_EMAIL_VERIFICATION` setting, a switch on the Username-Password connection's Settings tab, off by default. With it on, a new account is signed in by the link in its verification mail, and that link carries someone an application sent here back to that application. An unverified person who signs in with the right password is told to check their inbox and sent a fresh link.

### Patch Changes

- 3b8ba29: Platform sign-in can no longer leave an Auth Server holding a relay secret the relay has rotated away: overlapping reconciles take turns to hand out a secret, each secret carries a generation the install checks, and an install holding a dead one gets a fresh one on its next reconcile.
- Updated dependencies [dccd345]
- Updated dependencies [d7a79e5]
- Updated dependencies [af44e9e]
- Updated dependencies [3b8ba29]
- Updated dependencies [b83cf97]
- Updated dependencies [95a6184]
  - @substrat-run/contracts@0.205.0
  - @substrat-run/kernel@0.205.0
  - @substrat-run/vertical-host@0.205.0

## 0.18.12

### Patch Changes

- Updated dependencies [dd3c1ad]
- Updated dependencies [0e9e717]
  - @substrat-run/contracts@0.204.0
  - @substrat-run/kernel@0.204.0
  - @substrat-run/vertical-host@0.204.0

## 0.18.11

### Patch Changes

- Updated dependencies [f1f01b0]
  - @substrat-run/contracts@0.203.0
  - @substrat-run/kernel@0.203.0
  - @substrat-run/vertical-host@0.203.0

## 0.18.10

### Patch Changes

- 44ce6fd: A managed tenant's sign-in client is registered once at its manager's auth server, keyed by its scope, so a retried `provision-tenant` reuses it. Deleting the tenant takes it off that auth server's account pages, and reaping it removes its client there too (#3261).
- f642a08: An Auth Server install can ask the platform to register it for platform-provided social sign-in itself (#1544). Opening its Connections page asks when it holds no relay client or lacks a provider the relay serves, at most once an hour, and a "Set up platform sign-in" button asks on demand and shows what the platform answered. The platform reconciles only the calling install's own scope, and never rotates the secret of an install that says it already holds a client.
- Updated dependencies [7892b6b]
- Updated dependencies [ef4631e]
- Updated dependencies [d8530ae]
- Updated dependencies [44ce6fd]
- Updated dependencies [54fbd42]
- Updated dependencies [b59a4af]
- Updated dependencies [f642a08]
  - @substrat-run/contracts@0.202.0
  - @substrat-run/vertical-host@0.202.0
  - @substrat-run/kernel@0.202.0

## 0.18.9

### Patch Changes

- Updated dependencies [1f564fe]
- Updated dependencies [1f564fe]
- Updated dependencies [e210618]
  - @substrat-run/contracts@0.201.0
  - @substrat-run/oidc-rp@0.15.0
  - @substrat-run/kernel@0.201.0
  - @substrat-run/vertical-host@0.201.0

## 0.18.8

### Patch Changes

- Updated dependencies [53679f8]
- Updated dependencies [5f0276e]
- Updated dependencies [d08db0d]
- Updated dependencies [2c4a11d]
- Updated dependencies [20cdb03]
- Updated dependencies [d62a936]
- Updated dependencies [d93c0de]
- Updated dependencies [eb34bb2]
- Updated dependencies [12ea0e6]
- Updated dependencies [f648aa8]
  - @substrat-run/contracts@0.200.0
  - @substrat-run/kernel@0.200.0
  - @substrat-run/vertical-host@0.200.0

## 0.18.7

### Patch Changes

- Updated dependencies [cdd061a]
- Updated dependencies [1227128]
  - @substrat-run/contracts@0.199.0
  - @substrat-run/vertical-host@0.199.0
  - @substrat-run/kernel@0.199.0

## 0.18.6

### Patch Changes

- Updated dependencies [e52951e]
- Updated dependencies [a7d4147]
- Updated dependencies [f57381d]
- Updated dependencies [f57381d]
- Updated dependencies [db1b0df]
- Updated dependencies [344f406]
- Updated dependencies [f57381d]
- Updated dependencies [70d8dc5]
- Updated dependencies [f57381d]
- Updated dependencies [e52951e]
- Updated dependencies [f57381d]
  - @substrat-run/contracts@0.198.0
  - @substrat-run/kernel@0.198.0
  - @substrat-run/vertical-host@0.198.0
  - @substrat-run/oidc-rp@0.14.0

## 0.18.5

### Patch Changes

- Updated dependencies [7b93798]
- Updated dependencies [2fd76c2]
  - @substrat-run/kernel@0.197.0
  - @substrat-run/vertical-host@0.197.0
  - @substrat-run/contracts@0.197.0

## 0.18.4

### Patch Changes

- 12933eb: An app can declare the issuer scopes its machine client needs, as `substrat.issuerScopes` in package.json (for example `["read:users", "users:provision"]`), and `substrat push` carries the declaration in the manifest. A sign-in scope or a malformed one is refused before upload. The team auth-server gains the two platform-gated routes that register, converge and remove one machine client per app, bounded by `MACHINE_SCOPES`. Nothing registers a client at install yet: the dashboard half follows.
- Updated dependencies [12933eb]
- Updated dependencies [8757b2c]
- Updated dependencies [77ce7f0]
  - @substrat-run/contracts@0.196.0
  - @substrat-run/kernel@0.196.0
  - @substrat-run/vertical-host@0.196.0

## 0.18.3

### Patch Changes

- Updated dependencies [7ce7202]
  - @substrat-run/contracts@0.195.0
  - @substrat-run/kernel@0.195.0
  - @substrat-run/vertical-host@0.195.0

## 0.18.2

### Patch Changes

- Updated dependencies [7d95a78]
- Updated dependencies [0dab770]
  - @substrat-run/kernel@0.194.0
  - @substrat-run/contracts@0.194.0
  - @substrat-run/vertical-host@0.194.0

## 0.18.1

### Patch Changes

- Updated dependencies [0ed73dd]
- Updated dependencies [15e97c6]
  - @substrat-run/contracts@0.193.0
  - @substrat-run/kernel@0.193.0
  - @substrat-run/vertical-host@0.193.0

## 0.18.0

### Minor Changes

- 0e3d4df: An operator's app can read the issuer's people through a strict subset of the Auth0 Management API (`POST /oauth/token`, `GET /api/v2/users-by-email`, `GET /api/v2/users/{id}`), with `last_login` and `logins_count` kept for as long as the person exists, and when each application last got a token for them. Opt in by adding `read:users` to `MACHINE_SCOPES`.
- 68239f3: A SCIM 2.0 server at `/scim/v2` provisions people ahead of their first sign-in, with a BankID attached, a dry run, and Bulk.

### Patch Changes

- Updated dependencies [d272d9b]
  - @substrat-run/kernel@0.192.0
  - @substrat-run/vertical-host@0.192.0
  - @substrat-run/contracts@0.192.0

## 0.17.20

### Patch Changes

- 9df9fc2: The sign-in log records password, BankID and every other sign-in the issuer decides itself, refusals included, and keeps 30 days.
- ddb42c6: Every log line names the version that wrote it, and the console's Settings page shows the version the issuer is serving.
- Updated dependencies [5464d57]
- Updated dependencies [ca94c35]
- Updated dependencies [86e51bd]
- Updated dependencies [86e51bd]
  - @substrat-run/kernel@0.191.0
  - @substrat-run/vertical-host@0.191.0
  - @substrat-run/contracts@0.191.0

## 0.17.19

### Patch Changes

- 5631f4c: The hosted sign-in screens are light by default, an issuer has a theme of its own, and a theme can carry raw CSS. Better Auth 1.7.18.
- cbc3465: The hosted sign-in screens, their errors and their mail are in Swedish and English, chosen from the application's request, the person's choice, the browser and the issuer's default.
- ffe4764: A theme file can limit an application's sign-in to some languages with `languages`, the first being its default.
- ffe4764: A theme file can reword any hosted screen, per language, alongside its colors and CSS.
- Updated dependencies [e2a6b1f]
  - @substrat-run/contracts@0.190.2
  - @substrat-run/kernel@0.190.2
  - @substrat-run/vertical-host@0.190.2

## 0.17.18

### Patch Changes

- c9db03c: Sign-out skips the confirmation page only for a request that names its client. An authorize link fetched by anything other than a page load no longer starts an upstream sign-in, and a failure starting one falls back to the login screen.
- 30bc0ec: A client with domain routes no longer skips the login screen, which could send a person round the same upstream forever, and a refused logout confirmation leaves the page up instead of an error.
- Updated dependencies [c9db03c]
- Updated dependencies [f0dd3fe]
- Updated dependencies [3c0c8e8]
  - @substrat-run/contracts@0.190.1
  - @substrat-run/kernel@0.190.1
  - @substrat-run/vertical-host@0.190.1

## 0.17.17

### Patch Changes

- c96e47b: Signing out of an application ends the session and returns to the application straight away, with no "Confirm logout" page and no "The logout confirmation is invalid or expired" error. An application narrowed to a single redirect-based upstream (Microsoft, Google, a generic OIDC provider), with password sign-in off, now sends a signed-out visitor from `/oauth2/authorize` straight to that upstream, with no login screen in between.
- Updated dependencies [de51bee]
  - @substrat-run/contracts@0.190.0
  - @substrat-run/kernel@0.190.0
  - @substrat-run/vertical-host@0.190.0

## 0.17.16

### Patch Changes

- Updated dependencies [dde9f11]
- Updated dependencies [4e3086b]
- Updated dependencies [3632ef6]
- Updated dependencies [1da4079]
  - @substrat-run/vertical-host@0.189.0
  - @substrat-run/contracts@0.189.0
  - @substrat-run/kernel@0.189.0

## 0.17.15

### Patch Changes

- Updated dependencies [8bbd127]
- Updated dependencies [da48705]
  - @substrat-run/kernel@0.188.0
  - @substrat-run/vertical-host@0.188.0
  - @substrat-run/contracts@0.188.0

## 0.17.14

### Patch Changes

- Updated dependencies [c31c3d6]
- Updated dependencies [86f40c2]
  - @substrat-run/contracts@0.187.0
  - @substrat-run/kernel@0.187.0
  - @substrat-run/vertical-host@0.187.0

## 0.17.13

### Patch Changes

- Updated dependencies [589ae99]
- Updated dependencies [5ece1dc]
- Updated dependencies [179b4ae]
- Updated dependencies [aba7e34]
- Updated dependencies [6a3b322]
  - @substrat-run/contracts@0.186.0
  - @substrat-run/vertical-host@0.186.0
  - @substrat-run/kernel@0.186.0

## 0.17.12

### Patch Changes

- Updated dependencies [cffd8d7]
- Updated dependencies [7c04a4e]
  - @substrat-run/contracts@0.185.0
  - @substrat-run/kernel@0.185.0
  - @substrat-run/vertical-host@0.185.0

## 0.17.11

### Patch Changes

- Updated dependencies [f1bd46f]
  - @substrat-run/contracts@0.184.0
  - @substrat-run/kernel@0.184.0
  - @substrat-run/vertical-host@0.184.0

## 0.17.10

### Patch Changes

- Updated dependencies [6a85238]
- Updated dependencies [c17ba1a]
- Updated dependencies [aa567d3]
  - @substrat-run/kernel@0.183.0
  - @substrat-run/contracts@0.183.0
  - @substrat-run/vertical-host@0.183.0

## 0.17.9

### Patch Changes

- Updated dependencies [ab2cbdd]
  - @substrat-run/contracts@0.182.0
  - @substrat-run/kernel@0.182.0
  - @substrat-run/vertical-host@0.182.0

## 0.17.8

### Patch Changes

- Updated dependencies [4808495]
  - @substrat-run/contracts@0.181.0
  - @substrat-run/kernel@0.181.0
  - @substrat-run/vertical-host@0.181.0

## 0.17.7

### Patch Changes

- Updated dependencies [fd7be61]
  - @substrat-run/contracts@0.180.0
  - @substrat-run/kernel@0.180.0
  - @substrat-run/vertical-host@0.180.0

## 0.17.6

### Patch Changes

- Updated dependencies [f45974b]
- Updated dependencies [1784e1c]
- Updated dependencies [994a35f]
  - @substrat-run/contracts@0.179.0
  - @substrat-run/kernel@0.179.0
  - @substrat-run/vertical-host@0.179.0

## 0.17.5

### Patch Changes

- Updated dependencies [5c62ade]
- Updated dependencies [578b967]
- Updated dependencies [251a62b]
- Updated dependencies [6984d2a]
- Updated dependencies [251a62b]
- Updated dependencies [251a62b]
  - @substrat-run/contracts@0.178.0
  - @substrat-run/kernel@0.178.0
  - @substrat-run/vertical-host@0.178.0

## 0.17.4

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
  - @substrat-run/vertical-host@0.177.0

## 0.17.3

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
  - @substrat-run/vertical-host@0.176.0

## 0.17.2

### Patch Changes

- Updated dependencies [37e3153]
- Updated dependencies [ac9be30]
  - @substrat-run/contracts@0.175.0
  - @substrat-run/kernel@0.175.0
  - @substrat-run/vertical-host@0.175.0

## 0.17.1

### Patch Changes

- Updated dependencies [b8b837b]
  - @substrat-run/contracts@0.174.0
  - @substrat-run/vertical-host@0.174.0
  - @substrat-run/kernel@0.174.0

## 0.17.0

### Minor Changes

- 388a941: The auth-server console on the dashboard's shell, regrouped in Auth0's shape: Overview, Applications, APIs, Connections, Security, Users, Logs and Settings, with tabbed detail screens, a Raw tab, a light theme and ⌘K. `@substrat-run/ui` gains `AppShell`, `AccountMenu`, `PageHeader`, `DetailHeader`, `LinkTabs` and the layout primitives, and `Switch` is now a keyboard-reachable `role="switch"` button. The dashboard renders on the shared shell unchanged.

### Patch Changes

- Updated dependencies [77318c1]
- Updated dependencies [6e52001]
  - @substrat-run/kernel@0.173.0
  - @substrat-run/vertical-host@0.173.0
  - @substrat-run/contracts@0.173.0

## 0.16.7

### Patch Changes

- Updated dependencies [e8e51ba]
- Updated dependencies [279c6f3]
- Updated dependencies [06c306f]
- Updated dependencies [da655bf]
  - @substrat-run/contracts@0.172.0
  - @substrat-run/kernel@0.172.0
  - @substrat-run/vertical-host@0.172.0

## 0.16.6

### Patch Changes

- Updated dependencies [2c7b3a7]
- Updated dependencies [e3f11a8]
  - @substrat-run/contracts@0.171.0
  - @substrat-run/vertical-host@0.171.0
  - @substrat-run/kernel@0.171.0

## 0.16.5

### Patch Changes

- Updated dependencies [f0e000d]
- Updated dependencies [0bc0f4a]
- Updated dependencies [d449bd5]
  - @substrat-run/contracts@0.170.0
  - @substrat-run/vertical-host@0.170.0
  - @substrat-run/kernel@0.170.0

## 0.16.4

### Patch Changes

- Updated dependencies [9e6412c]
- Updated dependencies [77d504f]
- Updated dependencies [fb2de85]
  - @substrat-run/contracts@0.169.0
  - @substrat-run/kernel@0.169.0
  - @substrat-run/vertical-host@0.169.0

## 0.16.3

### Patch Changes

- Updated dependencies [e34da92]
  - @substrat-run/contracts@0.168.0
  - @substrat-run/kernel@0.168.0
  - @substrat-run/vertical-host@0.168.0

## 0.16.2

### Patch Changes

- Updated dependencies [280f175]
  - @substrat-run/contracts@0.167.0
  - @substrat-run/kernel@0.167.0
  - @substrat-run/vertical-host@0.167.0

## 0.16.1

### Patch Changes

- 3016d61: Show configured BankID alongside other sign-in providers, with its environment and enabled status. Offer BankID in the providers that can be added when it is unconfigured. Keep its certificate editor and redirect old BankID section links to Sign-in providers.
- Updated dependencies [9499b29]
  - @substrat-run/contracts@0.166.0
  - @substrat-run/kernel@0.166.0
  - @substrat-run/vertical-host@0.166.0

## 0.16.0

### Minor Changes

- c1661e6: Add verified-email fallback for GitHub sign-in when GitHub provides no verified email or the address differs from the dashboard invitation. Send a browser-bound, single-use verification link that expires after ten minutes, then resume the original OIDC request with the verified account email and the same GitHub identity.

  Preserve existing user IDs and require an existing account's fresh session before explicitly connecting an email-less GitHub identity. Refuse automatic account merges, expired or replayed proofs, and addresses belonging to another account. Keep provider restrictions, sign-up policy and invitation checks in place.

  Keep authenticated GitHub profiles usable when the optional email service fails, times out or returns unreadable data. Preserve organization SSO restrictions across all issuer applications before changing an existing email, and respect the expiry of temporary account bans.

  Offer the fallback from dashboard invitation mismatches and distinguish pending email verification in the sign-in log. Recognize the GitHub email plugin as auth adapter code in the boundary linter.

## 0.15.12

### Patch Changes

- Updated dependencies [7df34ee]
  - @substrat-run/contracts@0.165.0
  - @substrat-run/kernel@0.165.0
  - @substrat-run/vertical-host@0.165.0

## 0.15.11

### Patch Changes

- c2aa068: Add safe callback diagnostics to the admin sign-in log so failed federated sign-ins identify the token-exchange or profile-lookup stage. When GitHub returns no email, record a bounded follow-up email check with HTTP status, first-page address counts and permission guidance. Keep tokens, email addresses, profiles and raw exception messages out of these summaries.

## 0.15.10

### Patch Changes

- Updated dependencies [170078f]
- Updated dependencies [3225234]
- Updated dependencies [0e2bc1c]
- Updated dependencies [0b19237]
- Updated dependencies [2ade7ea]
- Updated dependencies [af79679]
- Updated dependencies [1e5a5af]
  - @substrat-run/contracts@0.164.0
  - @substrat-run/vertical-host@0.164.0
  - @substrat-run/kernel@0.164.0

## 0.15.9

### Patch Changes

- Updated dependencies [a22b1e3]
- Updated dependencies [ad35e20]
- Updated dependencies [60eb041]
- Updated dependencies [2eedfee]
  - @substrat-run/vertical-host@0.163.0
  - @substrat-run/kernel@0.163.0
  - @substrat-run/contracts@0.163.0

## 0.15.8

### Patch Changes

- Updated dependencies [3310b4d]
- Updated dependencies [7d71f13]
  - @substrat-run/kernel@0.162.0
  - @substrat-run/vertical-host@0.162.0
  - @substrat-run/contracts@0.162.0

## 0.15.7

### Patch Changes

- Updated dependencies [d52ad61]
- Updated dependencies [7d34c2c]
- Updated dependencies [1e7e16e]
- Updated dependencies [8bb7be5]
- Updated dependencies [2dfc19b]
- Updated dependencies [5279112]
- Updated dependencies [91a5ea1]
- Updated dependencies [5d2db6c]
- Updated dependencies [81a07aa]
- Updated dependencies [14ce171]
  - @substrat-run/kernel@0.161.0
  - @substrat-run/contracts@0.161.0
  - @substrat-run/vertical-host@0.161.0

## 0.15.6

### Patch Changes

- Updated dependencies [8e8af88]
- Updated dependencies [f0b5904]
- Updated dependencies [763957c]
- Updated dependencies [bc51fe0]
- Updated dependencies [361136b]
- Updated dependencies [581a697]
- Updated dependencies [dc3b911]
- Updated dependencies [649cbda]
- Updated dependencies [a283098]
- Updated dependencies [95bdb79]
- Updated dependencies [26db572]
- Updated dependencies [5554dad]
- Updated dependencies [279f8e8]
- Updated dependencies [c304fbd]
- Updated dependencies [69868f3]
- Updated dependencies [6b49305]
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
  - @substrat-run/vertical-host@0.160.0

## 0.15.5

### Patch Changes

- Updated dependencies [6aad0fb]
  - @substrat-run/contracts@0.159.0
  - @substrat-run/kernel@0.159.0
  - @substrat-run/vertical-host@0.159.0

## 0.15.4

### Patch Changes

- Updated dependencies [3ca238f]
  - @substrat-run/vertical-host@0.158.0
  - @substrat-run/contracts@0.158.0
  - @substrat-run/kernel@0.158.0

## 0.15.3

### Patch Changes

- Updated dependencies [d0af665]
- Updated dependencies [156febd]
  - @substrat-run/contracts@0.157.0
  - @substrat-run/vertical-host@0.157.0
  - @substrat-run/kernel@0.157.0

## 0.15.2

### Patch Changes

- Updated dependencies [8bbf7e9]
- Updated dependencies [c5052f9]
- Updated dependencies [55a4dae]
- Updated dependencies [1344288]
  - @substrat-run/kernel@0.156.0
  - @substrat-run/contracts@0.156.0
  - @substrat-run/vertical-host@0.156.0

## 0.15.1

### Patch Changes

- Updated dependencies [6933146]
- Updated dependencies [35bdba2]
- Updated dependencies [10b7e03]
  - @substrat-run/contracts@0.155.0
  - @substrat-run/kernel@0.155.0
  - @substrat-run/vertical-host@0.155.0

## 0.15.0

### Minor Changes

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

### Patch Changes

- Updated dependencies [bf18880]
- Updated dependencies [34c4455]
- Updated dependencies [34c4455]
- Updated dependencies [1872bb7]
  - @substrat-run/contracts@0.154.0
  - @substrat-run/kernel@0.154.0
  - @substrat-run/vertical-host@0.154.0

## 0.14.7

### Patch Changes

- Updated dependencies [1a064a0]
  - @substrat-run/kernel@0.153.0
  - @substrat-run/vertical-host@0.153.0
  - @substrat-run/contracts@0.153.0

## 0.14.6

### Patch Changes

- Updated dependencies [482e9b7]
- Updated dependencies [8c04244]
  - @substrat-run/contracts@0.152.0
  - @substrat-run/vertical-host@0.152.0
  - @substrat-run/kernel@0.152.0

## 0.14.5

### Patch Changes

- Updated dependencies [8273013]
- Updated dependencies [e829918]
- Updated dependencies [5436493]
- Updated dependencies [4efc88d]
- Updated dependencies [a667881]
- Updated dependencies [f614b00]
- Updated dependencies [a00c87a]
- Updated dependencies [8273013]
  - @substrat-run/contracts@0.151.0
  - @substrat-run/vertical-host@0.151.0
  - @substrat-run/kernel@0.151.0

## 0.14.4

### Patch Changes

- Updated dependencies [6b22e85]
- Updated dependencies [57700ea]
- Updated dependencies [52cc41f]
- Updated dependencies [52cc41f]
- Updated dependencies [9024575]
- Updated dependencies [5f77e74]
  - @substrat-run/oidc-rp@0.13.0
  - @substrat-run/kernel@0.150.0
  - @substrat-run/vertical-host@0.150.0
  - @substrat-run/contracts@0.150.0

## 0.14.3

### Patch Changes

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
  - @substrat-run/contracts@0.149.0
  - @substrat-run/oidc-rp@0.12.0
  - @substrat-run/vertical-host@0.149.0

## 0.14.2

### Patch Changes

- abd7f0f: The user import's preview and report warn about new people imported without `email_verified` (part of #1359). A relying party that identifies someone by address refuses an unverified one, so an export that dropped the column would lock every imported person out of a staff roster or an invite after cutover. The dry run now counts new people whose file entry carries no flag apart from those it reads as not verified, and says how to fix the export. Each created outcome carries the entry's own flag (`null` when it had none), and the result carries `unverified: { unasserted, unverified }`. What is stored is unchanged: an entry with no flag is still imported as unverified, and a person merged onto an existing row keeps the flag already stored.
- 02a72f0: The application's sign-in settings show their methods at once. The "Accept every method this issuer offers" switch used to hide everything else, including "Require an SMS code after the password", so an operator could not find the option. Every method is now listed, all ticked for an application with no policy; the first change turns that into an explicit list, and "Back to every method" returns to the default, with the SMS step, "Ask for email first" and any domain rules cleared, so the form never shows a setting that saving would not store.

  A login page now stays valid for 30 minutes instead of 10 (`codeExpiresIn`, which is also the authorization code's lifetime). The SMS step refuses an expired sign-in before an SMS is sent, and the screen says so with a "Start again" button instead of showing `invalid_signature` after the code has been typed. The time left is measured from when the page loaded rather than read off the device clock, so a phone or laptop whose clock is wrong is not locked out of the step.

- 55c4df4: Register machine-to-machine (`client_credentials`) clients, gated by `MACHINE_SCOPES`. The console gains a `machine` application type: no redirect URIs, consent or sign-in policy, a secret shown once, and scopes chosen from the issuer's `MACHINE_SCOPES` list. Unset, no machine client can be registered or get a token. The token endpoint holds every request to the list as it is now, and machine scopes are never granted through a person's sign-in.
- Updated dependencies [ad3ca19]
- Updated dependencies [c4a0352]
- Updated dependencies [f855218]
- Updated dependencies [24ae42f]
- Updated dependencies [a8b0842]
- Updated dependencies [00253e0]
- Updated dependencies [a9cbb6d]
- Updated dependencies [7f8c6bf]
- Updated dependencies [d175d87]
- Updated dependencies [1bf5425]
  - @substrat-run/contracts@0.148.0
  - @substrat-run/kernel@0.148.0
  - @substrat-run/vertical-host@0.148.0
  - @substrat-run/oidc-rp@0.11.1

## 0.14.1

### Patch Changes

- Updated dependencies [9926c53]
- Updated dependencies [d5a7045]
- Updated dependencies [7a1ab65]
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
  - @substrat-run/vertical-host@0.147.0

## 0.14.0

### Minor Changes

- 492e30a: Identifier-first sign-in, per application. An application can ask for an email (or BankID) first and pick the method from the address: addresses at a configured domain are sent to one provider and can sign in no other way, everyone else gets the password form — with the SMS code after it when the application requires one. The rule is enforced at the authorize endpoint, so a password registered under a routed address does not get a code. The application editor now lays the settings out as start screen, methods open to everyone, domain rules and a preview of what people will see.

### Patch Changes

- Updated dependencies [381f120]
- Updated dependencies [a55d75e]
- Updated dependencies [56b0af0]
  - @substrat-run/contracts@0.146.0
  - @substrat-run/kernel@0.146.0
  - @substrat-run/vertical-host@0.146.0

## 0.13.1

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
  - @substrat-run/vertical-host@0.145.0

## 0.13.0

### Minor Changes

- 3c70f79: People can be moved here from another issuer without a password reset. `POST /api/admin/users/import` (administrators only) writes up to 500 people per call, and each call commits completely or not at all: each keeps the id their old issuer gave them, so relying parties that know them by that `sub` still recognise them. Each person can bring a bcrypt password hash and the upstream identities they signed in with (GitHub, Google, …). Sign-in accepts the imported bcrypt hash until the person next sets a password, which is then stored as scrypt like any other. Re-running an import is safe. An address already held under a different id is reported as a conflict and left untouched. `dryRun: true` checks up to 10,000 people in one call without writing anything, so duplicates far apart in a file are caught. Imported bcrypt hashes must have a cost between 4 and 12.

  On the **Users** screen, **Import users** takes a dropped CSV or JSON file. It always runs a dry run first, showing new, merged, unchanged and conflicting people, and writes nothing until you press **Import**.

### Patch Changes

- Updated dependencies [835409e]
- Updated dependencies [f84eb3a]
- Updated dependencies [e286f87]
- Updated dependencies [f6d671b]
- Updated dependencies [134e6c2]
- Updated dependencies [6dc8097]
  - @substrat-run/contracts@0.144.0
  - @substrat-run/kernel@0.144.0
  - @substrat-run/vertical-host@0.144.0

## 0.12.2

### Patch Changes

- Updated dependencies [e55e06c]
- Updated dependencies [7eb1b3c]
- Updated dependencies [7eb1b3c]
- Updated dependencies [e55e06c]
- Updated dependencies [dfb653b]
- Updated dependencies [88a4380]
- Updated dependencies [f1c6c9a]
- Updated dependencies [6c44d57]
- Updated dependencies [9454e61]
  - @substrat-run/contracts@0.143.0
  - @substrat-run/kernel@0.143.0
  - @substrat-run/vertical-host@0.143.0

## 0.12.1

### Patch Changes

- Updated dependencies [6a81de3]
- Updated dependencies [6a00cfc]
- Updated dependencies [c78098a]
- Updated dependencies [65305a1]
- Updated dependencies [c56bb34]
  - @substrat-run/contracts@0.142.0
  - @substrat-run/kernel@0.142.0
  - @substrat-run/vertical-host@0.142.0

## 0.12.0

### Minor Changes

- d4fc0fc: Add email account invitations with BankID linking or password and Twilio Verify SMS enrollment. Applications can require BankID or password plus SMS, enforced when issuing an authorization code. Configure the Twilio account SID, auth token, and Verify service SID to enable SMS.

  Recognize the invitation and phone-factor plugins and Twilio transport as server auth wiring in the boundary linter.

### Patch Changes

- Updated dependencies [48be1e6]
- Updated dependencies [51bb25b]
- Updated dependencies [6a05977]
  - @substrat-run/contracts@0.141.0
  - @substrat-run/kernel@0.141.0
  - @substrat-run/vertical-host@0.141.0

## 0.11.17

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
  - @substrat-run/vertical-host@0.140.0
  - @substrat-run/adapter-email@0.3.0
  - @substrat-run/oidc-rp@0.11.0

## 0.11.16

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
  - @substrat-run/vertical-host@0.139.0

## 0.11.15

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
  - @substrat-run/vertical-host@0.138.0
  - @substrat-run/contracts@0.138.0

## 0.11.14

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
  - @substrat-run/vertical-host@0.137.0

## 0.11.13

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
- Updated dependencies [7418e7e]
- Updated dependencies [18069f9]
  - @substrat-run/kernel@0.136.0
  - @substrat-run/contracts@0.136.0
  - @substrat-run/vertical-host@0.136.0

## 0.11.12

### Patch Changes

- Updated dependencies [8267b83]
- Updated dependencies [1dca2da]
- Updated dependencies [3328549]
- Updated dependencies [8c64633]
- Updated dependencies [5d41454]
  - @substrat-run/kernel@0.135.0
  - @substrat-run/contracts@0.135.0

## 0.11.11

### Patch Changes

- Updated dependencies [176fe60]
- Updated dependencies [4347933]
- Updated dependencies [4347933]
- Updated dependencies [1addd27]
- Updated dependencies [560eec4]
  - @substrat-run/kernel@0.134.0
  - @substrat-run/contracts@0.134.0

## 0.11.10

### Patch Changes

- Updated dependencies [8a32578]
- Updated dependencies [c74c091]
- Updated dependencies [a08c42e]
- Updated dependencies [a128e65]
  - @substrat-run/kernel@0.133.0
  - @substrat-run/contracts@0.133.0

## 0.11.9

### Patch Changes

- @substrat-run/contracts@0.132.0
- @substrat-run/kernel@0.132.0

## 0.11.8

### Patch Changes

- Updated dependencies [012b2c8]
- Updated dependencies [56091f8]
- Updated dependencies [e5c21fc]
  - @substrat-run/contracts@0.131.0
  - @substrat-run/kernel@0.131.0

## 0.11.7

### Patch Changes

- Updated dependencies [65a0690]
- Updated dependencies [b53ecff]
- Updated dependencies [8236531]
  - @substrat-run/kernel@0.130.0
  - @substrat-run/contracts@0.130.0

## 0.11.6

### Patch Changes

- Updated dependencies [b213bfc]
  - @substrat-run/contracts@0.129.0
  - @substrat-run/kernel@0.129.0

## 0.11.5

### Patch Changes

- Updated dependencies [260fb5a]
- Updated dependencies [4a53af7]
- Updated dependencies [4ba2a52]
- Updated dependencies [f79e8ba]
- Updated dependencies [ba75c81]
  - @substrat-run/contracts@0.128.0
  - @substrat-run/kernel@0.128.0

## 0.11.4

### Patch Changes

- Updated dependencies [2f1e5f5]
- Updated dependencies [b6248b0]
  - @substrat-run/kernel@0.127.0
  - @substrat-run/contracts@0.127.0

## 0.11.3

### Patch Changes

- Updated dependencies [6d57761]
- Updated dependencies [c78e713]
- Updated dependencies [e1526a0]
  - @substrat-run/contracts@0.126.0
  - @substrat-run/kernel@0.126.0

## 0.11.2

### Patch Changes

- Updated dependencies [e8d4860]
- Updated dependencies [9ebacee]
  - @substrat-run/contracts@0.125.0
  - @substrat-run/kernel@0.125.0

## 0.11.1

### Patch Changes

- Updated dependencies [90d0f02]
- Updated dependencies [02942e0]
- Updated dependencies [931b8d6]
- Updated dependencies [558f103]
- Updated dependencies [45421e8]
  - @substrat-run/kernel@0.124.0
  - @substrat-run/contracts@0.124.0

## 0.11.0

### Minor Changes

- f56e9eb: The auth server answers RFC 8693 token exchange at its token endpoint, so one app of a team can call another app's MCP endpoint on behalf of that app's signed-in user.

  It happens in two steps. The host app trades the user's token for a five-minute assertion addressed to the acting app. The acting app trades that assertion for a five-minute access token for one of the host's MCP resources. The access token names the user as its subject and the acting app in `act`, and its scope is never wider than the delegation allows. Neither step issues a refresh token.

  Neither step works unless the platform has said the host delegates to that app, and for which permissions. The platform delivers that per host app through `/internal/configure` (`substrat:delegations:<host scope>`), and no client can grant itself one. Both steps re-read the grant, so revoking it refuses the next exchange, and a token already issued lapses within five minutes. Both apps must be registered for this auth server by the platform and belong to the same team. Clients that registered themselves are refused.

  Discovery now lists `urn:ietf:params:oauth:grant-type:token-exchange` in `grant_types_supported`. Every other grant reaches the token endpoint exactly as before.

### Patch Changes

- Updated dependencies [f56e9eb]
- Updated dependencies [6b3cb45]
- Updated dependencies [ae19d01]
- Updated dependencies [30b09c6]
- Updated dependencies [d423d10]
- Updated dependencies [bd8f408]
  - @substrat-run/contracts@0.123.0
  - @substrat-run/kernel@0.123.0

## 0.10.3

### Patch Changes

- c074320: A custom (generic OIDC) sign-in provider's discovery document is read with `@substrat-run/oidc-rp`'s rules when the provider is saved. Its authorization, token, UserInfo and end-session endpoints are judged against the issuer: plaintext is allowed only on loopback, and only when the issuer is itself a loopback dev issuer. A `jwks_uri` is required and held to the same rule. The discovery fetch follows a redirect only while it stays on the issuer's origin. An issuer URL carrying credentials is refused, and the refusal no longer repeats the URL.

  A stored upstream provider whose endpoints no longer meet the rule, or whose stored document names an issuer other than the configured one, is not offered for login until it is saved again. It gets no sign-in button, no mounted configuration and no account-linking trust. The providers panel marks it "not offered", says why without repeating a URL, and saving it again re-discovers its endpoints even when the issuer is unchanged. The providers list never shows credentials from a stored issuer URL.

- Updated dependencies [0803833]
- Updated dependencies [c8554a1]
- Updated dependencies [c074320]
- Updated dependencies [1e326dd]
- Updated dependencies [3a3338d]
  - @substrat-run/contracts@0.122.0
  - @substrat-run/kernel@0.122.0
  - @substrat-run/oidc-rp@0.9.1

## 0.10.2

### Patch Changes

- Updated dependencies [a235648]
- Updated dependencies [6fc9950]
- Updated dependencies [48fea30]
- Updated dependencies [a6f4db1]
- Updated dependencies [45b927e]
  - @substrat-run/contracts@0.121.0
  - @substrat-run/kernel@0.121.0

## 0.10.1

### Patch Changes

- Updated dependencies [1de077d]
  - @substrat-run/kernel@0.120.0
  - @substrat-run/contracts@0.120.0

## 0.10.0

### Minor Changes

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

## 0.9.0

### Minor Changes

- 429cc84: The auth server's **Your account** page now lists every app the signed-in account is a member of, with a link into each, across every team whose apps sign in with this auth server.

  No app can answer "where else am I", because an app never sees another tenant. So the issuer keeps the list, keyed on the `sub` it minted, and serves it at `GET /api/account/places` only to the session it belongs to. The route reads no query string and no body, so there is no way to ask about another account. Each entry is exactly a tenant, a scope, a hostname and a name. The response is `no-store` and grants no cross-origin access.

  Two parties write the list, and neither can write the other's half:

  - **The platform** registers which apps are places, and under what name and hostname. It does this per team through the platform-gated `/internal/configure` (`substrat:places:<tenant>`). An app that drops out of that set leaves every list at once.
  - **The app** reports who is bound in its scope, at `POST /api/places/report`, authenticated as the client the platform registered for it. A client the platform never registered is refused, including any client that registered itself. A client can only touch its own app's entries. An addition is kept only if this issuer has itself signed that account in to that client, so no app can put itself in the list of someone who never used it. Every per-account outcome gets the same answer, so reporting tells the reporter nothing.

  The list lives in the issuer's own storage, beside the accounts it is about. The issuer's administrators can see it, just as they already see which applications each account has consented to.

### Patch Changes

- Updated dependencies [030fafd]
- Updated dependencies [56a931b]
- Updated dependencies [429cc84]
  - @substrat-run/contracts@0.118.0
  - @substrat-run/kernel@0.118.0

## 0.8.0

### Minor Changes

- d7eb089: The auth server mints tokens for the MCP endpoints of the verticals that sign in with it, so an MCP client reaches a vertical with nothing configured by hand.

  An MCP client asks for a token for the endpoint it discovered, as an RFC 8707 `resource`. The auth server refused every such request with `invalid_target … is not configured`, before any login page, because nothing ever registered a vertical's endpoint as a resource. The platform now does: the dashboard delivers `substrat:resources:<app scope>` through `/internal/configure`, and the auth server turns it into exactly that app's set of registered resources. A repeat delivery writes nothing. An empty one un-registers, and from then on the resource can be neither minted nor refreshed. A resource an operator registered is never changed or removed by it. A delivery is one transaction: a malformed one is refused whole, and a write that fails halfway rolls back everything the delivery did.

  Two policy changes come with it. Any client of the issuer may now request a token for any registered resource (`enforcePerClientResources: false`). Every MCP client registers itself and none is ever linked to a resource, so leaving the per-client check on would refuse all of them. What protects a resource is the user's own sign-in and consent, the resource server's `aud` check, and the resource server's own permissions. And managing resources through the plugin's server-side admin API now needs an administrator, as managing clients already did. Left unset, it accepted any signed-in session.

  Discovery now also carries `resource_parameter_supported: true`. It is not an IANA-registered metadata name, so a client that does not know it ignores it.

### Patch Changes

- fe39977: The auth server moves to Better Auth 1.7.5, and an issuer that already ran 1.7.0–1.7.2 upgrades itself on the next boot.

  Better Auth 1.7.0–1.7.2 added a required `issuer` column to `account` and keyed an account by `(issuer, accountId)`. 1.7.3 took both back: an account is again `(providerId, accountId)`, as it was in 1.6, and nothing writes `issuer` any more. On a store that had the column, every new sign-up and account link — the password ones too — failed with `NOT NULL constraint failed: account.issuer`, leaving a user with no account behind. The boot-time upgrade now drops the column and its index, and keeps every account, credential and link. A store from 1.6 never had the column and is left alone. One case is refused rather than dropped: if two rows share `(provider_id, account_id)` and differ only by issuer, the boot stops with an error naming the providers and leaves `account` untouched, because the issuer is the only thing that tells those rows apart. Resolve them (or roll the deploy back) and boot again.

  Two visible changes. `GET /api/admin/users/:userId/sign-in-methods` no longer returns `issuer` on each method (nothing in the console read it; `provider` and `accountId` are the key now). And a custom OIDC upstream's account is namespaced by its provider id rather than by the upstream's own issuer, so removing and re-adding an upstream keeps its people only under the same id.

- 6d3fe0e: The auth server answers the platform's reconcile, so its installs stop being asked again on every sweep pass.

  Since a promote of a listed vertical re-runs provisioning on its installs, the control plane sends every auth-server install a `POST /internal/reconcile`. There was no such route: the `/internal/*` catch-all answered `501`, the sweep counted each install `unsupported`, wrote no receipt for it, and asked the same install again on the next pass and every one after. Each ask took a slot of the pass's batch.

  The route wakes the install's issuer, which brings its schema to the served version, and answers `200 { tenantId, scopeId }` when the issuer knows the install. It writes nothing: a reconcile carries no `slug` or `name`, so re-running the provision would have blanked what the provision recorded. An install the issuer never recorded, or one recorded for another tenant, answers `409`, as vertical-host's reconcile does, so the sweep records no receipt for a provision that never happened. It stays a failure the sweep reports, not a silent skip.

  The workerd suite this change adds is the demo's first: it compares every table of an issuer's SQLite after one provision and after a second provision plus two reconciles, and they are identical. Every other `/internal/*` verb the demo does not implement still answers `501`.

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

## 0.7.12

### Patch Changes

- Updated dependencies [e22db55]
- Updated dependencies [a67c59b]
- Updated dependencies [45d2f15]
- Updated dependencies [e99332e]
- Updated dependencies [1c55458]
- Updated dependencies [0b993ff]
  - @substrat-run/contracts@0.116.0
  - @substrat-run/kernel@0.116.0

## 0.7.11

### Patch Changes

- Updated dependencies [1a6fe4d]
  - @substrat-run/contracts@0.115.0
  - @substrat-run/kernel@0.115.0

## 0.7.10

### Patch Changes

- bca3315: An issuer upgraded from 1.6 can be signed into again.

  Every signed-in request to an issuer whose store predates the 1.7 `jwt` plugin
  answered 400, with `JOSENotSupported: Invalid or unsupported JWK "alg"` in the
  body. Signed OUT, the same issuer was perfectly healthy — the login screen drew,
  discovery and JWKS answered — so it read as "sign-in is broken" when in fact
  sign-in worked and every session read after it failed.

  `jwks` gained `alg` and `crv` with the plugin, and `db/upgrade.ts` did not add
  them; `CREATE TABLE IF NOT EXISTS` cannot. The two earlier columns it does add —
  `account.issuer`, `identity_provider.issuer` — were found because their absence
  throws. This one does not throw, and that is the whole reason it survived three
  releases: drizzle quotes every identifier, and a Durable Object's SQLite still
  honours a double-quoted name that matches no column as a string literal. So
  `select "alg" … from "jwks"` returned the text `"alg"` as the key's algorithm,
  the read succeeded, and the refusal surfaced three layers up inside `importJWK`,
  on the one path that signs — the `set-auth-jwt` header the `jwt` plugin attaches
  to `getSession`, which only runs when there is a session to attach it to.

  Both columns are now added on boot, nullable and with no backfill, because NULL
  is already what the plugin means by a key minted before the column existed: it
  reads a null `alg` as the configured default and takes the curve from the key's
  own JWK. The existing key keeps its `kid`, so a relying party that cached it can
  still verify with it, and nobody is signed out by the upgrade.

  The suite gained the table rather than the assertion. `test/upgrade.test.ts`
  builds a frozen 1.6 store to upgrade, and that fixture never created `jwks`,
  `session` or `verification` — a table it does not build is one no assertion in it
  can be wrong about. All three are there now, and beside the two `jwks` cases
  there is a general one: after upgrading the fixture, no surviving table may be
  short of a column the current DDL declares. That case fails for the next column
  added without an upgrade entry, which is the class of bug rather than this
  instance of it. It cannot pin the string-literal read itself — better-sqlite3 is
  compiled with that misfeature off and says `no such column` — so it pins the
  column, which is the thing that was actually missing.

- Updated dependencies [f58aa74]
  - @substrat-run/contracts@0.114.0
  - @substrat-run/kernel@0.114.0

## 0.7.9

### Patch Changes

- Updated dependencies [c146761]
- Updated dependencies [c3c92e9]
- Updated dependencies [2fc7187]
- Updated dependencies [7e6f925]
  - @substrat-run/contracts@0.113.0
  - @substrat-run/kernel@0.113.0

## 0.7.8

### Patch Changes

- Updated dependencies [c697b15]
- Updated dependencies [db6a96f]
- Updated dependencies [221f94a]
- Updated dependencies [f4d12b7]
  - @substrat-run/contracts@0.112.0
  - @substrat-run/kernel@0.112.0

## 0.7.7

### Patch Changes

- Updated dependencies [f08bfc4]
- Updated dependencies [aaafae3]
- Updated dependencies [1b2506c]
  - @substrat-run/contracts@0.111.0
  - @substrat-run/kernel@0.111.0

## 0.7.6

### Patch Changes

- Updated dependencies [a195037]
- Updated dependencies [8758949]
- Updated dependencies [d05689d]
- Updated dependencies [0257dbd]
- Updated dependencies [cb88aa1]
  - @substrat-run/contracts@0.110.0
  - @substrat-run/kernel@0.110.0

## 0.7.5

### Patch Changes

- 8108cf7: An administrator can take one sign-in method away (part of #1278).

  The user-detail screen could already answer "how does this person sign in" for somebody
  else — that read was the one server surface the screen needed — but it could only read.
  An operator holding "this Google account is not theirs any more" had no lever, because
  Better Auth's `unlink-account`, like its `list-accounts`, answers only for the session
  making the call.

  `DELETE /api/admin/users/:userId/sign-in-methods/:accountId` is that lever, behind the
  same session + `admin` gate as its neighbours, with two refusals that are the point of
  it rather than validation around it. The row must belong to the user the URL names —
  `account.id` is globally unique, so a delete keyed on the id alone would unlink a
  different person's method through a URL naming the one an operator was looking at. And
  it must not be their last way in: an account with no method is not a lesser account, it
  is one nobody can sign into, recoverable only by an administrator setting a password and
  not at all by the person themselves. A `credential` row counts only when it actually
  carries a hash, which is a distinction the browser cannot make and so belongs here.

  On screen each row gets a Remove button whose confirmation names the consequence rather
  than the verb, and says the thing most likely to be assumed the other way: removing a
  method decides how they sign in next time, and leaves the sessions they already have
  open. Ending those is Revoke, one panel below, and doing both from one button would take
  the choice away. The last remaining method's button is disabled with the reason written
  out beside it — the server refuses it either way, and meeting that refusal as an error
  banner is a worse way to learn it.

  The password hash and the upstream's tokens still never leave the server: the row that
  decides is read as a predicate (`password IS NOT NULL`), never as a value.

  No migration and no permission key. `impersonate-user` stays mounted and unused — that
  is a separate decision #1278 asks to be argued rather than taken in passing.

- 00c0f8d: The issuer remembers what happened when someone tried to sign in.

  "A user cannot sign in with Microsoft" was a question this issuer had no way to answer.
  Every fact that would have settled it was destroyed as it was produced: a refused
  federated sign-in reports itself by REDIRECTING, so the reason existed only as a query
  parameter on somebody else's screen; the authority the issuer addressed on that person's
  behalf existed only in an address bar, mid-navigation; and a hosted install is a script in
  the platform's dispatch namespace, whose `console.log` is not somewhere the operator who
  configured the provider can look. So the answer went where that operator already is — the
  issuer's own SQLite, which is what the admin console reads, what the dashboard's Data tab
  shows, and what `/internal/export` dumps.

  `sign_in_attempt` records both ENDS of a round trip, one row per hop, and the pair is the
  diagnosis. `started` says the person was handed an authorization URL and names the
  authority they were sent to. `succeeded` / `failed` says what came back, carrying the
  refusal code and — the field that is usually the whole answer — the upstream's own
  sentence about it, because an `AADSTS…` message names the exact misconfiguration. A
  `started` row with nothing after it is itself the most telling shape there is: the person
  never returned, so the refusal happened on the provider's own screen, and the authority is
  then the only evidence available. `common` against a single-tenant app registration fails
  exactly that way, and the log is now the one place that distinction is visible.

  It is written from an after-hook, which is the only place either end is observable:
  `/callback/:id` signals every outcome it has — success and refusal alike — by THROWING a
  redirect, so the outcome is read off that redirect's `location` and not from a return
  value that does not exist. A hook written against the return value would log nothing on
  the paths that matter and pass its own tests, which is why the suite drives a real round
  trip for each.

  No credential can reach a row. The writer takes a fixed, narrow set of fields — nothing
  arrives by spread — and of the authorization URL it keeps only the part before the `?`:
  the query is where the PKCE challenge, the state and the signed authorize request live. A
  log of sign-in attempts that leaked the material of one would be worse than the problem it
  was added for, so that rule is held at the write, and a test asserts the property over
  every stored cell rather than over the fields it happens to know about.

  The table is a RING, pruned on write to the most recent 500 hops: this is a debugging aid
  in a Durable Object's SQLite, not an audit trail, and the screen says so instead of
  implying the log is complete. The writer swallows its own errors for the same reason — a
  debugging aid must never be the thing that costs someone a login.

  `GET /api/admin/sign-in-log` reads it behind the same session + `admin` gate as its
  neighbours, paging by id rather than by offset because the ring moves underneath a reader.
  On screen it is a new **Sign-in log** section beside the providers it explains, with a
  "Refusals only" filter, since that is the read an operator actually makes.

  No migration to review and no new permission key. Passwords and BankID are not recorded:
  what went missing was the federated round trip, and a narrower table is a smaller amount
  of somebody's sign-in activity to hold.

  ## And the spinner that never resolved

  A stuck screen is not a refusal, so the log above would not have explained one. Two reads
  gate every screen this app has — `/api/setup-state` and `/api/session` — and both trusted
  whatever came back: `res.json()`, no status check, no shape check, called from a `refresh()`
  with no `catch` and five bare `void refresh()` callers. Both failure shapes a deployed
  issuer actually produces ended somewhere worse than an error message.

  A body that is not JSON — a worker exception page, a 5xx from an intermediary, anything
  HTML — made `res.json()` reject inside that un-caught `refresh()`. The phase stayed
  `loading`, so the page said “Loading…” and meant “this failed seconds ago and nobody is
  going to tell you”. That is the shape a person reports as being stuck on a spinner.

  An `{ error }` envelope — which is exactly what `routes.ts` answers a failure with — parsed
  perfectly well and was handed on as data. As a session it is a truthy object with no
  `role`, so the console told an administrator they were not one. As the issuer state it left
  `providers` undefined for a screen whose next line is `providers.length`.

  Both reads now go through `app/src/wire.ts`, which checks the status, reads the body as text
  so a non-JSON answer becomes “the issuer answered 502” rather than a parser error, lifts the
  issuer's own `error` message when there is one, and refuses a body that parses but is the
  wrong shape. It is React-free and `fetch`-free for the reason `paths.ts` is, so the issuer's
  own vitest pins all of it.

  The distinction the tests care about most: a failed session read must never be reported as
  “signed out”. Signing out someone who is signed in sends them to a login screen — and for a
  client restricted to one provider, that screen redirects straight back out to it, so the
  cheap answer turns one failed read into a loop through a working directory.

  `refresh()` now has one wrapper every caller goes through, and a rejection is a screen: the
  reason, the fact that it is the issuer's problem rather than the person's, and a Try again
  button. `clientOptions` is deliberately left alone — a theme and a sign-in narrowing have an
  honest fallback in the issuer's own defaults, so that read degrades rather than failing.
  These two have no fallback; there is no honest “probably signed in”.

  ## From review

  Three things the first cut got wrong, all worth the fix:

  **The two halves of one attempt were not joined.** "A hop out with nothing after it means they
  never came back" is an inference over two rows, and two people signing in at once is all it takes
  to break it: `started, started, succeeded` says nothing about which of them is still missing — so
  the inference the table exists to support would have been wrong exactly when the issuer was busy.
  The rows now carry a `correlation`, derived independently at both ends from the OAuth `state`,
  which is the only thing that survives the round trip. Hashed, truncated to 64 bits, never stored
  raw: the state is what the callback checks the returning request against, so a log holding it in
  plaintext would be a log of live single-use tokens — the exact class of thing this table refuses
  to carry. The screen uses it to mark an unanswered hop itself rather than asking a reader to pair
  rows up by eye.

  **The failed screen printed the issuer's own error text.** That screen is pre-auth and themed as
  whichever relying party sent the person there, so its reader is a stranger signing into somebody
  else's app — and `routes.ts` answers a failure with the raw `.message` of whatever threw inside
  the issuer. `IssuerUnreachable` now carries the two apart: a generic `message` with the status for
  the page, the issuer's own words in `detail`, which `App.tsx` logs to the console and never
  renders.

  **The screen claimed to page and did not.** The read was keyset-paged server-side and the view
  only ever asked for the newest page, so on a busy issuer the older four-fifths of the ring were
  unreachable from the one screen built to read it. There is now a Load older control, keyed on the
  oldest row's id — keyset rather than offset, for the reason the server is: the ring is pruned
  under a reader and an offset steps over whatever moved.

- 206282d: BankID's certificate form is a screen with a URL (part of #1278).

  The last configuration surface in the issuer console that was still edited inline: an
  mTLS certificate, a private key, an environment and two decisions, in a form that
  unfolded under the status table with no address of its own. So a reload lost whatever
  had been pasted, a stale session's sign-in landed the operator back on the status table,
  and the screen could not be sent to anyone.

  `/bankid` is now the status — environment, whether a certificate is stored, enabled or
  disabled, and what an operator can do next — and `/bankid/settings` is the certificate,
  the environment and an Actions panel holding the removal. `returnTarget` keeps the
  second one across the sign-in it triggers, so a pasted link survives the login it
  provokes, the same way the Users, Applications and Sign-in-provider detail screens do.

  It is the one detail screen with nothing to identify: there is a single BankID
  configuration per issuer, no client id and no redirect URI to register, so the segment
  is a literal rather than an id — and, unlike the other three, the path is a place
  whether or not anything is configured there yet. Enabling BankID and editing it are the
  same screen, which is why the status table's button is a link.

  No server surface, no migration and no permission key: `GET /api/admin/bankid` already
  returned every fact both screens show.

- 00c0f8d: A new person's first federated sign-in no longer waits on the verification email.

  This is the asymmetry behind "sign-in works, except for people who have never signed in
  before" — a report that sounds arbitrary and is not. Exactly one thing happens on a first
  sign-in and never again:

  ```
  handleOAuthUserInfo → isRegister && !user.emailVerified && sendOnSignUp
                      → dispatchVerificationEmail
                      → runInBackgroundOrAwait(send)     ← with no handler: `else await promise`
  ```

  Both conditions hold permanently on this issuer. `emailVerification.sendOnSignUp` is on, and
  Entra does not publish `email_verified` — which Better Auth maps to `false` — so every
  brand-new Microsoft user is created unverified and gets the mail. No handler was configured,
  so that send was **awaited inside `/callback/:id`**, which has not answered yet: the browser
  is mid-redirect, looking at a page that is still loading, while the platform mail relay — the
  control plane, and then its own mail provider — decides how long it takes. A returning user
  skips all of it, which is why it looked like a property of the person rather than of the path.

  `buildAuth` now takes `runInBackground`, wired to Better Auth's
  `advanced.backgroundTasks.handler`. The Durable Object hands it `ctx.waitUntil` — which Better
  Auth cannot find by itself, since it is given a `Request` and nothing else — and the dev server
  simply does not await it, so local behaviour is the deployed behaviour. Left undefined, Better
  Auth awaits exactly as before, which is what keeps the test suite deterministic: a test
  asserting a verification mail was sent must not race its assertion against a floating promise.

  The regression test hands the transport a promise that **never resolves**, because that is the
  shape of the production failure and the only way to assert the property rather than the timing:
  if the callback waits on the mail at all, the test cannot finish. Removing the fix makes it
  time out, which is what the browser was doing.

  And the relay itself is now bounded. `PlatformRelayEmailTransport` POSTs to the control plane
  with no timeout at all, which is how an unbounded send became an unbounded page load. It takes
  a `timeoutMs` (default 10s) and passes an `AbortSignal` — a bound rather than tuning, at the one
  place in the chain that knows it is talking to a network. Defence in depth: with the handler in
  place the send is no longer in anybody's way, but a transactional mail send should not be able
  to hang regardless of who is waiting.

- Updated dependencies [7aa3ea5]
- Updated dependencies [1e175ce]
- Updated dependencies [4fc7db2]
- Updated dependencies [00c0f8d]
- Updated dependencies [62f4e87]
  - @substrat-run/contracts@0.109.0
  - @substrat-run/kernel@0.109.0
  - @substrat-run/adapter-email@0.2.1

## 0.7.4

### Patch Changes

- 1863126: A client restricted to one sign-in provider can be signed into again (#1381).

  `metadata.signIn = { providers: ['<upstream>'], password: false }` was unusable:
  the person was sent to the upstream, came back, and was sent there again —
  forever, resting on `/api/auth/callback/<provider>` between hops. A directory
  that worked perfectly, looping.

  The two halves of the feature were disagreeing about one string. Enforcement
  compares the client's policy against `session.signInProvider`, stamped at session
  creation from the path the session was minted on — and Better Auth hands that hook
  the ROUTE, not the URL. Its social callback is registered as the literal
  `/callback/:id`, with the provider in `params.id` beside it, so reading the id out
  of the path stamped `null` on every provider sign-in. A `null` stamp is refused
  under every policy, deliberately, because that is the fail-closed answer for a
  session that predates the feature. So `/oauth2/authorize` refused the session with
  `max_age=0`, the plugin returned the person to `/login`, and the login screen —
  narrowed to one provider with no password beside it — started the same trip again.
  Password sign-in was unaffected: `/sign-in/email` is a literal route with no
  parameter to lose.

  `signInMethodOfPath` now resolves the parameter when the matched segment is a
  pattern, and parses what comes back with the same rule a provider id is
  constrained by, so only an id-shaped value can become a stamp. Nothing else
  changes: an unparameterized route still reads as itself, the reserved ids
  (`password`, `bankid`) are still refused from a callback, and an unstamped session
  is still refused under every policy.

  The suite gained the case that was missing rather than the case that failed. Every
  existing test established its session with a password and proved a REFUSAL, and a
  refusal only needs the stamp to be absent — so all of them passed over an
  implementation that stamped nothing. Three cases now drive the real callback: the
  stamp says the provider, a client naming that provider is handed on to consent,
  and the same session is still refused by a client naming a different one.

- Updated dependencies [5e80e5f]
- Updated dependencies [5cf7ae4]
- Updated dependencies [44b53e4]
  - @substrat-run/kernel@0.108.0
  - @substrat-run/contracts@0.108.0

## 0.7.3

### Patch Changes

- Updated dependencies [bf9490a]
- Updated dependencies [4a6c4c3]
  - @substrat-run/kernel@0.107.0
  - @substrat-run/contracts@0.107.0

## 0.7.2

### Patch Changes

- Updated dependencies [2956182]
  - @substrat-run/kernel@0.106.0
  - @substrat-run/contracts@0.106.0

## 0.7.1

### Patch Changes

- Updated dependencies [5201683]
  - @substrat-run/kernel@0.105.0
  - @substrat-run/contracts@0.105.0

## 0.7.0

### Minor Changes

- 2108df6: Decide what an upstream sign-in may do with an address that already has an account here.
  A new issuer-wide setting, `ACCOUNT_LINKING`, beside the sign-up toggle and settable the
  same three ways: `link` lets the sign-in join that account — on Better Auth's own two
  conditions, the upstream vouching for the address (or the provider being trusted here) and
  the local account having a verified one — and `block` never joins implicitly, leaving the
  person to sign in the way they already can and connect the provider from inside that
  session. It defaults to `link`, which is what the issuer did before the key existed:
  unlike the sign-up toggle this one defaults permissive on purpose, because a setting that
  silently changes how people sign in on upgrade is worse than one you have to turn on.
  `block` is careful about two things it does not do, each held by a test: it leaves the
  deliberate connect alone, since a session proves the account in a way a matching address
  does not, and it leaves alone an upstream identity that matches no account here, since a
  newcomer is not a join. There is no third mode, and the missing one is the one most
  identity providers offer: keeping two separate accounts on one address. Better Auth
  resolves an email to exactly one user — in password sign-in, password reset, recovery and
  account creation alike — so a second account at that address would make each of those pick
  one arbitrarily. Both the setting's description and the dashboard say so, rather than
  leaving the absence to look like an oversight.
- 144fa0f: Sign in with a Supabase project that is still on the legacy shared JWT secret. Such a
  project cannot be added as an ordinary sign-in provider, and not by our choice: Supabase
  will not mint the OIDC id_token that the redirect flow needs while signing with HS256, so
  the catalogue entry simply cannot serve it. Instead the issuer can now accept an access
  token that project already issued to its own app, at one endpoint that exists only when an
  operator has configured both the secret and the project URL. The person lands in the same
  account they would have reached through the redirect flow — the account is keyed on the
  project and Supabase's own user id — so migrating the project to asymmetric signing keys
  later moves nobody and changes no relying party's view of who they are. What the issuer
  refuses is the part worth knowing about: on a legacy project the JWT secret signs more than
  people, and the project's public `anon` key — the one printed in its own browser bundle —
  is itself a valid signature. That key, the `service_role` admin key, any unfamiliar role,
  an anonymous session, another project's token and anything not signed with HS256 are all
  turned away, and every one of those says the same thing to the caller, so the endpoint cannot
  be used to probe which check a token failed. A token that verifies but is turned away by
  policy — sign-up closed, or an address that already has an account — says which, because the
  person reading it has proved the token and can act on the answer. Whether someone arriving at an address that already has an
  account here is joined to it or refused is the issuer's existing account-linking setting,
  applied to this door too.
- 62187da: Sign in with Supabase. A Supabase project now runs a standards-compliant OAuth 2.1 /
  OIDC server, so the issuer's Custom (OIDC) door already admitted one — but only for an
  operator who knew the one thing nobody can guess: a project's issuer is the project URL
  with `/auth/v1` on the end, and the project URL alone serves no discovery document.
  Paste the URL you have and discovery returns a 404 that names nothing. Supabase is
  therefore a named entry in the sign-in providers catalogue rather than one more thing to
  type into the open door: the catalogue supplies the name, the button, the redirect URI to
  register and a field hint that says where the suffix comes from, and the operator supplies
  a project and a credential. Underneath it is the same generic row as any custom provider —
  discovery resolved once at save time, endpoints stored, the same callback path — so
  nothing about a Supabase sign-in is special at runtime. The precondition on the Supabase
  side is stated rather than hidden: the project needs its OAuth 2.1 server turned on,
  authorization UI included, which no setting here can stand in for. Catalogue entries are
  now of two kinds — providers the library ships built-in, and named generic ones like this —
  and a test holds that distinction against the library's own list, so a provider Better
  Auth adds later cannot be silently shadowed by ours.

### Patch Changes

- Updated dependencies [dd999a9]
  - @substrat-run/contracts@0.104.0
  - @substrat-run/kernel@0.104.0

## 0.6.1

### Patch Changes

- Updated dependencies [dc9995c]
- Updated dependencies [dcde11e]
- Updated dependencies [adf6bfb]
  - @substrat-run/contracts@0.103.0
  - @substrat-run/kernel@0.103.0

## 0.6.0

### Minor Changes

- f56acee: Connect a second way of signing in to the account you already have. Someone who
  signs up with a password and later clicks "Continue with <provider>" hits Better
  Auth's `account not linked` — a correct refusal, since an address at an upstream
  is not by itself permission to become whoever holds it here, but until now a dead
  end with nothing on the screen to do about it. The dashboard now lists the sign-in
  methods on your own account and connects or disconnects one from inside a session
  that already proves who you are, which is the path that works for an account no
  upstream has verified — one an administrator created, or one BankID minted. The
  "not an administrator" page carries the same panel: it is the only page an ordinary
  person of this issuer ever reaches, and it is exactly where the refusal sends them.
  The admin's `trust_email` toggle stays the other way past, and the new suite pins
  what separates them — trusting a provider joins at sign-in only when the local row
  is verified too — plus the property that makes either worth having: after a link,
  signing in through the upstream returns the same user id, the `sub` every relying
  party already stored.

### Patch Changes

- Updated dependencies [46051ee]
- Updated dependencies [e7115b2]
- Updated dependencies [3e67ebe]
  - @substrat-run/kernel@0.102.0
  - @substrat-run/contracts@0.102.0

## 0.5.3

### Patch Changes

- Updated dependencies [b61c4d5]
- Updated dependencies [306b893]
  - @substrat-run/contracts@0.101.0
  - @substrat-run/kernel@0.101.0

## 0.5.2

### Patch Changes

- Updated dependencies [0cd3055]
- Updated dependencies [4b159da]
- Updated dependencies [d1a5a58]
- Updated dependencies [8912fb8]
- Updated dependencies [6b3e466]
  - @substrat-run/contracts@0.100.0
  - @substrat-run/kernel@0.100.0

## 0.5.1

### Patch Changes

- Updated dependencies [e398034]
- Updated dependencies [28a82c0]
- Updated dependencies [d124e9a]
- Updated dependencies [8e29866]
- Updated dependencies [02793d9]
  - @substrat-run/contracts@0.99.0
  - @substrat-run/kernel@0.99.0

## 0.5.0

### Minor Changes

- a70b146: Per-client theming for the hosted OIDC pages. The application that sends someone to
  `/login`, `/signup` or `/consent` now decides how those screens look: its operator stores a
  Clerk-shaped `theme` object (`colorPrimary`, `colorBackground`, `borderRadius`, `logoUrl`,
  `title`, …) in the client's existing `metadata` — the dashboard's client editor grows an
  Appearance section for the common keys — and the SPA applies it as CSS custom properties,
  resolved per `client_id` from the signed authorize query. The public read
  (`GET /api/branding`) returns only the key-by-key sanitized theme and answers identically
  for unknown, disabled and unthemed clients, so it discloses nothing about the registry.

## 0.4.0

### Minor Changes

- deb80ca: Sign in with BankID, enabled from the dashboard. The issuer drives BankID's RP API v6.0
  itself — start an order, serve the animated QR (computed server-side, pinned to BankID's
  documented HMAC example) or the same-device autostart link, poll `collect` — and lands the
  verified personal number in an account under provider `bankid`, so signing in twice lands in
  the same account. Built as a Better Auth plugin, which is what makes the admin plugin's ban
  check and `oauthProvider`'s authorize-resume apply to it exactly as they do to the password
  path. Configuration is a dashboard panel (environment, PEM client certificate + key,
  create-accounts and disabled toggles); the Node dev server presents the PEMs directly while
  a standalone worker presents an `mtls_certificates` binding — and without one the login
  screen offers no BankID button rather than a flow the worker cannot finish.

### Patch Changes

- Updated dependencies [551d0cf]
  - @substrat-run/contracts@0.98.1
  - @substrat-run/kernel@0.98.1

## 0.3.10

### Patch Changes

- Updated dependencies [05de166]
- Updated dependencies [07203fb]
- Updated dependencies [ee70af5]
  - @substrat-run/contracts@0.98.0
  - @substrat-run/kernel@0.98.0

## 0.3.9

### Patch Changes

- Updated dependencies [9fcfebc]
- Updated dependencies [59121f6]
  - @substrat-run/contracts@0.97.0
  - @substrat-run/kernel@0.97.0

## 0.3.8

### Patch Changes

- Updated dependencies [db5a3da]
  - @substrat-run/contracts@0.96.0
  - @substrat-run/kernel@0.96.0

## 0.3.7

### Patch Changes

- Updated dependencies [f065a84]
- Updated dependencies [7bf77df]
  - @substrat-run/contracts@0.95.0
  - @substrat-run/kernel@0.95.0

## 0.3.6

### Patch Changes

- Updated dependencies [692cb92]
- Updated dependencies [c9f3bac]
- Updated dependencies [e6dbb7b]
- Updated dependencies [568ba88]
- Updated dependencies [1fc01d3]
- Updated dependencies [35147a9]
  - @substrat-run/contracts@0.94.0
  - @substrat-run/kernel@0.94.0

## 0.3.5

### Patch Changes

- Updated dependencies [722c2cc]
- Updated dependencies [df4ffd1]
- Updated dependencies [0a536b7]
  - @substrat-run/contracts@0.93.0
  - @substrat-run/kernel@0.93.0

## 0.3.4

### Patch Changes

- Updated dependencies [7843c4f]
  - @substrat-run/contracts@0.92.0
  - @substrat-run/kernel@0.92.0

## 0.3.3

### Patch Changes

- Updated dependencies [75bd27c]
  - @substrat-run/contracts@0.91.0
  - @substrat-run/kernel@0.91.0

## 0.3.2

### Patch Changes

- Updated dependencies [ec1f8e8]
- Updated dependencies [3561f7f]
  - @substrat-run/contracts@0.90.0
  - @substrat-run/kernel@0.90.0

## 0.3.1

### Patch Changes

- Updated dependencies [c601b68]
- Updated dependencies [2352a3b]
- Updated dependencies [4f612fc]
  - @substrat-run/contracts@0.89.0
  - @substrat-run/kernel@0.89.0

## 0.3.0

### Minor Changes

- 7cce6cd: auth-server: the applications a client id belongs to are manageable, and sign-up can be opened

  Better Auth's `oidcProvider` owns the OAuth client table but exposes exactly two verbs over it:
  dynamic registration (RFC 7591, which anyone may call while `allowDynamicClientRegistration` is
  on) and a session-gated read of one client's three display fields. There is no list, no edit,
  no disable, no rotate, no delete — so the only record of what this issuer would answer for was
  a row in the platform's read-only Data tab, and a self-registered client could never be
  reviewed or withdrawn. Sign-up had the mirror problem: `emailAndPassword.enabled` meant the
  endpoint was live, but no screen posted to it, so nobody could create an account.

  Both halves are `src/admin-api.ts`, a factory mounted by BOTH runtimes — the Durable Object
  over `ctx.storage.sql`, the node dev server over better-sqlite3 — behind the same `admin` role
  the dashboard itself is gated by (no session ⇒ 401, a signed-in non-admin ⇒ 403, on every verb,
  not just the list).

  **Applications.** Register a client, edit it, disable it, rotate its secret, remove it. Each
  carries its own client id, name, icon, redirect URIs and free-form JSON metadata — the metadata
  exists so the login and consent screens, which Better Auth hands `client_id` on every
  authorize, can differ per application. A secret is returned **once**, by the call that mints
  it; every later read says only `hasSecret`, the line `introspect.ts` already draws for the Data
  tab. Removing a client also deletes its access tokens and standing consents: `oauth_access_token`
  carries no foreign key to the application and `userinfo` authenticates the token row, so
  deleting the client alone would have left an "un-registered" app reading user data until its
  tokens aged out. Clients from `trustedClients` are listed and marked `in code` — they shadow any
  database row of the same id and are the only kind that can carry `skipConsent`, so they are
  shown rather than hidden, and refused rather than given a save button the running issuer would
  ignore.

  **Sign-up.** `ALLOW_SIGNUP` is an ordinary declared env-spec key, so a `wrangler` var, the
  platform's Env tab and the dashboard's new Access toggle all write the same answer through the
  same `cfg:` row the platform's `/internal/configure` writes; both runtimes now rebuild Better
  Auth per request, so a toggle lands on the next request rather than the next deploy. It
  defaults to **off** — an issuer that accepts strangers is a decision, not a default — and
  `emailAndPassword.disableSignUp` is the enforcement, so the hidden screen is only a courtesy.
  Two exemptions are deliberate and pinned: bootstrapping the FIRST administrator goes through
  the same `signUpEmail` route (without the exemption, the default install could never create
  anybody, including the admin who would open sign-up), and Better Auth's admin plugin writes
  through the internal adapter, so "+ New user" keeps working with sign-up closed.

  Someone a relying party sent here can now sign **up** and resume the pending authorize request:
  `autoSignIn` sets a session, and the oidcProvider's after-hook fires on any response carrying a
  new session cookie — not only sign-in. Without that, a new account would have landed on an
  admin dashboard it cannot use, which is #898's failure on the path #898 did not cover.

  `/api/setup-state` now answers `{ needsSetup, signupEnabled }` — the SPA picks between setup,
  sign-in and sign-up from one pre-auth read — and `AuthServerStub.needsSetup()` became
  `issuerState()` rather than growing a second overlapping RPC.

  **What keeps it honest.** `test/clients.test.ts` does not stop at CRUD assertions: a client
  registered THROUGH the dashboard API completes a real authorize → consent → token exchange and
  gets a signed id_token back. Two library couplings only that path can catch — redirect URIs
  stored comma-joined (so a URI containing a comma is rejected at the boundary rather than
  registering fine and never matching) and the secret stored in the shape the token endpoint
  compares against (`storeClientSecret` unset ⇒ plaintext) — would otherwise have failed in
  production with every string assertion green. Disabling is asserted at `/authorize`
  (`client_disabled`) and a rotation is asserted to invalidate the superseded secret at
  `/token`. `test/signup.test.ts` asserts the refusal at the ENDPOINT, both exemptions, the
  toggle taking effect on the very next attempt, and the mid-authorize resume.

  Driven in a browser against the running demo, not only in vitest: registering an application
  from the dashboard, the once-only secret, editing and removing one, redeeming a code with the
  shown secret, toggling sign-up off and watching the link disappear, and a visitor creating
  their own account and landing on "Not an administrator" — an account usable by relying parties,
  with no dashboard access.

- b905e23: auth-server: the OIDC login and consent pages exist

  `src/auth.ts` has always told Better Auth to send people to `loginPage: '/login'` and
  `consentPage: '/consent'`. Neither page existed. Both fell through `routes.ts`'s
  `app.all('*', serveAsset)` to the admin SPA, which chose its screen from session state alone and
  never looked at `location.pathname` — so a relying party that registered itself was dropped
  mid-round-trip and the person landed on an admin dashboard they had not asked for (#898). Found
  pointing a real vertical at a deployed instance: sign-in appears to work, and the app is simply
  never told about it.

  **The issue's account of the mechanism was half right, and the other half is the fix.** The
  abandoned login resumes on its own: Better Auth stashes the authorize request in the signed
  `oidc_login_prompt` cookie, and an after-hook notices the new session, re-runs `authorize`, and
  answers the _sign-in_ request with `{ redirect: true, url }`. The browser client's default
  `redirectPlugin` navigates on exactly that shape. So the redirect did happen — to `/consent`,
  which rendered the dashboard. Both reported symptoms were one missing page.

  - **`/consent`** is a real screen: it names the relying party (from `oauth2/client/:id`, so a
    dynamically registered client's self-chosen name is shown as a claim with its client id
    underneath), spells out each requested scope, and posts the answer to `oauth2/consent`.
    Allow returns the RP's callback carrying the code; **Deny returns it carrying
    `access_denied`** — a denial is an answer the relying party receives, not a dead end.
  - **`/login`** renders sign-in _even when a session already exists_. This is not redundant:
    `prompt=login` and an expired `max_age` are re-authentication requests, and answering one
    with the dashboard stranded the flow exactly as `/consent` did.
  - `signIn` now reports whether an authorize request took over, so the app does not re-render
    the dashboard over a page that is already leaving. It applies to first-run bootstrap too —
    creating the first admin can itself be the answer to an RP's authorize request.

  **Why the suite stayed green, and what now keeps it honest.** The only entry in `trustedClients`
  is the seeded demo RP, and it sets `skipConsent: true`. A trusted client with a session touches
  neither `loginPage` nor `consentPage` — so the two redirects that were broken were precisely the
  two the demo never took, while `allowDynamicClientRegistration: true` exists to invite the
  clients that take both. `test/untrusted-client.test.ts` drives a client that registers itself,
  through register → authorize → resume-on-sign-in → consent → token, and asserts an id_token
  comes back. It also pins the redirect targets and the `consent_code` / `client_id` / `scope`
  parameter names: those are Better Auth's choices, not ours, and the SPA is built on them.

  Verified in a browser against the running demo, not only in vitest: a self-registering RP
  completes sign-in → consent → callback and redeems a signed id_token; deny reaches the RP as
  `access_denied`; an already-consented client is not asked twice; `prompt=login` re-authenticates
  and completes; `prompt=none` is still answered at the RP with `login_required` without any UI;
  and the operator's dashboard is unchanged.

- 7cce6cd: auth-server: migrate to `@better-auth/oauth-provider`, and bump the fleet to Better Auth 1.7

  Better Auth 1.7 **removes** the in-core `oidcProvider` plugin (deprecated since 1.6). Our range
  was already `^1.6.23`, which permits 1.7 — so this was not a migration we could schedule, only
  one we could be surprised by: any dependency refresh would have taken the plugin away and left
  `demos/auth-server` unable to compile.

  The fleet bump is free. Only `admin`, `jwt` and `oidcProvider` are used anywhere in the
  workspace, and only auth-server uses the last two; vertical-auth, control-plane-api, rally,
  handlebar and shop are on email/password + `admin`, and pass unchanged on 1.7.1 (147 tests).

  **The schema is now generated, because hand-keeping it stopped being plausible.** Three tables
  became seven, with forty-odd columns. `db/ddl.generated.ts` and `src/auth-schema.generated.ts`
  are emitted by `scripts/gen-schema.mts` from `getAuthTables(auth.options)` — read off the real
  `buildAuth` config, not a parallel one — and `test/schema-generated.test.ts` re-emits, compares,
  and then **executes the DDL against a real database** and drives the adapter through it. That
  last part is not ceremony: 1.7 adds a required `issuer` column to `account`, a table that
  already existed, and a diff of hand-written DDL would not have flagged it while every password
  sign-in on an upgraded install would have failed.

  **Upgrading an existing store is not `IF NOT EXISTS`.** `db/upgrade.ts` runs before the DDL on
  every boot and handles the two places that construct is silently wrong: `account.issuer` is
  added and backfilled with `local:<provider_id>` (user credentials — carried, never dropped),
  and `oauth_access_token` / `oauth_consent`, whose NAMES 1.7 reuses with different columns, are
  renamed to `legacy_*` so the new DDL creates the new shape instead of leaving the old one in
  place for the plugin to query columns off. Renamed rather than dropped: a clean break is about
  not carrying the old registry forward, not about an unattended `DROP` on a live issuer. Per the
  decision on this change, **relying parties must be re-registered** after an upgrade; what was
  there stays readable under `legacy_oauth_application`.

  **What changed on the wire** — each of these would strand a relying party silently, so each is
  pinned in `test/oidc-flow.test.ts`:

  - **PKCE is mandatory**, confidential clients included. No `code_challenge` ⇒ `invalid_request`
    at the callback. Every RP pointed at this issuer needs it.
  - **The pending authorize request is no longer server-side state.** It travels as the entire
    signed query on the redirect to `/login` / `/signup` / `/consent`, and the page hands it back
    as `oauth_query`. A sign-in that omits it succeeds and resumes _nothing_ — #898's symptom
    through a new mechanism, so the suite asserts the omission fails as well as the inclusion
    working.
  - **Consent** takes `{ accept, oauth_query }` and answers Better Auth's redirect envelope
    (`{ redirect, url }`), not `consent_code` / `redirectURI`. The signed query is also what
    makes tampering detectable, since the request now travels through the browser.
  - **`client_secret_basic` is the default** auth method; the plugin refuses a body-posted secret
    from such a client. Carried-over integrations must register
    `token_endpoint_auth_method: 'client_secret_post'` or move the secret to the header.
  - **Discovery moved to the root** — the plugin serves `/.well-known/openid-configuration`
    itself, so `routes.ts`'s alias onto `/api/auth/…` is deleted rather than kept.
  - **The issuer identity is pinned to the clean origin** via `jwt({ jwt: { issuer } })`. Left
    alone, `oauthProvider` derives it from `baseURL`, which includes `/api/auth`, while every RP
    is configured with `OIDC_ISSUER = {origin}` and fetches discovery from the root. OIDC requires
    those to match; strict clients reject the id_token otherwise. Callbacks now also carry `iss`
    (RFC 9207).

  **The client registry yesterday's work hand-wrote is deleted, and what replaced it is split.**
  `src/clients.ts` (id minting, secret rotation, comma-joined redirect URIs) is gone: the plugin
  ships create/rotate, and `clientPrivileges` in `src/auth.ts` admits only the `admin` role —
  while leaving unauthenticated RFC 7591 registration open, because it consults the hook only
  when a session is present. What stayed ours is what the plugin models differently: it treats a
  client as something a USER owns (`client.userId === session.user.id` on every mutating
  endpoint, and no `disabled` field at all), so listing, editing, disabling and removing are
  ours, or an operator could never withdraw an application someone else registered. Registering
  proxies the plugin's `SERVER_ONLY` admin endpoint — that variant can set `skip_consent`, which
  is a column now instead of a `trustedClients` entry in source, which is why the dashboard can
  offer it.

  **The demo relying party no longer ships a password.** `trustedClients` is gone as an option,
  and secrets are hashed at rest, so `substrat-demo-rp` / `demo-rp-secret-not-for-production` —
  resolved by every deployment, production included — is replaced by a per-boot registration
  whose minted credentials the dev server prints.

  Driven in a browser end to end, not only in vitest: registering a client through the dashboard,
  its secret shown once, then an authorize request landing a signed-out visitor on `/login`,
  signing in there, resuming to `/consent`, approving, and arriving at the relying party's
  callback with `code`, `state` and `iss`.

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

## 0.2.73

### Patch Changes

- Updated dependencies [b2dac1e]
  - @substrat-run/contracts@0.87.0
  - @substrat-run/kernel@0.87.0

## 0.2.72

### Patch Changes

- @substrat-run/contracts@0.86.0
- @substrat-run/kernel@0.86.0

## 0.2.71

### Patch Changes

- @substrat-run/contracts@0.85.0
- @substrat-run/kernel@0.85.0

## 0.2.70

### Patch Changes

- Updated dependencies [716a9df]
- Updated dependencies [5b7fbc0]
- Updated dependencies [892d611]
- Updated dependencies [946dd47]
  - @substrat-run/contracts@0.84.0
  - @substrat-run/kernel@0.84.0

## 0.2.69

### Patch Changes

- Updated dependencies [ca3377d]
  - @substrat-run/contracts@0.83.0
  - @substrat-run/kernel@0.83.0

## 0.2.68

### Patch Changes

- Updated dependencies [885ccf8]
- Updated dependencies [31ab573]
  - @substrat-run/contracts@0.82.0
  - @substrat-run/kernel@0.82.0

## 0.2.67

### Patch Changes

- Updated dependencies [9cfb99d]
  - @substrat-run/contracts@0.81.0
  - @substrat-run/kernel@0.81.0

## 0.2.66

### Patch Changes

- Updated dependencies [83b0ca3]
  - @substrat-run/contracts@0.80.0
  - @substrat-run/kernel@0.80.0

## 0.2.65

### Patch Changes

- Updated dependencies [48ddee6]
- Updated dependencies [43d67cb]
- Updated dependencies [bb32545]
  - @substrat-run/contracts@0.79.0
  - @substrat-run/kernel@0.79.0

## 0.2.64

### Patch Changes

- Updated dependencies [d3c6d31]
  - @substrat-run/contracts@0.78.0
  - @substrat-run/kernel@0.78.0

## 0.2.63

### Patch Changes

- Updated dependencies [cbc4538]
  - @substrat-run/contracts@0.77.0
  - @substrat-run/kernel@0.77.0

## 0.2.62

### Patch Changes

- @substrat-run/contracts@0.76.0
- @substrat-run/kernel@0.76.0

## 0.2.61

### Patch Changes

- Updated dependencies [89c2113]
  - @substrat-run/kernel@0.75.0
  - @substrat-run/contracts@0.75.0

## 0.2.60

### Patch Changes

- Updated dependencies [f8bf35e]
  - @substrat-run/contracts@0.74.0
  - @substrat-run/kernel@0.74.0

## 0.2.59

### Patch Changes

- Updated dependencies [3b8533d]
  - @substrat-run/contracts@0.73.0
  - @substrat-run/kernel@0.73.0

## 0.2.58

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

## 0.2.57

### Patch Changes

- Updated dependencies [ce44df8]
- Updated dependencies [ce44df8]
  - @substrat-run/contracts@0.71.0
  - @substrat-run/kernel@0.71.0

## 0.2.56

### Patch Changes

- Updated dependencies [9bb7975]
  - @substrat-run/contracts@0.70.0
  - @substrat-run/kernel@0.70.0

## 0.2.55

### Patch Changes

- Updated dependencies [17a82ec]
  - @substrat-run/contracts@0.69.0
  - @substrat-run/kernel@0.69.0

## 0.2.54

### Patch Changes

- Updated dependencies [60789c8]
- Updated dependencies [aaf41b8]
- Updated dependencies [a05cd4d]
- Updated dependencies [b9dbda9]
- Updated dependencies [4eb532b]
  - @substrat-run/contracts@0.68.0
  - @substrat-run/kernel@0.68.0

## 0.2.53

### Patch Changes

- Updated dependencies [5601fa9]
- Updated dependencies [81a8c62]
- Updated dependencies [746a885]
- Updated dependencies [ee95fd6]
  - @substrat-run/contracts@0.67.0
  - @substrat-run/kernel@0.67.0

## 0.2.52

### Patch Changes

- Updated dependencies [954668b]
  - @substrat-run/kernel@0.66.0
  - @substrat-run/contracts@0.66.0

## 0.2.51

### Patch Changes

- Updated dependencies [daae585]
  - @substrat-run/contracts@0.65.0
  - @substrat-run/kernel@0.65.0

## 0.2.50

### Patch Changes

- Updated dependencies [c19e371]
  - @substrat-run/contracts@0.64.0
  - @substrat-run/kernel@0.64.0

## 0.2.49

### Patch Changes

- Updated dependencies [5e71e1c]
  - @substrat-run/kernel@0.63.0
  - @substrat-run/contracts@0.63.0

## 0.2.48

### Patch Changes

- Updated dependencies [39807d7]
  - @substrat-run/contracts@0.62.0
  - @substrat-run/kernel@0.62.0

## 0.2.47

### Patch Changes

- Updated dependencies [ee491fc]
  - @substrat-run/contracts@0.61.0
  - @substrat-run/kernel@0.61.0

## 0.2.46

### Patch Changes

- Updated dependencies [92e9e03]
- Updated dependencies [3ee5903]
  - @substrat-run/contracts@0.60.0
  - @substrat-run/kernel@0.60.0

## 0.2.45

### Patch Changes

- 9386282: feat(auth-server): implement the platform's data verbs — `/internal/export` dumps an instance in full and `/internal/delete-scope` wipes one (#590)

  The standalone auth-server answered 501 to both, so the console's retire-with-backup (#493) always refused, wipes stranded storage on the script, and a data-carrying `rebindScopeVertical` could not move an install between lineages. The dump is deliberately unredacted — it exists to rebuild the issuer elsewhere, and the control-plane route in front is the gate, the auditor, and the default masker.

  - @substrat-run/contracts@0.59.0
  - @substrat-run/kernel@0.59.0

## 0.2.44

### Patch Changes

- Updated dependencies [daab0d5]
- Updated dependencies [778f48a]
  - @substrat-run/contracts@0.58.0
  - @substrat-run/kernel@0.58.0

## 0.2.43

### Patch Changes

- Updated dependencies [c9911ea]
  - @substrat-run/contracts@0.57.0
  - @substrat-run/kernel@0.57.0

## 0.2.42

### Patch Changes

- b838410: feat(auth-server): the issuer derives itself from the request hostname — `PUBLIC_ORIGIN` becomes an optional pin

  `PUBLIC_ORIGIN` was `required: true`, so installing the auth server forced the operator to
  type an origin — and a typo'd or not-yet-routable custom domain (no DNS record) made
  discovery advertise an issuer that doesn't route anywhere. Client registration against it
  then failed with Cloudflare 530 / error 1016, attributed to the wrong hostname.

  The runtime already derived the issuer per request (`cfg.PUBLIC_ORIGIN ?? origin`), so the
  declaration now matches it: blank is the default and the issuer answers as whatever
  hostname the router bound to it (platform mint or custom domain), which keeps OIDC
  discovery self-consistent on every door — the spec requires the advertised `issuer` to
  equal the URL discovery was fetched from. Set the pin only when the request origin can't
  be trusted (standalone behind a rewriting proxy).

## 0.2.41

### Patch Changes

- Updated dependencies [4eb90ca]
- Updated dependencies [c1faa15]
  - @substrat-run/contracts@0.56.0
  - @substrat-run/kernel@0.56.0

## 0.2.40

### Patch Changes

- @substrat-run/contracts@0.55.0
- @substrat-run/kernel@0.55.0

## 0.2.39

### Patch Changes

- Updated dependencies [b387919]
- Updated dependencies [fa81319]
  - @substrat-run/contracts@0.54.0
  - @substrat-run/kernel@0.54.0

## 0.2.38

### Patch Changes

- Updated dependencies [0148b77]
- Updated dependencies [88e2efa]
  - @substrat-run/contracts@0.53.0
  - @substrat-run/kernel@0.53.0

## 0.2.37

### Patch Changes

- Updated dependencies [0e45268]
  - @substrat-run/contracts@0.52.0
  - @substrat-run/kernel@0.52.0

## 0.2.36

### Patch Changes

- @substrat-run/contracts@0.51.0
- @substrat-run/kernel@0.51.0

## 0.2.35

### Patch Changes

- Updated dependencies [fa85dd8]
- Updated dependencies [5063d1c]
- Updated dependencies [d7d8fa9]
  - @substrat-run/contracts@0.50.0
  - @substrat-run/kernel@0.50.0

## 0.2.34

### Patch Changes

- Updated dependencies [a13c8fb]
- Updated dependencies [f11a961]
  - @substrat-run/contracts@0.49.0
  - @substrat-run/kernel@0.49.0

## 0.2.33

### Patch Changes

- Updated dependencies [791e4fd]
  - @substrat-run/contracts@0.48.0
  - @substrat-run/kernel@0.48.0

## 0.2.32

### Patch Changes

- Updated dependencies [6a7b4a8]
- Updated dependencies [a90dec0]
- Updated dependencies [3fcf34b]
  - @substrat-run/kernel@0.47.0
  - @substrat-run/contracts@0.47.0
  - @substrat-run/adapter-email@0.2.0

## 0.2.31

### Patch Changes

- @substrat-run/contracts@0.46.0
- @substrat-run/kernel@0.46.0

## 0.2.30

### Patch Changes

- Updated dependencies [846af24]
  - @substrat-run/contracts@0.45.0
  - @substrat-run/kernel@0.45.0

## 0.2.29

### Patch Changes

- Updated dependencies [3246681]
  - @substrat-run/kernel@0.44.0
  - @substrat-run/contracts@0.44.0

## 0.2.28

### Patch Changes

- @substrat-run/contracts@0.43.0
- @substrat-run/kernel@0.43.0

## 0.2.27

### Patch Changes

- Updated dependencies [b0355b4]
- Updated dependencies [b0355b4]
  - @substrat-run/kernel@0.42.0
  - @substrat-run/contracts@0.42.0

## 0.2.26

### Patch Changes

- Updated dependencies [d222905]
  - @substrat-run/contracts@0.41.0
  - @substrat-run/kernel@0.41.0

## 0.2.25

### Patch Changes

- Updated dependencies [d96269e]
- Updated dependencies [3c77f64]
- Updated dependencies [d59a515]
  - @substrat-run/kernel@0.40.0
  - @substrat-run/contracts@0.40.0

## 0.2.24

### Patch Changes

- Updated dependencies [3cf4e3b]
  - @substrat-run/contracts@0.39.0
  - @substrat-run/kernel@0.39.0

## 0.2.23

### Patch Changes

- Updated dependencies [5afb162]
  - @substrat-run/contracts@0.38.0
  - @substrat-run/kernel@0.38.0

## 0.2.22

### Patch Changes

- @substrat-run/contracts@0.37.0
- @substrat-run/kernel@0.37.0

## 0.2.21

### Patch Changes

- @substrat-run/contracts@0.36.0
- @substrat-run/kernel@0.36.0

## 0.2.20

### Patch Changes

- Updated dependencies [17eec41]
  - @substrat-run/contracts@0.35.0
  - @substrat-run/kernel@0.35.0

## 0.2.19

### Patch Changes

- Updated dependencies [ab637f0]
  - @substrat-run/contracts@0.34.0
  - @substrat-run/kernel@0.34.0

## 0.2.18

### Patch Changes

- Updated dependencies [6d3429e]
  - @substrat-run/contracts@0.33.0
  - @substrat-run/kernel@0.33.0

## 0.2.17

### Patch Changes

- 99af6b6: Add `resolveScopedEnvSpec` — read a hosted instance's delivered per-scope config overlaid on its envSpec defaults

  A hosted vertical's per-install settings (saved in the dashboard Env tab, delivered via
  `/internal/configure`) land in the scope's own storage, not in worker bindings. Env-spec
  `default:` values ride as worker bindings shared by every install of one serving script, so
  `resolveEnvSpec(env)` can only ever return the deployment-wide default — a vertical that reads
  it silently ignores a saved per-install override.

  `resolveScopedEnvSpec(spec, raw, delivered)` is the pure merge that fixes that: precedence
  **delivered > env > default**, declared keys only (the manifest stays the allow-list), an empty
  delivered value is not an override, and `missingRequired` is recomputed over the overlaid values.
  It stays dependency-free; each vertical supplies `delivered` from its own per-scope store.
  `resolveEnvSpec` is documented as deployment/defaults-only, and auth-server's `effectiveCfg` now
  uses the shared helper instead of a hand-rolled overlay.

- Updated dependencies [99af6b6]
- Updated dependencies [070f4dc]
  - @substrat-run/contracts@0.32.0
  - @substrat-run/kernel@0.32.0

## 0.2.16

### Patch Changes

- Updated dependencies [fbf0704]
- Updated dependencies [41d01f6]
- Updated dependencies [50d9260]
- Updated dependencies [0e9eba7]
  - @substrat-run/contracts@0.31.0
  - @substrat-run/kernel@0.31.0

## 0.2.15

### Patch Changes

- Updated dependencies [a698959]
- Updated dependencies [67be7c7]
  - @substrat-run/contracts@0.30.0
  - @substrat-run/kernel@0.30.0

## 0.2.14

### Patch Changes

- @substrat-run/contracts@0.29.0
- @substrat-run/kernel@0.29.0

## 0.2.13

### Patch Changes

- @substrat-run/contracts@0.28.0
- @substrat-run/kernel@0.28.0

## 0.2.12

### Patch Changes

- Updated dependencies [6901c16]
  - @substrat-run/contracts@0.27.0
  - @substrat-run/kernel@0.27.0

## 0.2.11

### Patch Changes

- Updated dependencies [2bdd22b]
  - @substrat-run/contracts@0.26.0
  - @substrat-run/kernel@0.26.0

## 0.2.10

### Patch Changes

- Updated dependencies [e612b98]
- Updated dependencies [caedb1c]
- Updated dependencies [f0df69a]
  - @substrat-run/contracts@0.25.0
  - @substrat-run/kernel@0.25.0

## 0.2.9

### Patch Changes

- Updated dependencies [72b1128]
- Updated dependencies [1cfce31]
- Updated dependencies [aa503c2]
- Updated dependencies [5a3ef82]
- Updated dependencies [4c275df]
- Updated dependencies [d4bf108]
  - @substrat-run/contracts@0.24.0
  - @substrat-run/kernel@0.24.0

## 0.2.8

### Patch Changes

- Updated dependencies [6a86837]
  - @substrat-run/contracts@0.23.0
  - @substrat-run/kernel@0.23.0

## 0.2.7

### Patch Changes

- Updated dependencies [bc6d0fa]
  - @substrat-run/contracts@0.22.0
  - @substrat-run/kernel@0.22.0

## 0.2.6

### Patch Changes

- @substrat-run/contracts@0.21.0
- @substrat-run/kernel@0.21.0

## 0.2.5

### Patch Changes

- Updated dependencies [d18d788]
- Updated dependencies [a39a024]
  - @substrat-run/contracts@0.20.0
  - @substrat-run/kernel@0.20.0

## 0.2.4

### Patch Changes

- Updated dependencies [b4a6bee]
  - @substrat-run/contracts@0.19.0
  - @substrat-run/kernel@0.19.0

## 0.2.3

### Patch Changes

- Updated dependencies [d18a247]
  - @substrat-run/contracts@0.18.0
  - @substrat-run/kernel@0.18.0

## 0.2.2

### Patch Changes

- @substrat-run/contracts@0.17.0
- @substrat-run/kernel@0.17.0

## 0.2.1

### Patch Changes

- Updated dependencies [b23c0a7]
- Updated dependencies [81e9408]
  - @substrat-run/contracts@0.16.0
  - @substrat-run/kernel@0.16.0

## 0.2.0

### Minor Changes

- 7ed3015: The dashboard Data tab works for Auth Server apps ("Couldn't load the database — internal error").

  **auth-server** now implements the §5.4 introspection verbs (`GET /internal/tables`,
  `GET /internal/tables/:table`): the issuer DO's Better Auth SQLite is a real per-scope
  database, and it answers the same two table-shaped, platform-gated reads a ScopeDO does.
  Secret-bearing columns are redacted inside the DO before anything crosses its boundary —
  password hashes, session tokens, OAuth tokens/client secrets, JWKS private keys, and the
  issuer's own signing secret (`config.value`, which also carries delivered `cfg:` entries
  such as ADMIN_PASSWORD) all come back `[redacted]`; ids, emails, timestamps and row
  counts stay readable.

  **control-plane-api**'s error boundary now passes a `ControlPlaneError` through verbatim
  (status + message) instead of collapsing it into the generic 500 "internal error". A
  vertical's honest refusal — e.g. a 501 for a verb it does not implement — reaches the
  dashboard as itself; routes that already hand-caught it are unchanged.

- d93e690: Detachable vertical auth (docs/architecture/vertical-auth-detach.md): auth moves out of the
  verticals and becomes an install-time choice — a team Auth Server app or any external
  OIDC issuer — with `builtin` (embedded Better Auth) as the unchanged default.

  **auth-server** is now a real multi-instance vertical: one issuer DO per scope behind
  the router (own users, signing secret, JWKS per install), the fixed-name single issuer
  standalone. It implements the K-31 surface (`/internal/provision`, `/internal/configure`)
  and answers unknown `/internal/*` paths with JSON — never the SPA fallback that
  surfaced as "Provisioning failed — internal error".

  **Config delivery seam** (control-plane-api): `VerticalClient.configureInstance` +
  `POST /tenants/:t/scopes/:s/configure` deliver per-instance config to the deployment
  holding the scope's DO (bound-version resolution, 501 when there is nowhere to deliver);
  `ProvisionInstanceInput` gains optional `config` so an app arrives configured
  atomically. The dashboard Env tab now delivers after authoring (`delivered` flag).

  **RP flow** (vertical-auth): `oidcRpAuthProvider` — the full server-side
  Authorization-Code + PKCE relying party as an `AuthProvider`, cookie sessions signed
  with a per-tenant DO-minted secret, bearer fallback for API clients. The IdentityDO
  stores platform-delivered per-scope config and keeps the provider-agnostic
  `sub → principal` directory (TOFU owner claim + invites) under every mode. Meridian
  selects its provider per scope from the delivered `substrat:auth`; its SPA renders a
  redirect sign-in and invite-accept in OIDC mode. jose is bumped to v6 so node JWKS
  fetching goes through `fetch`, matching workerd.

  **Install-time identity** (dashboard): the New-app form's Identity section — builtin,
  a team Auth Server (the app is auto-registered there via RFC 7591 dynamic client
  registration against its real bound hostname), or an external issuer. Wiring failures
  mark the app failed with the reason on its audit trail.

### Patch Changes

- Updated dependencies [cd32011]
- Updated dependencies [ec89a88]
  - @substrat-run/contracts@0.15.0
  - @substrat-run/kernel@0.15.0

## 0.1.1

### Patch Changes

- 1cbc2be: Declare the auth-server's config surface in `package.json` `substrat.envSpec` (mirroring the
  runtime `AUTH_SERVER_ENV`), so `substrat push` carries it to the registry and the dashboard
  renders a settings form: `PUBLIC_ORIGIN`, `ADMIN_EMAIL`, `ADMIN_PASSWORD` (secret),
  `EMAIL_FROM`. A drift-guard test fails the build if the JSON and the TS spec ever diverge, so
  the form and what the issuer actually reads can't disagree.

  The Grafana-style first-admin bootstrap already existed (`ADMIN_EMAIL` + `ADMIN_PASSWORD`
  seed the admin deterministically on init — no "first to sign in wins" race); this just makes
  it configurable from the dashboard. No insecure `admin/admin` default — unset creds fall back
  to the setup screen.

- Updated dependencies [6a7768a]
- Updated dependencies [1022c15]
- Updated dependencies [1022c15]
- Updated dependencies [1022c15]
- Updated dependencies [1022c15]
  - @substrat-run/contracts@0.14.0
