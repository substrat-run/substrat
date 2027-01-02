# Runbook: move a scope into a facet and back, in TEST

Do the steps in order. Each has the command, the good answer, and what to do on a bad one. Never run this
against production.

Marks:

- **CANNOT BE UNDONE**: there is no way back from this step except the copy it names.
- **SWITCH**: needs a setting in TEST. The step gives its name, its value and the way back.
- **Local: yes / partly / no**: whether the local suite (see [README](README.md)) shows the same thing.

Nobody sets by hand where a scope is served from, neither here nor in any other move. The steps below, and the
platform's own move and bind requests, are the only ways: each tells both places what it did, and a route written
into the directory tells neither.

If a step goes wrong and its own advice does not help: stop, change nothing more, and keep the answer of
`standing` (below) and the time. The data is in one of the two places, and the next step could be what loses it.

## Before you start

You need staff access to TEST, because the move, the full pull and the setting are staff only. Use a
workspace made for testing, and no app that anyone uses.

```sh
cd examples/facet-move
pnpm install
npx substrat login --cp https://console-test.substrat.net/api
npx substrat login --list        # the TEST address must be the one marked *
```

After step 2, set these once, and `K` after step 3. `standing` reads where the scope is; it changes nothing.

```sh
export CP=https://console-test.substrat.net/api
export T=<tenant id>  S=<scope id>  K=<child scope id>
export TOKEN=$(node -p "JSON.parse(require('fs').readFileSync(require('os').homedir()+'/.substrat/config.json','utf8')).environments[new URL('$CP').origin].bearerToken")
cp_call() { curl -sS -w '\n%{http_code}\n' -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' "$@"; }
standing() { cp_call "$CP/tenants/$T/scopes/${1:-$S}/facet-move"; }   # `standing $K` reads the child
```

Write down `notes`, `fingerprint`, `beats` and `release` from the app's page at every step called "read".

## 1. Look at the switch that lets TEST take version b

**SWITCH** `SCOPE_FACETS`, in two places. A push sends this source, the builder builds it, and the control plane
takes the result, so both have to allow it.

- On the **control plane** it says which apps may ship a facet: `on` is every app, a comma-separated list of
  registry ids is those apps, and unset or `off` is none.
- On the **builder** it is `on` or off, for every build.

Read what the control plane's settings say (this is a read, and it shows no secret):

```sh
cp_call "$CP/old-build-paths?only=switches"     # the row with "setting":"SCOPE_FACETS"
```

Set `CP`, `TOKEN` and `cp_call` from above first. Write down what you find:

- `"apps":"all"`: open to every app. Nothing to do on the control plane.
- `opens` names apps: this app's id has to be added. The id is known after step 2, so step 4 does it. Keep the
  list as it is now: it is the way back.
- `"state":"off"`: step 4 as well, with a list that holds this app only.
- `"state":"unrecognised"`: the value is misspelt and opens no app. Stop, and ask whoever set it what it should be.
- **No such row**: this control plane is older than the list. There only `on` opens it, for every app, so ask
  whoever runs TEST before you go on.

The builder's value cannot be read this way. If it is off, the push in step 5 is refused, and says that the
platform's build service is not set up to build this form of release. The value counts for every build, so ask
whoever runs TEST to change it, and note what it was. Local: no.

## 2. Install on a

```sh
pnpm pick a && pnpm typecheck
pnpm run push --promote prod
npx substrat install facet-move --name "Facet move"
npx substrat installs facet-move          # SCOPE is $S, HOSTNAME is the app
npx substrat scope status <scope id>      # `app` is the registry id for step 4
```

- **Good**: the install is `active`. The tenant id is the workspace you pushed to.
- **Bad**: still `provisioning` after a minute: read `scope status`. Do not go on with a half-made install.
  Remove it in the dashboard and install again.
- Local: partly (the install's own half, not the push or the control plane's).

## 3. Fill

Open the app's hostname, sign in as the address that installed it, write three notes and put a file on one.
On the
page's fourth card, ask for a child scope, and list the children until it has a `scopeId`: that is `$K`. Write
one note in it. Wait three minutes, then read both.

- **Good**: the child's `status` is `done`, and it holds 1 note. In the home scope `release` is `a`,
  `notes` is 3, `beats` is 1 or more, `stamped` is false, and the file opens.
- **Bad**: the child stays `pending` for more than 15 minutes, or is `failed`: `error` says why. Solve it first.
- **Bad**: `beats` stays 0: the schedule does not run on `a`, so this fixture cannot show that a move keeps
  it. Find out why before you move anything.
