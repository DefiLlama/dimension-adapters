import { FetchOptions, FetchResult, SimpleAdapter } from '../adapters/types';
import fetchURL from '../utils/fetchURL';
import { sleep } from '../utils/utils';
import { CHAIN } from './chains';
import { getBlock } from './getBlock';

const BUILDER_TRADES_URL = 'https://clob.polymarket.com/builder/trades'

const CLOB_V2_START = '2026-04-28'

// https://docs.polymarket.com/resources/contracts
export const POLYMARKET_EXCHANGE_V3 = '0xe3333700cA9d93003F00f0F71f8515005F6c00Aa' // Polymarket Protocol V2 markets and combos
const POLYMARKET_CTF_EXCHANGES = [
  '0x4bFb41d5B3570DeFd03C39a9A4D8dE6Bd8B8982E', // CTFExchange (v1)
  '0xC5d563A36AE78145C45a50134d48A1215220f80a', // NegRiskCtfExchange (v1)
  '0xE111180000d2663C0091e4f400237545B87B996B', // CTFExchange (v2)
  '0xe2222d279d744050d28e00520010520000310F59', // NegRiskCtfExchange (v2)
]
const ORDER_FILLED_TOPICS = [
  '0xd0a08e8c493f9c94f29311604c9de1b4e8c8d4c06bd0c789af57f2d65bfec0f6', // CTF v1: OrderFilled(bytes32,address,address,uint256,uint256,uint256,uint256,uint256)
  '0xd543adfd945773f1a62f74f0ee55a5e3b9b1a28262980ba90b1a89f2ea84d8ee', // CTF v2 and ExchangeV3: OrderFilled(bytes32,address,address,uint8,uint256,uint256,uint256,uint256,bytes32,bytes32)
]
const COMBO_TOKEN_PREFIX = '03' // top byte of a combo token id

// SQL filter (Allium polygon.raw.logs or our indexer's evm_indexer.logs) for all Polymarket order fills except combos, which are listed separately (dexs/polymarket-combos)
export const POLYMARKET_FILLS_FILTER = `address IN (${[...POLYMARKET_CTF_EXCHANGES, POLYMARKET_EXCHANGE_V3].map(a => `'${a.toLowerCase()}'`).join(', ')})
  AND topic0 IN (${ORDER_FILLED_TOPICS.map(t => `'${t}'`).join(', ')})
  AND NOT (address = '${POLYMARKET_EXCHANGE_V3.toLowerCase()}' AND SUBSTR(data, 67, 2) = '${COMBO_TOKEN_PREFIX}')`

async function getBuilderTrades(builderCode: string, fromTimestamp: number, toTimestamp: number) {
  const trades: any[] = []
  const seen = new Set<string>()
  let cursor: string | undefined
  do {
    const url = `${BUILDER_TRADES_URL}?builder_code=${builderCode}&before=${toTimestamp}${cursor ? `&next_cursor=${cursor}` : ''}`
    const { data, next_cursor } = await fetchURL(url)
    for (const trade of data) {
      const matchTime = Number(trade.matchTime)
      if (matchTime < fromTimestamp || matchTime >= toTimestamp || seen.has(trade.id)) continue
      seen.add(trade.id)
      trades.push(trade)
    }
    const oldest = data[data.length - 1]
    if (!oldest || Date.parse(oldest.createdAt) / 1e3 < fromTimestamp - 60) break
    cursor = next_cursor
    await sleep(500)
  } while (cursor && cursor !== 'LTE=')
  return trades
}

/**
 * Daily volume of one Polymarket builder for the day that starts at `options.startOfDay` (UTC), from the builder's
 * attributed CLOB trades that day: `dailyNotionalVolume` as the sum of `size` (shares) and `dailyVolume` as the sum of
 * `sizeUsdc`. A day with no trades is 0.
 *
 * Summed `size` matches the daily volume of https://data-api.polymarket.com/v2/builders/volume on complete days, but
 * that API publishes a day only ~1-2 days late, its newest bucket is still filling, it has no row for a builder with
 * no volume that day, and it serves only the latest 90 days.
 *
 * Days before CLOB v2 throw, so refills never overwrite the history stored from the Data API.
 */
