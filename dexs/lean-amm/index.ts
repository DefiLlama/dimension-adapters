// Lean AMM: a constant-product AMM written in Lean 4 (https://github.com/MidTermDev/lean-amm).
// Volume and fees come from Lean AMM's indexer (https://github.com/MidTermDev/lean-amm/tree/main/server),
// which follows every pool's transactions on chain and notes each Swap of the program (top level or
// called through another program) at its input amount, by input mint, in raw units. A pool's whole fee
// stays in the pool: it goes to its liquidity providers, and the protocol takes nothing.
import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import fetchURL from "../../utils/fetchURL";

const API = "https://lean-amm-api-production.up.railway.app";

async function fetch(options: FetchOptions) {
  const { startTimestamp, endTimestamp } = options;
  const data = await fetchURL(`${API}/volume?start=${startTimestamp}&end=${endTimestamp}`);
  if (!data || data.indexedThrough < endTimestamp) throw new Error(`lean-amm: not indexed through ${endTimestamp} yet`);
  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  for (const [mint, amount] of Object.entries(data.volume)) dailyVolume.add(mint, amount as string);
  for (const [mint, amount] of Object.entries(data.fees)) dailyFees.add(mint, amount as string);
  return {
    dailyVolume, dailyFees, dailyUserFees: dailyFees, dailySupplySideRevenue: dailyFees,
    dailyRevenue: 0, dailyProtocolRevenue: 0, dailyHoldersRevenue: 0,
  };
}

const adapter: SimpleAdapter = {
  version: 2,
  fetch,
  chains: [CHAIN.SOLANA],
  start: "2026-11-30",
  methodology: {
    Volume: "The input amount of every swap through a Lean AMM pool, indexed from the pools' transactions on chain.",
    Fees: "Each pool's swap fee (0% to 1%, set when the pool is opened), paid by traders.",
    UserFees: "Traders pay the pool's swap fee.",
    SupplySideRevenue: "The whole fee stays in the pool, for its liquidity providers.",
    Revenue: "None: Lean AMM takes no platform fee.",
    ProtocolRevenue: "None.",
    HoldersRevenue: "None.",
  },
};

export default adapter;
