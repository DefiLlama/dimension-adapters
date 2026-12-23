import {
  Dependencies,
  FetchOptions,
  SimpleAdapter,
} from "../../adapters/types";
import ADDRESSES from "../../helpers/coreAssets.json";
import { CHAIN } from "../../helpers/chains";
import { getSqlFromFile, queryDuneSql } from "../../helpers/dune";
import { METRIC } from "../../helpers/metrics";
import { nearView } from "../../helpers/near";

// Rhea Dex (formerly Ref Finance) on NEAR
// https://github.com/rhea-finance/cross-chain-sdk/blob/main/src/config/config.ts
const EXCHANGE = "v2.ref-finance.near";

const SWAP_FEES_TO_PROTOCOL = "Swap Fees To Protocol";
const SWAP_FEES_TO_LPS = "Swap Fees To LPs";
const SWAP_FEES_TO_REFERRERS = "Swap Fees To Referrers";

const BPS = 10_000; // basis points in 100%

const TRUSTED_PRICE_TOKEN_IDS = new Set([
  "wrap.near", // wNEAR
  "meta-pool.near", // stNEAR (Meta Pool)
  "linear-protocol.near", // LiNEAR
  "17208628f84f5d6ad33f0da3bbbeb27ffcb398eac501a31bd6ad2011e36133a1", // USDC (native, Circle)
  "usdt.tether-token.near", // USDT (native, Tether)
  "a0b86991c6218b36c1d19d4a2e9eb0ce3606eb48.factory.bridge.near", // USDC.e (Rainbow Bridge)
  "dac17f958d2ee523a2206206994597c13d831ec7.factory.bridge.near", // USDT.e (Rainbow Bridge)
  "6b175474e89094c44da98b954eedeac495271d0f.factory.bridge.near", // DAI (Rainbow Bridge)
  "2260fac5e5542a773aa44fbcfedf7c193bc2c599.factory.bridge.near", // WBTC (Rainbow Bridge)
  "nbtc.bridge.near", // nBTC (Omni Bridge)
  "aurora", // ETH (Rainbow Bridge; the token account is named `aurora`)
  "c02aaa39b223fe8d0a0e5c4f27ead9083c756cc2.factory.bridge.near", // WETH (Rainbow Bridge)
  "zec.omft.near", // ZEC (NEAR Intents)
]);

// Two traders might be wash trading if they trade in opposite directions in the same pool and together end the day
// close to where they started in both tokens, without a profit. This tolerance limits how much their amounts can
// differ and how much each trader can trade in the opposite direction.
const WASH_TOLERANCE = 0.01;

// Only check traders with at least this many swaps in the same pool on the same day. The SQL groups all other swaps by
// pool without identifying individual traders. We don't exclude traders who round-trip on their own, as market makers
// can look the same.
const WASH_MIN_SWAPS = 2;

interface IRow {
  venue: "exchange" | "dcl";
  pool_id: string | null;
  trader: string | null;
  token_in: string; // sold token
  token_out: string; // bought token
  swaps: number;
  amount_in: number; // sold amount
  amount_out: number; // bought amount
  total_fee: number | null; // fees in the sold token, as reported by concentrated-liquidity swap events; 0 for exchange-contract rows
  protocol_fee: number | null;
  referral_fee: number | null;
}
interface Row extends Partial<IRow> {
  indexed: boolean;
}

// A trader that traded a pool one way: net of any small trades the other way, they sold `soldAmount` of `soldToken`
// for `boughtAmount` of `boughtToken`, in raw units
type OneWayTrader = {
  traderPoolKey: string;
  soldToken: string;
  boughtToken: string;
  soldAmount: number;
  boughtAmount: number;
};
// One-way traders with the same pool, number of swaps and two tokens.
type OneWayGroup = { forward: OneWayTrader[]; reverse: OneWayTrader[] };

const poolKey = (row: IRow) => `${row.venue}-${row.pool_id}`;
const traderPoolKey = (row: IRow) => `${poolKey(row)}-${row.trader}`;

function getOneWayTrader(
  traderPoolKey: string,
  rows: IRow[],
): OneWayTrader | undefined {
  if (rows.length > 2) return;
  for (const main of rows) {
    if (!main.amount_in || !main.amount_out) continue;
    const reverse = rows.find((row) => row !== main); // their swaps the other way, if any
    if (
      reverse &&
      (reverse.token_in !== main.token_out ||
        reverse.token_out !== main.token_in)
    )
      return;
    const reverseSold = reverse?.amount_in ?? 0; // of the token the main swaps bought
    const reverseBought = reverse?.amount_out ?? 0; // of the token the main swaps sold
    if (
      reverseSold <= WASH_TOLERANCE * main.amount_out &&
      reverseBought <= WASH_TOLERANCE * main.amount_in
    ) {
      return {
        traderPoolKey,
        soldToken: main.token_in,
        boughtToken: main.token_out,
        soldAmount: main.amount_in - reverseBought,
        boughtAmount: main.amount_out - reverseSold,
      };
    }
  }
}