export const fetchPolymarketBuilderVolume = async ({ options, builder, builderCode }: { options: FetchOptions, builder: string, builderCode: string }) => {
  const dateString = new Date(options.startOfDay * 1000).toISOString().slice(0, 10)
  if (dateString < CLOB_V2_START) {
    throw new Error(`Polymarket builder trades are only available from ${CLOB_V2_START}, cannot fetch ${builder} on ${dateString}`);
  }

  const dailyVolume = options.createBalances();
  let dailyNotionalVolume = 0;
  const trades = await getBuilderTrades(builderCode, options.startTimestamp, options.endTimestamp);
  for (const trade of trades) {
    dailyVolume.addUSDValue(Number(trade.sizeUsdc || 0));
    dailyNotionalVolume += Number(trade.size || 0);
  }
  return { dailyVolume, dailyNotionalVolume };
};


export function polymarketBuilderExports({ builder, start, builderCode }: { builder: string, start: string, builderCode: string }) {

  const fetch = async (options: FetchOptions) => {
    return await fetchPolymarketBuilderVolume({ options, builder, builderCode });
  }

  const adapter: SimpleAdapter = {
    version: 1,
    chains: [CHAIN.POLYGON],
    fetch,
    doublecounted: true,
    start,
  }

  return adapter as SimpleAdapter
}

export async function fetchPolymarketV2BuilderFees({ options, builderCode }: { options: FetchOptions, builderCode: string }) {
  const dailyFees = options.createBalances();

  const trades = await getBuilderTrades(builderCode, options.startTimestamp, options.endTimestamp);
  for (const trade of trades) {
    dailyFees.addUSDValue(Number(trade.builderFee || 0), 'Polymarket Builder Fees');
  }

  return { dailyFees, dailyRevenue: dailyFees, dailyProtocolRevenue: dailyFees };
}

// revenueToHolders: all builder fees go to the builder's token holders.
// holdersRevenueRatio: only that share goes to token holders (e.g. 0.75), the builder keeps the rest.
// supplySideRevenueRatio: that share goes to the builder's market provider (e.g. 0.25), the builder keeps the rest.
// When both are set, the holders split applies to the share the builder keeps.
// holdersRevenueRatioAt: holders share per fetch window, for builders whose split changes over time (replaces holdersRevenueRatio).
export function polymarketV2BuilderFeesExports({ builderCode, builderName, start, revenueToHolders, holdersRevenueRatio, supplySideRevenueRatio, holdersRevenueRatioAt }: { builderCode: string, builderName: string, start: string, revenueToHolders?: boolean, holdersRevenueRatio?: number, supplySideRevenueRatio?: number, holdersRevenueRatioAt?: (options: FetchOptions) => Promise<number> }) {
  const holdersRatio = revenueToHolders ? 1 : holdersRevenueRatio ?? 0;
  const hasHolders = !!holdersRatio || !!holdersRevenueRatioAt;
  const supplySideRatio = supplySideRevenueRatio ?? 0;
  const percent = (ratio: number) => `${Math.round(ratio * 10000) / 100}%`;
  const feesText = supplySideRatio ? `Builder fees charged by ${builderName} on trades on Polymarket v2` : `Builder fees received by ${builderName} from trades on Polymarket v2`;
  const revenueText = supplySideRatio ? `${percent(1 - supplySideRatio)} of builder fees from trades on Polymarket v2, kept by ${builderName}` : feesText;
  const supplySideText = `${percent(supplySideRatio)} of builder fees from trades on Polymarket v2, paid on to ${builderName}'s market provider`;
  const protocolRevenueText = holdersRevenueRatioAt ? `The share of builder fees received by ${builderName} that is not distributed to its token holders, kept by ${builderName}`
    : holdersRatio === 0 ? revenueText
    : holdersRatio === 1 ? `No builder fees are kept by ${builderName}`
    : `${percent(1 - holdersRatio)} of builder fees received by ${builderName}, kept by ${builderName}`;
  const holdersRevenueText = holdersRevenueRatioAt ? `The share of builder fees received by ${builderName} that is distributed to its token holders, as published by ${builderName} for each period`
    : holdersRatio === 1 ? `Builder fees received by ${builderName}, all distributed to its token holders`
    : `${percent(holdersRatio)} of builder fees received by ${builderName}, distributed to its token holders`;

  const fetch = async (options: FetchOptions) => {
    const res = await fetchPolymarketV2BuilderFees({ options, builderCode });
    if (!hasHolders && !supplySideRatio) return res;
    const dailyFees = res.dailyFees;
    const dailyRevenue = supplySideRatio ? dailyFees.clone(1 - supplySideRatio) : dailyFees;
    const ratio = holdersRevenueRatioAt ? await holdersRevenueRatioAt(options) : holdersRatio;
    const dailyProtocolRevenue = ratio === 1 ? options.createBalances() : dailyRevenue.clone(1 - ratio);
    return {
      dailyFees,
      dailyRevenue,
      dailyProtocolRevenue,
      ...(hasHolders ? { dailyHoldersRevenue: dailyRevenue.clone(ratio) } : {}),
      ...(supplySideRatio ? { dailySupplySideRevenue: dailyFees.clone(supplySideRatio, 'Polymarket Builder Fees To Provider') } : {}),
    };
  }

  const adapter: SimpleAdapter = {
    version: 2,
    pullHourly: true,
    chains: [CHAIN.POLYGON],
    fetch,
    start,
    doublecounted: true,
    methodology: {
      Fees: feesText,
      Revenue: revenueText,
      ProtocolRevenue: protocolRevenueText,
      ...(hasHolders ? { HoldersRevenue: holdersRevenueText } : {}),
      ...(supplySideRatio ? { SupplySideRevenue: supplySideText } : {}),
    },
    breakdownMethodology: {
      Fees: {
        'Polymarket Builder Fees': feesText,
      },
      Revenue: {
        'Polymarket Builder Fees': revenueText,
      },
      ...(holdersRatio < 1 ? { ProtocolRevenue: { 'Polymarket Builder Fees': protocolRevenueText } } : {}),
      ...(hasHolders ? { HoldersRevenue: { 'Polymarket Builder Fees': holdersRevenueText } } : {}),
      ...(supplySideRatio ? { SupplySideRevenue: { 'Polymarket Builder Fees To Provider': supplySideText } } : {}),
    }
  }

  return adapter;
}

