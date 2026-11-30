---
'@substrat-run/contracts': minor
---

A vertical may declare scope types on `definePermissions` (`scopeTypes`): each type's modules, roles, stores, child types and reach, checked at load; `scopeTypesOf` resolves one implicit `home` type when none is declared (#2993).
