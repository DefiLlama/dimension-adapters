import type { FetchOptions, SimpleAdapter } from '../adapters/types';
import { CHAIN } from '../helpers/chains';
import { httpGet } from '../utils/fetchURL';

// Base production opening-proof deployment; first code at block 49217022.
// https://basescan.org/address/0xce674aa4d558637a0e09def263eac26040c20dbe#code
export const CONTRACT = '0xce674aa4d558637a0e09def263eac26040c20dbe';
export const FIRST_CODE_BLOCK = 49217022;
export const EVENT_ABI = 'event OpeningBatchRecorded(uint256 indexed batchId, bytes16 indexed lootboxId, address indexed userWallet, uint64 firstOpeningId, uint32 quantity, bytes32 batchSeed, bytes32 clientSeed, uint64 firstUserNonce, uint64 blockNumber, uint64 timestamp, bytes32 dataHash, bytes16[] rewardIds, string[] metadataURIs)';

type OpeningArgs = {
  lootboxId: string;
  dataHash: string;
  userWallet: string;
  quantity: number | bigint | string;
  firstOpeningId: number | bigint | string;
  blockNumber: number | bigint | string;
  timestamp: number | bigint | string;
  rewardIds: string[];
  metadataURIs: string[];
};
export type OpeningLog = {
  args: OpeningArgs;
  transactionHash: string;
  blockNumber: number | bigint | string;
  blockHash?: string;
  logIndex: number;
  removed?: boolean;
};
const SOURCES: Record<string, string> = {
  purchase: 'purchase', event_reward: 'event_reward', free_welcome: 'free_welcome',
  free_daily: 'free_daily', preview_pack: 'preview_pack', account_reward: 'account_reward',
  account: 'account_reward', purchase_f: 'purchase', event_f: 'event_reward',
  welcome_f: 'free_welcome', daily_f: 'free_daily', preview_f: 'preview_pack',
  account_f: 'account_reward', bot: 'bot', bot_f: 'bot',
};
const uuid = (bytes: Uint8Array) => {
  const h = Buffer.from(bytes).toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
};
const isV4 = (b: Uint8Array) => (b[6] >> 4) === 4 && (b[8] & 0xc0) === 0x80;

export function decodeReference(value: string): { environment: string; source?: string; purchaseId?: string } {
  if (!/^0x[\da-f]{64}$/i.test(value || '')) return { environment: 'unknown' };
  const bytes = Buffer.from(value.slice(2), 'hex');
  if (isV4(bytes.subarray(16))) {
    const identity = Uint8Array.from(bytes.subarray(0, 16), (x, i) => x ^ bytes[i + 16]);
    if (isV4(identity)) return { environment: 'prod', source: 'event_reward', purchaseId: uuid(identity) };
    const inverted = Uint8Array.from(identity, x => x ^ 255);
    if (isV4(inverted)) return { environment: 'dev', source: 'event_reward', purchaseId: uuid(inverted) };
  }
  // Buffer's ASCII decoder clears high bits, which could disguise invalid bytes as a known marker.
  const token = bytes.subarray(16).toString('utf8').replace(/\0+$/, '');
  const dev = token.endsWith('_dev');
  const key = dev ? token.slice(0, -4) : token;
  const source = Object.prototype.hasOwnProperty.call(SOURCES, key) ? SOURCES[key] : undefined;
  return { environment: source ? (dev ? 'dev' : 'prod') : 'unknown', source,
    purchaseId: source === 'bot' ? undefined : uuid(bytes.subarray(0, 16)) };
}

type Evidence = { source_url: string; observed_at: string; valid_from: string; valid_until: string;
  evidence_reference: string; methodology: string };
export type ApiRecord = {
  purchase_id: string; completed_at: string; source: string; quantity: number;
  category: 'free' | 'paid'; credit_spent: string; wallet: string; lootbox_id: string;
  rewards: { id: string; kind: string; value_usd: string | null; valuation_source: Evidence | null }[];
  proof: { chain_id: number; contract: string; data_hash: string; transaction_hash: string;
    log_index: number; block_number: string; block_hash: string; first_opening_id: string; chain_timestamp: string };
};
type ApiPage = {
  schema_version: number; source: string; date: string; chain_id: number; contract: string;
  snapshot_id: string; page: number; total_pages: number; total_records: number;
  time_basis: string; summary: Record<string, number | string | boolean | null>; records: ApiRecord[];
};
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
const TX = /^0x[\da-f]{64}$/i;
const WALLET = /^0x[\da-f]{40}$/i;
const FREE_SOURCES = new Set(['free_welcome', 'free_daily', 'preview_pack', 'account_reward', 'event_reward']);
function units(value: string): bigint {
  if (typeof value !== 'string' || !/^\d{1,20}(\.\d{1,6})?$/.test(value)) throw new Error('Polkastarter: invalid API amount');
  const [whole, fraction = ''] = value.split('.');
  return BigInt(whole) * 1000000n + BigInt(fraction.padEnd(6, '0'));
}
const money = (value: bigint) => `${value / 1000000n}.${String(value % 1000000n).padStart(6, '0')}`;

