import ADDRESSES from "../helpers/coreAssets.json";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

// current clearinghouse and the one it replaced, both in stratos.cash's app config
const CLEARINGHOUSE = "0xa03F9BC9Dc818d80470cD7683E7E83fA05D2B3Ae";
const OLD_CLEARINGHOUSE = "0x36ed60Df0D038fbE54De9aFaaB29C91CA3a9c9Ab";
const CUTOVER_BLOCK = 136219050; // first block on the current clearinghouse (2026-12-12)

const MARKET_COUNT = "function marketCount() view returns (uint256)";
// openInterest = notional of the market's open positions at their open prices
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
  for (const m of markets) openInterestAtEnd.add(ADDRESSES.robinhood.USDG, m.openInterest);
  return { openInterestAtEnd };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: false, // a snapshot read once at the window end: hourly slots would be summed into 24x the open interest
  fetch,
  chains: [CHAIN.ROBINHOOD],
  start: "2026-11-25",
  methodology: {
    OpenInterest: "Notional of all open Stratos positions at the end of the period, at the prices they were opened at, summed over every market.",
  },
};

export default adapter;