// Polymarket pays each builder once a day, around 00:30 UTC, in pUSD from one wallet: the builder fees of the
// day before. The payout covers every builder-attributed fill, combos included, while /builder/trades lists only
// CLOB trades. Builders that want their combo share counted are measured from that payout instead.
// Before combos, payouts match the day's /builder/trades fees (crotrade: June to October 2026 within 0.3% a month).
const BUILDER_PAYERS = [
  '0xd7a0535cd4349145ac47693803988d59c015d4ba', // payouts until 2026-06-16, e.g. 0xd66261540470b62a9b9eca9b0a00bcc303badfec8c36030436e89c701e54bcee (2026-06-12, 24.91 pUSD to crotrade)
  '0xacec560fe65386b66afb95ec3e0c6e559c7e0582', // payouts from 2026-06-17, e.g. 0xb4ef8f28f29e577e1b9ac3d11b27ad66d5d4064a3c4b89e3fe53fa808cf2e7ad (2026-12-04, 12.42 pUSD to crotrade)
]
// a day with less than this in builder fees gets no payout: https://docs.polymarket.com/programs/builders/fees
const MIN_PAYOUT_USD = 0.1
const PUSD = '0xc011a7e12a19f7b1f670d46f03b03f3342e82dfb'
const TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'
const topicOf = (address: string) => '0x' + address.toLowerCase().replace('0x', '').padStart(64, '0')