- Local: yes, except that the suite makes the child itself, as the platform would.

## 4. Allow this one app

`wrangler secret put` **replaces** a value and cannot show the old one. So read the settings as in step 1 right
before you write, and when you add to a list, type the whole list: every id that was there, and this one.

**SWITCH** `SCOPE_FACET_MOVE_APPS` on the TEST control plane: the apps whose scopes may move. Value: this app's
registry id from step 2 (`<workspace>/facet-move`). Never `all`. Unset means no app.

**SWITCH** `SCOPE_FACETS` on the TEST control plane, **only if step 1 did not find it open to every app**. Value:
the list from step 1 with this app's registry id added.

```sh
cp_call "$CP/old-build-paths?only=switches"
cd ../../apps/control-plane
npx wrangler secret put SCOPE_FACET_MOVE_APPS --env test    # type the registry id
npx wrangler secret put SCOPE_FACETS --env test             # only for a list: type the whole list
cd ../../examples/facet-move
cp_call "$CP/old-build-paths?only=switches"
```

- **Good**: the second read shows `SCOPE_FACET_MOVE_APPS` with one app. Where you changed `SCOPE_FACETS`, its
  `opens` holds every id from before and this one. Do this **before** step 5: the app's script learns of the move
  setting when it is uploaded.
- **Bad**: the first read shows apps in `SCOPE_FACET_MOVE_APPS` already: stop, and ask whose trial it is.
- **Bad**: an id that was in `opens` is gone: put the whole list back at once.
- **Way back** for `SCOPE_FACET_MOVE_APPS`: `npx wrangler secret delete SCOPE_FACET_MOVE_APPS --env test`. The
  app's script follows at its next promote. Reading, withdrawing and rolling back work without the setting, so
  taking it away never shuts the way back.
- **Way back** for `SCOPE_FACETS`: put the list from step 1 back, without this app. If it was off, delete it. Do it
  only after "Afterwards" 2, when no scope of this app is in a facet.
- Local: no. The suite binds what the uploader would bind.

## 5. Promote b

```sh
pnpm pick b && pnpm typecheck
pnpm run push                                                  # prints the version id
npx substrat promote facet-move --review-only --version <id>   # read it; it prints the review token
npx substrat promote facet-move --version <id> --ack-migrations --review <token>
standing
```

- **Good**: the review shows one new class, `SupervisedScopeDO`, and no change to the app's tables.
  `standing` answers `"class":"object","registration":null`. Read: everything as in step 3, `release` is `b`.
  **Nothing has moved yet.**
- **Bad**: the push is refused over supervised scopes: the control plane does not open this app, step 1 and step 4.
  It is refused over the platform's build service: the builder's value, step 1.
- **Bad**: the promote is refused over a copy that could not be taken: find out why, and do not pass
  `--without-copy`.
- **Way back**: promote `a` again, while `standing` says `object` and no move is registered. The new class
  stays on the script, empty, and harms nothing.
- Local: partly (the app under `b`, not the review, the copy or the upload).

## 6. Try the child alone, with its parent still an object

A move takes one scope. A child does not follow its parent, and it may go first. This trial names each scope itself
and never uses a wave (`POST /facet-moves`): a wave takes an app's home scopes **and** their children in the tenants
it names, several at a time, in no fixed order of parent and child.

```sh
cp_call -X POST "$CP/tenants/$T/scopes/$K/facet-move"
standing $K                                                  # until it says supervised
```

Read the child on the page, write one note in it, and read again. Then bring it back:

```sh
cp_call -X POST "$CP/tenants/$T/scopes/$K/facet-rollback"
standing $K ; standing
```

- **Good**: the child ends at `supervised` and then at `object`, and the home scope is `object` all the time. The
  child's `notes` and `fingerprint` are as before the move, and its new note comes back with it.
- **Bad**: the answers of step 7 and step 10 apply, with `$K` for `$S`. If the page cannot read the child while it
  is `supervised`, roll it back, and do not move the parent.
- Local: yes, apart from the control plane's answers and the time it takes.

## 7. Back up, then move

Take the backup right before the move. No rewind reaches back past a move (step 8), so this copy is the only way
to the data as it was before.

```sh
cp_call -X POST "$CP/tenants/$T/scopes/$S/backups"           # note `capturedAt`
cp_call "$CP/tenants/$T/scopes/$S/backups"                   # it is listed, with more than 0 tables
```

A `202` means that it is still being taken: ask again until it is listed. Without a listed backup, do not move.

```sh
cp_call -X POST "$CP/tenants/$T/scopes/$S/facet-move"
standing        # again every few seconds
```

