# Runbook: scope-facet-wakeups on a real dispatch namespace (#3466)

Run only on the Workers for Platforms **test** account the owner has named, never on the account that
hosts production, never against the platform's own namespaces or scripts. Every resource is named
`substrat-spike-sfw*`. Pin the account on every command: `export CLOUDFLARE_ACCOUNT_ID=<test account>`.

## 1. Local (no account)

    pnpm install --ignore-workspace
    node run-local.mjs --idle=15000                       # workerd 1.20260730 (Miniflare 4)
    printf 'SPIKE_TOKEN=local-spike-token\n' > .dev.vars
    npx wrangler dev --local --port 8977 &                # workerd 1.20261127
    node probe.mjs --url http://127.0.0.1:8977 --token local-spike-token --idle=15000

Expect 19 PASS and exit 0 in both.

## 2. Namespace and script

    npx wrangler dispatch-namespace create substrat-spike-sfw
    TOKEN=$(node -e "console.log(crypto.randomUUID())")
    npx wrangler deploy --dispatch-namespace substrat-spike-sfw --var SPIKE_TOKEN:$TOKEN

## 3. Dispatcher

    (cd dispatcher && npx wrangler deploy)

## 4. Probe, three times, about five minutes apart

    node probe.mjs --url <dispatcher url> --token $TOKEN --idle=30000 --label wfp-run-1   # then -2, -3

Paste back each block between the PASTE BACK markers. A FAIL is a finding.

## 5. Outcomes and cost

Workers analytics for the account over the runs: any `exceededCpu`/`exceededMemory`, the error rate.
Next day: Billing → Dynamic Workers created. The probe uses **5 loader ids** (`scope:v1:closed`,
`scope:v2:closed`, `par:x`, `par:y`, `app:v1`) across about 25 objects per run: a count near 5 per day
means billing per id, a count near the number of objects means per isolate.

## 6. Remove everything

    npx wrangler delete --name substrat-spike-sfw-dispatcher
    curl -X DELETE -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" \
      "https://api.cloudflare.com/client/v4/accounts/$CLOUDFLARE_ACCOUNT_ID/workers/dispatch/namespaces/substrat-spike-sfw/scripts/substrat-spike-sfw?force=true"
    npx wrangler dispatch-namespace delete substrat-spike-sfw
    npx wrangler dispatch-namespace list    # must not name substrat-spike-sfw
