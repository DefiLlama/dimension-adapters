import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { MARKET_BLOCKS } from "../dexs/hermes";

// HERMES open interest at the end of the period, in USD: each market's open positions in units of the underlying
// (size / entry price, read position by position: the contracts keep only the entry notional per side) times the
// market's mark at the window end (relayPrice(): Hyperliquid's price relayed on chain, 18 decimals). A market deployed
// after the period's end block is absent; a failed read on a deployed market fails the snapshot. Volume: dexs/hermes.ts.
const POSITION = "function positions(uint256) view returns (address owner, bool isLong, uint64 openedAt, uint256 margin, uint256 size, uint256 entryPrice, uint256 reservation, (uint16 feeBps, uint16 spreadBps, uint32 borrowPpmHour, uint16 maintenanceBps, uint16 profitCapX, uint16 entryTaxBps, uint16 winTaxBps, uint32 maxDelay, uint32 maxReportAge, uint32 liquidatorReward, uint16 rebateBps) terms, uint256 collateral)";
const MARK = "function relayPrice() view returns (uint256 price, uint64 readAt)";
const USDC = 1e6, E18 = 1e18;

const fetch = async (options: FetchOptions) => {
  const openInterestAtEnd = options.createBalances();
  const longOpenInterestAtEnd = options.createBalances();
  const shortOpenInterestAtEnd = options.createBalances();
  const block = await options.getToBlock();
  const markets = MARKET_BLOCKS.filter(([, deployed]) => deployed <= block).map(([m]) => m);
  if (!markets.length) return { openInterestAtEnd, longOpenInterestAtEnd, shortOpenInterestAtEnd };
  const next = await options.toApi.multiCall({ abi: "uint256:nextPositionId", calls: markets });
  const marks = await options.toApi.multiCall({ abi: MARK, calls: markets });
  for (let i = 0; i < markets.length; i++) {
    const ids = Array.from({ length: Number(next[i]) }, (_, id) => id);
    if (!ids.length) continue;
    // (the SDK returns this struct as a plain array: isLong is field 1, size field 4, entryPrice field 5)
    const ps = await options.toApi.multiCall({ abi: POSITION, calls: ids.map((id) => ({ target: markets[i], params: [id] })) });
    const mark = Number(marks[i]?.price ?? marks[i]?.[0]) / E18;
    if (!(mark > 0)) throw new Error(`hermes: market ${markets[i]} has no mark at block ${block}`);
    let long = 0, short = 0;
    for (const p of ps) {
      const size = Number(p?.size ?? p?.[4]) / USDC, entry = Number(p?.entryPrice ?? p?.[5]) / E18;
      if (!(size > 0 && entry > 0)) continue; // closed (deleted) or never used
      const usd = (size / entry) * mark;
      if (p?.isLong ?? p?.[1]) long += usd; else short += usd;
    }
    longOpenInterestAtEnd.addUSDValue(long);
    shortOpenInterestAtEnd.addUSDValue(short);
    openInterestAtEnd.addUSDValue(long + short);
  }
  return { openInterestAtEnd, longOpenInterestAtEnd, shortOpenInterestAtEnd };
};

const adapter: SimpleAdapter = {
  version: 2,
  // OI is a snapshot read at the period's end: hourly records would be summed into the daily value
  pullHourly: false,
  fetch,
  chains: [CHAIN.ELYSIUM],
  start: "2026-12-06",
  methodology: {
    OpenInterest: "Long and short open positions in every HERMES market at the end of the period: each position's size in units of the underlying (its USDC size over its entry price) times the market's mark at the window end (Hyperliquid's price relayed on chain). Each market is counted once.",
  },
};

export default adapter;
