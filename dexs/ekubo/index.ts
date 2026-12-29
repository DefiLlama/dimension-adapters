import ADDRESSES from '../../helpers/coreAssets.json'
import { Adapter, FetchOptions } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { httpGet } from "../../utils/fetchURL";
import BigNumber from "bignumber.js";
import { queryClickhouse } from "../../helpers/indexer";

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

// Ekubo Core on EVM chains. It logs every swap as an anonymous 116-byte log:
// locker (20) | poolId (32) | balanceUpdate (32) | stateAfter (32), where balanceUpdate packs delta0 and delta1 as int128s.
const ETHEREUM_CORE = '0x00000000000014aA86C5d3c41765bb24e11bd701'
const ETHEREUM_CHAIN_ID = 1

// A same-transaction round trip through one pool cancels out on both tokens, so it is wash trading rather than volume;
// helpers/uniswap.ts applies the same rule to Uniswap v4 phantom swaps. The Ekubo API counts every swap in its token
// rollups (EkuboProtocol/indexer#417 leaves swaps whose price did not last in volume), so on 2026-12-28 a bot round-tripping
// 252,170 ETH through the zero-fee ETH/USDC stableswap pool 0x40f28acb8adc041aa51c8db8f21a9ccac0ee359075b01e1b432c238bb4e6c7eb
// in 29 transactions inflated the Ethereum day from ~$23M to $419M. Returns the input volume to drop, per token.
async function fetchRoundTripVolume(options: FetchOptions): Promise<Record<string, bigint>> {
  const [fromBlock, toBlock] = await Promise.all([options.getFromBlock(), options.getToBlock()])
  const rows = await queryClickhouse<{ pool_id: string, in0: string, in1: string }>(`
    SELECT pool_id, toString(SUM(in0)) AS in0, toString(SUM(in1)) AS in1
    FROM (
      SELECT
        pool_id,
        count() AS swaps,
        SUM(greatest(delta0, toInt128(0))) AS in0,
        SUM(greatest(delta1, toInt128(0))) AS in1,
        SUM(delta0) AS net0,
        SUM(abs(delta0)) AS gross0,
        SUM(delta1) AS net1,
        SUM(abs(delta1)) AS gross1
      FROM (
        SELECT
          transaction_hash AS tx,
          substring(data, 43, 64) AS pool_id,
          reinterpretAsInt128(reverse(unhex(substring(data, 107, 32)))) AS delta0,
          reinterpretAsInt128(reverse(unhex(substring(data, 139, 32)))) AS delta1
        FROM evm_indexer.logs
        PREWHERE chain = ${ETHEREUM_CHAIN_ID}
          AND short_address = '${ETHEREUM_CORE.slice(0, 10).toLowerCase()}'
          AND short_topic0 = ''
          AND address = '${ETHEREUM_CORE.toLowerCase()}'
          AND topic0 = ''
          AND block_number >= ${fromBlock}
          AND block_number <= ${toBlock}
      )
      GROUP BY tx, pool_id
      HAVING swaps >= 2 AND abs(net0) * 100 <= gross0 AND abs(net1) * 100 <= gross1 AND (gross0 > 0 OR gross1 > 0)
    )
    GROUP BY pool_id
  `, undefined, undefined, { chain: options.chain })

  const washByToken: Record<string, bigint> = {}
  for (const row of rows) {
    const { pool_key } = await httpGet(`https://prod-api.ekubo.org/pools/${ETHEREUM_CHAIN_ID}/${ETHEREUM_CORE}/0x${row.pool_id}/key`)
    const token0 = toAddress(pool_key.token0, options.chain)
    const token1 = toAddress(pool_key.token1, options.chain)
    const in0 = BigInt(row.in0)
    const in1 = BigInt(row.in1)
    if (in0 > 0n) washByToken[token0] = (washByToken[token0] ?? 0n) + in0
    if (in1 > 0n) washByToken[token1] = (washByToken[token1] ?? 0n) + in1
  }
  return washByToken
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

  const washByToken = options.chain === CHAIN.ETHEREUM ? await fetchRoundTripVolume(options) : {}
  responseVolumes.filter((t) => t.date.split('T')[0] === dateStr).map((t) => {
    const token = toAddress(t.token, options.chain)
    const wash = washByToken[token]
    dailyVolume.add(token, wash ? BigNumber.max(new BigNumber(t.volume).minus(wash.toString()), 0).toFixed(0) : t.volume)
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
  Volume: 'Swap volume from the Ekubo API. On Ethereum, same-transaction round trips through one pool are dropped as wash trading.',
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
