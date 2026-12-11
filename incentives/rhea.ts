import { Dependencies, FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { queryDuneSql } from "../helpers/dune";

const LABEL_COMMUNITY = "Community Incentives";
const LABEL_ORHEA = "oRHEA Incentives";

const fetch = async (options: FetchOptions) => {
  const dailyTokenIncentives = options.createBalances();

  const rows: { label: string; amount: number }[] = await queryDuneSql(
    options,
    `
    SELECT
      CASE
        WHEN involved_account_id IN ('airdrop.rhealab.near', 'ref-airdrop.near') THEN '${LABEL_COMMUNITY}'
        WHEN involved_account_id = 'orhea-conv.rhealab.near' THEN '${LABEL_ORHEA}'
      END AS label,
      SUM(CAST(delta_amount AS DOUBLE)) / 1e18 AS amount
    FROM near.ft_transfers
    WHERE block_date = DATE '${options.dateString}'
      AND contract_account_id = 'token.rhealab.near'
      AND delta_amount > 0
      AND involved_account_id IN (
        'airdrop.rhealab.near',
        'ref-airdrop.near',
        'orhea-conv.rhealab.near'
      )
      AND affected_account_id NOT IN (
        'rheachef.near',
        'rhea-airdrop.sputnik-dao.near',
        'ref-dev-teller.near'
      )
      -- oRHEA conversions began 2026-02-10
      AND (involved_account_id != 'orhea-conv.rhealab.near' OR block_date >= DATE '2026-02-10')
    GROUP BY 1
    `,
  );

  for (const row of rows) {
    const amount = Number(row.amount);
    if (row.label && amount > 0) {
      dailyTokenIncentives.addCGToken("rhea-2", amount, row.label);
    }
  }

  return { dailyTokenIncentives };
};

const adapter: SimpleAdapter = {
  version: 1,
  fetch,
  chains: [CHAIN.NEAR],
  start: "2025-09-22",
  dependencies: [Dependencies.DUNE],
  isExpensiveAdapter: true,
  methodology: {
    TokenIncentives:
      "Tracks RHEA token incentives distributed on NEAR via airdrop accounts and oRHEA-to-RHEA conversions.",
  },
  breakdownMethodology: {
    TokenIncentives: {
      [LABEL_COMMUNITY]:
        "RHEA token transfers from airdrop accounts (airdrop.rhealab.near, ref-airdrop.near) on NEAR, excluding internal protocol transfers.",
      [LABEL_ORHEA]:
        "RHEA outflows from orhea-conv.rhealab.near on NEAR, representing oRHEA-to-RHEA conversions by ecosystem participants.",
    },
  },
};

export default adapter;
