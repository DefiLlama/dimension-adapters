import { FetchOptions } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { uniV2Exports } from "../helpers/uniswap";

// SpaceSwap Uniswap V2 factory on Flare, deployed in block 76167370 (2026-12-05 20:58:58 UTC).
// The previous custom diamond factory 0x04b5A9533aCE70f4Be7b8fc262659ecd3b3544d4 is retired and is not counted.
const FACTORY = "0xa920d30743393Ea820f7fdB0399e57dB43B7B19B";
const FACTORY_START = "2026-12-05";
const FACTORY_DEPLOY_TS = 1796504338; // block 76167370

const methodology = {
  Volume: "Swap volume on SpaceSwap Uniswap V2 pairs, counted from the standard Swap event (one side per swap).",
  Fees: "0.30% swap fee on SpaceSwap pairs (constant-product 997/1000). This rate has been unchanged since the current factory was deployed on 2026-12-05.",
  UserFees: "Same as Fees: traders pay the 0.30% swap fee.",
  Revenue: "The 0.05% treasury cut (1/6 of the 0.30% fee), accrued to feeTo (SpaceSwap treasury 0xdAf66cDe6A3e77766cc21bE899575c485598Cd48).",
  ProtocolRevenue: "Same as Revenue: the 0.05% treasury cut.",
  SupplySideRevenue: "The remaining 0.25% of each swap, which stays in the pool for liquidity providers.",
  HoldersRevenue: "No share of the swap fee is paid to token holders. FTSO LP rewards sit in a separate rewardReserve and are not counted here.",
};

const breakdownMethodology = {
  Fees: {
    "Token Swap Fees": "0.30% of swap volume.",
  },
  UserFees: {
    "Trading fees": "0.30% of swap volume, paid by traders.",
  },
  Revenue: {
    "Protocol fees": "0.05% of swap volume (1/6 of the swap fee), accrued to the treasury.",
  },
  ProtocolRevenue: {
    "Protocol fees": "0.05% of swap volume (1/6 of the swap fee), accrued to the treasury.",
  },
  SupplySideRevenue: {
    "LP fees": "0.25% of swap volume, kept in the pool for LPs.",
  },
  HoldersRevenue: {
    "Tokenholder fees": "No share of the swap fee is paid to token holders.",
  },
};

const adapter = uniV2Exports({
  [CHAIN.FLARE]: {
    factory: FACTORY,
    start: FACTORY_START,
    fees: 0.003,
    userFeesRatio: 1,
    revenueRatio: 1 / 6,
    protocolRevenueRatio: 1 / 6,
    holdersRevenueRatio: 0,
    allowReadPairs: true,
    noStablePairs: true,
  },
}, { methodology, breakdownMethodology });

const innerFetch = adapter.adapter![CHAIN.FLARE].fetch;
adapter.adapter![CHAIN.FLARE].fetch = async (options: FetchOptions) => {
  // Hourly windows can end before the factory has code; allPairsLength then fails.
  if (options.endTimestamp <= FACTORY_DEPLOY_TS) {
    const empty = options.createBalances();
    return {
      dailyVolume: empty,
      dailyFees: empty,
      dailyUserFees: empty,
      dailyRevenue: empty,
      dailyProtocolRevenue: empty,
      dailySupplySideRevenue: empty,
      dailyHoldersRevenue: 0,
    };
  }
  return innerFetch(options);
};

export default adapter;
