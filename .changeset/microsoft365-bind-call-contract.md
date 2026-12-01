---
'@substrat-run/connector-microsoft365': minor
'@substrat-run/control-plane': patch
---

Binding a Microsoft 365 channel folder goes over the one connector call contract: the folder lookup is a `bind` call the control plane makes in its own process (`runMicrosoft365Call`, served by the new `resolveMicrosoft365Folder`), answering the folder's drive and item id as the binding's options, with each use recorded as it settles. `bindMicrosoft365Scope`'s door now resolves the folder (`folder(path)`) instead of opening the connection. Bindings keep their key and shape, a re-bind keeps its cursor and clears refusals as before, and the refusals and their order are unchanged.
