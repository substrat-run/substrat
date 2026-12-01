# The project shape a build starts from, where it differs from the scaffold's

A build's worker entry is generated, as a scaffold's is: `src/worker.generated.ts`, emitted by
`substrat entry` from `substrat.entry` in the project's package.json (D-76). A scaffold's
declaration names its own operation bags and owner role, which a build has not decided when its
project is laid down, so the package.json a build is laid with declares none. The host writes it
once the build has decided (#3591): after a turn leaves `spec/model.ts` and `src/provision.ts`, it
declares the operation bags the model exports, the role `OWNER_ROLE_KEY` names, the join when the
model has a `{ displayName }` one, the world, the routes module the lay wrote (`src/entry-routes.ts`,
`POST /api/invoke`) and the door module when there is one (`src/door.ts`, the member invites). From
then on the declaration is the build's, the host re-emits the entry from it after every turn, and
the `entry` gate is `substrat entry --check` (`declareProjectEntry` and `emitProjectEntry` in
`@substrat-run/builder-workspace`).

What this directory still holds is the one file a build has and a scaffold does not:

- `src/server.ts`, the node dev server a build runs locally, served by the template reference
  (`src/reference.ts`) with the package.json scripts and ports that run it. A scaffold runs its
  generated entry with `substrat serve` instead (#3654); a build keeps this server because the
  gates that hold its local sign-in, join, mail and member invites read it.
- `tools/template-sync.mjs` compiles it against the template's sources in
  `packages/template-check/builder`, so a surface change that breaks it is red in its own PR.
