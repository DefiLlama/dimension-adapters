import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";
import { USDSO, getTokyoPerpMarkets } from "../helpers/dreamdex";

const fetch = async (options: FetchOptions) => {
  // Open interest at the end of the window. A pool stores it on the long side only (the short side is equal in a
  // matched book), in base units, so it is counted once and valued at the pool's mark price.
  const openInterestAtEnd = options.createBalances();
  const toBlock = await options.getToBlock();
  // A market deployed after the window has no pool contract at its last block, so it held no open interest then.
  const markets = (await getTokyoPerpMarkets()).filter(({ createdAtBlock }) => createdAtBlock <= toBlock);
  const pools = markets.map(({ poolAddress }) => poolAddress);
  const [openInterests, marks, indexes, lastGoodMarks] = await Promise.all([
    options.toApi.multiCall({ abi: "uint256:getOpenInterest", calls: pools, permitFailure: true }),
    options.toApi.multiCall({ abi: "function tryGetMarkPrice() view returns (bool ok, uint256 price)", calls: pools, permitFailure: true }),
    options.toApi.multiCall({ abi: "function getIndexPrice() view returns (uint256 price, uint256 updatedAt)", calls: pools, permitFailure: true }),
    options.toApi.multiCall({ abi: "uint256:getLastGoodMarkPrice", calls: pools, permitFailure: true }),
  ]);

  markets.forEach(({ poolAddress, baseDecimals }, i) => {
    // Every deployed pool answers getOpenInterest(), so a failed read fails the window rather than dropping the market.
    if (openInterests[i] === null || openInterests[i] === undefined)
      throw new Error(`dreamdex-perps: getOpenInterest() failed on ${poolAddress} at block ${toBlock}`);
    const openInterest = BigInt(openInterests[i]);
    if (openInterest === 0n) return;
    // The mark; while it is stale, the index; failing both, the last fresh mark the pool read.
    const price = [marks[i]?.ok ? marks[i].price : null, indexes[i]?.price, lastGoodMarks[i]].find((p) => p && BigInt(p) > 0n);
    if (!price) throw new Error(`dreamdex-perps: no price for ${poolAddress} at block ${toBlock}, open interest ${openInterest}`);
    openInterestAtEnd.add(USDSO, openInterest * BigInt(price) / 10n ** BigInt(baseDecimals));
  });

  return { openInterestAtEnd };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: false,
  adapter: {
    [CHAIN.SOMNIA_TOKYO]: {
      fetch,
      start: "2026-11-06", // first perp fill on Tokyo
    },
  },
  methodology: {
    OpenInterest: "The notional value of open positions on SomniaX Perps at the end of the period, counting each matched position once.",
  },
};

export default adapter;
