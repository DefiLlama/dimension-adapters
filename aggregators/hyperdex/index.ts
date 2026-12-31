import { FetchOptions, FetchResultVolume, SimpleAdapter } from "../../adapters/types";
import { fetchIntegratorVolumeFromLIFIAPI } from "../../helpers/aggregators/lifi";
import { CHAIN } from "../../helpers/chains";
import { httpGet } from "../../utils/fetchURL";
import { formatAddress } from "../../utils/utils";

// HyperDex (https://hyperdex.app) - swap and bridge aggregator for tokenized stocks and other RWAs.
//
// LI.FI: orders are executed by LI.FI's diamond under the integrator string "hyperdex". LI.FI's on-chain events no
// longer carry the integrator name, so same-chain volume is read from its analytics API, valued in USD by LI.FI.
//
// Fynd: HyperDex also routes same-chain swaps through Fynd's TychoRouter with a 15 bp client fee, taken from
// the output token and split in the router's FeesTaken event between Fynd and HyperDex's fee receiver. A
// FeesTaken log naming HyperDex's receiver is one HyperDex swap; its output amount is the fee legs / 15 bp.
//
// RAVN, Velora, Hinkal and CoW: HyperDex's other route sources leave nothing on-chain that names HyperDex (the fee
// is taken by the venue or by RAVN and paid out later), so their completed same-chain swaps are read from
// HyperDex's own swap record, the list https://hyperdex.app/explorer shows, at each swap's dollar amount when
// sent: https://hyperdex.app/api/defillama (LI.FI and Fynd are not in it, so nothing is counted twice).
//
// Diamond addresses: https://github.com/lifinance/contracts/tree/main/deployments (LiFiDiamond)

const FyndFeesTakenEvent = "event FeesTaken(address indexed token, (address recipient, uint256 amount)[] fees)"
const INTEGRATORS = ['hyperdex']
// HyperDex's Fynd client-fee receiver and rate (15 bp of the output, split with Fynd inside it)
const HYPERDEX_FYND_RECEIVER = '0xf3619a5029bc4d7de640d22640cab564aeb34735'
const FYND_FEE_BPS = 15
const HYPERDEX_API = 'https://hyperdex.app/api/defillama'

// chainId: the chain's id in HyperDex's record
const chainConfig: Record<string, { chainId: number; fyndRouter?: string; start: string }> = {
  [CHAIN.ROBINHOOD]: { chainId: 4663, fyndRouter: '0x09215a470bd585e59eb3f4b612fbd2678131ff9e', start: '2026-09-16' },
  [CHAIN.BASE]: { chainId: 8453, start: '2026-09-16' },
  [CHAIN.ARBITRUM]: { chainId: 42161, start: '2026-09-16' },
  [CHAIN.ETHEREUM]: { chainId: 1, start: '2026-09-16' },
  [CHAIN.BSC]: { chainId: 56, start: '2026-09-16' },
  [CHAIN.ARC]: { chainId: 5042, start: '2026-09-16' },
  [CHAIN.SOLANA]: { chainId: 1151111081099710, start: '2026-09-16' },
  [CHAIN.POLYGON]: { chainId: 137, start: '2026-10-11' },
  [CHAIN.HYPERLIQUID]: { chainId: 999, start: '2026-10-11' },
  [CHAIN.INK]: { chainId: 57073, start: '2026-11-23' },
  [CHAIN.ELYSIUM]: { chainId: 99901, start: '2026-11-09' },
}

const fetch = async (options: FetchOptions): Promise<FetchResultVolume> => {
  const { chainId, fyndRouter } = chainConfig[options.chain]
  const dailyVolume = options.createBalances()

  // RAVN, Velora, Hinkal and CoW swaps from HyperDex's record, in USD
  const record = await httpGet(`${HYPERDEX_API}?start=${options.startTimestamp}&end=${options.endTimestamp}`)
  Object.values(record.swaps?.[chainId] ?? {}).forEach((usd: any) => dailyVolume.addUSDValue(Number(usd) || 0))

  dailyVolume.addUSDValue(await fetchIntegratorVolumeFromLIFIAPI(options.chain, options.startTimestamp, options.endTimestamp, INTEGRATORS, 'same-chain'))

  if (fyndRouter) {
    const feeLogs: any[] = await options.getLogs({ target: fyndRouter, eventAbi: FyndFeesTakenEvent })
    feeLogs.forEach((log: any) => {
      const fees: any[] = log.fees
      if (!fees.some((f: any) => formatAddress(f.recipient) === HYPERDEX_FYND_RECEIVER)) return
      const total = fees.reduce((sum: bigint, f: any) => sum + BigInt(f.amount), 0n)
      dailyVolume.add(log.token, (total * 10_000n) / BigInt(FYND_FEE_BPS))
    })
  }

  return { dailyVolume } as any
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  adapter: chainConfig,
  methodology: {
    Volume: 'Same-chain swap volume HyperDex routes. LI.FI: same-chain transfers for integrator "hyperdex" from LI.FI\'s analytics API, valued in USD by LI.FI. Fynd (Robinhood Chain): every FeesTaken log on Fynd\'s TychoRouter that pays HyperDex\'s fee receiver, counted at the output amount (the fee legs divided by HyperDex\'s 15 bp client fee). RAVN, Velora, Hinkal and CoW: completed same-chain swaps from HyperDex\'s own swap record (https://hyperdex.app/api/defillama, the list hyperdex.app/explorer shows), at each swap\'s dollar amount when sent.',
  },
}

export default adapter
