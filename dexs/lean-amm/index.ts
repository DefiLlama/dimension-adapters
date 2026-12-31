import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";
import fetchURL from "../../utils/fetchURL";

const API = "https://lean-amm-api-production.up.railway.app";
// On-chain source (Allium solana.raw.instructions + raw.inner_instructions): program AMXwyCL9aEBrbEWdMEi1ro89VCwPhNrQPdeRkGCf9n8E.
// Swap = data tag 02, amountIn u64 LE at bytes 2..10, pool accounts[1], mint in accounts[3]; pool fee bps = u16 LE at bytes 2..4 of OpenPool (00) / OpenCurve (04), pool accounts[0].

async function fetch(options: FetchOptions) {
  const { startTimestamp, endTimestamp } = options;
  const data = await fetchURL(`${API}/volume?start=${startTimestamp}&end=${endTimestamp}`);
  if (!data || data.indexedThrough < endTimestamp) throw new Error(`lean-amm: not indexed through ${endTimestamp} yet`);

  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();
  for (const [mint, amount] of Object.entries(data.volume)) dailyVolume.add(mint, amount as string);
  for (const [mint, amount] of Object.entries(data.fees)) {
    dailyFees.add(mint, amount as string, METRIC.SWAP_FEES);
    dailySupplySideRevenue.add(mint, amount as string, METRIC.LP_FEES);
  }

  return {
    dailyVolume,
    dailyFees,
    dailyUserFees: dailyFees,
    dailySupplySideRevenue,
    dailyRevenue: 0,
    dailyProtocolRevenue: 0,
    dailyHoldersRevenue: 0,
  };
}

const methodology = {
  Volume: "Input amount of every swap through a Lean AMM pool, including swaps routed through other programs.",
  Fees: "Swap fees paid by traders at each pool's fee rate (0% to 1%, fixed when the pool is opened).",
  UserFees: "Swap fees paid by traders on every Lean AMM swap.",
  SupplySideRevenue: "All swap fees, which stay in the pools for their liquidity providers.",
  Revenue: "Lean AMM takes no share of swap fees.",
  ProtocolRevenue: "Lean AMM takes no share of swap fees, so nothing goes to the protocol.",
  HoldersRevenue: "No swap fees go to LEAN token holders.",
};

const breakdownMethodology = {
  Fees: {
    [METRIC.SWAP_FEES]: "Swap fees paid by traders at each pool's fee rate (0% to 1%).",
  },
  UserFees: {
    [METRIC.SWAP_FEES]: "Swap fees paid by traders at each pool's fee rate (0% to 1%).",
  },
  SupplySideRevenue: {
    [METRIC.LP_FEES]: "Swap fees kept in the pools for their liquidity providers.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.SOLANA],
  start: "2026-11-30",
  methodology,
  breakdownMethodology,
};

export default adapter;
