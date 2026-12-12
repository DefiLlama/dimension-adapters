import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

// Arbitrum One Core v2.3.0 deployment manifest:
// https://github.com/Plether-Fi/plether-app/blob/master/config/perps/arbitrum-one-v2.3.0.json
const CFD_ENGINE = "0x8F21285D61A401aca4DB69e042f991Ac3bAEe602";
const USDG = "0x004B506865409877C9fA29bfb1ebA929984B9bbC"; // Global Dollar (6 decimals)

// openInterest uses 18 decimals and lastMarkPrice uses 8 decimals; dividing by 1e20 yields 6-decimal USDG.
const NOTIONAL_SCALE = 10n ** 20n;

const SIDES_ABI =
  "function sides(uint256) view returns (uint256 maxProfitAssets, uint256 openInterest, uint256 entryNotional, uint256 totalMargin)";
const LAST_MARK_PRICE_ABI = "function lastMarkPrice() view returns (uint256)";

const fetch = async (options: FetchOptions) => {
  const openInterestAtEnd = options.createBalances();
  const longOpenInterestAtEnd = options.createBalances();
  const shortOpenInterestAtEnd = options.createBalances();

  const [sidesRes, lastMarkPrice] = await Promise.all([
    options.toApi.multiCall({
      abi: SIDES_ABI,
      calls: [
        { target: CFD_ENGINE, params: [0] }, // CfdTypes.Side.LONG
        { target: CFD_ENGINE, params: [1] }, // CfdTypes.Side.SHORT
      ],
    }),
    options.toApi.call({ target: CFD_ENGINE, abi: LAST_MARK_PRICE_ABI }),
  ]);

  const markPrice = BigInt(lastMarkPrice);
  const longOiUsdg = (BigInt(sidesRes[0].openInterest) * markPrice) / NOTIONAL_SCALE;
  const shortOiUsdg = (BigInt(sidesRes[1].openInterest) * markPrice) / NOTIONAL_SCALE;

  // Pool venue: every trader position faces the shared HousePool (longs and shorts are not
  // matched peer-to-peer), so long + short counts each open position exactly once.
  longOpenInterestAtEnd.add(USDG, longOiUsdg);
  shortOpenInterestAtEnd.add(USDG, shortOiUsdg);
  openInterestAtEnd.add(USDG, longOiUsdg + shortOiUsdg);

  return {
    openInterestAtEnd,
    longOpenInterestAtEnd,
    shortOpenInterestAtEnd,
  };
};

const methodology = {
  OpenInterest:
    "Total USDG notional value of open long and short PLXY perpetual positions on Plether Perps at period end, valued at the engine mark price.",
};

const adapter: SimpleAdapter = {
  version: 2,
  // OI is a snapshot read at the window end; hourly records would be summed into the daily value
  pullHourly: false,
  fetch,
  chains: [CHAIN.ARBITRUM],
  start: "2026-12-09", // First open positions on Arbitrum One (contracts deployed 2026-12-08)
  methodology,
};

export default adapter;
