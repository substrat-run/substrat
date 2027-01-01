# Runbook: move a scope into a facet and back, in TEST

Do the steps in order. Each has the command, the good answer, and what to do on a bad one. Never run this
against production.

Marks:

- **CANNOT BE UNDONE**: there is no way back from this step except the copy it names.
- **SWITCH**: needs a setting in TEST. The step gives its name, its value and the way back.
- **Local: yes / partly / no**: whether the local suite (see [README](README.md)) shows the same thing.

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

After step 2, set these once. `standing` reads where the scope is; it changes nothing.

```sh
export CP=https://console-test.substrat.net/api
export T=<tenant id>  S=<scope id>
export TOKEN=$(node -p "JSON.parse(require('fs').readFileSync(require('os').homedir()+'/.substrat/config.json','utf8')).environments[new URL('$CP').origin].bearerToken")
cp_call() { curl -sS -w '\n%{http_code}\n' -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' "$@"; }
standing() { cp_call "$CP/tenants/$T/scopes/$S/facet-move"; }
```

Write down `notes`, `fingerprint`, `beats` and `release` from the app's page at every step called "read".

## 1. Check the switch that lets TEST take version b

**SWITCH** `SCOPE_FACETS=on`, on the control plane and on the builder. It has been on in TEST since December
2026, so there is normally nothing to do. Without it, the push in step 5 is refused and says so. Leave it on
afterwards: other work in TEST uses it. Local: no.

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
Wait three minutes, then read.

- **Good**: `release` is `a`, `notes` is 3, `beats` is 1 or more, `stamped` is false, and the file opens.
- **Bad**: `beats` stays 0: the schedule does not run on `a`, so this fixture cannot show that a move keeps
  it. Find out why before you move anything.
- Local: yes.

## 4. Allow this one app to move

**SWITCH** `SCOPE_FACET_MOVE_APPS` on the TEST control plane. Value: the app's registry id from step 2
(`<workspace>/facet-move`), nothing else. Never `all`. It is set in no environment, so check first that nobody
else is using it: setting it replaces the value that is there.

```sh
cd ../../apps/control-plane
npx wrangler secret list --env test                         # is SCOPE_FACET_MOVE_APPS there already?
npx wrangler secret put SCOPE_FACET_MOVE_APPS --env test    # type the registry id
cd ../../examples/facet-move
```

- **Good**: wrangler reports success. Do this **before** step 5: the app's script learns of it when it is
  uploaded.
- **Bad**: the setting was there already: stop, and ask whose trial it is.
- **Way back**: `npx wrangler secret delete SCOPE_FACET_MOVE_APPS --env test`. The app's script follows at its
  next promote. Reading, withdrawing and rolling back work without the setting, so taking it away never
  shuts the way back.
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
- **Bad**: the push is refused over supervised scopes: step 1. The promote is refused over a copy that could
  not be taken: find out why, and do not pass `--without-copy`.
- **Way back**: promote `a` again, while `standing` says `object` and no move is registered. The new class
  stays on the script, empty, and harms nothing.
- Local: partly (the app under `b`, not the review, the copy or the upload).

## 6. Move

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
  point where it can be stopped. It will finish. Wait, then use step 9.
- The move can be undone with step 9, as long as the version that serves has the supervisor's class.
- Local: yes, apart from the control plane's answers and the time it takes.

## 7. Read

Reload the page **without signing in again**, and open the file.

- **Good**: you are still signed in as the same person. `notes` and `fingerprint` are as before the move, and
  the file opens. After three minutes `beats` has gone up.
- **Bad**: anything missing or different: write nothing, keep `standing`, and go to step 9.
- Local: yes.

## 8. Write

Write one note and put a file on it, then read.

- **Good**: `notes` is one more, and the new file opens. Write down the new `fingerprint`.
- **Bad**: keep the answer and go to step 9.
- Local: yes for the note. The file is put on before the move there.

## 9. Roll back

```sh
cp_call -X POST "$CP/tenants/$T/scopes/$S/facet-rollback"
standing
```

- **Good**: `200` with `"class":"object"`. Read: the same as in step 8, with the note written in the facet.
  After three minutes `beats` has gone up.
- **Bad**:
  - `409` with `not-moved`: no facet holds the scope. There is nothing to roll back.
  - `409` with `move-registered`: a move is still waiting. Withdraw it (step 6).
  - `504`, or no answer: it may still be running. Read `standing` until it settles. Do not send it twice.
  - `standing` shows `routeBack`: neither side serves the scope now. Stop, and keep the whole answer.