- **Good**: first `202` with `registered`. Then `standing` ends at `"class":"supervised","registration":null`.
  Write down how long it took: TEST is the first place that shows it.
- **Bad**, and nothing has changed:
  - `409` naming `SCOPE_FACET_MOVE_APPS`: the setting does not hold this app's id. Step 4.
  - `409` with `switched-off`: the script was uploaded before the setting. Promote `b` again, then repeat.
  - `409` with `too-large` or `serving-without-class`: the answer says what is in the way.
- **Bad**, registered but not moving: read `attempts`, `lastError` and `stopped` in `standing`. To stop it:

  ```sh
  cp_call -X POST "$CP/tenants/$T/scopes/$S/facet-move/withdraw"
  ```

  `"withdrawn":true` means the scope stays where it was. `409` with `sealed` means the move is past the
  point where it can be stopped. It will finish. Wait, then use step 10.
- **Good**, and expected: `standing $K` still says `object`. A parent's move does not take its children along.
- The move can be undone with step 10, as long as the version that serves has the supervisor's class.
- Local: yes, apart from the control plane's answers and the time it takes.

## 8. Read

Reload the page **without signing in again**, and open the file.

- **Good**: you are still signed in as the same person. `notes` and `fingerprint` are as before the move, and
  the file opens. After three minutes `beats` has gone up.
- **Bad**: anything missing or different: write nothing, keep `standing`, and go to step 10.

Now show that a rewind to a point from before the move is refused. The name in the call is made up on purpose,
so nothing could be rewound even if the call were let through:

```sh
cp_call "$CP/tenants/$T/scopes/$S/bookmarks"
cp_call -X POST "$CP/tenants/$T/scopes/$S/rewind" -d '{"bookmark":"from-before-the-move","force":true}'
```

- **Good**: the list is empty, and the rewind is refused with "this scope was moved at … rewind points from before
  it belong to the old storage".
- **Bad**: any other answer. Nothing was rewound, but the guard is not there: stop, and report it.

Then move the child as well: `POST …/scopes/$K/facet-move` as in step 6, and leave it there. Read it on the page.

- **Good**: both say `supervised`, and the child holds its 2 notes.
- Local: yes.

## 9. Write

Write one note and put a file on it, then read.

- **Good**: `notes` is one more, and the new file opens. Write down the new `fingerprint`.
- **Bad**: keep the answer and go to step 10.
- Local: yes for the note. The file is put on before the move there.

## 10. Roll back

```sh
cp_call -X POST "$CP/tenants/$T/scopes/$S/facet-rollback"
standing
```

- **Good**: `200` with `"class":"object"`. Read: the same as in step 9, with the note written in the facet.
  After three minutes `beats` has gone up. `standing $K` still says `supervised`, and the page still reads the child.
- **Good**: the rewind of step 8, asked again, is **still refused** with the same words. Rolling back does not
  bring the old points back. The backup of step 7 is still there.
- **Bad**:
  - `409` with `not-moved`: no facet holds the scope. There is nothing to roll back.
  - `409` with `move-registered`: a move is still waiting. Withdraw it (step 7).
  - `504`, or no answer: it may still be running. Read `standing` until it settles. Do not send it twice.
  - `standing` shows `routeBack`: neither side serves the scope now. Stop, and keep the whole answer.
- To go back to the data as it was **before the move**, restore the backup of step 7. **CANNOT BE UNDONE**: it
  replaces everything written since. Do it only if the data is wrong:

  ```sh
  cp_call -X POST "$CP/tenants/$T/scopes/$S/backups/<capturedAt>/restore"
  ```

- Local: yes, apart from the control plane's answers and the backup.

## 11. Move again

Do step 7 and step 8 again, for the home scope only: the child is in its facet already. Good
and bad are the same. This shows that a scope that came back can go in again. Take a new backup: the one from the
first time is older than what you wrote since.

Local: yes.

## 12. Export and restore

```sh
npx substrat scope pull $S --full --out .substrat
```

Now write one more note, called `not in the export`. Then:

```sh
npx substrat scope restore $S --file .substrat/${T}__$S.sqlite
standing
```

**CANNOT BE UNDONE**: the restore replaces everything in the scope. What was written after the export is gone.
Check that the pull printed its `✓` line and its file before you restore.

- **Good**: the note `not in the export` is gone, `notes` and `fingerprint` are as at the pull, the files open,
  and `standing` still says `supervised`.
- **Bad**: the restore is refused: nothing was replaced, and the message says why. A pull without `--full` is
  always refused here. If the data is wrong after it, restore the same file again and read once more.
