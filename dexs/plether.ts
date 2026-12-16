import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

// Arbitrum One Core v2.3.0 deployment manifest:
// https://github.com/Plether-Fi/plether-app/blob/master/config/perps/arbitrum-one-v2.3.0.json
const CFD_ENGINE = "0x8F21285D61A401aca4DB69e042f991Ac3bAEe602";
const USDG = "0x004B506865409877C9fA29bfb1ebA929984B9bbC"; // Global Dollar (6 decimals)

// Position size uses 18 decimals (multiples of 100 PLXY = 1e20) and execution price uses 8 decimals.
// Dividing sizeDelta * price by 1e20 yields exact 6-decimal USDG notional atoms.
const NOTIONAL_SCALE = 10n ** 20n;

const POSITION_OPENED_EVENT =
  "event PositionOpened(address indexed account, uint8 side, uint256 sizeDelta, uint256 price, uint256 marginDelta)";
const POSITION_CLOSED_EVENT =
  "event PositionClosed(address indexed account, uint8 side, uint256 sizeDelta, uint256 price, int256 pnl)";

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();

  const [openLogs, closeLogs] = await Promise.all([
    options.getLogs({ target: CFD_ENGINE, eventAbi: POSITION_OPENED_EVENT }),
    options.getLogs({ target: CFD_ENGINE, eventAbi: POSITION_CLOSED_EVENT }),
  ]);

  // Pool-counterparty perp venue: every PositionOpened/PositionClosed represents one taker trade
  // against HousePool. PositionLiquidated is intentionally excluded from perp volume.
  for (const log of [...openLogs, ...closeLogs]) {
    const notionalUsdg = (BigInt(log.sizeDelta) * BigInt(log.price)) / NOTIONAL_SCALE;
    dailyVolume.add(USDG, notionalUsdg);
  }

  return { dailyVolume };
};

const methodology = {
  Volume:
    "Notional USDG value of executed perpetual position opens, increases, reductions, and voluntary closes on Plether Perps on Arbitrum One, excluding liquidations.",
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ARBITRUM],
  start: "2026-12-09", // First executed trades on Arbitrum One (contracts deployed 2026-12-08)
  methodology,
};

export default adapter;