const withinTolerance = (a: number, b: number, tolerance: number) => {
  return Math.abs(a - b) <= tolerance * Math.max(a, b);
};

// x sold what y bought and y sold what x bought, both within WASH_TOLERANCE, without a combined profit
function isWashPair(x: OneWayTrader, y: OneWayTrader): boolean {
  if (
    !withinTolerance(x.soldAmount, y.boughtAmount, WASH_TOLERANCE) ||
    !withinTolerance(y.soldAmount, x.boughtAmount, WASH_TOLERANCE)
  ) {
    return false;
  }

  // the pair's profit in x's sold token, valuing the other token at the pair's own exchange rate
  const netSoldToken = y.boughtAmount - x.soldAmount;
  const netBoughtToken = x.boughtAmount - y.soldAmount;
  const rate =
    (x.soldAmount + y.boughtAmount) / (y.soldAmount + x.boughtAmount);
  return netSoldToken + netBoughtToken * rate <= 0;
}

function groupRowsByTrader(rows: IRow[]): Map<string, IRow[]> {
  const rowsByTrader = new Map<string, IRow[]>();
  for (const row of rows) {
    if (!row.trader) continue;
    const key = traderPoolKey(row);
    const traderRows = rowsByTrader.get(key);
    if (traderRows) traderRows.push(row);
    else rowsByTrader.set(key, [row]);
  }
  return rowsByTrader;
}

function groupOneWayTraders(rowsByTrader: Map<string, IRow[]>): OneWayGroup[] {
  const groups = new Map<string, OneWayGroup>();
  for (const [traderPoolKey, traderRows] of rowsByTrader) {
    const trader = getOneWayTrader(traderPoolKey, traderRows);
    if (!trader) continue;
    const swaps = traderRows.reduce((sum, row) => sum + row.swaps, 0);
    const isForward = trader.soldToken < trader.boughtToken;
    const tokens = isForward
      ? `${trader.soldToken}|${trader.boughtToken}`
      : `${trader.boughtToken}|${trader.soldToken}`;
    const groupKey = `${poolKey(traderRows[0])}|${swaps}|${tokens}`;
    let group = groups.get(groupKey);
    if (!group) {
      group = { forward: [], reverse: [] };
      groups.set(groupKey, group);
    }
    (isForward ? group.forward : group.reverse).push(trader);
  }
  return [...groups.values()];
}

function findWashPairs(groups: OneWayGroup[]): Set<string> {
  const wash = new Set<string>();
  for (const { forward, reverse } of groups) {
    for (const x of forward) {
      for (const y of reverse) {
        if (isWashPair(x, y)) {
          wash.add(x.traderPoolKey);
          wash.add(y.traderPoolKey);
        }
      }
    }
  }
  return wash;
}

// Returns the swap rows that are wash trading which should be excluded from volume
// Two traders are considered wash trading when they:
// - traded the same two tokens in the same pool, with the same number of swaps
// - each traded one way (any trades the other way under WASH_TOLERANCE), in opposite directions
// - together ended within WASH_TOLERANCE of where they started in both tokens
// - made no combined profit
function findWashTrading(rows: IRow[]): Set<IRow> {
  const rowsByTrader = groupRowsByTrader(rows);
  const groups = groupOneWayTraders(rowsByTrader);
  const wash = findWashPairs(groups);
  return new Set(rows.filter((row) => wash.has(traderPoolKey(row))));
}

// Fee rate history on the exchange contract
const FEE_BPS_BEFORE_CHANGE: {
  [poolId: number]: [changeDay: string, bpsBefore: number][];
} = {
  1910: [["2025-08-01", 5]],
  4179: [["2023-11-18", 5]],
  4513: [["2025-03-20", 2]],
  5515: [
    ["2024-12-28", 30],
    ["2025-01-16", 20],
  ],
  5516: [["2025-03-30", 5]],
  6416: [["2025-05-27", 2]],
  6498: [
    ["2025-09-23", 30],
    ["2025-09-24", 60],
    ["2025-09-26", 50],
    ["2025-10-28", 40],
  ],
  6501: [
    ["2025-09-23", 30],
    ["2025-09-24", 60],
    ["2025-09-26", 50],
    ["2025-10-28", 40],
  ],
};

