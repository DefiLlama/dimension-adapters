# Adapters

Find the instructions to list, write, test and submit an adapter [here](https://docs.llama.fi/list-your-project/other-dashboards)

## Install dependencies

`pnpm i`

## test adapter commands

`pnpm test fees bitcoin`

`pnpm test fees bitcoin 2025-10-10`

Run only specific chains (5th argument):

`pnpm test fees cctp 2026-08-01 solana`

Multiple chains (comma-separated):

`pnpm test fees cctp 2026-08-01 stellar,solana`

On PowerShell, quote the chain list so the comma is not treated as an argument separator:

`pnpm test fees cctp 2026-08-01 "stellar,solana"`

## check published fees against a fixed rate

use the public protocol slug, the chain label from the api, and an inclusive range of completed utc days. choose a period when the ratio was fixed. run separate checks across rate changes.

```sh
pnpm exec ts-node --transpile-only cli/auditFees.ts quickswap-dex Polygon 2026-05-13 2026-05-19 fees 30
pnpm exec ts-node --transpile-only cli/auditFees.ts quickswap-dex Polygon 2025-11-05 2026-07-06 holders 7000
```

the last two arguments select a check and its rate in basis points (30 = 0.30%, 7000 = 70%).

| check | expected value |
| --- | --- |
| fees | volume × rate |
| revenue | fees × rate |
| holders | revenue × rate paid to holders |
| protocol | revenue × rate kept by the protocol |

the json report lists missing days separately from recorded zeros. it flags differences greater than both $1 and 10% of the expected value. append a tolerance percentage to override 10%. a positive difference means the published value is below the estimate.

verify flagged dates against the original source before requesting a refill. pricing, filters and rounding can affect both series. this command only reads published data.

## jupiter stats refills

set `JUPITER_BULK_MODE=true` when refilling multiple dates in one process. adapters using `helpers/jupiter-stats.ts` then share one daily breakdown per utc month. each date still needs its own published rows. single-day requests remain the default.

## Adding custom RPC URLs

Create an `.env` file and add custom RPC URLs using the `{CHAIN}_RPC` format (use uppercase chain name):

```
ETHEREUM_RPC="https://yourcustomrpc.com"
```
