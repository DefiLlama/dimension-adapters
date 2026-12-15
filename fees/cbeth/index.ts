import ADDRESSES from '../../helpers/coreAssets.json'
import * as sdk from "@defillama/sdk";
import { Adapter, FetchOptions, FetchResultV2 } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";

const cbETH = ADDRESSES.ethereum.cbETH;
const MevFeeRecipient = "0x4675c7e5baafbffbca748158becba61ef3b0a263";

// Coinbase's commission on staking rewards. The June 2022 whitepaper, still printed in the
// 11 June 2024 revision, nets rewards by 0.75 (a 25% commission). The product page now says 10%.
// The first exchangeRate update on that 10% (cbETH growth / wstETH growth near 1, versus ~0.83
// while the commission was 25%) is block 22024682, 2025-03-11 16:00 UTC. The rate is chosen from
// the window start, so 10% applies from 2025-03-11 00:00 UTC and the hour that contains the update
// is not still grossed up at 25%.
// https://resources.cryptocompare.com/asset-management/1707/1674464135407.pdf
// https://www.coinbase.com/cbeth/whitepaper
// https://www.coinbase.com/cbeth
const COMMISSION_10_FROM = 1741651200; // 2025-03-11 00:00:00 UTC

const ABIS = {
  exchangeRate: "uint256:exchangeRate",
  totalSupply: "uint256:totalSupply", 
};

async function fetch(options: FetchOptions): Promise<FetchResultV2> {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const [rateBefore, rateAfter] = await Promise.all([
    options.fromApi.call({ target: cbETH, abi: ABIS.exchangeRate }),
    options.toApi.call({ target: cbETH, abi: ABIS.exchangeRate }),
  ]);

  const totalSupply = await options.fromApi.call({
    target: cbETH,
    abi:  ABIS.totalSupply,
  })

  const protocolFee = options.startTimestamp >= COMMISSION_10_FROM ? 0.10 : 0.25;
  const netRewards = totalSupply * (rateAfter - rateBefore) / 1e18;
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
  Fees: "Total validators and MEV rewards from staked ETH.",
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
      start: "2022-08-01",
    },
  },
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
