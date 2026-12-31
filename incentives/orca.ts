import { Dependencies, FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { queryDuneSql } from "../helpers/dune";

const ORCA_MINT = "orcaEKTdK7LKz57vaAYr9QeNsVEPfiu6QeMU1kektZE";
const AQUAFARMS_PROGRAM = "82yxjeMsvaURa4MbZZ7WZZHfobirZYkH1zF8fmeGtyaQ";
const WHIRLPOOLS_PROGRAM = "whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc";

const LABEL_AQUAFARMS = "Aquafarms Incentives";
const LABEL_WHIRLPOOLS = "Whirlpools Incentives";

const fetch = async (options: FetchOptions) => {
  const dailyTokenIncentives = options.createBalances();

  const rows: { label: string; amount: string | number }[] = await queryDuneSql(
    options,
    `
    WITH orca_transfers AS (
      SELECT tx_id, from_token_account, amount
      FROM tokens_solana.transfers
      WHERE TIME_RANGE
        AND token_mint_address = '${ORCA_MINT}'
    ),
    aquafarm_calls AS (
      SELECT tx_id
      FROM solana.instruction_calls
      WHERE TIME_RANGE
        AND executing_account = '${AQUAFARMS_PROGRAM}'
        -- Harvest instruction discriminator (0x04)
        AND bytearray_starts_with(data, 0x04)
    ),
    whirlpool_calls AS (
      SELECT
        tx_id,
        CASE
          WHEN bytearray_starts_with(data, 0x4605845756ebb12200) THEN account_arguments[6] -- collectReward v1: 6th account
          WHEN bytearray_starts_with(data, 0xb16b25b4a01331d10000) THEN account_arguments[7] -- collectRewardV2: 7th account
        END AS reward_vault
      FROM solana.instruction_calls
      WHERE TIME_RANGE
        AND executing_account = '${WHIRLPOOLS_PROGRAM}'
        AND (
          bytearray_starts_with(data, 0x4605845756ebb12200)
          OR bytearray_starts_with(data, 0xb16b25b4a01331d10000)
        )
    )
    SELECT
      '${LABEL_AQUAFARMS}' AS label,
      SUM(CAST(t.amount AS DECIMAL(38, 0))) AS amount
    FROM aquafarm_calls ic
    INNER JOIN orca_transfers t ON ic.tx_id = t.tx_id
    UNION ALL
    SELECT
      '${LABEL_WHIRLPOOLS}' AS label,
      SUM(CAST(t.amount AS DECIMAL(38, 0))) AS amount
    FROM whirlpool_calls ic
    INNER JOIN orca_transfers t
      ON ic.tx_id = t.tx_id
      AND t.from_token_account = ic.reward_vault
    `,
  );

  for (const row of rows) {
    if (row.amount != null && BigInt(row.amount) > 0n) {
      dailyTokenIncentives.add(ORCA_MINT, BigInt(row.amount), row.label);
    }
  }

  return { dailyTokenIncentives };
};

const adapter: SimpleAdapter = {
  version: 1,
  fetch,
  chains: [CHAIN.SOLANA],
  start: "2021-08-10",
  dependencies: [Dependencies.DUNE],
  isExpensiveAdapter: true,
  methodology: {
    TokenIncentives:
      "Tracks ORCA token rewards claimed from Orca Aquafarms and Whirlpools on Solana.",
  },
  breakdownMethodology: {
    TokenIncentives: {
      [LABEL_AQUAFARMS]:
        "ORCA tokens claimed via Harvest instruction calls on the Orca Aquafarms program.",
      [LABEL_WHIRLPOOLS]:
        "ORCA tokens claimed via collectReward and collectRewardV2 instruction calls on the Orca Whirlpools program.",
    },
  },
};

export default adapter;