- Local: yes, apart from the control plane's answers.

## 10. Move again

Do step 6 and step 7 again. Good and bad are the same. This shows that a scope that came back can go in again.
Local: yes.

## 11. Export and restore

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

## 12. Promote with a migration

```sh
pnpm pick b2 && pnpm typecheck
pnpm run push
npx substrat promote facet-move --review-only --version <id>
npx substrat promote facet-move --version <id> --ack-migrations --review <token>
```

**CANNOT BE UNDONE** by promoting `b` again: a migration is not taken back. The ways back are step 13 and the
copy the promote takes first.

- **Good**: the review shows one migration, `0002-stamp`. Read: `release` is `b2`, `stamped` is **true**,
  `notes` and `fingerprint` are unchanged, and `standing` says `supervised`.
- **Bad**: the app answers that a migration failed: the scope takes no writes until it is solved, and its data
  is as it was before the migration. Keep the message, then step 13.
- Local: yes, apart from the review and the copy.

## 13. Rewind

Write one note, called `after the migration`. Then, within 24 hours of step 12:

```sh
cp_call "$CP/tenants/$T/scopes/$S/bookmarks"
cp_call -X POST "$CP/tenants/$T/scopes/$S/rewind" -d '{"bookmark":"<the bookmark taken before 0002-stamp>"}'
standing
```

**CANNOT BE UNDONE**: every write since the bookmark is gone. **This has never been run on a scope in a
facet**, so do it only here, and pull a copy first (step 11's first command).

- **Good**: the list holds a bookmark whose `pending` names `0002-stamp`. The rewind answers `rewindingTo`.
  After a short restart the note `after the migration` is gone, `notes` and `fingerprint` are as in step 12,
  and `standing` still says `supervised`. `stamped` is true again, because `b2` still serves and runs its
  migration again. `beats` may stand still for a while: the schedule is held until the platform has checked
  the scope, and then goes on.
- **Bad**:
  - The list is empty: a scope that moved starts with no bookmarks of its own, so the migration in step 12
    recorded none. Note it. That is a finding, and there is nothing to rewind to.
  - Refused, naming a move: the bookmark is from before the move. Only one taken after step 10 can be used.
  - Anything else wrong: restore the copy you pulled.
- Local: no. Local workerd keeps no points in time.

## 14. Try c

```sh
pnpm pick c && pnpm typecheck
pnpm run push
npx substrat promote facet-move --review-only --version <id>
npx substrat promote facet-move --version <id> --ack-migrations --review <token>
```

- **Good**: the promote is **refused** and says that a version without `SupervisedScopeDO` cannot serve scopes
  that live in facets, with the count of installs. Read: `release` is still `b2` and everything is there.
- **Bad**: the promote goes through. That is a serious fault in the platform. The scope then answers nobody,
  but its data is untouched: **promote `b2` again at once**, read, and report it.
- Local: partly. `packages/control-plane-api/test/facet-scopes-serve-refusal.test.ts` shows the refusal. This
  fixture's suite shows that `c` lacks the class, that a moved scope under it fails closed, and that `b2` put
  back serves it whole.

## Afterwards

1. Roll the scope back (step 9). `standing` says `object`.
2. Promote `c` once more. Now it goes through, and the scope answers with `release` `c` and all its notes.
   This is the way to leave facets for good. Local: yes, apart from the control plane's half.
3. Take the setting away (step 4, way back).
4. Remove the install in the dashboard, and delete the pulled files. **CANNOT BE UNDONE**.
5. `pnpm pick a`, and check that `git status` is clean.

## What only TEST can show

The local suite runs the app's own half in real workerd, on real Durable Object storage. It cannot show:

- **The upload**: that TEST gives the script the loader and the move switch, and that a live script takes the
  new class.
- **The promote**: the review, the copy it takes first, and the refusal of `c`, for this app from end to end.
- **The staff routes**: registering, withdrawing and rolling back through the control plane, and their rows in
  the admin log.
- **A rewind**, and the bookmark a migration leaves, in a facet.
- **Time**: how soon a registered move starts, how long it holds requests, and the schedule on its own clock.
- **An interruption**: what a deploy or a restart by Cloudflare does to a move that is running.
- **The real sign-in** and the real file store.
