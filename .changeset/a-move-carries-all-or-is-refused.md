---
"@substrat-run/control-plane-api": patch
"@substrat-run/control-plane-client": patch
---

A move to another script is refused, before anything is uploaded or copied, when the version a scope runs holds state the platform cannot move, or when that cannot be read. `adopt-serving` and `rebind-vertical` also refuse a scope whose parent or child scopes would stay behind. A promote goes through and names the installs it left in `installsNotMoved`, as adopting every install of an app now does. A preview's version bind still goes on, and its answer says in `leftBehind` what stayed.
