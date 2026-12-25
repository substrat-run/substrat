# @substrat-run/engine-assistant

## 0.5.0

### Minor Changes

- 1aea606: Staff can erase one person's words from the builder studio: their messages in the studio's record, and their entries and automatic chat titles in the team agents' chat histories. A dry run first counts them per project, then the erasure runs a bounded share at a time and is repeatable (`POST /builder-erasures`). Every run writes an `eraseBuilderSender` admin-log row with counts only (`HostAdmin.recordBuilderSenderErasure`, contracts' `builderSenderErasureAudit`). engine-assistant gains the in-scope `senderMessages`, `unattributedMessages` and `eraseSenderMessages`, and the `assistant.sender-erased` event.

## 0.4.0

### Minor Changes

- 379ca02: A thread can be deleted whole by its owner under the new `assistant:delete` key (`assistant/delete-thread`, `deleteThread`), and a message can name its `sender`, whose erasure then reaches the rows it wrote.

## 0.3.0

### Minor Changes

- 52c475d: An approved tool call is a process (Track C): `resolveApproval` starts `assistant-tool-call`, which holds the entity the call addresses and runs it as the approver, re-checked. New `claimApproved` / `assistant/claim-approved`, and the host handler `assistantToolCallJob` at `@substrat-run/engine-assistant/process`. Behaviour change: while that hold stands, a host's own claim-then-run of the approved operation is refused (`entity_held`) on the entity it writes, so a host runs approved calls by registering `assistantToolCallJob`. An approval made through a delegated or impersonated session is refused (`process_start_not_own`). Its `@substrat-run/kernel` peer floor rises to `>=0.245.0`, the first kernel with process v0.

## 0.2.0

### Minor Changes

- 5fd00d8: Engines and connectors take `@substrat-run/kernel` and `@substrat-run/contracts` as peer dependencies (`>=0.213.0 <1.0.0`) instead of their own `^0.x` copy: the vertical installs the one kernel they run in, and a kernel release no longer republishes every engine. A project scaffolded by `create-substrat` already declares both; the scaffold now pins `contracts` on its own version line.

## 0.1.66

### Patch Changes

- Updated dependencies [fdfcc48]
- Updated dependencies [d419e56]
- Updated dependencies [72300c5]
  - @substrat-run/contracts@0.214.0
  - @substrat-run/kernel@0.214.0

## 0.1.65

### Patch Changes

- Updated dependencies [b6ac54e]
- Updated dependencies [86b1995]
  - @substrat-run/contracts@0.213.0
  - @substrat-run/kernel@0.213.0

## 0.1.64

### Patch Changes

- Updated dependencies [7506838]
- Updated dependencies [f7dae19]
  - @substrat-run/kernel@0.212.0
  - @substrat-run/contracts@0.212.0

## 0.1.63

### Patch Changes

- Updated dependencies [48f81c6]
- Updated dependencies [f2df1c8]
- Updated dependencies [d909214]
- Updated dependencies [ae9dfd2]
- Updated dependencies [e50545c]
- Updated dependencies [d4b2c07]
  - @substrat-run/contracts@0.211.0
  - @substrat-run/kernel@0.211.0

## 0.1.62

### Patch Changes

- Updated dependencies [5c87d2a]
- Updated dependencies [9287e1d]
  - @substrat-run/contracts@0.210.0
  - @substrat-run/kernel@0.210.0

## 0.1.61

### Patch Changes

- Updated dependencies [fa85e62]
  - @substrat-run/contracts@0.209.0
  - @substrat-run/kernel@0.209.0

## 0.1.60

### Patch Changes

- Updated dependencies [188d7a2]
  - @substrat-run/contracts@0.208.0
  - @substrat-run/kernel@0.208.0

## 0.1.59

### Patch Changes

- Updated dependencies [ef699c1]
- Updated dependencies [ef699c1]
- Updated dependencies [98e8423]
  - @substrat-run/contracts@0.207.0
  - @substrat-run/kernel@0.207.0

## 0.1.58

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

## 0.1.57

### Patch Changes

