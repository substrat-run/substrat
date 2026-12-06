---
description: "The five concepts Substrat's model is built from — scope, module, app, store and dependency — the words that support them, and the older names they replace, which package names and code still carry."
---

# Glossary

Substrat's model has **five concepts: scope, module, app, store and dependency**. Every rule on
this site attaches to one of them, or to a property one of them has. A few more words support them,
and some older names are retired. The code still uses those older names, so you will meet them in
package names and fields.

## The five

**Scope.** The unit of data, isolation and permission. A scope is one database that runs one
transaction at a time. It belongs to one tenant and one app. A module's operations run in it, and
every permission is checked in it. A scope has a declared type and may have a parent. The
**home scope** is the type that holds what concerns a whole tenant within one app.
See [Tenants & scopes](/concepts/tenancy).

**Module.** The one kind of code anyone writes. A module declares entities, operations, events,
permissions and migrations, and its operations run in a scope. A **published module** is a module
published for reuse, such as [work orders](/engines/workorder/) or
[invoicing](/engines/invoicing/): it owns invariants, and an app composes it. A **connector** is a
module with a network part, and the network part runs outside the scope.
See [Modules & the manifest](/concepts/modules) and [What is a published module?](/engines/).

**App.** What is deployed: a set of modules at fixed versions. An app has scopes, a **worker** and
stores. The worker is its code outside the scopes: it holds no state of its own, and it is the
only part that calls anything else. An app owns everything a user touches: vocabulary, pricing,
roles and screens. A **plugin** is an app with a dependency on its host.
See [What is an app?](/verticals/).

**Store.** Data that belongs to a scope and lives in an object the platform runs, such as a graph,
files or a search index. A store is backed by a **driver**. A driver is registered with the
platform, and a release of it runs only after a person on the platform's staff approves its
uploaded bytes. No store is shared between apps. See [Scope stores](/concepts/scope-stores).

**Dependency.** The one edge between two apps. Both apps declare it. It names the contracts one app
uses of the other, and how: as the app or as the signed-in person, and with or without personal
data. Everything that crosses it passes the door. Taking people from another app is a dependency.
See [Cross-app communication](/concepts/cross-vertical).

## Words that support them

- **Tenant.** The customer business. It holds apps and their scopes, and it is the isolation
  boundary between customers.
- **Door.** The one way into an app or a scope. A call through it carries proof of who sent it,
  which the receiver checks for itself.
- **Contract.** What an app offers across a dependency: operations, events or an entity's
  lifecycle. It is versioned per major.
- **Master.** The app or module that owns a fact: the people of a tenant, or an entity, which is
  created and removed only there.
- **Major.** The version boundary inside which everything changes only additively. A breaking
  change is a new major, served beside the old one.

## Older names

| You may read | It means |
|---|---|
| *vertical* | an app |
| *engine* | a published module |
| *first-party connector*, *vertical-defined connector* | a connector, whoever wrote it. Where it runs is a fact about how it is registered |
| *store kind* | a driver |
| *extension* | only something a person installs at runtime, which acts through a capability the app grants it. A separately deployed addition is a plugin |

**The code keeps the older names.** The new words are for what you read. Package names
(`@substrat-run/vertical-host`, `@substrat-run/engine-workorder`), manifest fields, directory names
(`demos/`, `engines/`, `connectors/`), code identifiers and the addresses of some pages on this site
still say *vertical* and *engine*, and they will not be renamed. When a code span on a page says
`vertical`, read it as the name the code gives an app.