// Fee rate history on the protocol
const V1_4_0_DAY = "2021-11-24";
const PROTOCOL_FEE_BPS_BEFORE_V1_4_0 = 4; // bps of the amount sold, like a pool's fee rate
const V1_7_0_DAY = "2022-12-09";
const PROTOCOL_SHARE_BPS_BEFORE_V1_7_0 = 1600; // bps of the fee, like admin_fee_bps

// The fee rate (bps) a pool charged on the given day
function getFeeBpsOnDay(poolId: number, currentBps: number, day: string) {
  const change = FEE_BPS_BEFORE_CHANGE[poolId]?.find(
    ([changeDay]) => day < changeDay,
  );
  return change ? change[1] : currentBps;
}

// Each exchange-contract pool's fee rate and the protocol's part of it on the given day, both in bps of the amount sold
async function getFeeRatesByPool(poolIds: number[], day: string) {
  const { admin_fee_bps } = await nearView(EXCHANGE, "metadata");
  const pools = poolIds.length
    ? await nearView(EXCHANGE, "get_pool_by_ids", { pool_ids: poolIds })
    : [];
  if (pools.length !== poolIds.length) {
    throw new Error(`ref-finance: (Rhea Dex) could not fetch required pools`);
  }
  const protocolShareBps =
    day < V1_7_0_DAY ? PROTOCOL_SHARE_BPS_BEFORE_V1_7_0 : admin_fee_bps;
  return new Map(
    poolIds.map((id, index) => {
      const feeBps = getFeeBpsOnDay(id, pools[index].total_fee, day);
      const protocolFeeBps =
        day < V1_4_0_DAY
          ? PROTOCOL_FEE_BPS_BEFORE_V1_4_0
          : (feeBps * protocolShareBps) / BPS;
      return [id, { feeBps, protocolFeeBps }];
    }),
  );
}

function getSwapFees(
  swap: IRow,
  feeRatesByPool: Awaited<ReturnType<typeof getFeeRatesByPool>>,
) {
  if (swap.venue === "exchange") {
    const feeRates =
      swap.pool_id === null
        ? undefined
        : feeRatesByPool.get(Number(swap.pool_id));
    return {
      fees: (swap.amount_in * (feeRates?.feeBps ?? 0)) / BPS,
      protocolFees: (swap.amount_in * (feeRates?.protocolFeeBps ?? 0)) / BPS,
      referralFees: 0,
    };
  }
  return {
    fees: Number(swap.total_fee),
    protocolFees: Number(swap.protocol_fee),
    referralFees: Number(swap.referral_fee),
  };
}

// DefiLlama is missing historical prices for wNEAR before October 2021 and Rainbow Bridge tokens before 2023 under
// their NEAR ids, so these use the underlying asset's price. Bridged tokens keep their original decimals.
function getPricing(token: string): {
  priceKey: string;
  rawToPricedFactor: number;
} {
  if (token === "wrap.near") {
    // CoinGecko prices whole tokens
    return {
      priceKey: "coingecko:near",
      rawToPricedFactor: 1e-24,
    };
  }
  if (token === "aurora") {
    // The `aurora` contract represents ETH bridged from Ethereum.
    return {
      priceKey: `ethereum:${ADDRESSES.ethereum.WETH}`,
      rawToPricedFactor: 1,
    };
  }
  if (token.endsWith(".factory.bridge.near")) {
    return {
      priceKey: `ethereum:0x${token.split(".")[0]}`,
      rawToPricedFactor: 1,
    };
  }
  return { priceKey: `near:${token}`, rawToPricedFactor: 1 };
}