function activityTotals() {
  return { records: 0, all: 0, free: 0, paid: 0, spend: 0n, prizeValue: 0n, valued: 0, unvalued: 0,
    wallets: new Set<string>(), transactions: new Set<string>() };
}

function addActivity(totals: ReturnType<typeof activityTotals>, record: ApiRecord, debit: bigint,
  prizes: { value: bigint; valued: number; unvalued: number }) {
  totals.wallets.add(record.wallet.toLowerCase());
  totals.transactions.add(record.proof.transaction_hash.toLowerCase());
  totals.records++;
  totals.all += record.quantity;
  if (record.category === 'paid') { totals.paid += record.quantity; totals.spend += debit; }
  else {
    totals.free += record.quantity; totals.prizeValue += prizes.value;
    totals.valued += prizes.valued; totals.unvalued += prizes.unvalued;
  }
}

export async function loadApiRecords(get: (url: string) => Promise<unknown>, endpoint: string, date: string) {
  let first: ApiPage | undefined;
  const records: ApiRecord[] = [];
  for (let page = 1; ; page++) {
    const url = new URL(endpoint);
    url.searchParams.set('date', date);
    url.searchParams.set('page', String(page));
    if (first) url.searchParams.set('snapshot', first.snapshot_id);
    const data = await get(url.toString()) as ApiPage;
    if (!data || typeof data !== 'object' || !data.summary || typeof data.summary !== 'object' || Array.isArray(data.summary) ||
      data.schema_version !== 1 || data.source !== 'production_backend_with_base_proof_verification' ||
      data.time_basis !== 'backend_completion_utc' || data.date !== date || data.chain_id !== 8453 || !same(data.contract, CONTRACT) ||
      !/^[\da-f]{64}$/.test(data.snapshot_id) || data.page !== page || !Number.isSafeInteger(data.total_pages) ||
      data.total_pages < 1 || data.total_pages > 100 || !Number.isSafeInteger(data.total_records) || data.total_records < 0 ||
      data.total_records > 20000 || !Array.isArray(data.records) || data.records.length > 200) {
      throw new Error('Polkastarter: invalid or unavailable API snapshot');
    }
    if (first && (data.snapshot_id !== first.snapshot_id || data.total_pages !== first.total_pages ||
      data.total_records !== first.total_records || JSON.stringify(data.summary) !== JSON.stringify(first.summary))) {
      throw new Error('Polkastarter: API revision changed during pagination');
    }
    if (!first) first = data;
    records.push(...data.records);
    if (page === data.total_pages) break;
  }
  if (!first || records.length !== first.total_records) throw new Error('Polkastarter: incomplete API pagination');
  return { ...first, records };
}

export function proofBlockRanges(records: ApiRecord[], endBlock: number) {
  const blocks = [...new Set(records.map(r => Number(r.proof.block_number)))].sort((a, b) => a - b);
  const ranges: { fromBlock: number; toBlock: number }[] = [];
  for (const block of blocks) {
    if (!Number.isSafeInteger(block) || block < FIRST_CODE_BLOCK || block > endBlock) throw new Error('Polkastarter: invalid proof block');
    const previous = ranges[ranges.length - 1];
    // Group sparse proofs within bounded 50k-block windows to avoid near-per-event RPC queries.
    if (previous && block - previous.fromBlock < 50000) previous.toBlock = block;
    else ranges.push({ fromBlock: block, toBlock: block });
  }
  if (ranges.length > 100) throw new Error('Polkastarter: proof query budget exceeded');
  return ranges;
}