- Updated dependencies [dccd345]
- Updated dependencies [d7a79e5]
- Updated dependencies [af44e9e]
- Updated dependencies [3b8ba29]
- Updated dependencies [b83cf97]
- Updated dependencies [95a6184]
  - @substrat-run/contracts@0.205.0
  - @substrat-run/kernel@0.205.0

## 0.1.56

### Patch Changes

- Updated dependencies [dd3c1ad]
- Updated dependencies [0e9e717]
  - @substrat-run/contracts@0.204.0
  - @substrat-run/kernel@0.204.0

## 0.1.55

### Patch Changes

- Updated dependencies [f1f01b0]
  - @substrat-run/contracts@0.203.0
  - @substrat-run/kernel@0.203.0

## 0.1.54

### Patch Changes

- Updated dependencies [7892b6b]
- Updated dependencies [ef4631e]
- Updated dependencies [d8530ae]
- Updated dependencies [44ce6fd]
- Updated dependencies [b59a4af]
- Updated dependencies [f642a08]
  - @substrat-run/contracts@0.202.0
  - @substrat-run/kernel@0.202.0

## 0.1.53

### Patch Changes

- Updated dependencies [1f564fe]
- Updated dependencies [e210618]
  - @substrat-run/contracts@0.201.0
  - @substrat-run/kernel@0.201.0

## 0.1.52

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

## 0.1.51

### Patch Changes

- Updated dependencies [cdd061a]
- Updated dependencies [1227128]
  - @substrat-run/contracts@0.199.0
  - @substrat-run/kernel@0.199.0

## 0.1.50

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

## 0.1.49

### Patch Changes

- Updated dependencies [7b93798]
- Updated dependencies [2fd76c2]
  - @substrat-run/kernel@0.197.0
  - @substrat-run/contracts@0.197.0

## 0.1.48

### Patch Changes

- Updated dependencies [12933eb]
- Updated dependencies [8757b2c]
- Updated dependencies [77ce7f0]
  - @substrat-run/contracts@0.196.0
  - @substrat-run/kernel@0.196.0

## 0.1.47

### Patch Changes

- Updated dependencies [7ce7202]
  - @substrat-run/contracts@0.195.0
  - @substrat-run/kernel@0.195.0

## 0.1.46

### Patch Changes

- Updated dependencies [7d95a78]
- Updated dependencies [0dab770]
  - @substrat-run/kernel@0.194.0
  - @substrat-run/contracts@0.194.0

## 0.1.45

### Patch Changes

- Updated dependencies [0ed73dd]
- Updated dependencies [15e97c6]
  - @substrat-run/contracts@0.193.0
  - @substrat-run/kernel@0.193.0

## 0.1.44

### Patch Changes

- Updated dependencies [d272d9b]
  - @substrat-run/kernel@0.192.0
  - @substrat-run/contracts@0.192.0

## 0.1.43

### Patch Changes

- Updated dependencies [5464d57]
- Updated dependencies [ca94c35]
- Updated dependencies [86e51bd]
  - @substrat-run/kernel@0.191.0
  - @substrat-run/contracts@0.191.0

## 0.1.42

### Patch Changes

- Updated dependencies [de51bee]
  - @substrat-run/contracts@0.190.0
  - @substrat-run/kernel@0.190.0

## 0.1.41

### Patch Changes

- Updated dependencies [4e3086b]
- Updated dependencies [3632ef6]
- Updated dependencies [1da4079]
  - @substrat-run/contracts@0.189.0
  - @substrat-run/kernel@0.189.0

## 0.1.40

### Patch Changes

- Updated dependencies [8bbd127]
- Updated dependencies [da48705]
  - @substrat-run/kernel@0.188.0
  - @substrat-run/contracts@0.188.0

## 0.1.39

### Patch Changes

- Updated dependencies [c31c3d6]
  - @substrat-run/contracts@0.187.0
  - @substrat-run/kernel@0.187.0

## 0.1.38

### Patch Changes

- Updated dependencies [589ae99]
- Updated dependencies [179b4ae]
- Updated dependencies [aba7e34]
- Updated dependencies [6a3b322]
  - @substrat-run/contracts@0.186.0
  - @substrat-run/kernel@0.186.0

## 0.1.37

### Patch Changes

- Updated dependencies [cffd8d7]
- Updated dependencies [7c04a4e]
  - @substrat-run/contracts@0.185.0
  - @substrat-run/kernel@0.185.0

