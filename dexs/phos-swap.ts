import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { getUniV2LogAdapter } from "../helpers/uniswap";

// factory from DefiLlama-Adapters registries/uniswapV2.js
const FACTORY = '0xde4e7629Dc3eb7517774866D9ced192F26AF4Da6'

const LABELS = {
  SWAP_FEES: 'Token Swap Fees',
  LP_FEES: 'Token Swap Fees To LPs',
}

const fetchSwaps = getUniV2LogAdapter({
  factory: FACTORY,
  fees: 0.003,
  // the only public Xphere RPC keeps recent state only and 429s on per-pair getLogs:
  // reserves come from Sync logs, and Sync/Swap logs from one topic scan
  useSyncReserves: true,
  scanLogsByTopic: true,
  noStablePairs: true,
})

async function fetch(options: FetchOptions) {
  const { dailyVolume, dailyFees } = await fetchSwaps(options)
  return { dailyVolume, dailyFees, dailyRevenue: 0, dailyProtocolRevenue: 0, dailySupplySideRevenue: dailyFees.clone(1, LABELS.LP_FEES) }
}

const methodology = {
  Volume: 'Swap volume on Phos Swap pairs on Xphere.',
  Fees: 'The 0.3% swap fee paid by traders on every swap. Pool fees on pools created by the Phos launchpad are tracked in the Phos launchpad listing.',
  Revenue: 'Phos takes no share of the 0.3% swap fee.',
  ProtocolRevenue: 'Phos takes no share of the 0.3% swap fee.',
  SupplySideRevenue: 'The 0.3% swap fee, kept by liquidity providers.',
}

const breakdownMethodology = {
  Fees: {
    [LABELS.SWAP_FEES]: 'The 0.3% swap fee paid by traders on every swap.',
  },
  SupplySideRevenue: {
    [LABELS.LP_FEES]: 'The 0.3% swap fee, kept by liquidity providers.',
  },
}

const adapter: SimpleAdapter = {
  version: 2,
  //pullHourly: true,
  fetch,
  chains: [CHAIN.XP],
  start: '2026-09-16',
  methodology,
  breakdownMethodology,
}

export default adapter
