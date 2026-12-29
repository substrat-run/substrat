# Runbook: the Microsoft 365 connector against a real tenant

This is run by a person with admin rights in a **test** Microsoft 365 tenant (a developer
tenant is fine). It is never run against a customer's tenant. It closes the last "Done when"
item of #2101, which also took over the live run of #2100: until it has run, the connector is
checked only against stand-ins for Entra and Graph, and the public page says so.

It has three parts, and one sitting can do all of them:

- **Part A** (steps 0 to 6): documents in one Teams channel's folder, with `qa/live.mts`.
- **Part B** (steps B1 to B3): mail, and signing in with a certificate, with `qa/live-mail.mts`.
- **Part C**: the connection's own buttons in the dashboard, by hand.

Step 7 removes everything, after the last part you run. If you plan to run part B the same day,
do step B1 right after step 1: Exchange can take up to two hours to apply it.

## Part A: documents in a channel

`qa/live.mts` runs the connector's own code (the bind, the write dispatch, the sync) on a local
pure-SQLite host, with the real `fetch` and your app registration. Nothing is deployed and the
platform is not involved. The run writes only into a folder of its own, `substrat-qa-<6 letters>`,
inside the channel folder, and deletes that folder at the end.

Credentials are read from the environment, sealed in a temporary directory that is removed when
the run ends, and never printed. The block you paste back holds check names, PASS or FAIL, counts,
change kinds and timings only: no tenant, site, file or folder names. Detail about a failure is
printed to stderr marked `(local only, do not paste)`. Read it yourself, but don't paste it
anywhere public.

Each step says what to expect and what to paste back. The last section maps the checks to
#2101's "Done when" list.

## 0. Before you start

- Node 22 and pnpm 10, and a checkout of this repository.
- In the test tenant: Global Administrator, or Application Administrator plus SharePoint
  Administrator.
- PowerShell 7 with PnP.PowerShell (`Install-Module PnP.PowerShell`), for step 2.
- From the repository root:

```
pnpm install
pnpm build
```

**Expect** both to finish without errors.

## 1. Register the app in Entra ID

1. **Entra admin center → Applications → App registrations → New registration.** Accounts in this
   organisational directory only, no redirect URI.
2. **API permissions → Add a permission → Microsoft Graph → Application permissions →
   `Sites.Selected`**, then **Grant admin consent**. Add nothing else.
3. **Certificates & secrets → Client secrets → New client secret**, with the shortest expiry
   offered. Copy the value now, because it is shown once. (This part signs in with a client secret.
   Part B signs in with a certificate.)
4. Note the **Application (client) ID** and the **Directory (tenant) ID**.

**Expect** `Sites.Selected` to show "Granted for <your tenant>". **Paste back** nothing.

## 2. A team, two standard channels, and the site grant

1. In Teams, create a team. Use a new one, so the first sync has little to read. Add a second
   **standard** channel beside *General*. Private and shared channels have sites of their own and
   are not what this checks.
2. Open *General* → **Files → Open in SharePoint**. Note the site URL (up to and including
   `/sites/<name>`) and the folder's name in the address bar after `Shared Documents/`. That name is
   the folder's drive path, and it follows the team's language, so it may not read "General".
3. In the **second** channel's Files tab, upload one file with a name you would recognise, e.g.
   `decoy-7c1f.txt`. It is in the same site as the bound folder, so it is exactly what the fence must
   keep out.
4. Grant the app `Write` on the site, and only that site. The QA app cannot do this itself: it holds
   `Sites.Selected` and nothing else. The grant is made by an administrator, signed in through a
   **second** app that holds the **delegated** Microsoft Graph permission `Sites.FullControl.All`
   (admin consented). PnP PowerShell no longer ships a shared app for interactive sign-in, so in a
   fresh tenant register one first, or use a PnP app your tenant already has configured:

```powershell
Register-PnPEntraIDAppForInteractiveLogin -ApplicationName "PnP admin" -Tenant <tenant>.onmicrosoft.com
```

   Consent to the permissions it asks for, and note the client id it prints. That is the
   administrator's app, not the QA app. Then, signed in as a SharePoint Administrator (or Global
   Administrator) who is a member of the team's site:

