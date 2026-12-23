---
'@substrat-run/connector-planima': patch
'@substrat-run/control-plane': patch
---

Planima: read a numeric field sent as a decimal string. Such a value no longer refuses the whole scope's sync; any other string is still refused, naming the field.
