import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Every place that judges whether, or how, a payer is billed asks one rule (D-88, not billable,
 * `src/payer-standing.ts`): the change gate, the serving ceiling and the pause, the monthly charge, the
 * card prompt, the team limit and the console's labels. This suite lists them. A new place that asks
 * the rule is added to `JUDGES` here; a new place that reads `payment-method` or `not-billable` straight
 * off the grants is red, since it would judge a payer the rule does not see (a team staff marked not
 * billable, a standing that could not be read).
 *
 * It reads other packages' sources off disk, which `tools/ci-scope.mjs`'s `READS` names.
 */

const ROOT = join(import.meta.dirname, '..', '..', '..');
const SCANNED = [
  'packages/control-plane-api/src',
  'apps/dashboard/src',
  'apps/dashboard/web/src',
  'apps/builder/src',
  'apps/control-plane/src',
  'apps/console/src',
  'apps/billing/src',
  'connectors/stripe/src',
];

/** Each place that asks the rule, by file, one row per call. */
const JUDGES: readonly { file: string; place: string }[] = [
  { file: 'packages/control-plane-api/src/api.ts', place: 'the change gate (`paymentRefusal`), which the studio asks too' },
  { file: 'packages/control-plane-api/src/api.ts', place: "the payer's standing for Billing (`payerStandingFor`): the allowance read's banners and the card prompt" },
  { file: 'packages/control-plane-api/src/api.ts', place: 'the monthly overage charge' },
  { file: 'packages/control-plane-api/src/api.ts', place: "staff's mark, as the mark routes answer it (`notBillableOf`)" },
  { file: 'packages/control-plane-api/src/api.ts', place: "ending staff's mark, which ends only a live one" },
  { file: 'packages/control-plane-api/src/serving-ceiling.ts', place: 'the serving ceiling and the pause at the allowance' },
  { file: 'packages/control-plane-api/src/serving-ceiling.ts', place: 'a card or a mark releasing the hold and the pause at once, only while it is held' },
  { file: 'apps/dashboard/src/team-limit.ts', place: 'the team limit: a second team needs a card, and a mark is not one' },
  { file: 'apps/console/src/lib/not-billed.ts', place: "the console's Not billed labels, filter and cost" },
];

/**
 * The places that name a key without judging a payer by it, by file and count: the writers, and the
 * doors that keep the mark to staff.
 */
const NAMES_A_KEY: Readonly<Record<string, number>> = {
  // The generic entitlement routes refuse the mark (PUT, DELETE); the mark routes set and end it; a
  // card granted by staff releases the payer's hold.
  'packages/control-plane-api/src/api.ts': 5,
  // `set-payment-standing`, the billing app's word, grants and revokes `payment-method` only.
  'packages/control-plane-api/src/payment-standing.ts': 2,
  // `set-entitlements` may not revoke the mark.
  'packages/control-plane-api/src/platform-drain.ts': 1,
  // The console keeps the mark out of its SKU lists (`isSkuKey`): display, never a judgement.
  'apps/console/src/lib/not-billed.ts': 1,
};

const ASKS = /\b(?:readPayerStanding|payerStandingOf|notBillableSpanOf)\(/g;
const CONSTANT = /\b(?:PAYMENT_METHOD_ENTITLEMENT|NOT_BILLABLE_ENTITLEMENT)\b/g;
const SPELLED = /entitlementKey\s*===\s*['"`](?:payment-method|not-billable)['"`]|['"`](?:payment-method|not-billable)['"`]\s*===\s*\w+\.entitlementKey/;
const IMPORTS = /^import\s[\s\S]*?\sfrom\s+['"][^'"]+['"];?/gm;

function sources(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...sources(path));
    else if (/\.tsx?$/.test(name) && !name.includes('.generated.')) out.push(path);
  }
  return out;
}

const count = (text: string, re: RegExp) => text.match(re)?.length ?? 0;

describe('every judge of a payer asks one rule (D-88)', () => {
  const files = SCANNED.flatMap((d) => sources(join(ROOT, d))).map((path) => ({ file: relative(ROOT, path), text: readFileSync(path, 'utf8') }));

  it('lists each place that asks it', () => {
    const asked = Object.fromEntries(files.map((f) => [f.file, count(f.text, ASKS)]).filter(([, n]) => n !== 0));
    const listed: Record<string, number> = {};
    for (const j of JUDGES) listed[j.file] = (listed[j.file] ?? 0) + 1;
    expect(asked).toEqual(listed);
  });

  it('leaves no place reading the keys around it', () => {
    const named = Object.fromEntries(files.map((f) => [f.file, count(f.text.replace(IMPORTS, ''), CONSTANT)]).filter(([, n]) => n !== 0));
    expect(named).toEqual(NAMES_A_KEY);
    expect(files.filter((f) => SPELLED.test(f.text)).map((f) => f.file)).toEqual([]);
  });
});
