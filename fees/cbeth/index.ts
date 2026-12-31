import ADDRESSES from '../../helpers/coreAssets.json'
import * as sdk from "@defillama/sdk";
import { Adapter, FetchOptions, FetchResultV2 } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";
import fetchURL from "../../utils/fetchURL";

const cbETH = ADDRESSES.ethereum.cbETH;
const MevFeeRecipient = "0x4675c7e5baafbffbca748158becba61ef3b0a263";

// Coinbase's commission: 25% per the cbETH whitepaper (rewards x 0.75), 10% from the March 2025 cut.
// https://resources.cryptocompare.com/asset-management/1707/1674464135407.pdf
const COMMISSION_10_FROM = 1741651200; // 2025-03-11 00:00:00 UTC

const ABIS = {
  exchangeRate: "uint256:exchangeRate",
};

// The exchange rate is paid only on customer-held cbETH: on-chain totalSupply() also counts cbETH Coinbase pre-mints
// and holds in abeyance. The ETH behind that float is staked too, but its rewards go to Coinbase's own staking
// customers, not through cbETH. Circulating supply comes from Coinbase's wrapped-assets API (circulating_supply),
// as stored daily by DefiLlama's TVL adapter for this listing from 2023-10-04: CBETH units until 2025-10-27,
// then circulating_supply x conversion_rate as WETH.
const CIRCULATING_SUPPLY_API = "https://api.llama.fi/protocol/coinbase-wrapped-staked-eth";

async function prefetch() {
  return fetchURL(CIRCULATING_SUPPLY_API);
}

function getCirculatingSupply(options: FetchOptions, rate: number): number {
  const points: { date: number, tokens: Record<string, number> }[] = options.preFetchedResults?.chainTvls?.Ethereum?.tokens ?? [];
  const point = points.filter((p) => p.date <= options.startTimestamp).pop();
  if (!point || options.startTimestamp - point.date > 86400) throw new Error(`No cbETH circulating supply for ${options.dateString}`);
  if (point.tokens.CBETH) return point.tokens.CBETH * 1e18;
  if (point.tokens.WETH) return point.tokens.WETH * 1e18 / (rate / 1e18);
  throw new Error(`No cbETH circulating supply for ${options.dateString}`);
}

async function fetch(options: FetchOptions): Promise<FetchResultV2> {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const [rateBefore, rateAfter] = await Promise.all([
    options.fromApi.call({ target: cbETH, abi: ABIS.exchangeRate }),
    options.toApi.call({ target: cbETH, abi: ABIS.exchangeRate }),
  ]);

  const circulatingSupply = getCirculatingSupply(options, rateBefore);

  const protocolFee = options.startTimestamp >= COMMISSION_10_FROM ? 0.10 : 0.25;
  const netRewards = circulatingSupply * (rateAfter - rateBefore) / 1e18;
  const grossRewards = netRewards / (1 - protocolFee);

  // MEV rewards
  let mevRewards = 0;
  const transactions = await sdk.indexer.getTransactions({
    chain: options.chain,
    transactionType: "to",
    addresses: [MevFeeRecipient],
    from_block: Number(await options.getFromBlock()),
    to_block: Number(options.toApi.block),
  });
  if (transactions) {
    for (const tx of transactions) {
      mevRewards += Number(tx.value);
    }
  }

  const dfExcludeMev = grossRewards - mevRewards;

  dailyFees.addGasToken(dfExcludeMev, METRIC.STAKING_REWARDS);
  dailyRevenue.addGasToken(dfExcludeMev * protocolFee, METRIC.STAKING_REWARDS);
  dailySupplySideRevenue.addGasToken(dfExcludeMev * (1 - protocolFee), METRIC.STAKING_REWARDS);

  dailyFees.addGasToken(mevRewards, METRIC.MEV_REWARDS);
  dailyRevenue.addGasToken(mevRewards * protocolFee, METRIC.MEV_REWARDS);
  dailySupplySideRevenue.addGasToken(mevRewards * (1 - protocolFee), METRIC.MEV_REWARDS);

  return {
    dailyFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue,
    dailySupplySideRevenue
  };
}

const methodology = {
  Fees: "Total validators and MEV rewards from the staked ETH backing customer-held cbETH (Coinbase's circulating supply, not cbETH pre-minted and held by Coinbase).",
  SupplySideRevenue: "cbETH holders' share of staking rewards: 75% until 11 March 2025, 90% from 11 March 2025.",
  ProtocolRevenue: "Coinbase's commission on staking rewards: 25% until 11 March 2025, 10% from 11 March 2025.",
  Revenue: "Coinbase's commission on staking rewards: 25% until 11 March 2025, 10% from 11 March 2025.",
};

const adapter: Adapter = {
  pullHourly: true,
  version: 2,
  adapter: {
    [CHAIN.ETHEREUM]: {
      fetch,
      start: "2023-10-04", // first day of stored cbETH circulating supply
    },
  },
  prefetch,
  methodology,
  breakdownMethodology: {
    Fees: {
      [METRIC.STAKING_REWARDS]: "Beacon chain rewards from validators backing cbETH.",
      [METRIC.MEV_REWARDS]: "Execution-layer MEV tips sent to Coinbase validator fee recipient.",
    },
    Revenue: {
      [METRIC.STAKING_REWARDS]: "Coinbase's commission on staking rewards: 25% until 11 March 2025, 10% from 11 March 2025.",
      [METRIC.MEV_REWARDS]: "Coinbase's commission on MEV rewards: 25% until 11 March 2025, 10% from 11 March 2025.",
    },
    ProtocolRevenue: {
      [METRIC.STAKING_REWARDS]: "Coinbase's commission on staking rewards: 25% until 11 March 2025, 10% from 11 March 2025.",
      [METRIC.MEV_REWARDS]: "Coinbase's commission on MEV rewards: 25% until 11 March 2025, 10% from 11 March 2025.",
    },
    SupplySideRevenue: {
      [METRIC.STAKING_REWARDS]: "cbETH holders' share of staking rewards: 75% until 11 March 2025, 90% from 11 March 2025.",
      [METRIC.MEV_REWARDS]: "cbETH holders' share of MEV rewards: 75% until 11 March 2025, 90% from 11 March 2025.",
    },
  },
};

export default adapter;
