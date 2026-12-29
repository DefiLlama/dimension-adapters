import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { fetchTransfersFromLIFIAPI } from "../../helpers/aggregators/lifi";
import { CHAIN } from "../../helpers/chains";
import { httpGet } from "../../utils/fetchURL";

// HyperDex (https://hyperdex.app) - swap and bridge aggregator for tokenized stocks and other RWAs,
// routed through LI.FI under the integrator string "hyperdex" with a 0.25% integrator fee on every
// swap, bridge and basket order.
//
// LI.FI's FeeForwarder pays HyperDex's share out inside the order's own transaction (FeesForwarded). LI.FI's on-chain
// events no longer carry the integrator name, so fees are read from its analytics API: HyperDex's share is the
// integrator part of each transfer's fee, valued in USD by LI.FI. LI.FI's own part is counted by the lifi adapter.
//
// Fynd (Robinhood Chain): HyperDex's 15 bp client fee on Fynd swaps is paid inside Fynd's TychoRouter, whose
// FeesTaken event lists each leg; the leg to HyperDex's fee receiver is HyperDex's (Fynd keeps the other).
//
// RAVN, Velora, Hinkal and CoW: HyperDex's other route sources leave nothing on-chain that names HyperDex, so their
// fee is HyperDex's fee rate on each completed swap in HyperDex's own swap record (the list
// https://hyperdex.app/explorer shows), at the swap's dollar amount when sent, on the sending chain:
// https://hyperdex.app/api/defillama. Rates: RAVN 50 bp until 2026-10-16, 5 bp after (none before 2026-10-19 on
// routes with no fee of their own: Eco, Layerswap, Mayan, Jupiter; Rift 0.25 % from 2026-10-14); Velora 5 bp
// (Delta) or 10 bp (Market); Hinkal 10 bp; CoW 15 bp.
//
// Addresses: https://github.com/lifinance/contracts/tree/main/deployments (FeeForwarder, LiFiDiamond)

const FyndFeesTakenEvent = "event FeesTaken(address indexed token, (address recipient, uint256 amount)[] fees)"

const INTEGRATOR = 'hyperdex'
const IntegratorFee = 'Integrator fee'
const FyndFee = 'Fynd client fee'
const HYPERDEX_API = 'https://hyperdex.app/api/defillama'
// the record's sources and their fee labels
const RecordFees: Record<string, string> = { ravn: 'RAVN integrator fee', velora: 'Velora partner fee', private: 'Hinkal partner fee', cow: 'CoW partner fee' }

// HyperDex's payout addresses: the first received every LI.FI payout up to 2026-09-24, then HyperDex moved to the second
const HYPERDEX_FEE_RECIPIENTS = [
  '0x1714433a95761117068ebc83d91b643b6c144c50',
  '0xf3619a5029bc4d7de640d22640cab564aeb34735',
]

// chainId: the chain's id in HyperDex's record
const chainConfig: Record<string, { chainId: number; fyndRouter?: string; start: string }> = {
  [CHAIN.ROBINHOOD]: { chainId: 4663, fyndRouter: '0x09215a470bd585e59eb3f4b612fbd2678131ff9e', start: '2026-09-16' },
  [CHAIN.SOLANA]: { chainId: 1151111081099710, start: '2026-09-16' },
  [CHAIN.BASE]: { chainId: 8453, start: '2026-09-16' },
  [CHAIN.ARBITRUM]: { chainId: 42161, start: '2026-09-16' },
  [CHAIN.ETHEREUM]: { chainId: 1, start: '2026-09-16' },
  [CHAIN.BSC]: { chainId: 56, start: '2026-09-16' },
  [CHAIN.ARC]: { chainId: 5042, start: '2026-09-16' },
  [CHAIN.POLYGON]: { chainId: 137, start: '2026-10-11' },
  [CHAIN.AVAX]: { chainId: 43114, start: '2026-10-11' },
  [CHAIN.ERA]: { chainId: 324, start: '2026-10-11' },
  [CHAIN.HYPERLIQUID]: { chainId: 999, start: '2026-10-11' },
  [CHAIN.MANTLE]: { chainId: 5000, start: '2026-11-04' },
  [CHAIN.INK]: { chainId: 57073, start: '2026-11-09' },
  [CHAIN.ELYSIUM]: { chainId: 99901, start: '2026-11-09' },
}

// LI.FI transfers of all chains for the window: one request instead of one per chain (li.quest allows 100 a minute)
const prefetch = async (options: FetchOptions): Promise<any> => fetchTransfersFromLIFIAPI(options.startTimestamp, options.endTimestamp, [INTEGRATOR])

