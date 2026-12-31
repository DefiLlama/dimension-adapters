import { FetchOptions, SimpleAdapter } from "../../adapters/types";
import { CHAIN } from "../../helpers/chains";
import { METRIC } from "../../helpers/metrics";
import { xoxnoNumber } from "../../helpers/xoxno";

const API_BASE = "https://api.xoxno.com";
const HEADERS = { "User-Agent": "dune-analytics" };
const REQUEST_TIMEOUT_MS = 10_000;
const ONE_DAY = 24 * 60 * 60;

type RevenuePoint = {
  timestamp: string;
  dailyFeesUsd?: number;
  dailyRevenueUsd?: number;
  dailySupplySideRevenueUsd?: number; // Stellar
  supplySideRevenue?: number; // MultiversX
};

type RevenueExport = { points?: RevenuePoint[] };

type ChainConfig = { revenueExportPath: string; start: string };

const CHAIN_CONFIGS: Record<string, ChainConfig> = {
  [CHAIN.STELLAR]: {
    revenueExportPath: "/integrations/lending/stellar/revenue",
    start: "2026-08-27",
  },
  [CHAIN.ELROND]: {
    revenueExportPath: "/integrations/lending/multiversx/revenue",
    start: "2025-08-07",
  },
};

const toDate = (timestamp: number) =>
  new Date(timestamp * 1000).toISOString().slice(0, 10);

const fetch_ = async (options: FetchOptions) => {
  // The Stellar export puts all-time revenue on the first day of a range, so request one day earlier.
  const startTime = toDate(options.startOfDay - ONE_DAY);
  const endTime = toDate(options.startOfDay + ONE_DAY);
  const { revenueExportPath } = CHAIN_CONFIGS[options.chain];
  const url = `${API_BASE}${revenueExportPath}?startTime=${startTime}&endTime=${endTime}`;

  const response = await fetch(url, {
    headers: HEADERS,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(
      `XOXNO lending revenue export failed for ${options.chain}: ${response.status}`,
    );
  }

  const { points = [] } = (await response.json()) as RevenueExport;
  const day = points.find(({ timestamp }) => timestamp.startsWith(options.dateString));
  if (!day) {
    throw new Error(`Missing XOXNO lending data for ${options.chain} on ${options.dateString}`);
  }

  const dailyFees = options.createBalances();
  const dailyRevenue = options.createBalances();
  const dailySupplySideRevenue = options.createBalances();

  dailyFees.addUSDValue(xoxnoNumber(day.dailyFeesUsd), METRIC.BORROW_INTEREST);
  dailyRevenue.addUSDValue(xoxnoNumber(day.dailyRevenueUsd), METRIC.BORROW_INTEREST);
  dailySupplySideRevenue.addUSDValue(
    xoxnoNumber(day.dailySupplySideRevenueUsd ?? day.supplySideRevenue),
    METRIC.BORROW_INTEREST,
  );

  return {
    dailyFees,
    dailyRevenue,
    dailyProtocolRevenue: dailyRevenue,
    dailySupplySideRevenue,
  };
};

const methodology = {
  Fees: "All interest paid by borrowers, plus flash-loan, strategy (leverage) and liquidation fees.",
  Revenue:
    "The protocol's share: the reserve-factor cut of borrow interest, plus 100% of flash-loan, strategy and liquidation fees.",
  ProtocolRevenue:
    "Same as Revenue. All protocol revenue is minted as supply shares owned by the protocol and swept to the treasury on claim.",
  SupplySideRevenue:
    "Interest distributed to suppliers: borrow interest net of the reserve factor.",
};

const breakdownMethodology = {
  Fees: {
    [METRIC.BORROW_INTEREST]:
      "Gross interest paid by borrowers across every market, plus flash-loan, strategy (leverage) and liquidation fees.",
  },
  Revenue: {
    [METRIC.BORROW_INTEREST]:
      "The reserve-factor share of borrow interest plus 100% of flash-loan, strategy and liquidation fees.",
  },
  ProtocolRevenue: {
    [METRIC.BORROW_INTEREST]:
      "The reserve-factor share of borrow interest plus 100% of flash-loan, strategy and liquidation fees.",
  },
  SupplySideRevenue: {
    [METRIC.BORROW_INTEREST]:
      "Borrow interest net of the reserve factor, accrued to suppliers through the supply index.",
  },
};

const adapter: SimpleAdapter = {
  // External API returning daily aggregates only; v2 block-range fetching is
  // not possible against it.
  version: 1,
  fetch: fetch_,
  adapter: Object.fromEntries(
    Object.entries(CHAIN_CONFIGS).map(([chain, config]) => [
      chain,
      { start: config.start },
    ]),
  ),
  methodology,
  breakdownMethodology,
};

export default adapter;
