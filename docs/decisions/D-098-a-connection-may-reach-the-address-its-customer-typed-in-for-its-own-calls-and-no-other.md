---
id: D-98
date: 2026-12-19
layer: plan
title: "A connection may reach the address its customer typed in, for its own calls and no other"
status: accepted
aliases: []
amends: ["D-46"]
tracking: ["#4846"]
---

# D-98 — A connection may reach the address its customer typed in, for its own calls and no other

> **Decided by the owner, 2026-12-19**, with the answers in the table below. What is built is in
> [target-architecture.md](../target-architecture.md) §8, and only there.

**An app's own connector (D-64) may declare that one field of its form holds the address of the
customer's own server. A call the platform makes for that one connection may then reach that host,
beside the hosts the version declares.** The case is a server the customer runs and the app's author
cannot name in advance, such as self-hosted object storage.

- **Declared.** The field says `reaches: true`. At most one field of a connector does, it is required,
  and it is not a secret. A push refuses anything else.
- **Approved.** The declaration is in the permission registry, so it moves the permission digest. A
  promote or a serve of a named environment stops until a person acknowledges it, the permission diff
  says it in words, and the install review shows it beside the outbound hosts. A connector that
  declares nothing keeps its digest and behaves as it did.
- **Exact.** The call reaches that host and no other: `https`, port 443, a public host named by DNS.
  An IP address, a private name, a metadata service and every host of the platform are refused. A
  redirect is a new request and is judged again.
- **Checked twice**, by one rule: when the address is saved, and at the exit on every request.
- **Per call.** The host travels with the one dispatch it belongs to, and the platform takes it from
  the same opening of the connection as the credential. It is never added to the app's or the script's
  hosts, so another connection, another tenant and the app's ordinary requests do not get it, and two
  calls running at once are kept apart.
- **Set only where the platform asks.** The address is typed in the dashboard or in the platform's own
  form. The app's server may not set it.
- **Changed by typing everything again.** A new address never goes with a kept credential. The change
  is in the audit log with the old and the new host, never the path.
- **Bounded.** A team may try 20 new addresses an hour. Traffic is metered as `connection`, apart from
  the declared hosts, and has no cap in the first version.

## What it does not protect against

**This stops mistakes. It does not stop an app that deliberately hands work over during the call.**
The exit sees which call a request belongs to, not which code wrote it. While a call for a connection
runs, the app's code can send that customer's server anything the app holds, and can do work there that
another request asked for. The app already holds the credential and was chosen by the tenant; what this
rule adds is that the address was approved as a capability, typed by a person, and is used only while
the platform runs that connection.

Three more limits, stated so nobody relies on them:

- **A name that answers with a private address** passes the text check. Cloudflare's network refuses
  it; the platform's rule does not see the answer.
- **A request a Durable Object makes** never passes the exit (D-46), so it is neither refused nor
  admitted there.
- **An app's first promote** has no earlier version to compare with, so no permission of it is
  acknowledged, this one included. A listed app's version is read by staff before it is admitted.

## Why

**A host list cannot name a server only the customer knows.** D-46 asks the author to write each host
before the push. The only way to serve such a customer today is to declare the host of every customer,
or a wildcard that covers none of them.

**An open list is the wrong answer.** It would give every request of every tenant of the app any
host. Tying the address to the connection gives each customer one host, used for that customer.

**The declaration is a permission.** No host list shows what the app may reach once the address is
typed, so the person who approves the version has to be told that it may be any.

## Alternatives rejected

- **A wildcard over everything in `outbound`.** It opens every request the app makes.
- **Adding the typed host to the install's hosts.** Every request of the app in that tenant would reach
  it, long after the call.
- **A public read (D-86).** It carries no credential and no body, and storage needs both.
- **The app's server sets the address.** The address would then come from code, not from the person it
  belongs to.

## What is left out

**Sending a secret to the typed host.** D-81 binds each secret field to hosts the version declares
(`sentTo`), and this record does not change that. A connector that signs its requests with the key and
never sends it (`sentTo: { hosts: [] }`), as S3's does, works. One that sends the key itself to the
typed host does not, until D-81 is amended.

## Questions the owner answered

| | Question | Answer |
|---|---|---|
| Q1 | Which ports? | 443 only in the first version |
| Q2 | Does the declaration stop a promote? | Yes, until a person has approved it |
| Q3 | May the app's own server set the address? | No, only the dashboard and the platform's form |
| Q4 | May the address be changed on a live connection? | Yes, when everything is typed in again, and the change is logged with the old and the new host |
| Q5 | Which caps? | 20 attempts at new addresses per team and hour. Traffic is measured, without a cap in the first version |
