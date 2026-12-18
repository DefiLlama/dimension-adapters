import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

// Stratos: power perpetuals (X², X³, 1/X², straddles, knock-outs) on Robinhood Chain. Every trade is one trader against
// the coin's pool, settled by the clearinghouse in USDG, so each open, close and liquidation is counted once (taker side only).
// Events and their fields: contracts/src/core/ledger/LedgerTypes.sol in the Stratos repo.
const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168"; // 6 decimals; every notional below is in USDG units

// The production clearinghouse, and the ledger it replaced (no new
// positions after the cutover at block 136219050, 2026-12-12 09:15 UTC; both are read for every window, so a day
// spanning the cutover is complete). Open interest is in open-interest/stratos.ts.
const CLEARINGHOUSE = "0xa03F9BC9Dc818d80470cD7683E7E83fA05D2B3Ae";
const OLD_CLEARINGHOUSE = "0x36ed60Df0D038fbE54De9aFaaB29C91CA3a9c9Ab";

const OPENED = "event Opened(uint256 indexed id, address indexed account, uint32 indexed market, bool long, uint256 notional, uint256 collateral, uint256 price, uint256 subaccount, bool knockOut)";
const CLOSED = "event Closed(uint256 indexed id, address indexed account, uint32 indexed market, int256 pnl, uint256 fee, uint256 price, uint256 notional, uint256 fraction, uint256 paid)";
// A liquidation closes the whole position against the pool with this event alone (no `Closed` beside it). A cross-margin
// account liquidation instead closes a slice of each position with a `Closed`, already counted above.
const LIQUIDATED = "event Liquidated(uint256 indexed id, address indexed liquidator, address indexed account, uint32 market, int256 equity, uint256 reward, uint256 badDebt, uint256 price, uint256 notional, uint256 fee)";

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();
  const targets = [CLEARINGHOUSE, OLD_CLEARINGHOUSE];

  const [opened, closed, liquidated] = await Promise.all([
    options.getLogs({ targets, eventAbi: OPENED }),
    options.getLogs({ targets, eventAbi: CLOSED }),
    options.getLogs({ targets, eventAbi: LIQUIDATED }),
  ]);

  // the notional each fill traded against the pool, at its own price: opens at entry, closes (also partial, ADL and
  // cross-margin liquidation slices) for the share closed, liquidations for the whole position
  for (const l of [...opened, ...closed, ...liquidated]) dailyVolume.add(USDG, l.notional);

  return { dailyVolume };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ROBINHOOD],
  start: "2026-11-25", // first Opened on the first ledger: block 123329945, 2026-11-25 22:58 UTC
  methodology: {
    Volume: "Notional of every position opened, closed (fully or in part) or liquidated on Stratos, each fill against the pool counted once. Matches the 24h volume on stratos.cash.",
  },
};

export default adapter;