export function verifyApiActivity(records: ApiRecord[], logs: OpeningLog[], date: string,
  summary: ApiPage['summary'], excludedWallets: readonly string[] = [], excludedPurchaseIds: readonly string[] = []) {
  const start = Date.parse(`${date}T00:00:00Z`), end = start + 86400000;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(start) || new Date(start).toISOString().slice(0, 10) !== date) throw new Error('Polkastarter: invalid API day');
  const events = new Map(logs.filter(l => !l.removed).map(l => [`${l.transactionHash.toLowerCase()}:${l.logIndex}`, l]));
  const ids = new Set<string>(), openings = new Set<string>();
  const excluded = new Set(excludedWallets.map(w => w.toLowerCase())), excludedIds = new Set(excludedPurchaseIds.map(id => id.toLowerCase()));
  const apiTotals = activityTotals(), reportingTotals = activityTotals();
  for (const record of records) {
    const p = record.proof, completed = Date.parse(record.completed_at);
    if (!UUID.test(record.purchase_id) || !UUID.test(record.lootbox_id) || !Number.isFinite(completed) || completed < start || completed >= end ||
      !Number.isSafeInteger(record.quantity) || record.quantity < 1 || !WALLET.test(record.wallet) || p.chain_id !== 8453 || !same(p.contract, CONTRACT) ||
      !TX.test(p.transaction_hash) || !TX.test(p.block_hash) || !Number.isSafeInteger(p.log_index) || p.log_index < 0) throw new Error('Polkastarter: invalid API opening');
    const purchaseId = record.purchase_id.toLowerCase();
    if (ids.has(purchaseId)) throw new Error('Polkastarter: duplicate API purchase');
    ids.add(purchaseId);
    const event = events.get(`${p.transaction_hash.toLowerCase()}:${p.log_index}`);
    if (!event?.args || !event.blockHash) throw new Error('Polkastarter: API opening has no canonical contract proof');
    const a = event.args, reference = decodeReference(a.dataHash);
    if (!same(event.blockHash, p.block_hash) || BigInt(event.blockNumber) !== BigInt(p.block_number) ||
      BigInt(a.blockNumber) !== BigInt(event.blockNumber) || !same(a.dataHash, p.data_hash)) {
      throw new Error('Polkastarter: API/contract opening mismatch');
    }
    // Exclude markers from the actual contract event, never just the API's label.
    // These markers are also excluded by the API's published summary rules.
    if (reference.environment === 'dev' || reference.source === 'bot') continue;
    if (reference.environment !== 'prod' || reference.source !== record.source ||
      reference.purchaseId !== purchaseId || !same(a.userWallet, record.wallet) ||
      !same(a.lootboxId, '0x' + record.lootbox_id.replace(/-/g, '')) || Number(a.quantity) !== record.quantity ||
      BigInt(a.firstOpeningId) !== BigInt(p.first_opening_id) || Number(a.timestamp) * 1000 !== Date.parse(p.chain_timestamp) ||
      Date.parse(p.chain_timestamp) > completed) {
      throw new Error('Polkastarter: API/contract opening mismatch');
    }
    const actual = a.rewardIds.map(id => id.toLowerCase()).sort();
    const expected = record.rewards.map(r => {
      if (!UUID.test(r.id) || !['game', 'fragment'].includes(r.kind)) throw new Error('Polkastarter: invalid reward');
      return '0x' + r.id.replace(/-/g, '').toLowerCase();
    }).sort();
    if (actual.length !== record.quantity || a.metadataURIs.length !== record.quantity ||
      new Set(actual).size !== actual.length || JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error('Polkastarter: reward proof mismatch');
    const debit = units(record.credit_spent);
    if (record.category !== (debit === 0n ? 'free' : 'paid') || (FREE_SOURCES.has(record.source) && debit > 0n)) throw new Error('Polkastarter: inconsistent API payment');
    for (let offset = 0; offset < record.quantity; offset++) {
      const id = (BigInt(a.firstOpeningId) + BigInt(offset)).toString();
      if (openings.has(id)) throw new Error('Polkastarter: overlapping proof opening IDs');
      openings.add(id);
    }
    const prizes = { value: 0n, valued: 0, unvalued: 0 };
    if (record.category === 'free') {
      for (const reward of record.rewards) {
        if (reward.value_usd === null) { prizes.unvalued++; continue; }
        const evidence = reward.valuation_source;
        if (!evidence || !/^https?:\/\//.test(evidence.source_url) || !evidence.evidence_reference || !evidence.methodology ||
          !(Date.parse(evidence.observed_at) <= Date.parse(evidence.valid_from) && Date.parse(evidence.valid_from) <= completed && completed < Date.parse(evidence.valid_until))) {
          throw new Error('Polkastarter: unsupported historical prize valuation');
        }
        prizes.value += units(reward.value_usd); prizes.valued++;
      }
    }
    // Reconcile the API using its publication rules, before stricter reporting overrides.
    addActivity(apiTotals, record, debit, prizes);
    if (!excluded.has(record.wallet.toLowerCase()) && !excludedIds.has(purchaseId)) {
      addActivity(reportingTotals, record, debit, prizes);
    }
  }
  if (summary.all_completed_openings !== apiTotals.all || summary.free_openings !== apiTotals.free || summary.paid_openings !== apiTotals.paid ||
    summary.unique_opening_wallets !== apiTotals.wallets.size || summary.opening_transactions !== apiTotals.transactions.size ||
    summary.paid_spend_credits !== money(apiTotals.spend) || summary.free_prizes_valued !== apiTotals.valued || summary.free_prizes_unvalued !== apiTotals.unvalued ||
    summary.free_prize_value_usd !== (apiTotals.valued ? money(apiTotals.prizeValue) : null) ||
    summary.completed_purchase_records !== apiTotals.records || summary.proof_matched_openings !== apiTotals.all ||
    summary.database_only_openings !== 0 || summary.free_prize_valuation_complete !== (apiTotals.unvalued === 0)) throw new Error('Polkastarter: API aggregate mismatch');
  const { wallets, transactions, all, free, paid, spend, prizeValue, valued, unvalued } = reportingTotals;
  return { dailyActiveUsers: wallets.size, dailyTransactionsCount: transactions.size,
    allCompletedOpenings: all, freeOpenings: free, paidOpenings: paid,
    paidSpendCredits: money(spend), freePrizeValueUsd: valued ? money(prizeValue) : null,
    freePrizesValued: valued, freePrizesUnvalued: unvalued };
}

