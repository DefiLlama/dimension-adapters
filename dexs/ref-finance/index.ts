import {
  Dependencies,
  FetchOptions,
  SimpleAdapter,
} from "../../adapters/types";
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

interface IRow {
  venue: "exchange" | "dcl";
  pool_id: string | null;
  token_in: string; // sold token
  token_out: string; // bought token
  amount_in: number; // sold amount
  amount_out: number; // bought amount
  total_fee: number | null; // fees in the sold token, as reported by concentrated-liquidity swap events; 0 for exchange-contract rows
  protocol_fee: number | null;
  referral_fee: number | null;
}
interface Row extends Partial<IRow> {
  indexed: boolean;
}

// Each exchange-contract pool's fee rate and the protocol's part of it, both in bps of the amount sold
async function getFeeRatesByPool(poolIds: number[]) {
  const { admin_fee_bps } = await nearView(EXCHANGE, "metadata");
  const pools = poolIds.length
    ? await nearView(EXCHANGE, "get_pool_by_ids", { pool_ids: poolIds })
    : [];
  if (pools.length !== poolIds.length) {
    throw new Error(`ref-finance: (Rhea Dex) could not fetch required pools`);
  }
  return new Map(
    poolIds.map((id, index) => {
      const feeBps: number = pools[index].total_fee;
      const protocolFeeBps = (feeBps * admin_fee_bps) / BPS;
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

const fetch = async (options: FetchOptions) => {
  const sql = getSqlFromFile("helpers/queries/ref-finance.sql", {
    day: options.dateString,
  });
  const rows: Row[] = await queryDuneSql(options, sql);
  if (!rows[0]?.indexed)
    throw new Error(
      `ref-finance: (Rhea Dex) missing Dune NEAR index for ${options.dateString}`,
    );

  const swaps = rows.filter((row): row is Row & IRow => !!row.venue);

  const exchangePools = new Set(
    swaps
      .filter((row) => row.venue === "exchange" && row.pool_id !== null)
      .map((row) => Number(row.pool_id)),
  );
  const feeRatesByPool = await getFeeRatesByPool([...exchangePools]);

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

    // the sold token if its price is trusted, else the bought token, else this swap isn't trusted
    const countedToken = [soldToken, boughtToken].find((token) =>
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

    dailyVolume.add(countedToken, soldAmount * soldToCountedFactor);
    if (fees) {
      dailyFees.add(countedToken, fees * soldToCountedFactor, METRIC.SWAP_FEES);
      dailyRevenue.add(
        countedToken,
        protocolFees * soldToCountedFactor,
        SWAP_FEES_TO_PROTOCOL,
      );
      dailySupplySideRevenue.add(
        countedToken,
        (fees - protocolFees - referralFees) * soldToCountedFactor,
        SWAP_FEES_TO_LPS,
      );
    }
    if (referralFees) {
      dailySupplySideRevenue.add(
        countedToken,
        referralFees * soldToCountedFactor,
        SWAP_FEES_TO_REFERRERS,
      );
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
  "For simple, stable, rated and degen pools, the exchange contract determines Rhea Dex's share of swap fees (20% as of December 2026). For concentrated-liquidity pools, the protocol fee is recorded directly in each swap event.";

const methodology = {
  Volume:
    "Total value of swaps across Rhea Dex pools on NEAR. Each swap is counted once using the value of NEAR, staked NEAR, stablecoins, BTC, ETH or ZEC.",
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
