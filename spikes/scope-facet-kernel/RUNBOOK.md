# Runbook: the deployed half (TEST account only)

Never the production account, never the platform's dispatch namespaces or scripts (the `-test` ones
on the production account included). Everything below is named `substrat-spike-scope-facet-kernel*`
and step 5 deletes all of it. Pin the account on every command:

```
export CLOUDFLARE_ACCOUNT_ID=<the test account's id>   # never production's
pnpm install --ignore-workspace && node build.mjs       # needs the workspace's adapter-cloudflare + contracts built
```

1. `npx wrangler dispatch-namespace create substrat-spike-scope-facet-kernel`
2. `TOKEN=$(node -e "console.log(crypto.randomUUID())")`, then
   `npx wrangler deploy --dispatch-namespace substrat-spike-scope-facet-kernel --var SPIKE_TOKEN:$TOKEN`
   (expect `env.SUPERVISOR` and `env.LOADER` listed)
3. `cd dispatcher && npx wrangler deploy && cd ..` → note the workers.dev URL. Wait a minute if it 404s.
4. `node probe.mjs --url <url> --token $TOKEN --label wfp-run-1`; again ~5 min later as `wfp-run-2`,
   and `wfp-run-3`. Each run uses a fresh release id, so each measures cold loads. Keep the blocks.
   Then read Workers analytics for the runs (`exceededMemory` / `exceededCpu`, error rate).
5. Remove everything, then verify:
   ```
   npx wrangler delete --name substrat-spike-scope-facet-kernel-dispatcher
   curl -X DELETE -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" \
     "https://api.cloudflare.com/client/v4/accounts/$CLOUDFLARE_ACCOUNT_ID/workers/dispatch/namespaces/substrat-spike-scope-facet-kernel/scripts/substrat-spike-scope-facet-kernel?force=true"
   npx wrangler dispatch-namespace delete substrat-spike-scope-facet-kernel
   npx wrangler dispatch-namespace list    # must not name it
   ```
6. Billing, after the day's usage lands (hours; re-read the next day): Billing → Usage → Dynamic
   Workers, or `GET /accounts/$CLOUDFLARE_ACCOUNT_ID/paygo-usage`. Compare the day's Dynamic Worker
   count with each block's `loaderIdsThisRun` (3 per run) and `distinctIsolatesObserved`.