## 0.1.36

### Patch Changes

- Updated dependencies [f1bd46f]
  - @substrat-run/contracts@0.184.0
  - @substrat-run/kernel@0.184.0

## 0.1.35

### Patch Changes

- Updated dependencies [6a85238]
- Updated dependencies [c17ba1a]
- Updated dependencies [aa567d3]
  - @substrat-run/kernel@0.183.0
  - @substrat-run/contracts@0.183.0

## 0.1.34

### Patch Changes

- Updated dependencies [ab2cbdd]
  - @substrat-run/contracts@0.182.0
  - @substrat-run/kernel@0.182.0

## 0.1.33

### Patch Changes

- Updated dependencies [4808495]
  - @substrat-run/contracts@0.181.0
  - @substrat-run/kernel@0.181.0

## 0.1.32

### Patch Changes

- Updated dependencies [fd7be61]
  - @substrat-run/contracts@0.180.0
  - @substrat-run/kernel@0.180.0

## 0.1.31

### Patch Changes

- Updated dependencies [f45974b]
- Updated dependencies [1784e1c]
- Updated dependencies [994a35f]
  - @substrat-run/contracts@0.179.0
  - @substrat-run/kernel@0.179.0

## 0.1.30

### Patch Changes

- Updated dependencies [5c62ade]
- Updated dependencies [578b967]
- Updated dependencies [251a62b]
- Updated dependencies [6984d2a]
- Updated dependencies [251a62b]
- Updated dependencies [251a62b]
  - @substrat-run/contracts@0.178.0
  - @substrat-run/kernel@0.178.0

## 0.1.29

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

## 0.1.28

### Patch Changes

- 781e3fe: Enable public npm publication of the assistant engine so projects outside the Substrat workspace can install it. Add the standard pnpm publish guard so the published package carries registry-compatible dependency ranges.
- Updated dependencies [74b0e7a]
- Updated dependencies [1e8abe0]
- Updated dependencies [3630807]
- Updated dependencies [e1ce6d8]
- Updated dependencies [ab8f9c2]
- Updated dependencies [8d5d1a2]
- Updated dependencies [be155c1]
  - @substrat-run/contracts@0.176.0
  - @substrat-run/kernel@0.176.0

## 0.1.27

### Patch Changes

- Updated dependencies [37e3153]
- Updated dependencies [ac9be30]
  - @substrat-run/contracts@0.175.0
  - @substrat-run/kernel@0.175.0

## 0.1.26

### Patch Changes

- Updated dependencies [b8b837b]
  - @substrat-run/contracts@0.174.0
  - @substrat-run/kernel@0.174.0

## 0.1.25

### Patch Changes

- Updated dependencies [77318c1]
  - @substrat-run/kernel@0.173.0
  - @substrat-run/contracts@0.173.0

## 0.1.24

### Patch Changes

- Updated dependencies [e8e51ba]
- Updated dependencies [279c6f3]
- Updated dependencies [06c306f]
  - @substrat-run/contracts@0.172.0
  - @substrat-run/kernel@0.172.0

## 0.1.23

### Patch Changes

- Updated dependencies [2c7b3a7]
- Updated dependencies [e3f11a8]
  - @substrat-run/contracts@0.171.0
  - @substrat-run/kernel@0.171.0

## 0.1.22

### Patch Changes

- Updated dependencies [f0e000d]
- Updated dependencies [0bc0f4a]
  - @substrat-run/contracts@0.170.0
  - @substrat-run/kernel@0.170.0

## 0.1.21

### Patch Changes

- Updated dependencies [9e6412c]
- Updated dependencies [77d504f]
- Updated dependencies [fb2de85]
  - @substrat-run/contracts@0.169.0
  - @substrat-run/kernel@0.169.0

## 0.1.20

### Patch Changes

- Updated dependencies [e34da92]
  - @substrat-run/contracts@0.168.0
  - @substrat-run/kernel@0.168.0

## 0.1.19

### Patch Changes

- Updated dependencies [280f175]
  - @substrat-run/contracts@0.167.0
  - @substrat-run/kernel@0.167.0

## 0.1.18

### Patch Changes

