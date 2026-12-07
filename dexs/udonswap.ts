import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { getUniV2LogAdapter } from "../helpers/uniswap";

// UdonFactory contracts verified on kubscan.com; _mintFee mints 1/6 of fee growth to feeTo, set since deploy
const factories = [
  { factory: '0xe8150dCfe6De2c7EFc2e9f96C09d6b83106Af1dE', fees: 0.003 },
  { factory: '0x18c7a4CA020A0c648976208dF2e3AE1BAA32e8d1', fees: 0.0025 },
]

const fetchers = factories.map(({ factory, fees }) => getUniV2LogAdapter({
  factory,
  fees,
  userFeesRatio: 1,
  revenueRatio: 1 / 6,
  protocolRevenueRatio: 1 / 6,
  useSyncReserves: true,
  noStablePairs: true,
}))

const metrics = ['dailyVolume', 'dailyFees', 'dailyUserFees', 'dailyRevenue', 'dailyProtocolRevenue', 'dailySupplySideRevenue']

const fetch = async (options: FetchOptions) => {
  const results = await Promise.all(fetchers.map((fetchFactory: any) => fetchFactory(options)))
  const response: Record<string, any> = {}
  for (const metric of metrics) {
    response[metric] = options.createBalances()
    for (const result of results) response[metric].addBalances(result[metric])
  }
  return response
}

const methodology = {
  Volume: "Swap volume on UdonSwap pairs on KUB Chain, from both UdonSwap factories.",
  Fees: "Traders pay a swap fee of 0.30% on pairs from the first factory (March 2025) and 0.25% on pairs from the current factory (June 2025).",
  UserFees: "Traders pay a swap fee of 0.30% on pairs from the first factory (March 2025) and 0.25% on pairs from the current factory (June 2025).",
  Revenue: "1/6 of the swap fee (0.05% of volume on first-factory pairs, about 0.042% on current-factory pairs), minted as LP tokens to the UdonSwap feeTo wallet.",
  ProtocolRevenue: "1/6 of the swap fee (0.05% of volume on first-factory pairs, about 0.042% on current-factory pairs), minted as LP tokens to the UdonSwap feeTo wallet.",
  SupplySideRevenue: "5/6 of the swap fee (0.25% of volume on first-factory pairs, about 0.208% on current-factory pairs), kept by liquidity providers.",
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.BITKUB],
  start: '2025-03-05',
  methodology,
  breakdownMethodology: {
    Fees: { 'Token Swap Fees': methodology.Fees },
    UserFees: { 'Trading fees': methodology.UserFees },
    Revenue: { 'Protocol fees': methodology.Revenue },
    ProtocolRevenue: { 'Protocol fees': methodology.ProtocolRevenue },
    SupplySideRevenue: { 'LP fees': methodology.SupplySideRevenue },
  },
}

export default adapter
