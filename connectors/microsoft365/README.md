# @substrat-run/connector-microsoft365

A tenant's own Microsoft 365, over Microsoft Graph with app-only client credentials in the
tenant's Entra directory. It sends mail as the tenant's own addresses: the platform's email relay
routes a message to it when the message's `from` is one of the connection's addresses, through
the kernel's `MailSender`, which the platform builds from `microsoft365Mail`'s senders and a
`send` call over the connector call contract (`runMicrosoft365Call`), made in the control plane's
process with the attachments' bytes handed beside it. It cannot read a mailbox, unless the tenant also
grants `Application Mail.ReadWrite` on its sender mailboxes, which a message with more than about
2.5 MB of attachments needs: that one is sent as a draft with the large files uploaded in pieces.

It also reads and writes files in one Teams channel's folder of the tenant's SharePoint site:
`bindMicrosoft365Scope` binds the folder to a scope, a vertical's
`microsoft365.channel-files-requested` event is dispatched as uploads, and
`sweepMicrosoft365Files` follows the library's change feed and lands what changed in the folder
through the vertical's own operation. The change and write schemas a vertical codes against are
the provider-neutral `fileSourceChange` and `fileSourceWriteRequest` from
`@substrat-run/contracts`; this package exports them under its own names
(`microsoft365ChannelChange`, `microsoft365FilesRequested`).

Signs in with a per-connection certificate the platform generates (the private key never leaves
the platform; the tenant uploads the certificate), or with a client secret. Host code, never
module code.

It is handed one connection per call, never the host (#3377). The preparation of a credential before
it is stored (`prepare`: the keypair made, kept or rotated), the probes, the file writes and the
folder lookup of a bind are calls over the one connector call contract (`runMicrosoft365Call`),
made in the control plane's process: a probe carries the connection's mail-verified rows as its
state, a write is handed the connection's state live and the event's attachments as streams, and a
`bind` resolves the folder's drive path to its drive and item id (`resolveMicrosoft365Folder`),
which `bindMicrosoft365Scope` records at the binding's key through the connection's binding door.
The sweep is one `sweep` call per bound scope, and a send is a `send` call: its message rides in
the call, and the connection's state, the attachments' bytes and the use recorder are handed
beside it, which no hop carries.

Setup and limits: [substrat.net/connectors/microsoft365](https://substrat.net/connectors/microsoft365).