const fetch = async (options: FetchOptions) => {
  const { chainId, fyndRouter } = chainConfig[options.chain]
  const dailyFees = options.createBalances()

  // RAVN, Velora, Hinkal and CoW fees from HyperDex's record, in USD
  const record = await httpGet(`${HYPERDEX_API}?start=${options.startTimestamp}&end=${options.endTimestamp}`)
  Object.entries(record.fees?.[chainId] ?? {}).forEach(([source, usd]: [string, any]) => {
    if (RecordFees[source]) dailyFees.addUSDValue(Number(usd) || 0, RecordFees[source])
  })

  options.preFetchedResults.forEach((tx: any) => {
    if (tx.sending.chainId !== chainId) return
    ;(tx.feeCosts ?? []).forEach((fee: any) => {
      const amount = Number(fee.amount), integratorFee = Number(fee.feeSplit?.integratorFee ?? 0), usd = Number(fee.amountUSD)
      if (amount > 0 && integratorFee > 0 && usd > 0) dailyFees.addUSDValue((usd * integratorFee) / amount, IntegratorFee)
    })
  })

  if (fyndRouter) {
    const feeLogs: any[] = await options.getLogs({ target: fyndRouter, eventAbi: FyndFeesTakenEvent })
    feeLogs.forEach((log: any) => {
      log.fees.forEach((fee: any) => {
        if (HYPERDEX_FEE_RECIPIENTS.includes(String(fee.recipient).toLowerCase())) dailyFees.add(log.token, fee.amount, FyndFee)
      })
    })
  }

  return {
    dailyFees,
    dailyRevenue: dailyFees,
    dailyProtocolRevenue: dailyFees,
  }
}

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  prefetch,
  fetch,
  adapter: chainConfig,
  methodology: {
    Fees: 'The 0.25% integrator fee HyperDex charges on every swap, bridge and basket order routed through LI.FI: the integrator share of each transfer\'s fee from LI.FI\'s analytics API, in USD; HyperDex\'s leg of its client fee on Fynd swaps, from the TychoRouter FeesTaken event; and HyperDex\'s fee on RAVN, Velora, Hinkal and CoW swaps, at its fee rate on each completed swap in HyperDex\'s own swap record (https://hyperdex.app/api/defillama), at the swap\'s dollar amount when sent.',
    Revenue: 'All of these fees go to HyperDex.',
    ProtocolRevenue: 'All of these fees go to HyperDex.',
  },
  breakdownMethodology: {
    Fees: {
      [IntegratorFee]: 'The 0.25% integrator fee paid to HyperDex on each LI.FI-routed order.',
      [FyndFee]: 'HyperDex\'s part of its 15 bp client fee on each Fynd swap (Fynd keeps the rest).',
      [RecordFees.ravn]: 'HyperDex\'s fee on RAVN-routed swaps: 50 bp until 2026-10-16, 5 bp after.',
      [RecordFees.velora]: 'HyperDex\'s partner fee on Velora swaps: 5 bp on Delta orders, 10 bp on Market swaps.',
      [RecordFees.private]: 'HyperDex\'s 10 bp partner fee on Hinkal private swaps.',
      [RecordFees.cow]: 'HyperDex\'s 15 bp partner fee on CoW Swap orders.',
    },
    Revenue: {
      [IntegratorFee]: 'The 0.25% integrator fee paid to HyperDex on each LI.FI-routed order.',
      [FyndFee]: 'HyperDex\'s part of its 15 bp client fee on each Fynd swap (Fynd keeps the rest).',
      [RecordFees.ravn]: 'HyperDex\'s fee on RAVN-routed swaps: 50 bp until 2026-10-16, 5 bp after.',
      [RecordFees.velora]: 'HyperDex\'s partner fee on Velora swaps: 5 bp on Delta orders, 10 bp on Market swaps.',
      [RecordFees.private]: 'HyperDex\'s 10 bp partner fee on Hinkal private swaps.',
      [RecordFees.cow]: 'HyperDex\'s 15 bp partner fee on CoW Swap orders.',
    },
    ProtocolRevenue: {
      [IntegratorFee]: 'The 0.25% integrator fee paid to HyperDex on each LI.FI-routed order.',
      [FyndFee]: 'HyperDex\'s part of its 15 bp client fee on each Fynd swap (Fynd keeps the rest).',
      [RecordFees.ravn]: 'HyperDex\'s fee on RAVN-routed swaps: 50 bp until 2026-10-16, 5 bp after.',
      [RecordFees.velora]: 'HyperDex\'s partner fee on Velora swaps: 5 bp on Delta orders, 10 bp on Market swaps.',
      [RecordFees.private]: 'HyperDex\'s 10 bp partner fee on Hinkal private swaps.',
      [RecordFees.cow]: 'HyperDex\'s 15 bp partner fee on CoW Swap orders.',
    },
  },
}

export default adapter
