# The project shape a build starts from, where it differs from the scaffold's

The scaffold template's worker entry is generated (`src/worker.generated.ts`, from `substrat.entry`
in the package.json `create-substrat` writes, #3524). A generated entry names the vertical's own
operation bags and owner role, which a build has not decided when its project is laid down, so a
build keeps the template's previous, generic entry: `src/worker.ts`, which imports `mountApi` from
`src/routes.ts` and the provision module's exports, and so fits any vertical.

- `src/worker.ts` and `tsconfig.worker.json` are served in place of the template's by the template
  reference (`src/reference.ts`), with the `package.json` and `tsconfig.json` adjusted to name them.
  The template's generated entry and its `src/entry-routes.ts` are hidden from a build, and so is
  the scaffold's instruction layer (`AGENTS.md`, `CLAUDE.md`, `.substrat/`, `.claude/`, `.cursor/`,
  `.opencode/`): it teaches the generated entry's workflow (re-emit with `substrat entry`, never
  edit a worker), which a build does not have. A build's instructions are the builder's skills.
  `test/reference.test.ts` holds the hidden set to exactly these paths and refuses a mention of
  them anywhere in the builder, its skills or its evals beyond a reviewed list. They are restored
  when builds move onto a generated entry (#3591).
- `tools/template-sync.mjs` compiles them against the template in `packages/template-check/builder`,
  so a surface change that breaks this entry is red in its own PR, as it is for the template. The
  gates that judged the template's hand-written entry judge this one too: `lint:invocation-log`,
  `lint:schedule-sweeper`, `lint:worker-node-imports` and `lint:worker-entry-exports`.
- `src/worker.ts` and `tsconfig.worker.json` are byte-identical to the template's at the commit
  before it moved; the tsconfig and vitest config a build receives are too. The package.json is,
  except that it pins `@substrat-run/model-emit` as a scaffold does: the platform's build renders
  the project's `PERMISSIONS.md` with the model-emit the project pins, and refuses a project that
  pins none (D-76, #3623).

This is interim. Moving a build onto a generated entry (declaring `substrat.entry` once the model
and the provision module exist, and running `substrat entry`) is #3591.