export function polymarketBuilderPayoutFeesExports({ builderCode, builderName, recipient, start, revenueToHolders }: { builderCode: string, builderName: string, recipient: string, start: string, revenueToHolders?: boolean }) {
  const clobLabel = 'Polymarket Builder Fees'
  const comboLabel = 'Polymarket Combo Builder Fees'
  const feesText = `Builder fees paid to ${builderName} by Polymarket for trades and combos on the day, measured from Polymarket's daily payout`
  const holdersText = `Builder fees received by ${builderName}, all distributed to its token holders`

  const fetch = async (options: FetchOptions) => {
    const day = options.startOfDay
    const now = Math.floor(Date.now() / 1000)
    // the payout of a day is sent on the next UTC day: one payout a day, normally at 00:30 UTC, at the latest so far
    // at 14:52 UTC (2026-06-23). The whole next day is read once the usual payout time has passed.
    const payoutFrom = day + 86400
    const payoutTo = Math.min(day + 2 * 86400, now - 300)
    if (now < payoutFrom + 6 * 3600) throw new Error(`Polymarket has not paid out builder fees for ${options.dateString} yet`)
    const [fromBlock, toBlock] = await Promise.all([getBlock(payoutFrom, CHAIN.POLYGON), getBlock(payoutTo, CHAIN.POLYGON)])
    if (!fromBlock || !toBlock) throw new Error(`No Polygon block for the payout window of ${options.dateString}`)
    const logs = await options.getLogs({
      target: PUSD,
      topics: [TRANSFER_TOPIC, BUILDER_PAYERS.map(topicOf), topicOf(recipient)] as any,
      eventAbi: 'event Transfer(address indexed from, address indexed to, uint256 value)',
      // getLogs bounds are inclusive and the next day's window starts at this toBlock: stop one block short
      fromBlock, toBlock: toBlock - 1,
    })
    let paid = 0n
    for (const log of logs) paid += BigInt(log.value)
    const paidUsd = Number(paid) / 1e6

    // split the payout into the CLOB fees /builder/trades reports for the day and the rest (combos)
    const clob = await fetchPolymarketV2BuilderFees({ options, builderCode })
    const clobFeesUsd = Number(await clob.dailyFees.getUSDValue())
    // fees were earned but no payout was found: it is late or comes from a wallet not listed above. Never store 0.
    if (paid === 0n && clobFeesUsd >= MIN_PAYOUT_USD) throw new Error(`No Polymarket builder payout found for ${builderName} on ${options.dateString}`)
    const clobUsd = Math.min(clobFeesUsd, paidUsd)
    const comboUsd = paidUsd - clobUsd

    const dailyFees = options.createBalances()
    dailyFees.addUSDValue(clobUsd, clobLabel)
    dailyFees.addUSDValue(comboUsd, comboLabel)
    const dailyRevenue = dailyFees.clone()
    return {
      dailyFees,
      dailyRevenue,
      dailyProtocolRevenue: revenueToHolders ? options.createBalances() : dailyRevenue,
      ...(revenueToHolders ? { dailyHoldersRevenue: dailyRevenue.clone() } : {}),
    }
  }

  const adapter: SimpleAdapter = {
    version: 1,
    chains: [CHAIN.POLYGON],
    fetch,
    start,
    doublecounted: true,
    methodology: {
      Fees: feesText,
      Revenue: feesText,
      ProtocolRevenue: revenueToHolders ? `No builder fees are kept by ${builderName}` : feesText,
      ...(revenueToHolders ? { HoldersRevenue: holdersText } : {}),
    },
    breakdownMethodology: {
      Fees: { [clobLabel]: 'Builder fees on Polymarket CLOB trades', [comboLabel]: 'Builder fees on Polymarket combos' },
      Revenue: { [clobLabel]: 'Builder fees on Polymarket CLOB trades', [comboLabel]: 'Builder fees on Polymarket combos' },
      ...(revenueToHolders
        ? { HoldersRevenue: { [clobLabel]: holdersText, [comboLabel]: holdersText } }
        : { ProtocolRevenue: { [clobLabel]: 'Builder fees on Polymarket CLOB trades', [comboLabel]: 'Builder fees on Polymarket combos' } }),
    },
  }
  return adapter
}

interface GetPolymarketVolumeProps {
  options: FetchOptions;
  exchanges: Array<string>;
  currency: string;
}

export async function getPolymarketVolume(props: GetPolymarketVolumeProps): Promise<FetchResult> {
  const { options, exchanges, currency } = props;
  
  const dailyVolume = options.createBalances();
  const dailyNotionalVolume = options.createBalances();
  
  const OrderFilledLogs = await options.getLogs({
    targets: exchanges,
    eventAbi: 'event OrderFilled(bytes32 indexed orderHash, address indexed maker, address indexed taker, uint256 makerAssetId, uint256 takerAssetId, uint256 makerAmountFilled, uint256 takerAmountFilled, uint256 fee)',
    flatten: true,
  });

  for (const log of OrderFilledLogs) {
    if (log.makerAssetId.toString() === '0') {
      dailyVolume.add(currency, BigInt(log.makerAmountFilled) / 2n);
      dailyNotionalVolume.add(currency, BigInt(log.takerAmountFilled) / 2n);
    }
    else if (log.takerAssetId.toString() === '0') {
      dailyVolume.add(currency, BigInt(log.takerAmountFilled) / 2n);
      dailyNotionalVolume.add(currency, BigInt(log.makerAmountFilled) / 2n)
    }
  }

  return { dailyVolume, dailyNotionalVolume };
}


export default polymarketBuilderExports;
