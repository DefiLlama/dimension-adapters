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

// Limits how much two traders' amounts can differ and how much each can trade in reverse.
const WASH_TOLERANCE = 0.01;

// Limits wash trading checks to traders with at least this many swaps per pool per day.
const WASH_MIN_SWAPS = 1;

interface Swap {
  venue: "exchange" | "dcl";
  pool_id: string | null;
  trader: string | null;
  token_in: string; // sold token
  token_out: string; // bought token
  swaps: number;
  amount_in: number; // sold amount
  amount_out: number; // bought amount
  total_fee: number | null; // fees in the sold token, as reported by concentrated-liquidity swap events; 0 for exchange-contract swaps
  protocol_fee: number | null;
  referral_fee: number | null;
}
interface QueryRow extends Partial<Swap> {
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

const poolKey = (swap: Swap) => `${swap.venue}-${swap.pool_id}`;
const traderPoolKey = (swap: Swap) => `${poolKey(swap)}-${swap.trader}`;

function getOneWayTrader(
  traderPoolKey: string,
  swaps: Swap[],
): OneWayTrader | undefined {
  if (swaps.length > 2) return;
  for (const main of swaps) {
    if (!main.amount_in || !main.amount_out) continue;
    const reverse = swaps.find((swap) => swap !== main); // their swaps the other way, if any
    if (
      reverse &&
      (reverse.token_in !== main.token_out ||
        reverse.token_out !== main.token_in)
    )
      return;
    const boughtTokenSoldBack = reverse?.amount_in ?? 0;
    const soldTokenBoughtBack = reverse?.amount_out ?? 0;
    if (
      boughtTokenSoldBack <= WASH_TOLERANCE * main.amount_out &&
      soldTokenBoughtBack <= WASH_TOLERANCE * main.amount_in
    ) {
      return {
        traderPoolKey,
        soldToken: main.token_in,
        boughtToken: main.token_out,
        soldAmount: main.amount_in - soldTokenBoughtBack,
        boughtAmount: main.amount_out - boughtTokenSoldBack,
      };
    }
  }
}

const isWithinWashTolerance = (a: number, b: number) =>
  Math.abs(a - b) <= WASH_TOLERANCE * Math.max(a, b);

// x sold what y bought and y sold what x bought, both within WASH_TOLERANCE, without a combined profit
function isWashPair(x: OneWayTrader, y: OneWayTrader): boolean {
  if (
    !isWithinWashTolerance(x.soldAmount, y.boughtAmount) ||
    !isWithinWashTolerance(y.soldAmount, x.boughtAmount)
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

function groupSwaps(
  swaps: Swap[],
  getKey: (swap: Swap) => string,
): Map<string, Swap[]> {
  const swapsByKey = new Map<string, Swap[]>();
  for (const swap of swaps) {
    const key = getKey(swap);
    const keySwaps = swapsByKey.get(key);
    if (keySwaps) keySwaps.push(swap);
    else swapsByKey.set(key, [swap]);
  }
  return swapsByKey;
}

function groupOneWayTraders(swapsByTrader: Map<string, Swap[]>): OneWayGroup[] {
  const groups = new Map<string, OneWayGroup>();
  for (const [traderPoolKey, traderSwaps] of swapsByTrader) {
    const trader = getOneWayTrader(traderPoolKey, traderSwaps);
    if (!trader) continue;
    const swapCount = traderSwaps.reduce((sum, swap) => sum + swap.swaps, 0);
    const isForward = trader.soldToken < trader.boughtToken;
    const tokens = isForward
      ? `${trader.soldToken}|${trader.boughtToken}`
      : `${trader.boughtToken}|${trader.soldToken}`;
    const groupKey = `${poolKey(traderSwaps[0])}|${swapCount}|${tokens}`;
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

// Traders who break even in every token over the day, allowing for rounding, may be wash trading.
function findRoundTripTraders(swaps: Swap[]): Set<Swap> {
  const swapsByTrader = groupSwaps(
    swaps.filter((swap) => swap.trader && swap.amount_in && swap.amount_out),
    (swap) => swap.trader!,
  );

  const roundTrips = new Set<Swap>();
  for (const traderSwaps of swapsByTrader.values()) {
    const balances = new Map<
      string,
      { net: number; roundingAllowance: number }
    >();
    const track = (
      token: string,
      change: number,
      roundingAllowance: number,
    ) => {
      const balance = balances.get(token) ?? { net: 0, roundingAllowance: 0 };
      balance.net += change;
      balance.roundingAllowance += roundingAllowance;
      balances.set(token, balance);
    };
    for (const swap of traderSwaps) {
      const coarserUnitInSold = Math.max(1, swap.amount_in / swap.amount_out);
      const coarserUnitInBought = Math.max(1, swap.amount_out / swap.amount_in);
      track(swap.token_in, -swap.amount_in, swap.swaps * coarserUnitInSold);
      track(swap.token_out, swap.amount_out, swap.swaps * coarserUnitInBought);
    }
    const isFlat = [...balances.values()].every(
      ({ net, roundingAllowance }) => Math.abs(net) <= roundingAllowance,
    );
    if (isFlat) traderSwaps.forEach((swap) => roundTrips.add(swap));
  }
  return roundTrips;
}

// Returns the swaps that are wash trading which should be excluded from volume:
// - A trader breaks even in every token, allowing for rounding.
// - Two traders in the same pool:
//   - Make the same number of swaps between the same two tokens.
//   - Trade almost entirely in opposite directions.
//   - End the day with nearly unchanged combined balances in both tokens.
//   - Make no combined profit.
function findWashTrading(swaps: Swap[]): Set<Swap> {
  const swapsByTraderPool = groupSwaps(
    swaps.filter((swap) => swap.trader),
    traderPoolKey,
  );
  const washSwaps = findRoundTripTraders(swaps);
  for (const key of findWashPairs(groupOneWayTraders(swapsByTraderPool))) {
    for (const swap of swapsByTraderPool.get(key)!) {
      washSwaps.add(swap);
    }
  }
  return washSwaps;
}

const EXPLOITS = [
  {
    fromPoolId: 7206,
    toPoolId: 8538,
    reason: "2026-04-16 margin trading exploit looped borrowed funds through the attacker's zero-fee fake-token pools",
  },
];

const isExploitSwap = (swap: Swap) =>
  swap.venue === "exchange" &&
  EXPLOITS.some(
    ({ fromPoolId, toPoolId }) =>
      Number(swap.pool_id) >= fromPoolId && Number(swap.pool_id) <= toPoolId,
  );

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
  8646: [["2026-09-22", 50]],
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
  swap: Swap,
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
  const rows: QueryRow[] = await queryDuneSql(options, sql);
  if (!rows[0]?.indexed)
    throw new Error(
      `ref-finance: (Rhea Dex) missing Dune NEAR index for ${options.dateString}`,
    );

  const swaps = rows
    .filter((row): row is QueryRow & Swap => !!row.venue)
    .filter((swap) => !isExploitSwap(swap));
  const washSwaps = findWashTrading(swaps);

  const exchangePools = new Set(
    swaps
      .filter((swap) => swap.venue === "exchange" && swap.pool_id !== null)
      .map((swap) => Number(swap.pool_id)),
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

const SWAP_FEES_TEXT =
  "Fees paid by traders on Rhea Dex swaps involving NEAR, staked NEAR, stablecoins, BTC, ETH or ZEC.";
const PROTOCOL_SHARE_TEXT = "The share of swap fees earned by Rhea Dex.";

const SWAP_FEES_BREAKDOWN_TEXT =
  "For simple, stable, rated and degen pools, swap fees are calculated by applying the pool's fee rate to the amount swapped. For concentrated-liquidity pools, swap fees are recorded directly in each swap event.";
const PROTOCOL_SHARE_BREAKDOWN_TEXT =
  "For simple, stable, rated and degen pools, Rhea Dex received 0.04% of the amount swapped out of each pool's fee until November 23, 2021. It then received 16% of swap fees until December 8, 2022. Since then, the exchange contract has determined its share of swap fees (20% as of December 2026). For concentrated-liquidity pools, the protocol fee is recorded directly in each swap event.";

const methodology = {
  Volume:
    "Total value of swaps across Rhea Dex pools on NEAR. Each swap is counted once using the value of NEAR, staked NEAR, stablecoins, BTC, ETH or ZEC. Swaps between other tokens aren't counted. Identified wash trading is excluded.",
  Fees: SWAP_FEES_TEXT,
  UserFees: SWAP_FEES_TEXT,
  Revenue: PROTOCOL_SHARE_TEXT,
  ProtocolRevenue: PROTOCOL_SHARE_TEXT,
  SupplySideRevenue:
    "Swap fees earned by liquidity providers and referral fees earned by frontends.",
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
