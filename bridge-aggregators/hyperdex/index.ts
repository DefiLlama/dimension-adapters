import { FetchOptions, FetchResultVolume, SimpleAdapter } from "../../adapters/types";
import { fetchIntegratorVolumeFromLIFIAPI } from "../../helpers/aggregators/lifi";
import { CHAIN } from "../../helpers/chains";
import { httpGet } from "../../utils/fetchURL";

// HyperDex (https://hyperdex.app) - swap and bridge aggregator for tokenized stocks and other RWAs.
// Cross-chain orders are executed by LI.FI's diamond under the integrator string "hyperdex". LI.FI's on-chain events
// no longer carry the integrator name, so bridge volume is read from its analytics API, valued in USD by LI.FI.
//
// Most of HyperDex's volume is cross-chain (into and out of Robinhood Chain), so this is the primary
// volume listing; same-chain swaps are in aggregators/hyperdex.
//
// RAVN, Velora and Hinkal: HyperDex's other route sources leave nothing on-chain that names HyperDex, so their
// completed cross-chain swaps are read from HyperDex's own swap record, the list https://hyperdex.app/explorer
// shows, at each swap's dollar amount when sent, on the sending chain: https://hyperdex.app/api/defillama (LI.FI
// is not in it, so nothing is counted twice).
//
// Diamond addresses: https://github.com/lifinance/contracts/tree/main/deployments (LiFiDiamond)

const INTEGRATORS = ['hyperdex']
const HYPERDEX_API = 'https://hyperdex.app/api/defillama'

// chainId: the chain's id in HyperDex's record
const chainConfig: Record<string, { chainId: number; start: string }> = {
  [CHAIN.ROBINHOOD]: { chainId: 4663, start: '2026-09-16' },
  [CHAIN.BASE]: { chainId: 8453, start: '2026-09-16' },
  [CHAIN.ARBITRUM]: { chainId: 42161, start: '2026-09-16' },
  [CHAIN.ETHEREUM]: { chainId: 1, start: '2026-09-16' },
  [CHAIN.BSC]: { chainId: 56, start: '2026-09-16' },
  [CHAIN.OPTIMISM]: { chainId: 10, start: '2026-09-16' },
  [CHAIN.XDAI]: { chainId: 100, start: '2026-09-16' },
  [CHAIN.ARC]: { chainId: 5042, start: '2026-09-16' },
  [CHAIN.SOLANA]: { chainId: 1151111081099710, start: '2026-09-16' },
  [CHAIN.POLYGON]: { chainId: 137, start: '2026-10-11' },
  [CHAIN.AVAX]: { chainId: 43114, start: '2026-10-11' },
  [CHAIN.ERA]: { chainId: 324, start: '2026-10-11' },
  [CHAIN.HYPERLIQUID]: { chainId: 999, start: '2026-10-11' },
  [CHAIN.MANTLE]: { chainId: 5000, start: '2026-11-04' },
  [CHAIN.INK]: { chainId: 57073, start: '2026-11-09' },
  [CHAIN.ELYSIUM]: { chainId: 99901, start: '2026-11-09' },
}

const fetch = async (options: FetchOptions): Promise<FetchResultVolume> => {
  const { chainId } = chainConfig[options.chain]
  const dailyVolume = options.createBalances()

  // RAVN, Velora and Hinkal cross-chain swaps from HyperDex's record, in USD, on the sending chain
  const record = await httpGet(`${HYPERDEX_API}?start=${options.startTimestamp}&end=${options.endTimestamp}`)
  Object.values(record.bridges?.[chainId] ?? {}).forEach((usd: any) => dailyVolume.addUSDValue(Number(usd) || 0))

  dailyVolume.addUSDValue(await fetchIntegratorVolumeFromLIFIAPI(options.chain, options.startTimestamp, options.endTimestamp, INTEGRATORS, 'cross-chain'))

  return { dailyBridgeVolume: dailyVolume } as any
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  adapter: chainConfig,
  methodology: {
    BridgeVolume: 'Cross-chain volume HyperDex routes, on the sending chain. LI.FI: cross-chain transfers for integrator "hyperdex" from LI.FI\'s analytics API, valued in USD by LI.FI. RAVN, Velora and Hinkal: completed cross-chain swaps from HyperDex\'s own swap record (https://hyperdex.app/api/defillama, the list hyperdex.app/explorer shows), at each swap\'s dollar amount when sent.',
  },
}

export default adapter
