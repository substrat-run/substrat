/**
 * The gates a scaffolded project ships with. `tools/scaffold-check.mjs` runs every one against a
 * real scaffold, and `tools/review-checklist.mjs` holds the review checklist's scaffold commands
 * to this list, so the two cannot name different gates.
 */
export const GATES = [
  { name: 'npm test', argv: ['test'] },
  { name: 'npm run typecheck', argv: ['run', 'typecheck'] },
  { name: 'npm run lint:boundaries', argv: ['run', 'lint:boundaries'] },
  // What the platform's build judges on the first push (D-76), with the versions npm resolved today.
  { name: 'npx substrat surface --check', argv: ['exec', '--', 'substrat', 'surface', '--check'] },
  // What `substrat push` refuses before it uploads, with the registry's CLI: the layer rules, the
  // generated entry against the model-emit the project pins, the migration replay, the permission
  // surface and the sweeper wiring. Needs no login. It took over from the external-vertical
  // example's registry job, which ran it on a second, hand-pinned app.
  { name: 'npx substrat push --check', argv: ['exec', '--', 'substrat', 'push', '--check'] },
];
