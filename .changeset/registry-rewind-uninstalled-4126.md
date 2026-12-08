---
'@substrat-run/adapter-cloudflare': patch
---

A registry rewound while the directory cut-over is uninstalled still moves the epoch and fences, so the want it restored is decided afresh once the switch is on again (K-68 step 3e, #4126).
