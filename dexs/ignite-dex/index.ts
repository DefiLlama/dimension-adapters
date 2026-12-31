import { Balances } from "@defillama/sdk";
import { FetchOptions, FetchResult, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";
import fetchURL from "../../utils/fetchURL";

// Ignite matches orders on an off-chain central limit order book; traders' assets sit in
// custody vaults on Ethereum, Base, BNB Chain, Solana and Lithosphere. Fills are not
// emitted on-chain, so volume and fees come from Ignite's public market-data API, which
// sums the fills of any window of up to 24 hours (start inclusive, end exclusive).
// Docs: https://ignite.trade/api-docs (OpenAPI: https://ignite.trade/ignite-market-data-openapi.json)
const DAILY_URL = "https://api.ignite.trade/v1/market-data/daily";

type PairTotals = {
  ticker_id: string;
  quote_currency: string;
  volume_usd: string;
  fees_usd: string;
  lp_fees_usd: string;
  protocol_fees_usd: string;
};

type WindowTotals = {
  start_time: number;
  end_time: number;
  volume_usd: string;
  fees_usd: string;
  lp_fees_usd: string;
  protocol_fees_usd: string;
  pairs: PairTotals[];
};

const DOLLAR_QUOTES = new Set(["USDC", "USDT"]);
const QUOTE_COINGECKO_IDS: Record<string, string> = {
  LAX: "lithosphere-algorithmic",
};

const addQuoteAmount = (balances: Balances, quote: string, amount: number, label?: string) => {
  if (DOLLAR_QUOTES.has(quote)) balances.addUSDValue(amount, label);
  else if (QUOTE_COINGECKO_IDS[quote]) balances.addCGToken(QUOTE_COINGECKO_IDS[quote], amount, label);
  else throw new Error(`ignite-dex: no valuation for quote currency ${quote}`);
};

const fetch = async (options: FetchOptions): Promise<FetchResult> => {
  const data: WindowTotals = await fetchURL(
    `${DAILY_URL}?start_time=${options.startTimestamp}&end_time=${options.endTimestamp}`
  );
  if (data?.start_time !== options.startTimestamp || data?.end_time !== options.endTimestamp)
    throw new Error("ignite-dex: API returned a different window than requested");

  const totals = [data.volume_usd, data.fees_usd, data.lp_fees_usd, data.protocol_fees_usd].map(Number);
  if (!totals.every((v) => Number.isFinite(v) && v >= 0) || !Array.isArray(data.pairs))
    throw new Error("ignite-dex: malformed API response");

  const dailyVolume = options.createBalances();
  const dailyFees = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();
  const dailyRevenue = options.createBalances();

  const pairSums = [0, 0, 0, 0];
  for (const pair of data.pairs) {
    const amounts = [pair.volume_usd, pair.fees_usd, pair.lp_fees_usd, pair.protocol_fees_usd].map(Number);
    if (!amounts.every((v) => Number.isFinite(v) && v >= 0))
      throw new Error(`ignite-dex: malformed totals for pair ${pair.ticker_id}`);
    amounts.forEach((v, i) => (pairSums[i] += v));

    const [volume, fees, lpFees, protocolFees] = amounts;
    addQuoteAmount(dailyVolume, pair.quote_currency, volume);
    addQuoteAmount(dailyFees, pair.quote_currency, fees, METRIC.TRADING_FEES);
    addQuoteAmount(dailySupplySideRevenue, pair.quote_currency, lpFees, METRIC.LP_FEES);
    addQuoteAmount(dailyRevenue, pair.quote_currency, protocolFees, METRIC.PROTOCOL_FEES);
  }

  if (pairSums.some((sum, i) => Math.abs(sum - totals[i]) > 0.01 + totals[i] * 1e-6))
    throw new Error("ignite-dex: the pair list does not add up to the window totals");

  return {
    dailyVolume,
    dailyFees,
    dailyUserFees: dailyFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue,
    dailySupplySideRevenue,
  };
};

const methodology = {
  Volume:
    "Notional (price x size) of every fill on Ignite's public spot pairs, counted once per fill, from Ignite's public market-data API. USDC and USDT quoted pairs are counted at face value; LAX quoted pairs are counted in LAX and valued at LAX's market price.",
  Fees: "Taker trading fees charged on those fills, in the quote asset and valued the same way.",
  UserFees: "Same as Fees: all trading fees are paid by takers.",
  Revenue: "The share of trading fees credited to the Ignite protocol fee account.",
  ProtocolRevenue: "The share of trading fees credited to the Ignite protocol fee account.",
  SupplySideRevenue: "The share of trading fees credited to the liquidity providers of each pair's Ignite pool.",
};

const breakdownMethodology = {
  Fees: {
    [METRIC.TRADING_FEES]: "Taker trading fees charged on Ignite order-book fills.",
  },
  UserFees: {
    [METRIC.TRADING_FEES]: "Taker trading fees paid by traders on Ignite order-book fills.",
  },
  Revenue: {
    [METRIC.PROTOCOL_FEES]: "Trading fees credited to the Ignite protocol fee account.",
  },
  ProtocolRevenue: {
    [METRIC.PROTOCOL_FEES]: "Trading fees credited to the Ignite protocol fee account.",
  },
  SupplySideRevenue: {
    [METRIC.LP_FEES]: "Trading fees credited to the liquidity providers of each pair's Ignite pool.",
  },
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.OFF_CHAIN],
  // Mainnet-only trading opened on 2026-10-10 (first fill 22:09 UTC).
  start: "2026-10-10",
  methodology,
  breakdownMethodology,
};

export default adapter;
