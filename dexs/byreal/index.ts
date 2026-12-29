import { Dependencies, FetchOptions, SimpleAdapter } from "../../adapters/types";
import { queryAllium } from "../../helpers/allium";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";
import { base58Encode, getMultipleAccounts } from "../../helpers/solana";

// https://github.com/byreal-git/byreal-clmm
const CLMM_PROGRAM = "REALQqNEomY6cQGZJUGwywTBD2UmDT32rZcNnfxQ5N2";
const FEE_RATE_DENOMINATOR = 1e6;

const POOL_CONFIG_OFFSET = 9;
const POOL_TRADE_FEE_RATE_OFFSET = 393;
const CONFIG_PROTOCOL_FEE_RATE_OFFSET = 43;
const CONFIG_TRADE_FEE_RATE_OFFSET = 47;

async function getProgramAccountsData(accounts: string[]): Promise<Buffer[]> {
  const infos = await getMultipleAccounts({ chain: CHAIN.SOLANA, accounts });
  return accounts.map((account, i) => {
    const info = infos[i];
    if (!info || info.owner !== CLMM_PROGRAM) throw new Error(`byreal: account ${account} not found`);
    return Buffer.from(info.data[0], "base64");
  });
}

async function getPoolFeeRates(pools: string[]) {
  const poolsData = await getProgramAccountsData(pools);
  const poolConfigs = poolsData.map((data) => base58Encode(data.subarray(POOL_CONFIG_OFFSET, POOL_CONFIG_OFFSET + 32)));
  const configs = [...new Set(poolConfigs)];
  const configsData = await getProgramAccountsData(configs);

  return poolsData.map((poolData, i) => {
    const configData = configsData[configs.indexOf(poolConfigs[i])];
    // a non-zero pool rate overrides the config rate
    const tradeFeeRate = poolData.readUInt32LE(POOL_TRADE_FEE_RATE_OFFSET) || configData.readUInt32LE(CONFIG_TRADE_FEE_RATE_OFFSET);
    return {
      tradeFeeRate: tradeFeeRate / FEE_RATE_DENOMINATOR,
      protocolFeeRate: configData.readUInt32LE(CONFIG_PROTOCOL_FEE_RATE_OFFSET) / FEE_RATE_DENOMINATOR,
    };
  });
}

const fetch = async (options: FetchOptions) => {
  const rows = await queryAllium(`
    WITH checks AS (
      SELECT EXISTS (SELECT 1 FROM solana.dex.trades
        WHERE block_timestamp >= TO_TIMESTAMP_NTZ(${options.endTimestamp})
          AND block_timestamp < TO_TIMESTAMP_NTZ(${options.endTimestamp + 900})) AS indexed
    ),
    pools AS (
      SELECT pool, SUM(usd_amount) AS volume_usd
      FROM solana.dex.trades
      WHERE program_id = '${CLMM_PROGRAM}'
        AND usd_amount IS NOT NULL
        AND block_timestamp >= TO_TIMESTAMP_NTZ(${options.startTimestamp})
        AND block_timestamp < TO_TIMESTAMP_NTZ(${options.endTimestamp})
      GROUP BY 1
    )
    SELECT c.indexed, p.pool, p.volume_usd FROM checks c LEFT JOIN pools p ON TRUE
  `);
  if (!rows[0]?.indexed) throw new Error(`byreal: Allium has not indexed Solana past ${new Date(options.endTimestamp * 1e3).toISOString()} yet`);
  const pools = rows.filter((row: any) => row.pool);
  const feeRates = await getPoolFeeRates(pools.map((row: any) => row.pool));

  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  pools.forEach((row: any, i: number) => {
    const { tradeFeeRate, protocolFeeRate } = feeRates[i];
    const volume = Number(row.volume_usd);
    const fees = volume * tradeFeeRate;
    dailyVolume.addUSDValue(volume);
    dailyFees.addUSDValue(fees, METRIC.SWAP_FEES);
    dailyRevenue.addUSDValue(fees * protocolFeeRate, METRIC.PROTOCOL_FEES);
    dailySupplySideRevenue.addUSDValue(fees * (1 - protocolFeeRate), METRIC.LP_FEES);
  });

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
  Volume: "Swap volume on Byreal CLMM pools, including swaps routed through aggregators, valued in USD per trade.",
  Fees: "Swap fees paid by traders: each pool's on-chain fee rate applied to its swap volume.",
  UserFees: "Swap fees paid by traders: each pool's on-chain fee rate applied to its swap volume.",
  Revenue: "The protocol's share of swap fees, read from each pool's on-chain config: 20% (12% before 2025-11-12).",
  ProtocolRevenue: "The protocol's share of swap fees, read from each pool's on-chain config: 20% (12% before 2025-11-12).",
  SupplySideRevenue: "Swap fees kept by liquidity providers: 80% (88% before 2025-11-12).",
};

const breakdownMethodology = {
  Fees: {
    [METRIC.SWAP_FEES]: "Swap fees paid by traders at each pool's on-chain fee rate.",
  },
  UserFees: {
    [METRIC.SWAP_FEES]: "Swap fees paid by traders at each pool's on-chain fee rate.",
  },
  Revenue: {
    [METRIC.PROTOCOL_FEES]: "The protocol's 20% share of swap fees.",
  },
  ProtocolRevenue: {
    [METRIC.PROTOCOL_FEES]: "The protocol's 20% share of swap fees.",
  },
  SupplySideRevenue: {
    [METRIC.LP_FEES]: "The 80% of swap fees kept by liquidity providers.",
  },
};

const adapter: SimpleAdapter = {
  // v1: Allium loads dex.trades ~1-2.5h behind the chain, so hourly runs would fail the indexing check nearly every hour
  version: 1,
  fetch,
  chains: [CHAIN.SOLANA],
  start: "2025-06-27",
  dependencies: [Dependencies.ALLIUM],
  isExpensiveAdapter: true,
  methodology,
  breakdownMethodology,
};

export default adapter;
