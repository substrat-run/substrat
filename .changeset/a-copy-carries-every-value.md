---
"@substrat-run/contracts": patch
"@substrat-run/kernel": patch
"@substrat-run/control-plane-api": patch
"@substrat-run/control-plane-client": patch
"@substrat-run/vertical-host": patch
"@substrat-run/adapter-cloudflare": patch
"@substrat-run/adapter-sqlite": patch
"@substrat-run/contract-tests": patch
"@substrat-run/cli": patch
---

A copy of a scope carries bytes, infinite numbers and integers past 2^53: exports, backups, forks, moves and pulled files write them tagged, and a restore reads them back. An app built with an older kernel refuses such a copy and says to push it again. A masked export hands no bytes over. A restore refuses a file holding a value no column can hold, and changes nothing.
