import ADDRESSES from '../../helpers/coreAssets.json'
import { Dependencies, FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { queryAllium } from "../../helpers/allium";
import * as sdk from "@defillama/sdk";

const USTB: Record<string, string> = {
  [CHAIN.ETHEREUM]: "0x43415eB6ff9DB7E26A15b704e7A3eDCe97d31C4e",
  [CHAIN.PLUME]: ADDRESSES.plume_mainnet.USTB,
  // Token-2022 mint, 6 decimals, listed at https://docs.superstate.com/welcome-to-superstate/smart-contracts
  [CHAIN.SOLANA]: "CCz3SGVziFeLYk2xfEstkiqJfYkjaSWb2GCABYsVcjo2",
};
const SOLANA_MINT_CREATED = "2025-07-16";
const USTB_CHAINLINK_ORACLE = ADDRESSES.plume_mainnet.USTB;
const PRICING_ABI =
  "function latestRoundData() external view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)";

async function getPrices(timestamp: number): Promise<number> {
  const api = new sdk.ChainApi({ chain: CHAIN.ETHEREUM, timestamp });
  await api.getBlock();

  const price = await api.call({
    abi: PRICING_ABI,
    target: USTB_CHAINLINK_ORACLE,
  });
  return price[1] / 1e6;
}

async function getSolanaSupply(endTimestamp: number): Promise<number> {
  const rows = await queryAllium(`
    WITH checks AS (
      SELECT EXISTS (SELECT 1 FROM solana.assets.balances
        WHERE block_timestamp >= TO_TIMESTAMP_NTZ(${endTimestamp})
          AND block_timestamp < TO_TIMESTAMP_NTZ(${endTimestamp + 900})) AS indexed
    ),
    latest AS (
      SELECT raw_balance_str
      FROM solana.assets.balances
      WHERE mint = '${USTB[CHAIN.SOLANA]}'
        AND block_timestamp >= '${SOLANA_MINT_CREATED}'
        AND block_timestamp < TO_TIMESTAMP_NTZ(${endTimestamp})
      QUALIFY ROW_NUMBER() OVER (PARTITION BY token_account ORDER BY block_slot DESC, txn_index DESC) = 1
    )
    SELECT c.indexed, (SELECT COALESCE(SUM(raw_balance_str::NUMBER(38, 0)), 0)::VARCHAR FROM latest) AS supply_raw
    FROM checks c
  `);
  if (!rows[0]?.indexed)
    throw new Error(`superstate: Allium has not indexed Solana balances past ${new Date(endTimestamp * 1e3).toISOString()} yet`);
  return Number(rows[0].supply_raw);
}

const fetch = async (options: FetchOptions) => {
  const priceYesterday = await getPrices(options.fromTimestamp);
  const priceToday = await getPrices(options.toTimestamp);

  let totalSupply =
    options.chain === CHAIN.SOLANA
      ? await getSolanaSupply(options.endTimestamp)
      : await options.api.call({
          abi: "uint256:totalSupply",
          target: USTB[options.chain],
        });

  totalSupply /= 1e6;
  const dailyFees = options.createBalances();
  dailyFees.addUSDValue(totalSupply * (priceToday - priceYesterday));

  const dailyRevenue = options.createBalances();
  const oneYear = 365 * 24 * 60 * 60;
  const timeFrame = options.toTimestamp - options.fromTimestamp;
  dailyRevenue.addUSDValue(
    (totalSupply * priceToday * 0.0015 * timeFrame) / oneYear,
  );
  dailyFees.add(dailyRevenue);

  return {
    dailyFees,
    dailyRevenue,
  };
};

const methodology = {
  Fees: "Total Yields from RWA Yields",
  Revenue: "0.15% Annual Management fee collected by Invesco",
};

// daily: the Allium Solana balance scan takes minutes per run, and NAV is a once-a-day oracle print
// whose intra-day negative prints net out in a daily window but fail in an hourly one
const adapter: SimpleAdapter = {
  version: 1,
  methodology,
  fetch,
  // USTB NAV can fall day over day, producing negative daily yield that must be counted instead of rejected.
  allowNegativeValue: true,
  chains: [CHAIN.ETHEREUM, CHAIN.PLUME, [CHAIN.SOLANA, { start: SOLANA_MINT_CREATED }]],
  start: "2024-02-14",
  dependencies: [Dependencies.ALLIUM],
};

export default adapter;