const fetch = async (options: FetchOptions) => {
  const sql = getSqlFromFile("helpers/queries/ref-finance.sql", {
    day: options.dateString,
    min_swaps: WASH_MIN_SWAPS,
  });
  const rows: Row[] = await queryDuneSql(options, sql);
  if (!rows[0]?.indexed)
    throw new Error(
      `ref-finance: (Rhea Dex) missing Dune NEAR index for ${options.dateString}`,
    );

  const swaps = rows.filter((row): row is Row & IRow => !!row.venue);
  const washSwaps = findWashTrading(swaps);

  const exchangePools = new Set(
    swaps
      .filter((row) => row.venue === "exchange" && row.pool_id !== null)
      .map((row) => Number(row.pool_id)),
  );
  const feeRatesByPool = await getFeeRatesByPool(
    [...exchangePools],
    options.dateString,
  );

  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();
  for (const swap of swaps) {
    const {
      token_in: soldToken,
      token_out: boughtToken,
      amount_in: soldAmount,
      amount_out: boughtAmount,
    } = swap;

    // wNEAR if either side is wNEAR (the trusted token with the longest price history), else the sold token if
    // its price is trusted, else the bought token, else this swap isn't trusted
    const countedToken = [soldToken, boughtToken].includes("wrap.near")
      ? "wrap.near"
      : [soldToken, boughtToken].find((token) =>
          TRUSTED_PRICE_TOKEN_IDS.has(token),
        );
    if (!countedToken || !soldAmount) {
      continue;
    }

    const { fees, protocolFees, referralFees } = getSwapFees(
      swap,
      feeRatesByPool,
    );

    const soldToCountedFactor =
      countedToken === soldToken ? 1 : boughtAmount / (soldAmount - fees);
    const { priceKey, rawToPricedFactor } = getPricing(countedToken);
    const soldToPricedFactor = soldToCountedFactor * rawToPricedFactor;

    if (!washSwaps.has(swap)) {
      dailyVolume.add(priceKey, soldAmount * soldToPricedFactor, {
        skipChain: true,
      });
    }
    if (fees) {
      dailyFees.add(priceKey, fees * soldToPricedFactor, {
        skipChain: true,
        label: METRIC.SWAP_FEES,
      });
      dailyRevenue.add(priceKey, protocolFees * soldToPricedFactor, {
        skipChain: true,
        label: SWAP_FEES_TO_PROTOCOL,
      });
      dailySupplySideRevenue.add(
        priceKey,
        (fees - protocolFees - referralFees) * soldToPricedFactor,
        { skipChain: true, label: SWAP_FEES_TO_LPS },
      );
    }
    if (referralFees) {
      dailySupplySideRevenue.add(priceKey, referralFees * soldToPricedFactor, {
        skipChain: true,
        label: SWAP_FEES_TO_REFERRERS,
      });
    }
  }

  return {
    dailyVolume,
    dailyFees,
    dailyUserFees: dailyFees.clone(),
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue.clone(),
    dailySupplySideRevenue,
  };
};

const SWAP_FEES_TEXT = "Fees paid by traders when swapping tokens on Rhea Dex.";
const PROTOCOL_SHARE_TEXT = "The share of swap fees earned by Rhea Dex.";

const SWAP_FEES_BREAKDOWN_TEXT =
  "For simple, stable, rated and degen pools, swap fees are calculated by applying the pool's fee rate to the amount swapped. For concentrated-liquidity pools, swap fees are recorded directly in each swap event.";
const PROTOCOL_SHARE_BREAKDOWN_TEXT =
  "For simple, stable, rated and degen pools, Rhea Dex charged an additional 0.04% of the amount swapped on top of the pool fee until November 23, 2021. It then received 16% of swap fees until December 8, 2022. Since then, the exchange contract has determined its share of swap fees (20% as of December 2026). For concentrated-liquidity pools, the protocol fee is recorded directly in each swap event.";

const methodology = {
  Volume:
    "Total value of swaps across Rhea Dex pools on NEAR. Each swap is counted once using the value of NEAR, staked NEAR, stablecoins, BTC, ETH or ZEC. Identified wash trading is excluded.",
  Fees: SWAP_FEES_TEXT,
  UserFees: SWAP_FEES_TEXT,
  Revenue: PROTOCOL_SHARE_TEXT,
  ProtocolRevenue: PROTOCOL_SHARE_TEXT,
  SupplySideRevenue:
    "Swap fees earned by liquidity providers and referral fees earned by front-ends.",
};

const breakdownMethodology = {
  Fees: { [METRIC.SWAP_FEES]: SWAP_FEES_BREAKDOWN_TEXT },
  UserFees: { [METRIC.SWAP_FEES]: SWAP_FEES_BREAKDOWN_TEXT },
  Revenue: { [SWAP_FEES_TO_PROTOCOL]: PROTOCOL_SHARE_BREAKDOWN_TEXT },
  ProtocolRevenue: { [SWAP_FEES_TO_PROTOCOL]: PROTOCOL_SHARE_BREAKDOWN_TEXT },
  SupplySideRevenue: {
    [SWAP_FEES_TO_LPS]:
      "Swap fees retained by liquidity providers after the protocol takes its share.",
    [SWAP_FEES_TO_REFERRERS]:
      "Referral fees paid to frontends that direct trades to concentrated-liquidity pools.",
  },
};

const adapter: SimpleAdapter = {
  version: 1,
  fetch,
  chains: [CHAIN.NEAR],
  start: "2021-08-22",
  dependencies: [Dependencies.DUNE],
  methodology,
  breakdownMethodology,
};

export default adapter;
