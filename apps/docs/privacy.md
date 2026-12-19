---
title: Privacy policy
description: How Substrat collects, uses, and handles personal information.
sidebar: false
prev: false
next: false
---

# Privacy policy

Last updated: 19 December 2026

Substrat is operated by **Ahlstrand Technologies SL**, NIF **B76309178**
(“Substrat”, “we”, “us”). Ahlstrand Technologies SL is the data controller for
the account, website, and support information described in this policy. When we
process application data on behalf of a customer organization, that organization
is the data controller and we act as its processor.

**Address:** Calle el Corzo 31, 29651 Mijas, Spain.

**Email:** [info@substrat.net](mailto:info@substrat.net).

This policy explains how we handle personal information when you use
substrat.net and the Substrat hosted platform. For questions or privacy requests,
email us at [info@substrat.net](mailto:info@substrat.net) or contact the Substrat
team through our [support desk](/guide/support).

## Information we collect and why

- **Account information.** When you create an account or sign in, we receive the
  information needed to identify you, such as your email address, name, profile
  picture, and sign-in provider identifier. We use it to authenticate you, manage
  your account and team membership, and communicate about the service.
- **Information you submit.** This includes data you store on the platform,
  support messages, and feedback. We process it to provide the features you use
  and respond to your requests. Support messages may be processed by an AI
  assistant to answer questions or help route them to a person.
- **Email signups.** If you join the beta waiting list or subscribe to updates,
  we collect your email address and any optional note. Signups require email
  confirmation. You can unsubscribe using the link in an update or ask support
  to remove your signup.
- **Technical information.** Hosting and service systems process information
  such as IP addresses, browser details, request logs, timestamps, and usage
  records to deliver the service, diagnose problems, prevent abuse, and keep
  accounts secure.

## AI features in the dashboard

The dashboard can explain a finding, write a note under a process map, and answer
questions about your team's apps (**Ask**). These run only when someone in your team
asks for them, and they read only what that person can already see in the dashboard.
To answer, the model is sent what the dashboard shows about your team: its apps,
findings, failures, traffic, logs, deployments, audit trail, and members, including
members' email addresses and the platform's identifiers for the team, its apps, and
its people. Free text from your apps (log lines and error messages) is redacted
first: we remove what looks like a key, a token, a password, the credentials in a URL,
an email address, or a phone number. An explanation or a process-map note is written
from a narrower set: counts, codes, timestamps, versions, names of apps and states, and
a few redacted error messages. The model runs on Cloudflare Workers AI, on Cloudflare's
network. Cloudflare does not use these inputs or outputs to train models, and does not
retain them once the answer is returned ([Workers AI data usage](https://developers.cloudflare.com/workers-ai/platform/data-usage/)).
The text the model writes is stored in your team's dashboard data for 90 days, together
with who asked and how much it used.

## AI in our operations console

We are trying an AI assistant in the console our own staff use to run the platform. It
is turned on only in our test environment. It is not turned on in production, so
nothing about your production teams or apps is sent to it. If that changes, we will
update this page when we turn it on.

It runs only when a member of our staff asks it a question, and it can read but not
change anything. To answer, the model is sent the question, the questions and answers
before it in the same conversation, and the operational records the assistant looks up:

- teams: name, short name, status, and when they were created or deleted
- apps and their versions: name, owner, status, region, dates, and whether an update of
  an app's database failed, with its error message
- hostnames and how far their setup has come
- recorded failures, problems the platform noticed, and the results of scheduled jobs,
  with their error messages
- connections to other services: the service, whether it works, and its latest error
- changes made to the platform: which action, on what, when, with what outcome, and the
  identifier of the person or process that made it
- the platform's identifiers for all of these

It is not sent what a change contained, which account at another service a connection
uses, or anything about who the members of a team are. It has no way to read the data
stored in your apps: their records, events, logs, exports, or credentials. An error
message can quote something from an app, so text is redacted first: we remove what looks
like a key, a token, a password, the credentials in a URL, an email address, or a phone
number. That does not remove a person's name.

The model runs on Cloudflare Workers AI, on the terms described above for the
dashboard. We keep who asked, when, how long the question was, and how much the answer
used. We do not store the question or the answer. What the assistant looked up is logged
as it is when our staff look something up: the team, app, service, or staff member,
by identifier or short name, and any status, error code, or dates it was narrowed by.

## Google sign-in

When you choose Google sign-in, we request basic identity information: your
Google account identifier, email address, and profile information. We use this
information to sign you in and associate you with your Substrat account. Google
sign-in does not give us access to your Gmail messages, Drive files, or contacts.
We do not use Google sign-in information for advertising or sell it.
You can revoke access in your [Google Account permissions](https://myaccount.google.com/connections).
Revoking access does not by itself delete your Substrat account; contact support
to request deletion.

## Cookies and browser storage

Hosted applications use cookies or similar storage to maintain sign-in sessions
and security. The support widget uses browser storage to remember your
conversation between visits. You can clear or block storage in your browser;
doing so may sign you out or reset the widget's conversation history. Clearing
browser storage does not delete information already submitted to the service.

## Sharing and service providers

We use service providers for hosting, authentication, email delivery, and AI
features. These include Cloudflare for hosting and infrastructure, for the AI
features in the dashboard, and for the AI assistant in our operations console
(Cloudflare Workers AI), Resend for support desk email delivery, and AI providers such
as Anthropic when selected to answer support messages. Google processes sign-in
information when you choose Google sign-in. Providers process the information needed to perform those functions.
Information you put in a team or application may also be available to its
authorized members and administrators. We may disclose information when required
by law or necessary to investigate abuse, protect the service, or protect people's
rights and safety. We do not sell personal information.

Providers, including Cloudflare, may process information in the United States
and other countries outside your own. For transfers from the European Economic
Area, applicable safeguards include the EU–US Data Privacy Framework where the
recipient is certified and the transfer is covered, or the European Commission's
Standard Contractual Clauses. Cloudflare describes its transfer safeguards in its
[Data Processing Addendum](https://www.cloudflare.com/cloudflare-customer-dpa/).
You can contact us to request information about the safeguards applicable to
your data.

## Retention and security

We retain personal information for as long as needed to provide the service,
maintain security, resolve disputes, and meet legal obligations. Retention
depends on the type of information and its purpose; backups and required records
may remain after account deletion for a limited period. We use technical and
organizational measures to protect information, but no service can guarantee
absolute security.

## Your choices and rights

Depending on where you live, you may have rights to access, correct, export,
delete, or restrict the use of your personal information, object to processing,
or withdraw consent. Where applicable, we process information to provide a
service you request, pursue legitimate interests such as security and support,
comply with legal obligations, or with your consent. You may also complain to
your local data protection authority.

To exercise these rights, email [info@substrat.net](mailto:info@substrat.net) or
contact our [support desk](/guide/support). We may need
to verify your identity. If your information is managed by an organization using
Substrat, contact that organization first; it controls how its application uses
your data.

## Changes

We may update this policy as the service changes. We will post the current
version here, update the date above, and provide additional notice where required.
