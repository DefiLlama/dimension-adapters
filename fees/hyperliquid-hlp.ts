// Changes to this adapter's revenue methodology require further approval before merging:
// a Trueo market depends on this data.

import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { getRevenueRatioShares, LLAMA_HL_INDEXER_FROM_TIME, queryHypurrscanApi } from "../helpers/hyperliquid";
import { queryHyperliquidIndexerV2 } from "../helpers/hyperliquid-v2";

async function fetch(options: FetchOptions) {
  const dailyFees = options.createBalances()

  let perpFees = options.createBalances()
  let spotFees = options.createBalances()
  const { hlpShare } = getRevenueRatioShares(options.startOfDay)
  if (options.startOfDay < LLAMA_HL_INDEXER_FROM_TIME) {
    // get fees from hypurrscan, no volume
    const result = await queryHypurrscanApi(options);
    perpFees = result.dailyPerpFees.clone(hlpShare)
    spotFees = result.dailySpotFees.clone(hlpShare)
  } else {
    const result = await queryHyperliquidIndexerV2(options);
    perpFees = result.dailyHyperliquidRevenue.clone(hlpShare)
    spotFees = result.dailySpotHyperliquidRevenue.clone(hlpShare)
  }

  dailyFees.add(perpFees, 'Perp Fees')
  dailyFees.add(spotFees, 'Spot Fees')

  return {
    dailyFees,
    dailyRevenue: 0,
    dailySupplySideRevenue: dailyFees,
  }
}

const methodology = {
  Fees: "1% of perp and spot trading revenue (after builder code fees, maker rebates, HIP-3 deployer, HIP-1 deployer and unit revenue) share for HLP.",
  SupplySideRevenue: 'All fees share of HLP are distributed to vaults suppliers.',
  Revenue: "No revenue.",
}

const breakdownMethodology = {
  Fees: {
    'Perp Fees': 'Share of 1% perp trading revenue.',
    'Spot Fees': 'Share of 1% spot trading revenue',
  },
  SupplySideRevenue: {
    'Perp Fees': 'Share of 1% perp trading revenue.',
    'Spot Fees': 'Share of 1% spot trading revenue',
  },
}

const adapter: SimpleAdapter = {
  note: "Changes to this adapter's revenue methodology require further approval before merging: a Trueo market depends on this data.",
  methodology,
  breakdownMethodology,
  chains: [CHAIN.HYPERLIQUID],
  fetch,
  start: '2024-12-23',
  doublecounted: true, // we have already counted to supplySideRevenue on perps and spot
};

export default adapter;
