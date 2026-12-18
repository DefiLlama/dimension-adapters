import ADDRESSES from "../../helpers/coreAssets.json";
import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";
import fetchURL from "../../utils/fetchURL";

// Team indexer for program E7t84KhzNoYonT5UmzYKPVvW3WJKazj2Q34A1fhiCDJs (V2_PROGRAM in https://github.com/Lean-Client/lean-amm/blob/bf0e16758b05bb517e0db8ccc8ca070e4311bf90/server/v2deployment.mjs)
const API = "https://lean-amm-api-production.up.railway.app/v2/metrics";
const majors = new Set([ADDRESSES.solana.SOL, ADDRESSES.solana.USDC, ADDRESSES.solana.USDT]);

async function fetch(options: FetchOptions) {
  const { startTimestamp, endTimestamp } = options;
  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  for (let offset: number | null = 0; offset !== null;) {
    const page = await fetchURL(`${API}?start=${startTimestamp}&end=${endTimestamp}&offset=${offset}`);
    if (!page || page.indexedThrough < endTimestamp) throw new Error(`lean-amm-v2: not indexed through ${endTimestamp} yet`);

    for (const trade of page.trades) {
      const useOutput = !majors.has(trade.mintIn) && majors.has(trade.mintOut);
      dailyVolume.add(useOutput ? trade.mintOut : trade.mintIn, useOutput ? trade.grossOut : trade.amountIn);
      dailyFees.add(trade.feeMint, trade.fee, METRIC.SWAP_FEES);
      dailyRevenue.add(trade.feeMint, trade.protocol, METRIC.PROTOCOL_FEES);
      dailySupplySideRevenue.add(trade.feeMint, (BigInt(trade.fee) - BigInt(trade.protocol)).toString(), METRIC.LP_FEES);
    }
    offset = page.nextOffset;
  }

  return {
    dailyVolume,
    dailyFees,
    dailyUserFees: dailyFees,
    dailySupplySideRevenue,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue,
    dailyHoldersRevenue: 0,
  };
}

const methodology = {
  Volume: "One side of each Lean AMM v2 swap, including swaps routed through other programs: the amount sold, or the amount received when a token is sold for SOL, USDC or USDT. Excludes Lean AMM v1 and Fair Launch settlements.",
  Fees: "Swap fees paid by traders at each pool's fee rate (at least 0.05%, set per pool, can decay after launch and rises with volatility).",
  UserFees: "Swap fees paid by traders on every Lean AMM v2 swap.",
  SupplySideRevenue: "Swap fees left to liquidity providers after the protocol's share, including fees compounded into the pools.",
  Revenue: "Protocol's share of swap fees: half the fee for pool fees below 0.5%, 0.25% of the swap for fees of 0.5% to 1%, plus a tenth of any fee above 1%.",
  ProtocolRevenue: "Protocol's share of swap fees (half the fee below 0.5%, 0.25% of the swap from 0.5% to 1%, plus a tenth of any fee above 1%), accrued in the pools for Lean AMM.",
  HoldersRevenue: "No swap fees go to token holders.",
};

const breakdownMethodology = {
  Fees: {
    [METRIC.SWAP_FEES]: "Swap fees paid by traders at each pool's fee rate.",
  },
  UserFees: {
    [METRIC.SWAP_FEES]: "Swap fees paid by traders at each pool's fee rate.",
  },
  SupplySideRevenue: {
    [METRIC.LP_FEES]: "Swap fees left to liquidity providers after the protocol's share.",
  },
  Revenue: {
    [METRIC.PROTOCOL_FEES]: "Protocol's share of swap fees, set by the pool's fee rate.",
  },
  ProtocolRevenue: {
    [METRIC.PROTOCOL_FEES]: "Protocol's share of swap fees, accrued in the pools for Lean AMM.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.SOLANA],
  start: "2026-12-12",
  methodology,
  breakdownMethodology,
};

export default adapter;
