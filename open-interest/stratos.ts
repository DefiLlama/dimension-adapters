import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

// Stratos: power perpetuals on Robinhood Chain (volume in dexs/stratos.ts, fees in fees/stratos.ts). Kept apart from
// volume because it reads contract state at the window end, which needs an archive node to refill past days, while
// volume and fees come from logs alone.
const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168"; // 6 decimals

// The production clearinghouse since block 136219050 (2026-12-12 09:15 UTC), and the ledger it replaced.
const CLEARINGHOUSE = "0xa03F9BC9Dc818d80470cD7683E7E83fA05D2B3Ae";
const OLD_CLEARINGHOUSE = "0x36ed60Df0D038fbE54De9aFaaB29C91CA3a9c9Ab";
const CUTOVER_BLOCK = 136219050;

const MARKET_COUNT = "function marketCount() view returns (uint256)";
// contracts/src/core/modules/LedgerState.sol; openInterest is the notional of the market's open positions at the
// prices they opened at (LedgerTypes.Market: "current notional at open"), the figure the ledger's OI caps check
const MARKETS = "function markets(uint256) view returns (bytes32 coin, uint8 power, bool straddle, bool listed, uint256 ref, uint256 nf, uint64 nfT, uint256 rate, uint64 rateT, uint256 maxLeverage, uint256 openInterest, uint256 maxOpenInterest)";

const fetch = async (options: FetchOptions) => {
  const openInterestAtEnd = options.createBalances();
  const ledger = (await options.getToBlock()) >= CUTOVER_BLOCK ? CLEARINGHOUSE : OLD_CLEARINGHOUSE;
  const count = await options.toApi.call({ target: ledger, abi: MARKET_COUNT });
  const markets = await options.toApi.multiCall({
    target: ledger,
    abi: MARKETS,
    calls: Array.from({ length: Number(count) }, (_, i) => i),
  });
  for (const m of markets) openInterestAtEnd.add(USDG, m.openInterest);
  return { openInterestAtEnd };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: false, // a snapshot read once at the window end: hourly slots would be summed into 24x the open interest
  fetch,
  chains: [CHAIN.ROBINHOOD],
  start: "2026-11-25", // first Opened on the first ledger: block 123329945, 2026-11-25 22:58 UTC
  methodology: {
    OpenInterest: "Notional of all open Stratos positions at the end of the period, at the prices they were opened at, summed over every market.",
  },
};

export default adapter;
