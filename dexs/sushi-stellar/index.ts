import { Dependencies, FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { queryDuneSql } from "../../helpers/dune";
import { METRIC } from "../../helpers/metrics";
import { addOneToken } from "../../helpers/prices";

// Uniswap v3 style factory, the same one projects/sushi-stellar reads for TVL:
// https://github.com/DefiLlama/DefiLlama-Adapters/blob/main/projects/sushi-stellar/index.js
const FACTORY = "CD3KRKGDRVWPXVB3VXLUMQKMX6XZ6Q2H334IVZD4XXNAMKSRVQL5GLYF";
// Pool fee tiers are in hundredths of a basis point, as in Uniswap v3 (500 = 0.05%)
const FEE_DENOMINATOR = 1e6;
// get_protocol_fee_0 and get_protocol_fee_1 on the factory both return 4: the protocol takes 1/4 of each swap fee
const PROTOCOL_FEE_SHARE = 1 / 4;

const fetch = async (options: FetchOptions) => {
  // A pool emits one event with the single topic "swap" per swap, with signed amount0 and amount1 (positive = paid in,
  // fee included). The exact topic match drops the diagnostic fn_return copy of the same amounts, and events are
  // deduplicated on their XDR within each transaction because the table stores some of them twice.
  // The pool's factory, tokens and fee are in its instance storage, which every swap rewrites, so the same day
  // partition has them. Requiring the factory drops other contracts that emit a "swap" topic.
  const query = `
    WITH events AS (
      SELECT DISTINCT transaction_hash, contract_id, contract_event_xdr, data_decoded
      FROM stellar.history_contract_events
      WHERE closed_at_date = DATE '${options.dateString}'
        AND type_string = 'ContractEventTypeContract'
        AND successful = true
        AND in_successful_contract_call = true
        AND topics_decoded = '[{"symbol":"swap"}]'
        AND data_decoded LIKE '%"symbol":"sqrt_price_x96"%'
    ),
    amounts AS (
      SELECT
        contract_id AS pool,
        TRY_CAST(regexp_extract(data_decoded, '"amount0"\\},"val":\\{"i128":"(-?[0-9]+)"\\}', 1) AS DECIMAL(38,0)) AS amount0,
        TRY_CAST(regexp_extract(data_decoded, '"amount1"\\},"val":\\{"i128":"(-?[0-9]+)"\\}', 1) AS DECIMAL(38,0)) AS amount1
      FROM events
    ),
    swaps AS (
      SELECT pool, amount0 > 0 AS zero_for_one, SUM(ABS(amount0)) AS amount0, SUM(ABS(amount1)) AS amount1
      FROM amounts
      GROUP BY 1, 2
    ),
    pools AS (
      SELECT
        contract_id AS pool,
        MAX(regexp_extract(val_decoded, '"symbol":"token0"\\},"val":\\{"address":"([A-Z0-9]+)"\\}', 1)) AS token0,
        MAX(regexp_extract(val_decoded, '"symbol":"token1"\\},"val":\\{"address":"([A-Z0-9]+)"\\}', 1)) AS token1,
        MAX(regexp_extract(val_decoded, '"symbol":"fee"\\},"val":\\{"u32":([0-9]+)\\}', 1)) AS fee
      FROM stellar.contract_data
      WHERE closed_at_date = DATE '${options.dateString}'
        AND contract_key_type = 'ScValTypeScvLedgerKeyContractInstance'
        AND contract_id IN (SELECT pool FROM swaps)
        AND val_decoded LIKE '%{"key":{"symbol":"factory"},"val":{"address":"${FACTORY}"}}%'
      GROUP BY 1
    )
    SELECT p.pool, p.token0, p.token1, p.fee, s.zero_for_one, CAST(s.amount0 AS VARCHAR) AS amount0, CAST(s.amount1 AS VARCHAR) AS amount1
    FROM swaps s
    JOIN pools p ON s.pool = p.pool
  `;

  const rows: { pool: string; token0: string; token1: string; fee: string; zero_for_one: boolean; amount0: string; amount1: string }[] = await queryDuneSql(options, query);
  if (!rows.length) throw new Error(`sushi-stellar: no swaps on Dune for ${options.dateString}`);

  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  for (const { pool, token0, token1, fee, zero_for_one, amount0, amount1 } of rows) {
    if (!token0 || !token1 || !fee || !amount0 || !amount1) throw new Error(`sushi-stellar: incomplete swap data for pool ${pool}`);
    const feeRate = Number(fee) / FEE_DENOMINATOR;
    // The fee is taken from the token paid in, so the token paid out is net of it. addOneToken may pick either one to
    // price the swap, so the fee is added back to the side paid out: volume is then gross and the fee is on the input.
    const gross = (amount: string, paidOut: boolean) => paidOut ? Number(amount) / (1 - feeRate) : Number(amount);
    const { token, amount } = addOneToken({
      balances: dailyVolume,
      token0,
      token1,
      amount0: gross(amount0, !zero_for_one),
      amount1: gross(amount1, zero_for_one),
    });
    const swapFee = amount * feeRate;
    dailyFees.add(token, swapFee, METRIC.SWAP_FEES);
    dailyRevenue.add(token, swapFee * PROTOCOL_FEE_SHARE, METRIC.PROTOCOL_FEES);
    dailySupplySideRevenue.add(token, swapFee * (1 - PROTOCOL_FEE_SHARE), METRIC.LP_FEES);
  }

  return {
    dailyVolume,
    dailyFees,
    dailyUserFees: dailyFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue,
    dailySupplySideRevenue,
  };
};

const methodology = {
  Volume: "One side of every swap in the pools created by the Sushi factory on Stellar, read from raw Stellar contract events.",
  Fees: "Swap fees paid by traders, at each pool's own fee tier.",
  UserFees: "Swap fees paid by traders, at each pool's own fee tier.",
  Revenue: "A quarter of every swap fee, the protocol share set on the Sushi factory.",
  ProtocolRevenue: "A quarter of every swap fee, set aside in the pools for Sushi.",
  SupplySideRevenue: "Three quarters of every swap fee, earned by liquidity providers.",
};

const breakdownMethodology = {
  Fees: {
    [METRIC.SWAP_FEES]: "Swap fees paid by traders, at each pool's own fee tier.",
  },
  UserFees: {
    [METRIC.SWAP_FEES]: "Swap fees paid by traders, at each pool's own fee tier.",
  },
  Revenue: {
    [METRIC.PROTOCOL_FEES]: "A quarter of every swap fee, the protocol share set on the Sushi factory.",
  },
  ProtocolRevenue: {
    [METRIC.PROTOCOL_FEES]: "A quarter of every swap fee, set aside in the pools for Sushi.",
  },
  SupplySideRevenue: {
    [METRIC.LP_FEES]: "Three quarters of every swap fee, earned by liquidity providers.",
  },
};

const adapter: SimpleAdapter = {
  version: 1,
  fetch,
  chains: [CHAIN.STELLAR],
  start: "2026-03-06", // first full trading day; before it there is one $1.53 swap, on 2026-03-04
  dependencies: [Dependencies.DUNE],
  isExpensiveAdapter: true,
  methodology,
  breakdownMethodology,
};

export default adapter;
