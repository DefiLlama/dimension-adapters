import { FetchOptions } from "../../adapters/types";
import { getCheckpointBeforeWindow, graphqlCall } from "../../helpers/sui";
import { FLUID_METRICS } from "./config";

// Fluid on Sui keeps every token in the Liquidity layer as one TokenReserve<T> object, the same model as the EVM
// Liquidity contract (lending fTokens and vaults supply and borrow through it). Same package the TVL adapter reads.
// https://suiscan.xyz/mainnet/object/0x03dbce0f4cbd6325ca81414cc63a82f35e32bb941610b9120fab0997bc70daa3
const LIQUIDITY_PACKAGE = "0x03dbce0f4cbd6325ca81414cc63a82f35e32bb941610b9120fab0997bc70daa3";
const TOKEN_RESERVE = `${LIQUIDITY_PACKAGE}::reserve::TokenReserve`;
const LOG_OPERATE = `${LIQUIDITY_PACKAGE}::events::LogOperate`;

const EXCHANGE_PRICES_PRECISION = 10n ** 12n;
const FOUR_DECIMALS = 10_000n; // borrow_rate and fee are in 1e4 (177 = 1.77%, 1000 = 10%)
const SECONDS_PER_YEAR = 365n * 24n * 60n * 60n;

const toBigInt = (v: any): bigint => BigInt(typeof v === "object" && v !== null ? (v.pos0 ?? v.value ?? v.fields?.value) : v);
const coinTypeOf = (repr: string) => repr.slice(repr.indexOf("<") + 1, -1);
const withPrefix = (coinType: string) => (coinType.startsWith("0x") ? coinType : `0x${coinType}`);

const getReserveIds = async (): Promise<{ address: string; coinType: string }[]> => {
  const reserves: { address: string; coinType: string }[] = [];
  let after: string | null = null;
  while (true) {
    const { objects }: any = await graphqlCall(`query ($after: String) {
      objects(first: 50, after: $after, filter: { type: "${TOKEN_RESERVE}" }) {
        pageInfo { hasNextPage endCursor }
        nodes { address asMoveObject { contents { type { repr } } } }
      }
    }`, { after });
    for (const node of objects.nodes) reserves.push({ address: node.address, coinType: coinTypeOf(node.asMoveObject.contents.type.repr) });
    if (!objects.pageInfo.hasNextPage) break;
    after = objects.pageInfo.endCursor;
  }
  return reserves;
};

// Debt owed to the reserve at the checkpoint's time. The stored borrow exchange price is as of last_update_timestamp,
// so it is carried forward at the stored borrow_rate the way the Liquidity layer does on its next update.
const getDebtAt = async (reserve: string, checkpoint: { sequenceNumber: number; timestamp: number }) => {
  const { object } = await graphqlCall(`{ object(address: "${reserve}", atCheckpoint: ${checkpoint.sequenceNumber}) { asMoveObject { contents { json } } } }`);
  const json = object?.asMoveObject?.contents?.json;
  if (!json) return { debt: 0n, fee: 0n }; // the reserve did not exist yet
  const timestamp = BigInt(Math.floor(checkpoint.timestamp > 1e12 ? checkpoint.timestamp / 1000 : checkpoint.timestamp));
  const lastUpdate = toBigInt(json.last_update_timestamp);
  const elapsed = timestamp > lastUpdate ? timestamp - lastUpdate : 0n;
  const storedPrice = toBigInt(json.borrow_exchange_price);
  const price = storedPrice + (storedPrice * toBigInt(json.borrow_rate) * elapsed) / (SECONDS_PER_YEAR * FOUR_DECIMALS);
  const debt = (toBigInt(json.total_borrow_with_interest) * price) / EXCHANGE_PRICES_PRECISION + toBigInt(json.total_borrow_interest_free);
  return { debt, fee: toBigInt(json.fee) };
};

// Net amount borrowed (borrows minus paybacks) per token between the two checkpoints, from the Liquidity layer's LogOperate.
const getNetBorrows = async (from: number, to: number) => {
  const netBorrows: Record<string, bigint> = {};
  let after: string | null = null;
  while (true) {
    const { events }: any = await graphqlCall(`query ($after: String) {
      events(first: 50, after: $after, filter: { type: "${LOG_OPERATE}", afterCheckpoint: ${from}, beforeCheckpoint: ${to + 1} }) {
        pageInfo { hasNextPage endCursor }
        nodes { contents { json } }
      }
    }`, { after });
    for (const { contents: { json } } of events.nodes) {
      const token = withPrefix(json.token);
      const amount = BigInt(json.borrow_amount);
      netBorrows[token] = (netBorrows[token] ?? 0n) + (json.borrow_is_negative ? -amount : amount);
    }
    if (!events.pageInfo.hasNextPage) break;
    after = events.pageInfo.endCursor;
  }
  return netBorrows;
};

// Borrow interest is the growth in debt across the day that borrows and paybacks do not explain, per reserve,
// the same reconciliation fees.ts does per vault on EVM. The reserve's `fee` is the share of that interest kept
// by the protocol: supply exchange prices grow by borrow interest x utilization x (1 - fee).
export const fetchSui = async (options: FetchOptions) => {
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  const [fromCheckpoint, toCheckpoint] = await Promise.all([
    getCheckpointBeforeWindow(options.startTimestamp),
    getCheckpointBeforeWindow(options.endTimestamp),
  ]);
  const [reserves, netBorrows] = await Promise.all([
    getReserveIds(),
    getNetBorrows(fromCheckpoint.sequenceNumber, toCheckpoint.sequenceNumber),
  ]);

  for (const { address, coinType } of reserves) {
    const [start, end] = await Promise.all([getDebtAt(address, fromCheckpoint), getDebtAt(address, toCheckpoint)]);
    const interest = end.debt - start.debt - (netBorrows[withPrefix(coinType)] ?? 0n);
    if (interest <= 0n) continue;
    const revenue = (interest * end.fee) / FOUR_DECIMALS;
    dailyFees.add(coinType, interest, FLUID_METRICS.BorrowInterest);
    dailyRevenue.add(coinType, revenue, FLUID_METRICS.BorrowInterestToTreasury);
    dailySupplySideRevenue.add(coinType, interest - revenue, FLUID_METRICS.BorrowInterestToLenders);
  }

  return {
    dailyFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue,
    dailySupplySideRevenue,
    dailyHoldersRevenue: 0,
  };
};
