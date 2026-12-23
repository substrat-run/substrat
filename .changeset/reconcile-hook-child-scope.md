---
"@substrat-run/vertical-host": patch
"@substrat-run/adapter-cloudflare": patch
---

A reconcile tells an app's `onProvision` hook which kind of scope it runs for: the scope's type, and a child's parent. Before, only the first provision did, so a hook that seats roles by scope type seated the home scope's on a child, was refused, and the child never finished provisioning.
