import { Dependencies, FetchOptions, FetchResult, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";
import { queryAllium } from "../../helpers/allium";
import { getAccountBuffer, getMultipleAccounts } from "../../helpers/solana";

const FUSION_AMM_PROGRAM = "fUSioN9YKKSa3CUC2YUc4tPkHJ5Y6XW1yz8y6F7qWz9";

// Fusion pool account: fee_rate (u16, 1e-6) and protocol_fee_rate (u16, 1e-4), same values as api.defituna.com/api/v1/pools
const POOL_FEE_RATE_OFFSET = 143;

// TUNA staking pool account (vault 7xufffPy...), total staked TUNA as u64 with 6 decimals
const TUNA_STAKING_POOL = "G9XfJoY81n8A9bZKaJFhJYomRrcvFkuJ22em2g8rZuCh";
const TOTAL_STAKED_OFFSET = 151;
// https://docs.defituna.com/tuna/tokenomics.md: the treasury stakes its 500M TUNA and shares revenue like any staker
const TREASURY_STAKED_TUNA = 500_000_000;

const fetch = async (options: FetchOptions): Promise<FetchResult> => {
  const rows = await queryAllium(`
    WITH checks AS (
      SELECT EXISTS (SELECT 1 FROM solana.dex.trades
        WHERE block_timestamp >= TO_TIMESTAMP_NTZ(${options.endTimestamp})
          AND block_timestamp < TO_TIMESTAMP_NTZ(${options.endTimestamp + 900})) AS indexed
    ),
    trades AS (
      SELECT pool, SUM(usd_amount) AS volume_usd
      FROM solana.dex.trades
      WHERE program_id = '${FUSION_AMM_PROGRAM}'
        AND usd_amount IS NOT NULL
        AND block_timestamp >= TO_TIMESTAMP_NTZ(${options.startTimestamp})
        AND block_timestamp < TO_TIMESTAMP_NTZ(${options.endTimestamp})
      GROUP BY 1
    )
    SELECT c.indexed, t.* FROM checks c LEFT JOIN trades t ON TRUE
  `);
  if (!rows[0]?.indexed) throw new Error(`defituna-amm: Allium has not indexed Solana past ${new Date(options.endTimestamp * 1e3).toISOString()} yet`);
  const trades = rows.filter((row: any) => row.pool);

  const pools: string[] = trades.map((row: any) => row.pool);
  const poolAccounts = await getMultipleAccounts({ chain: CHAIN.SOLANA, accounts: pools, dataSlice: { offset: POOL_FEE_RATE_OFFSET, length: 4 } });
  const poolFees: Record<string, { feeRate: number, protocolFeeRate: number }> = {};
  pools.forEach((pool, i) => {
    const account = poolAccounts[i];
    if (!account || account.owner !== FUSION_AMM_PROGRAM) throw new Error(`defituna-amm: pool account ${pool} not found`);
    const data = Buffer.from(account.data[0], "base64");
    poolFees[pool] = { feeRate: data.readUInt16LE(0) / 1e6, protocolFeeRate: data.readUInt16LE(2) / 1e4 };
  });

  const stakingPool = await getAccountBuffer({ chain: CHAIN.SOLANA, account: TUNA_STAKING_POOL });
  if (!stakingPool) throw new Error(`defituna-amm: staking pool account ${TUNA_STAKING_POOL} not found`);
  const totalStaked = Number(stakingPool.readBigUInt64LE(TOTAL_STAKED_OFFSET)) / 1e6;
  const holdersShare = (totalStaked - TREASURY_STAKED_TUNA) / totalStaked;

  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailyProtocolRevenue = options.createBalances();
  const dailyHoldersRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  trades.forEach((row: any) => {
    const { feeRate, protocolFeeRate } = poolFees[row.pool];
    if (!feeRate) return;
    const volume = Number(row.volume_usd);
    const fees = volume * feeRate;
    const revenue = fees * protocolFeeRate;
    dailyVolume.addUSDValue(volume);
    dailyFees.addUSDValue(fees, METRIC.SWAP_FEES);
    dailyRevenue.addUSDValue(revenue, METRIC.SWAP_FEES);
    dailyProtocolRevenue.addUSDValue(revenue * (1 - holdersShare), METRIC.SWAP_FEES);
    dailyHoldersRevenue.addUSDValue(revenue * holdersShare, METRIC.SWAP_FEES);
    dailySupplySideRevenue.addUSDValue(fees - revenue, METRIC.LP_FEES);
  });

  return {
    dailyVolume,
    dailyFees,
    dailyUserFees: dailyFees,
    dailyRevenue,
    dailyProtocolRevenue,
    dailyHoldersRevenue,
    dailySupplySideRevenue,
  };
};

const methodology = {
  Volume: "Swaps on DefiTuna's Fusion AMM pools, direct or routed through aggregators, valued in USD per trade at the lower of its two legs. Excludes pools with a 0% swap fee, where trades pay nothing.",
  Fees: "Swap fees paid by traders: each pool's fee rate, read from the pool account on-chain, applied to the pool's swap volume.",
  UserFees: "Swap fees paid by traders: each pool's fee rate, read from the pool account on-chain, applied to the pool's swap volume.",
  Revenue: "The protocol fee on each pool's swap fees (currently 12%), paid out to TUNA stakers, the treasury's 500M staked TUNA included.",
  ProtocolRevenue: "The treasury's part of the protocol fee: its 500M staked TUNA as a share of all staked TUNA.",
  HoldersRevenue: "The rest of the protocol fee, paid to the other TUNA stakers in proportion to their stake.",
  SupplySideRevenue: "Swap fees left after the protocol fee (currently 88%), kept by liquidity providers.",
};

const breakdownMethodology = {
  Fees: {
    [METRIC.SWAP_FEES]: "Swap fees paid by traders at each pool's on-chain fee rate.",
  },
  UserFees: {
    [METRIC.SWAP_FEES]: "Swap fees paid by traders at each pool's on-chain fee rate.",
  },
  Revenue: {
    [METRIC.SWAP_FEES]: "The protocol fee on each pool's swap fees (currently 12%), paid out to TUNA stakers.",
  },
  ProtocolRevenue: {
    [METRIC.SWAP_FEES]: "The treasury's part of the protocol fee: its 500M staked TUNA as a share of all staked TUNA.",
  },
  HoldersRevenue: {
    [METRIC.SWAP_FEES]: "The rest of the protocol fee, paid to the other TUNA stakers in proportion to their stake.",
  },
  SupplySideRevenue: {
    [METRIC.LP_FEES]: "Swap fees left after the protocol fee (currently 88%), kept by liquidity providers.",
  },
};

const adapter: SimpleAdapter = {
  // v1: Allium loads dex.trades ~1-2.5h behind the chain, so hourly runs would throw the indexing check nearly every hour
  version: 1,
  fetch,
  chains: [CHAIN.SOLANA],
  start: "2025-06-03",
  dependencies: [Dependencies.ALLIUM],
  isExpensiveAdapter: true,
  methodology,
  breakdownMethodology,
};

export default adapter;
