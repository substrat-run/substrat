---
'@substrat-run/contracts': patch
'@substrat-run/vertical-host': patch
'@substrat-run/control-plane-api': patch
---

A path is judged in one normal form. A credential binding that names paths admits a path only if it stays inside them as written and once normalised (percent-decoding repeated to a fixed bound, a backslash read as a slash, `;` parameters stripped, dot segments resolved), each reading of the path compared with the same reading of the bound path; a bound path that does not settle admits only a path written the same way under it. A binding that names none is unchanged. The invocation log decodes a path to the same bound before it redacts, and leaves out the segments past one that does not settle. The normal form is `@substrat-run/contracts/path-normal-form`.