```powershell
Connect-PnPOnline -Url https://<tenant>.sharepoint.com/sites/<name> -Interactive -ClientId <admin-app-client-id>
$grant = Grant-PnPEntraIDAppSitePermission -AppId <qa-app-client-id> -DisplayName "Substrat QA" -Site https://<tenant>.sharepoint.com/sites/<name> -Permissions Write
$grant.Id
Get-PnPEntraIDAppSitePermission -Site https://<tenant>.sharepoint.com/sites/<name> -PermissionId $grant.Id
```

   Pass `-PermissionId` to the check. Without it, `Get-PnPEntraIDAppSitePermission` lists the
   site's grants with their ids but leaves `Roles` empty (PnP documents this as an API limitation),
   so it cannot show the role. If you lost the id, list without `-PermissionId`, find the QA app's
   row, and run the check again with that row's id. Keep the id for step 7.

Instead of PnP, an administrator can call `POST /sites/{site-id}/permissions` in Graph Explorer. The
body is `roles: ["write"]` with the QA app in `grantedToIdentities`. Graph Explorer must then be
consented the delegated `Sites.FullControl.All`. Microsoft documents that a delegated caller must
also hold an administrator role such as SharePoint Administrator and be a member of the site. The
answer is `201 Created` with the permission and its `id`, and `GET
/sites/{site-id}/permissions/{id}` shows its `roles`.

**Expect** the check to show the QA app with the role `write`. **Paste back** the role only.

## 3. Wait for the grant

A new site grant can take a few minutes to apply. If step 5 reads `bind FAIL GraphError 403`,
wait five minutes and run it again.

## 4. Set the environment

In the shell you will run from:

```
export M365_QA_DIRECTORY_ID=<directory (tenant) id>
export M365_QA_CLIENT_ID=<application (client) id>
export M365_QA_CLIENT_SECRET=<the secret value from step 1>
export M365_QA_SITE_URL=https://<tenant>.sharepoint.com/sites/<name>
export M365_QA_FOLDER=<the folder name from step 2>
export M365_QA_DECOY_NAME=<the decoy file's name from step 2>
```

All six are required. The run refuses to start without the decoy's name, because without it the
read side of the fence (`decoy-unseen`) would go unchecked and the block could read all `PASS`
anyway.

`M365_QA_WAIT_SECONDS` (default 180) is how long the run waits for each change you make in Teams
to show in the change feed.

## 5. Run it

```
pnpm --dir connectors/microsoft365 exec tsx qa/live.mts
```

The first checks run on their own, in a minute or two:

| Check | What it proves on the real tenant |
| --- | --- |
| `fence-bind` | a folder path with `..` is refused, with 0 requests sent |
| `bind` | the folder is found by its drive path and held by its item id |
| `sync-first` | a full pass of the library's change feed completes |
| `write-put` | a 64 KB file goes in one request; SharePoint reports its size, this app as `createdBy.application`, and a `quickXorHash` equal to ours; the bytes read back match |
| `write-session` | the same for a 6 MB file sent by upload session |
| `retry-put`, `retry-session` | the answer to a successful upload is dropped on purpose; the redelivery recognises the file as its own and the folder holds one copy |
| `conflict-fail` | a second event writing the same name with `fail` is refused, and the file is unchanged |
| `conflict-rename` | with `rename`, the second file lands as `name (xxxxxxxx).ext` beside it |
| `conflict-replace` | with `replace`, the file is overwritten in place |
| `sync-own-writes` | the sync brings the run's own files back |

**Expect** `PASS` on each. A `FAIL` is a finding, not a reason to stop. Keep going.

## 6. The Teams steps

The run then asks you to do four things in Teams, one at a time, and press Enter after each. It
syncs until the change arrives, or until `M365_QA_WAIT_SECONDS` runs out.

1. Upload one small file (a text file or a PDF) to *General* itself → `teams-add`: it arrives with
   its contents.
2. Rename that file → `teams-rename`: it arrives as the same item with its previous path.
3. Move it into the folder the run names (`substrat-qa-…`) → `teams-move`: the same, under the new
   path.
4. Delete it → `teams-delete`: it arrives as deleted.

Each line also says whether the bytes were fetched again (`content=…`). A rename or a move is
expected to be `unchanged`; anything else is worth noting, but is not a failure.

