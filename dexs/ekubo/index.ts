import ADDRESSES from '../../helpers/coreAssets.json'
import { Adapter, FetchOptions } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { httpGet } from "../../utils/fetchURL";
import BigNumber from "bignumber.js";

const chainConfig: Record<string, { start: string, chainId: String }> = {
  [CHAIN.STARKNET]: { start: '2023-09-19', chainId: "23448594291968334" },
  [CHAIN.ETHEREUM]: { start: '2025-01-31', chainId: "1" },
  [CHAIN.ROBINHOOD]: { start: '2026-07-21', chainId: "4663" },
  [CHAIN.BASE]: { start: '2025-12-31', chainId: "8453" },
  [CHAIN.ARBITRUM]: { start: '2025-12-31', chainId: "42161" },
  [CHAIN.BSC]: { start: '2026-01-06', chainId: "56" },
}

const DELAY_SECONDS = 2 * 60 * 60

// Since 2026-05-23 (block 25158086) Positions v3.1.1 0x02D9876A21AF7545f8632C3af76eC90b5ad4b66D, which earns the
// Ethereum protocol fees, is owned by PositionsRevenueBuybacks 0x7ca5f67ee6025a4d433ca0595889c76cc960c48a. It sells the
// tokens configured on it (ETH, WBTC, USDC, USDT, USDe, BOLD) for EKUBO and sends the EKUBO to the DAO's proxy on
// Ethereum; other tokens are not sold.
const ETHEREUM_BUYBACK_START = '2026-05-23'
const ETHEREUM_BUYBACK_TOKENS = new Set([
  ADDRESSES.null,
  ADDRESSES.ethereum.WBTC,
  ADDRESSES.ethereum.USDC,
  ADDRESSES.ethereum.USDT,
  ADDRESSES.ethereum.USDe,
  '0x6440f144b7e50d6a8439336510312d2f54beb01d', // BOLD
])

function toAddress(numberString: string, chain: string): string {
  const hex = new BigNumber(numberString).toString(16)
  if (hex === '0') return ADDRESSES.null
  return chain === CHAIN.STARKNET ? `0x${hex}` : `0x${hex.padStart(40, '0')}`
}

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances()
  const dailyFees = options.createBalances()
  const dailyRevenue = options.createBalances()
  const dailyHoldersRevenue = options.createBalances()
  const dailyProtocolRevenue = options.createBalances()
  const chainId = chainConfig[options.chain].chainId
  const dateStr = new Date(options.startOfDay * 1000).toISOString().split('T')[0]

  // Some stored days hold only part of the day. Wait a couple of hours after the day ends, and skip the CDN copy:
  // the API sends `cache-control: public, max-age=600, stale-while-revalidate=86400`, so a cached copy can be up to
  // a day old. A query param that changes every 10 minutes gets a fresh response.
  if (options.endTimestamp > Date.now() / 1e3 - DELAY_SECONDS)
    throw new Error(`ekubo: waiting until ${DELAY_SECONDS / 3600}h after ${dateStr} ends, the API may not have the whole day yet`)
  const cacheBust = Math.floor(Date.now() / 600_000)
  const responseVolumes: any[] = (await httpGet(`https://prod-api.ekubo.org/overview/volume?chainId=${chainId}&t=${cacheBust}`)).volumeByTokenByDate
  const responseRevenue: any[] = (await httpGet(`https://prod-api.ekubo.org/overview/revenue?chainId=${chainId}&t=${cacheBust}`)).revenueByTokenByDate

  // The API serves a rolling window of about 31 days and its first day is cut short, so that day and anything
  // older would otherwise come back partial or 0.
  const firstDate = [...responseVolumes, ...responseRevenue].map((t) => t.date.split('T')[0]).sort()[0]
  if (!firstDate || dateStr <= firstDate)
    throw new Error(`ekubo: the API has no full day of data for ${dateStr} (its first day is ${firstDate})`)

  responseVolumes.filter((t) => t.date.split('T')[0] === dateStr).map((t) => {
    const token = toAddress(t.token, options.chain)
    dailyVolume.add(token, t.volume)
    dailyFees.add(token, t.fees)
  })

  // the protocol fee is a share of the swap fees a position collects, which `fees` already holds, so it is not added again
  responseRevenue.filter((t) => t.date.split('T')[0] === dateStr).map((t) => {
    dailyRevenue.add(toAddress(t.token, options.chain), t.revenue)
    if (options.chain === CHAIN.ETHEREUM) {
      const token = toAddress(t.token, options.chain)
      if (dateStr >= ETHEREUM_BUYBACK_START && ETHEREUM_BUYBACK_TOKENS.has(token)) dailyHoldersRevenue.add(token, t.revenue)
      else dailyProtocolRevenue.add(token, t.revenue)
    }
  })

  const dailySupplySideRevenue = dailyFees.clone()
  dailySupplySideRevenue.subtract(dailyRevenue)

  return {
    dailyVolume,
    dailyFees,
    dailyRevenue,
    dailySupplySideRevenue,
    dailyHoldersRevenue: options.chain === CHAIN.STARKNET ? dailyRevenue : options.chain === CHAIN.ETHEREUM ? dailyHoldersRevenue : undefined,
    dailyProtocolRevenue: options.chain === CHAIN.ETHEREUM ? dailyProtocolRevenue : undefined,
  };
}

const methodology = {
  Fees: 'Swap fees paid by users per swap.',
  Revenue: 'Protocol fee Ekubo takes from the swap fees liquidity providers collect: 10% on the EVM chains and 20% on Starknet. On Ethereum it also includes the fee the older V2 core charges on withdrawn liquidity.',
  SupplySideRevenue: 'Swap fees left to liquidity providers: swap fees paid by users less the protocol fee collected the same day.',
  HoldersRevenue: 'Revenue used to buy back EKUBO for the DAO: all revenue on Starknet, where the bought EKUBO goes to the Governor, and on Ethereum from 2026-05-23 the revenue in ETH, WBTC, USDC, USDT, USDe and BOLD, the tokens the buyback contract sells, with the bought EKUBO sent to the DAO proxy on Ethereum.',
  ProtocolRevenue: 'Revenue on Ethereum that is not bought back: all of it before 2026-05-23, and from then the revenue in other tokens, which the buyback contract does not sell.',
}

const adapter: Adapter = {
  version: 1,
  fetch,
  adapter: chainConfig,
  // revenue is booked on the day LPs collect, which can be more than that day's swap fees, so supply side can be negative on a day
  allowNegativeValue: true,
  methodology,
}

export default adapter;