- Updated dependencies [9499b29]
  - @substrat-run/contracts@0.166.0
  - @substrat-run/kernel@0.166.0

## 0.1.17

### Patch Changes

- Updated dependencies [7df34ee]
  - @substrat-run/contracts@0.165.0
  - @substrat-run/kernel@0.165.0

## 0.1.16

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

## 0.1.15

### Patch Changes

- Updated dependencies [ad35e20]
- Updated dependencies [60eb041]
- Updated dependencies [2eedfee]
  - @substrat-run/kernel@0.163.0
  - @substrat-run/contracts@0.163.0

## 0.1.14

### Patch Changes

- Updated dependencies [3310b4d]
- Updated dependencies [7d71f13]
  - @substrat-run/kernel@0.162.0
  - @substrat-run/contracts@0.162.0

## 0.1.13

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

## 0.1.12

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

## 0.1.11

### Patch Changes

- Updated dependencies [6aad0fb]
  - @substrat-run/contracts@0.159.0
  - @substrat-run/kernel@0.159.0

## 0.1.10

### Patch Changes

- @substrat-run/contracts@0.158.0
- @substrat-run/kernel@0.158.0

## 0.1.9

### Patch Changes

- Updated dependencies [d0af665]
- Updated dependencies [156febd]
  - @substrat-run/contracts@0.157.0
  - @substrat-run/kernel@0.157.0

## 0.1.8

### Patch Changes

- Updated dependencies [8bbf7e9]
- Updated dependencies [c5052f9]
- Updated dependencies [55a4dae]
- Updated dependencies [1344288]
  - @substrat-run/kernel@0.156.0
  - @substrat-run/contracts@0.156.0

## 0.1.7

### Patch Changes

- Updated dependencies [6933146]
- Updated dependencies [35bdba2]
- Updated dependencies [10b7e03]
  - @substrat-run/contracts@0.155.0
  - @substrat-run/kernel@0.155.0

## 0.1.6

### Patch Changes

- Updated dependencies [bf18880]
- Updated dependencies [34c4455]
- Updated dependencies [34c4455]
- Updated dependencies [1872bb7]
  - @substrat-run/contracts@0.154.0
  - @substrat-run/kernel@0.154.0

## 0.1.5

### Patch Changes

- Updated dependencies [1a064a0]
  - @substrat-run/kernel@0.153.0
  - @substrat-run/contracts@0.153.0

## 0.1.4

### Patch Changes

- 482e9b7: A manifest's permission declaration may say `holder: 'system'`: the key is reserved to a system principal, and `lint:permissions` refuses it in any role a person can hold and in any entity grant shape. Additive: a declaration without it means what it meant before, anyone may hold the key. `engine-assistant` declares it on `assistant:run`, which replaces the table of reserved keys the permission checkpoint used to keep. A vertical built from its model reserves a key of its own through `manifestOperations`, whose `permissions` now also take `{ description, holder: 'system' }`.
- Updated dependencies [482e9b7]
  - @substrat-run/contracts@0.152.0
  - @substrat-run/kernel@0.152.0

## 0.1.3

### Patch Changes

- Updated dependencies [8273013]
- Updated dependencies [4efc88d]
- Updated dependencies [a667881]
- Updated dependencies [f614b00]
- Updated dependencies [a00c87a]
  - @substrat-run/contracts@0.151.0
  - @substrat-run/kernel@0.151.0

## 0.1.2

### Patch Changes

- Updated dependencies [57700ea]
- Updated dependencies [52cc41f]
- Updated dependencies [9024575]
- Updated dependencies [5f77e74]
  - @substrat-run/kernel@0.150.0
  - @substrat-run/contracts@0.150.0

## 0.1.1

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

## 0.1.0

### Minor Changes

- 288f93b: New engine, not yet published: the record of a chat between a person and an assistant. An append-only, numbered event log per thread; a single-writer run lease that fences a replaced run; and tool calls whose gated writes need an approval bound to the SHA-256 of the exact input, claimed once. Two keys: `assistant:use` for a person and `assistant:run` for the host that writes the assistant's side. Events are bounded, emit milestones only (no text or tool data), and every table holding a person's words declares its erasure by delete. Composed by call; it never talks to a model.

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
