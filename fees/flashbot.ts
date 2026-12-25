import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { METRIC } from "../helpers/metrics";
import { fetchURLAutoHandleRateLimit } from "../utils/fetchURL";

const RELAY_API = 'https://boost-relay.flashbots.net/relay/v1/data/bidtraces/proposer_payload_delivered'
const EXPORT_API = 'https://flashbots-boost-relay-public.s3.us-east-2.amazonaws.com/data/1_payloads-delivered/monthly' // Flashbots' own monthly files of delivered payloads
const LAST_EXPORT_MONTH = '2025-05' // Flashbots published no files after this month
const ARCHIVE_API = 'https://lab.ethpandaops.io/api/v1/mainnet/fct_block_mev' // ethPandaOps copy of the relay data, for days the relay has deleted
const BEACON_GENESIS = 1606824023 // slot 0 timestamp, 12s slots
const PAGE_SIZE = 200 // largest limit the relay accepts
const ARCHIVE_PAGE_SIZE = 10000 // above the 7200 slots of a day

type Payload = { slot: number, value: string }
let cachedMonth = '' // only one month is kept, the files are up to 65 MB
let cachedPayloads: Promise<Payload[]>

async function downloadExportedMonth(month: string): Promise<Payload[]> {
  const csv: string = await fetchURLAutoHandleRateLimit(`${EXPORT_API}/${month}.csv`)
  return csv.trim().split('\n').slice(1).map((line) => {
    const columns = line.split(',')
    return { slot: Number(columns[0]), value: columns[8] }
  })
}

async function getExportedPayments(month: string, firstSlot: number, lastSlot: number): Promise<string[]> {
  if (cachedMonth !== month) {
    cachedMonth = month
    cachedPayloads = downloadExportedMonth(month).catch((error) => {
      cachedMonth = ''
      throw error
    })
  }
  const payloads = await cachedPayloads
  return payloads.filter(({ slot }) => slot >= firstSlot && slot <= lastSlot).map(({ value }) => value)
}

async function getArchivedPayments(options: FetchOptions): Promise<string[]> {
  const { fct_block_mev: blocks } = await fetchURLAutoHandleRateLimit(`${ARCHIVE_API}?slot_start_date_time_gte=${options.startTimestamp}&slot_start_date_time_lt=${options.endTimestamp}&relay_names_has=Flashbots&page_size=${ARCHIVE_PAGE_SIZE}`)
  return (blocks ?? []).map((block: any) => block.value)
}

async function getRelayPayments(options: FetchOptions, firstSlot: number, lastSlot: number): Promise<string[]> {
  const payments: string[] = []
  let cursor = lastSlot
  while (cursor >= firstSlot) {
    const page = await fetchURLAutoHandleRateLimit(`${RELAY_API}?limit=${PAGE_SIZE}&cursor=${cursor}`)
    if (!Array.isArray(page)) throw new Error('Flashbots relay API returned no payload list')
    if (!page.length) return getArchivedPayments(options)
    payments.push(...page.filter((p: any) => Number(p.slot) >= firstSlot).map((p: any) => p.value))
    cursor = Number(page[page.length - 1].slot) - 1
  }
  return payments
}

// wei paid to the proposer for each block the Flashbots relay delivered in the window
async function getProposerPayments(options: FetchOptions): Promise<string[]> {
  const firstSlot = Math.ceil((options.startTimestamp - BEACON_GENESIS) / 12)
  const lastSlot = Math.floor((options.endTimestamp - 1 - BEACON_GENESIS) / 12)
  const month = options.dateString.slice(0, 7)
  const payments = month <= LAST_EXPORT_MONTH
    ? await getExportedPayments(month, firstSlot, lastSlot)
    : await getRelayPayments(options, firstSlot, lastSlot)
  if (!payments.length) throw new Error(`No Flashbots relay payloads found for ${options.dateString}`)
  return payments
}

const fetch = async (options: FetchOptions) => {
  const dailyFees = options.createBalances()
  const payments = await getProposerPayments(options)
  payments.forEach((value) => dailyFees.addGasToken(value, METRIC.MEV_REWARDS))

  return {
    dailyFees,
    dailySupplySideRevenue: dailyFees,
    dailyRevenue: 0,
  }
}

const adapter: SimpleAdapter = {
  version: 1,
  fetch,
  chains: [CHAIN.ETHEREUM],
  start: '2022-09-15',
  doublecounted: true, // the same ETH is in Ethereum's transaction fees and in staking listings' execution-layer rewards
  methodology: {
    Fees: 'ETH paid to block proposers for the blocks delivered by the Flashbots MEV-Boost relay.',
    Revenue: 'Flashbots gets no fees share.',
    SupplySideRevenue: 'All ETH paid to block proposers for the blocks delivered by the Flashbots relay.',
  },
  breakdownMethodology: {
    Fees: {
      [METRIC.MEV_REWARDS]: 'ETH paid to block proposers for the blocks delivered by the Flashbots relay, as the value of each delivered payload in the relay data.',
    },
    SupplySideRevenue: {
      [METRIC.MEV_REWARDS]: 'All ETH paid to block proposers for the blocks delivered by the Flashbots relay, as the value of each delivered payload in the relay data.',
    },
  },
}

export default adapter;