- Delete the file when you are done: a full pull holds real addresses, here your own.
- Local: yes, by the app's own routes. Not the CLI's file.

## 13. Promote with a migration

```sh
pnpm pick b2 && pnpm typecheck
pnpm run push
npx substrat promote facet-move --review-only --version <id>
npx substrat promote facet-move --version <id> --ack-migrations --review <token>
```

**CANNOT BE UNDONE** by promoting `b` again: a migration is not taken back. The ways back are step 14 and the
copy the promote takes first.

- **Good**: the review shows one migration, `0002-stamp`. Read: `release` is `b2`, `stamped` is **true**,
  `notes` and `fingerprint` are unchanged, and `standing` says `supervised`. The child
  reads `stamped` true too, with its notes unchanged.
- **Bad**: the app answers that a migration failed: the scope takes no writes until it is solved, and its data
  is as it was before the migration. Keep the message, then step 14.
- Local: yes, apart from the review and the copy.

## 14. Rewind

Write one note, called `after the migration`. Then, within 24 hours of step 13:

```sh
cp_call "$CP/tenants/$T/scopes/$S/bookmarks"
cp_call -X POST "$CP/tenants/$T/scopes/$S/rewind" -d '{"bookmark":"<the bookmark taken before 0002-stamp>"}'
standing
```

**CANNOT BE UNDONE**: every write since the bookmark is gone. **This has never been run on a scope in a
facet**, so do it only here, and pull a copy first (step 12's first command).

- **Good**: the list holds a bookmark whose `pending` names `0002-stamp`. The rewind answers `rewindingTo`.
  After a short restart the note `after the migration` is gone, `notes` and `fingerprint` are as in step 13,
  and `standing` still says `supervised`. `stamped` is true again, because `b2` still serves and runs its
  migration again. `beats` may stand still for a while: the schedule is held until the platform has checked
  the scope, and then goes on.
- **Bad**:
  - The list is empty: a scope that moved starts with no bookmarks of its own, so the migration in step 13
    recorded none. Note it. That is a finding, and there is nothing to rewind to.
  - Refused, naming a move: the bookmark is from before the move. Only one taken after step 11 can be used.
  - Anything else wrong: restore the copy you pulled.
- Local: no. Local workerd keeps no points in time.

## 15. Try c

```sh
pnpm pick c && pnpm typecheck
pnpm run push
npx substrat promote facet-move --review-only --version <id>
npx substrat promote facet-move --version <id> --ack-migrations --review <token>
```

- **Good**: the promote is **refused** and says that a version without `SupervisedScopeDO` cannot serve scopes
  that live in facets, with a count: 2, the home scope and its child. Read: `release` is still
  `b2` and everything is there.
- **Bad**: the promote goes through. That is a serious fault in the platform. The scope then answers nobody,
  but its data is untouched: **promote `b2` again at once**, read, and report it.
- Local: partly. `packages/control-plane-api/test/facet-scopes-serve-refusal.test.ts` shows the refusal. This
  fixture's suite shows that `c` lacks the class, that a moved scope under it fails closed, and that `b2` put
  back serves it whole.

## Afterwards

1. Roll back both, the child and then the home scope (step 10, once with `$K` and once with `$S`). Both say
   `object`. While either is in a facet, the next promote is refused.
2. Promote `c` once more. Now it goes through, and both answer with `release` `c` and all their notes.
   This is the way to leave facets for good. Local: yes, apart from the control plane's half.
3. Take both settings back (step 4, the two ways back): `SCOPE_FACET_MOVE_APPS`, and this app's id in
   `SCOPE_FACETS` if you added it. If the builder's value was changed for this, put that back too.
4. Remove the install in the dashboard, and delete the pulled files. **CANNOT BE UNDONE**.
5. `pnpm pick a`, and check that `git status` is clean.

## What only TEST can show

The local suite runs the app's own half in real workerd, on real Durable Object storage. It cannot show:

- **The upload**: that TEST gives the script the loader and the move switch, and that a live script takes the
  new class.
- **The promote**: the review, the copy it takes first, and the refusal of `c`, for this app from end to end.
- **The staff routes**: registering, withdrawing and rolling back through the control plane, the backup, and
  their rows in the admin log.
- **The child's making**: the platform taking up the request and provisioning the scope.
- **A rewind**, and the bookmark a migration leaves, in a facet.
- **Time**: how soon a registered move starts, how long it holds requests, and the schedule on its own clock.
- **An interruption**: what a deploy or a restart by Cloudflare does to a move that is running.
- **The real sign-in** and the real file store.
