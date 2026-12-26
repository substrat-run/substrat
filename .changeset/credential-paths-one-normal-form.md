---
'@substrat-run/contracts': patch
'@substrat-run/vertical-host': patch
'@substrat-run/control-plane-api': patch
---

Paths are judged in one normal form. A credential binding admits a path only if no spelling of a segment holds an encoded slash or backslash, is a dot segment, or holds a `;`. The invocation log redacts the path as the router decodes it, and leaves out a path's segments from the first one whose escapes do not decode.
