import ADDRESSES from "../helpers/coreAssets.json";
import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

// current clearinghouse and the one it replaced, both in stratos.cash's app config
const CLEARINGHOUSE = "0xa03F9BC9Dc818d80470cD7683E7E83fA05D2B3Ae";
const OLD_CLEARINGHOUSE = "0x36ed60Df0D038fbE54De9aFaaB29C91CA3a9c9Ab";
const CUTOVER_BLOCK = 136219050; // first block on the current clearinghouse (2026-12-12)

const MARKET_COUNT = "function marketCount() view returns (uint256)";
const MARKETS = "function markets(uint256) view returns (bytes32 coin, uint8 power, bool straddle, bool listed, uint256 ref, uint256 nf, uint64 nfT, uint256 rate, uint64 rateT, uint256 maxLeverage, uint256 openInterest, uint256 maxOpenInterest)";
// s1 = total position units on one side of a market (n is the same side's notional at open prices)
const AGG = "function agg(uint32 market, bool long) view returns (uint256 n, uint256 s1, uint256 sk)";
// whether the market's funding rate is negative (shorts pay), which makes nf grow instead of decay
const RATE_NEG = "function rateNeg(uint32 market) view returns (bool)";
const PRICE_SOURCE = "function priceSource() view returns (address)";
const PRICE = "function price(bytes32 coin) view returns (uint256 wad, uint256 updatedAt)";

const WAD = 10n ** 18n;
const YEAR = 365 * 86400;

// nf accrued from its last update (nfT) to the window end, as the ledger does on every touch (LedgerMath._nfAt:
// nf * e^(-rate * dt), or e^(+rate * dt) when the rate is negative)
const nfAt = (nf: bigint, nfT: number, rate: bigint, neg: boolean, t: number) => {
  const dt = Math.max(0, t - nfT);
  const k = Math.exp(((neg ? 1 : -1) * (Number(rate) / 1e18) * dt) / YEAR);
  return (nf * BigInt(Math.round(k * 1e12))) / 10n ** 12n;
};

// (price / ref)^p in WAD. power 1-3 is that whole power; above 3 it is a coded power p = (power - 128) / 12
// (PowerMath.twelfths), e.g. 134 = square root
const xPow = (x: bigint, power: number) => {
  if (power <= 3) {
    let xp = WAD;
    for (let i = 0; i < power; i++) xp = (xp * x) / WAD;
    return xp;
  }
  return BigInt(Math.round((Number(x) / 1e18) ** ((power - 128) / 12) * 1e18));
};

// a side's notional at the mark, as the ledger values a position (LedgerMath._legM):
// units * nf * (price / ref)^power, with units carrying 18 extra decimals, in USDG (6 decimals)
const markNotional = (units: bigint, nf: bigint, ref: bigint, power: number, px: bigint) =>
  (((units * nf) / WAD) * xPow((px * WAD) / ref, power)) / (WAD * WAD);

const fetch = async (options: FetchOptions) => {
  const openInterestAtEnd = options.createBalances();
  const longOpenInterestAtEnd = options.createBalances();
  const shortOpenInterestAtEnd = options.createBalances();
  const api = options.toApi;
  const ledger = (await options.getToBlock()) >= CUTOVER_BLOCK ? CLEARINGHOUSE : OLD_CLEARINGHOUSE;
  const count = await api.call({ target: ledger, abi: MARKET_COUNT });
  const priceSource = await api.call({ target: ledger, abi: PRICE_SOURCE });
  const ids = Array.from({ length: Number(count) }, (_, i) => i);
  const markets = await api.multiCall({ target: ledger, abi: MARKETS, calls: ids });
  const longs = await api.multiCall({ target: ledger, abi: AGG, calls: ids.map((i) => ({ params: [i, true] as any })) });
  const shorts = await api.multiCall({ target: ledger, abi: AGG, calls: ids.map((i) => ({ params: [i, false] as any })) });
  const negs = await api.multiCall({ target: ledger, abi: RATE_NEG, calls: ids });
  // the ledger's own price for each market's coin (several markets share a coin)
  const prices = await api.multiCall({ target: priceSource, abi: PRICE, calls: markets.map((m: any) => m.coin) });
  markets.forEach((m: any, i: number) => {
    const nf = nfAt(BigInt(m.nf), Number(m.nfT), BigInt(m.rate), negs[i], options.endTimestamp);
    const value = (units: any) => markNotional(BigInt(units), nf, BigInt(m.ref), Number(m.power), BigInt(prices[i].wad));
    const long = value(longs[i].s1);
    const short = value(shorts[i].s1);
    longOpenInterestAtEnd.add(ADDRESSES.robinhood.USDG, long);
    shortOpenInterestAtEnd.add(ADDRESSES.robinhood.USDG, short);
    openInterestAtEnd.add(ADDRESSES.robinhood.USDG, long + short);
  });
  return { openInterestAtEnd, longOpenInterestAtEnd, shortOpenInterestAtEnd };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: false, // a snapshot read once at the window end: hourly slots would be summed into 24x the open interest
  fetch,
  chains: [CHAIN.ROBINHOOD],
  start: "2026-11-25",
  methodology: {
    OpenInterest: "Notional of all open Stratos positions at the end of the period, at the clearinghouse's own price at that time: each market's total position units on each side, valued as the ledger values a position (units x normalization factor, accrued for funding to the period end, x (price / reference price)^power), summed over every market.",
  },
};

export default adapter;