Then come `decoy-unseen` (the second channel's file appears in no change and in nothing stored),
`fence-write` (a write to `../outside` is refused with 0 requests sent) and `cleanup` (the run's
folder is deleted and goes to the site's recycle bin).

**Paste back** the whole block between `==== PASTE BACK FROM HERE ====` and
`==== PASTE BACK TO HERE ====`, failures included.

**If a Teams step times out**, run it again with `M365_QA_WAIT_SECONDS=600`. The change feed can
lag. A second run starts clean: it binds again and writes into a new folder of its own.

## Part B: mail, and the certificate

`qa/live-mail.mts` makes a keypair the way the platform makes one for a connection, has you upload
its certificate, and sends through the connector's own functions. The private key stays in the
process. It sends five messages at most, three of which should arrive, all to one address you choose.

### B1. A sender, and a scope that holds only it

You need two mailboxes in the test tenant: the **sender**, which goes into the scope, and one more
that stays **outside** it. Shared mailboxes work and need no licence.

1. In **Entra → Enterprise applications**, open the QA app and note its **Object ID**. It differs from
   the one on the app registration.
2. In Exchange Online PowerShell (`Connect-ExchangeOnline`), as an Exchange Administrator:

```powershell
New-ServicePrincipal -AppId <qa-app-client-id> -ObjectId <enterprise-app-object-id> -DisplayName "Substrat QA"
New-ManagementScope -Name "substrat-qa-senders" -RecipientRestrictionFilter "PrimarySmtpAddress -eq '<sender address>'"
New-ManagementRoleAssignment -Name "substrat-qa-send" -App <enterprise-app-object-id> -Role "Application Mail.Send" -CustomResourceScope "substrat-qa-senders"
New-ManagementRoleAssignment -Name "substrat-qa-draft" -App <enterprise-app-object-id> -Role "Application Mail.ReadWrite" -CustomResourceScope "substrat-qa-senders"
Test-ServicePrincipalAuthorization -Identity <qa-app-client-id> -Resource <sender address>
Test-ServicePrincipalAuthorization -Identity <qa-app-client-id> -Resource <outside address>
```

   The second role is what a message with large attachments needs. Do not add `Mail.Send` in Entra:
   permissions given there reach every mailbox and are added to these, so the scope would no longer
   hold anything back, and `sender-out-of-scope` would fail.

**Expect** `InScope` to read `True` for the sender and `False` for the other address. That test reads
the settings directly. A real send can be refused for 30 minutes to 2 hours after a change, so an
early `send-plain FAIL GraphError 403` means wait and run it again. **Paste back** the two `InScope`
values only.

### B2. Set the environment

`M365_QA_DIRECTORY_ID`, `M365_QA_CLIENT_ID` and `M365_QA_SITE_URL` are the ones from step 4, and the
site grant from step 2 must be in place. The client secret is not used. Then:

```
export M365_QA_SENDER=<sender address>
export M365_QA_OUTSIDE_SENDER=<outside address>
export M365_QA_RECIPIENT=<an inbox you can read>
```

All six are required. `M365_QA_WAIT_SECONDS` (default 180) is how long the run waits for Entra to
accept the certificate.

### B3. Run it

```
pnpm --dir connectors/microsoft365 exec tsx qa/live-mail.mts
```

It prints the path of a `.cer` file and asks you to upload it to the app registration. After that it
asks what you see in the recipient's inbox (look in the junk folder too). The time on a line that
asks you something includes your answer.

| Check | What it proves on the real tenant |
| --- | --- |
| `certificate-unknown` | before the upload, Entra's refusal is read as "not uploaded yet" |
| `probe` | after it, Entra accepts the generated certificate, and the probe names the site |
| `sender-not-listed` | an address the connection does not list is refused with 0 requests sent |
| `sender-out-of-scope` | an address the connection lists and the Exchange scope does not is refused by Exchange, and the error names the scope |
| `send-plain` | a message arrives, from the sender's address |
| `send-inline` | one with a small attachment arrives whole |
| `send-draft` | one over the inline limit arrives whole: a draft, with one file posted to it and one sent by upload session |
| `nothing-else-arrived` | neither refused message reached the inbox |

**Paste back** the whole block between `==== PASTE BACK FROM HERE ====` and
`==== PASTE BACK TO HERE ====`, failures included.

## Part C: the connection's buttons

This needs an app with the Microsoft 365 connection offered under **Integrations**, on a platform
environment meant for testing. Use the QA app and the sender from part B.

1. Create the connection with **Sign in with → Platform-generated certificate**, the sender address
   and the site URL. **Expect** it to be saved although the certificate is not uploaded yet.
2. **Download certificate**, upload it to the app registration, and compare the thumbprints.
3. **Test connection**. **Expect** it to name the site, and to list the sender under **Mail not verified**.
4. **Send a test message** from the sender. **Expect** it in your own inbox. Press
   **Test connection** again: the sender is now under **Mail verified**, with today's date.
5. If the app sends mail with a `from` address, send one from the sender and one from an address no
   connection covers. **Expect** the first to arrive and the second to be refused with a sentence
   naming the address. If the app does not, write "no app to send from". The relay's own tests cover
   the choice of connection (`apps/control-plane/test/tenant-mail.test.ts`).

**Paste back** the step numbers with PASS or FAIL, and nothing from the screen.

## 7. Remove everything

1. If `cleanup` failed, delete the `substrat-qa-…` folder in the channel's Files tab.
2. Remove the site grant, signed in through the administrator's app as in step 2:
   `Revoke-PnPEntraIDAppSitePermission -PermissionId <the grant's id from step 2> -Site <site url>`.
3. After part B, in Exchange Online PowerShell. The assignments go first, because a scope in use cannot
   be removed:

```powershell
Remove-ManagementRoleAssignment "substrat-qa-send"
Remove-ManagementRoleAssignment "substrat-qa-draft"
Remove-ManagementScope "substrat-qa-senders"
Remove-ServicePrincipal -Identity <enterprise-app-object-id>
```

   Delete the mailboxes if you made them for this run. After part C, revoke the connection in the
   dashboard.
   The test messages stay in the sender's and the recipient's mailboxes, and a run whose large message
   failed may leave a draft in the sender's **Drafts**. Delete them by hand if you keep the mailboxes.
4. In Entra, delete the QA app's client secret and certificates, then the QA app's registration. Delete
   the administrator's app too if you registered it only for this run.
5. Delete the test team, or keep it for the next run.
6. `unset M365_QA_CLIENT_SECRET` (or close the shell).

## What each check answers in #2101

| #2101 "Done when" | Checks |
| --- | --- |
| A file written by a vertical appears in the channel | `write-put`, `write-session`, `conflict-rename`, `conflict-replace` |
| A retried event does not create a second copy | `retry-put`, `retry-session`, `conflict-fail` |
| A file a person adds in Teams arrives through the sync, deletes and renames included | `teams-add`, `teams-rename`, `teams-move`, `teams-delete` |
| A path outside the channel folder is refused before Graph is called | `fence-bind`, `fence-write`, and `decoy-unseen` for the read side (the unit tests in `test/files.test.ts` hold it in CI) |
| Verified against a real tenant | the pasted block, all `PASS` |

And in #2100:

| #2100 "Done when" | Checks |
| --- | --- |
| A connection can be created from the door, the `.cer` downloaded, the probe names the site | part C steps 1 to 3, and `certificate-unknown` and `probe` |
| A covered `from` arrives | `send-plain`, `send-inline`, `send-draft`, part C steps 4 and 5 |
| An uncovered `from` is refused before Graph is called | `sender-not-listed`, part C step 5 |
| One that Exchange refuses surfaces as out of scope | `sender-out-of-scope` |

Once both blocks and part C are all `PASS`, the "Not yet verified against a live tenant" warning and the status
line in `apps/docs/connectors/microsoft365.md` come out, in a PR of their own.

## Not covered here: the hosted path for documents

Part A is the connector against Microsoft, on a local host. It does not exercise what a deployed
vertical adds around the connector: the vertical's host routing the write event to the platform
(`declareMicrosoft365FilesConnector`), the control plane running the dispatch with the sealed
credential, `substrat connection bind --folder`, and the control plane's scheduled sweep. No vertical uses the connector
yet. When one does, this runbook gains a second tier that repeats steps 5 and 6 through it.