const API = 'https://prod-api.polkastarter.com/api/defillama/activity/';

// Optional overrides for known tests made with production markers.
// Dev and bot dataHash markers are excluded automatically; no wallet list is needed for them.
const EXCLUDED_WALLETS: readonly string[] = [];
const EXCLUDED_PURCHASE_IDS: readonly string[] = [];

const fetch = async (options: FetchOptions) => {
  const { fromTimestamp, toTimestamp } = options;
  // Runner timestamps are inclusive. Published revisions cover a complete UTC day.
  if (!Number.isSafeInteger(fromTimestamp) || !Number.isSafeInteger(toTimestamp) ||
    fromTimestamp % 86400 !== 0 || toTimestamp - fromTimestamp + 1 !== 86400) {
    throw new Error('Polkastarter: only complete UTC day windows are published');
  }
  const date = new Date(fromTimestamp * 1000).toISOString().slice(0, 10);
  const data = await loadApiRecords(httpGet, API, date);
  const logs: OpeningLog[] = [];
  for (const range of proofBlockRanges(data.records, await options.getToBlock())) {
    logs.push(...await options.getLogs({ target: CONTRACT, eventAbi: EVENT_ABI,
      ...range, entireLog: true, onlyArgs: false, parseLog: true }) as OpeningLog[]);
  }
  const result = verifyApiActivity(data.records, logs, date, data.summary,
    EXCLUDED_WALLETS, EXCLUDED_PURCHASE_IDS);
  // Other counts accompany the sample. Do not disguise openings/prize values as fees or trading volume.
  return { dailyActiveUsers: result.dailyActiveUsers, dailyTransactionsCount: result.dailyTransactionsCount };
};

const adapter: SimpleAdapter = {
  version: 2,
  // Only completed UTC-day snapshots are published; daily wallet uniques cannot be summed hourly.
  pullHourly: false,
  chains: [CHAIN.BASE],
  // The API series begins here; the older contract deployment is not claimed as API coverage.
  start: '2026-11-23',
  fetch,
  methodology: 'Active users are distinct wallets with completed, delivered backend openings for the UTC completion day, independently matched to Base events. Transactions are distinct proof transactions for those records; proofs may predate completion. Dev/bot markers and reviewed test overrides are excluded. API payment/delivery fields are off-chain assertions; event identity, quantity, wallet and reward IDs are checked on-chain. Missing days, incomplete pages, unmatched proofs and aggregate mismatches fail rather than return zero.',
};

export default adapter;
