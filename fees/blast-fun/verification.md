# Blast Fun fee adapter verification

## Scope and source policy

- [Blast accounting design](https://github.com/interest-protocol/blast-fun/blob/3426efd0f25fd50df62da902609a3179d84a3f82/docs/launchpad/defillama-api-design.md#accounting-and-attribution), [DefiLlama requirements audit](https://github.com/interest-protocol/blast-fun/blob/3426efd0f25fd50df62da902609a3179d84a3f82/docs/research/2026-10-23-defillama-requirements.md), [migration and vault attribution audit](https://github.com/interest-protocol/blast-fun/blob/3426efd0f25fd50df62da902609a3179d84a3f82/docs/research/2026-10-23-defillama-migration-vault-attribution.md), and [canonical Sui deployment](https://github.com/interest-protocol/blast-v2-contracts/blob/main/deployments/sui/mainnet/2026-11-06-canonical-launch-stack.json).
- Only actual quotes paid on graduation count in the migration line. The minted meme allocation and later settlements are not additional user payments. Claims can combine multiple earlier days at terms applied at claim time; a mixed claim does not make the historic split knowable. Such days are gross-only, not zero revenue.
- Frontend scope is execution evidence of a paid overlay to an approved receiver, or the exact Aftermath output split and transfer from a successful pinned swap. These are settlement rules, not proof of which website a user opened. External venue fees, LP yield and unrelated transfers are not counted. The prior receiver is excluded starting at checkpoint 347804859 (Nov 22 UTC).
- Selected-day amount parity does not establish arbitrary-range archival coverage or validate new package/receiver policies. Use a production Sui index with coverage for the intended date before any backfill. Unavailable source data must fail rather than publish zero.

## Reconciliation

| UTC day | Exact token-level check versus published Blast snapshot |
| --- | --- |
| Nov 21 | All matched; includes 45 SUI graduation fee and 3 presale payments. |
| Nov 24 | All gross and user fees matched. The partner share is unattributable and all three split measures are absent. |
| Nov 26 | All five measures matched; 34 buy and 43 sell curve events and 148 Cetus fees. The complete retained plus supply-side amount equals gross for every token. |

[Exact Nov 26 token amounts, UTC boundaries and transaction digests](verification-2026-11-26.json). The adapter reads Sui GraphQL. A separate Sui archival gRPC read matched the end checkpoint digest and fee fields for seven representative finalized transactions (two buys, two sells, three Cetus overlay payments). This is a cross-transport spot check, not another exhaustive chain scan or an independent historical price feed. No live nonzero Aftermath receipt was found in the sampled days. Direct and routed positive fixtures and wrong-receiver, wrong-split, rate and digest rejection cases are in the tests.

Reproduce with the upstream runner:

```sh
pnpm test fees blast-fun 2026-11-27
node -r ts-node/register/transpile-only --test fees/blast-fun/sui.test.ts
```

The runner uses the date as the **exclusive end**; that command covers Nov 26 UTC. DefiLlama's local runner displayed approximately $59 in gross fees, $38 retained and $21 supply-side. The figures use the runner's pricing, not a dollar estimate from Blast. The test performs no backfill.

## Release gate

Run one production import for Nov 26 and verify [fees](https://api.llama.fi/summary/fees/blast-fun?dataType=dailyFees) and [revenue](https://api.llama.fi/summary/fees/blast-fun?dataType=dailyRevenue) are published on Sui. Do not infer publication from profile metadata alone. Hold historical backfill until the one-day check and source coverage for the proposed dates are verified.
