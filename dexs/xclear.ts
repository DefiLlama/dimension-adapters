import { FetchOptions, FetchResultVolume, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import fetchURL from "../utils/fetchURL";

// XClear: multi-asset perpetuals DEX on BNB Chain (BSC), settled in USDT. https://www.xcleardex.com
// Public listing endpoint (CoinGecko-style contracts list). It serves a current snapshot only:
// usd_volume is the rolling 24h USD volume and open_interest_usd the current open interest, per contract.
// There is no historical or date-ranged endpoint, so the adapter runs at the current time (runAtCurrTime).
// Custody of user USDT: CustodyVault 0xaEc03A13FFC9DA60b2fD986A62E989d24cD3beDC on BSC.
const CONTRACTS_URL = "https://api.xcleardex.com/v1/listing/contracts";

interface Contract {
  ticker_id: string;
  usd_volume: number | string | null;
  open_interest_usd: number | string | null;
  long_open_interest_usd?: number | string | null;
  short_open_interest_usd?: number | string | null;
}

const toNumber = (value: number | string | null | undefined, field: string, ticker: string): number => {
  const n = Number(value);
  if (value === null || value === undefined || !Number.isFinite(n) || n < 0) {
    throw new Error(`xclear: invalid ${field} for ${ticker}: ${value}`);
  }
  return n;
};

const fetch = async (options: FetchOptions): Promise<FetchResultVolume> => {
  const contracts: Contract[] = await fetchURL(CONTRACTS_URL);
  if (!Array.isArray(contracts) || contracts.length === 0) {
    throw new Error("xclear: contracts endpoint returned no contracts");
  }

  // All listed perpetual markets are counted: crypto, FX, gold, silver, oil, indices, HK and US stocks.
  const dailyVolume = options.createBalances();
  const openInterestAtEnd = options.createBalances();
  const longOpenInterestAtEnd = options.createBalances();
  const shortOpenInterestAtEnd = options.createBalances();

  for (const c of contracts) {
    dailyVolume.addUSDValue(toNumber(c.usd_volume, "usd_volume", c.ticker_id));
    // open_interest_usd = long_open_interest_usd + short_open_interest_usd: each open user position is counted once
    // (the market maker is the counterparty), so it is reported as-is.
    openInterestAtEnd.addUSDValue(toNumber(c.open_interest_usd, "open_interest_usd", c.ticker_id));
    if (c.long_open_interest_usd !== undefined) longOpenInterestAtEnd.addUSDValue(toNumber(c.long_open_interest_usd, "long_open_interest_usd", c.ticker_id));
    if (c.short_open_interest_usd !== undefined) shortOpenInterestAtEnd.addUSDValue(toNumber(c.short_open_interest_usd, "short_open_interest_usd", c.ticker_id));
  }

  return {
    dailyVolume,
    openInterestAtEnd,
    ...(contracts.every((c) => c.long_open_interest_usd !== undefined) ? { longOpenInterestAtEnd } : {}),
    ...(contracts.every((c) => c.short_open_interest_usd !== undefined) ? { shortOpenInterestAtEnd } : {}),
  };
};

const methodology = {
  Volume: "Rolling 24-hour USD trading volume across all XClear perpetual markets (crypto, FX, gold, silver, oil, indices, HK and US stocks), as reported by the XClear public listing API.",
  OpenInterest: "USD notional of all open long and short user positions across all XClear perpetual markets at the time of the snapshot, as reported by the XClear public listing API.",
};

const adapter: SimpleAdapter = {
  version: 2,
  fetch,
  chains: [CHAIN.BSC],
  runAtCurrTime: true,
  // The API exposes rolling 24-hour totals and a current OI snapshot, so hourly slices cannot be summed.
  pullHourly: false,
  methodology,
};

export default adapter;
