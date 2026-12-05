---
'@substrat-run/adapter-cloudflare': minor
---

`ListedControlPlaneDO` serves the directory behind a prototype that holds only its public RPC methods (`CONTROL_PLANE_RPC_METHODS`, compile-checked against the class), each forwarded to a `ControlPlaneDO` constructed inside it. The class's internal helpers are then not RPC methods. Opt-in: nothing serves it unless a script exports it as its `ControlPlaneDO`.
