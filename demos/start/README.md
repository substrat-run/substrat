# Start: the homepage dialog

A visitor to Substrat's homepage describes how their business works. An assistant writes it up
as a draft specification while they answer, and they leave with that draft before they sign in.
Signing in claims it.

- What it proves, the cast and what each is denied: [`apps/docs/verticals/start.md`](../../apps/docs/verticals/start.md)
- The approved design (Swedish): [`spec/concept.md`](spec/concept.md)
- The permission surface: [`PERMISSIONS.md`](PERMISSIONS.md)

## Run it

```bash
pnpm --filter @substrat-run/demo-start dev
```

The dev issuer runs on `:8879` and `substrat serve` on `:8883`, which serves both the pages in
`site/` and the API. Open `http://localhost:8883/`. Without a model every dialog runs guided,
which asks the same questions and fills the same draft.

## What is not switched on

- **The bot check** on starting a dialog is written (`src/turnstile.ts`) but off: with no site
  key in the pages and nothing configured for the worker, it is skipped. The per-visitor and
  hourly allowances, the daily cost cap and the router's rate limit hold without it.
- **"Boka ett samtal" / "Book a call"** is a placeholder: the buttons are in the pages but hidden
  (`data-boka hidden`), and `site/assets/start.js` reveals them only when the page's
  `<meta name="booking-url">` holds an https address. It is empty until there is one.
