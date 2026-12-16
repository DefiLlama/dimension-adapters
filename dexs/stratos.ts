import { FetchOptions, SimpleAdapter } from "../adapters/types";
import { CHAIN } from "../helpers/chains";

// Stratos: power perpetuals (X², X³, 1/X², straddles, knock-outs) on Robinhood Chain. Every trade is one trader against
// the coin's pool, settled by the clearinghouse in USDG, so each open and each close is counted once (taker side only).
// Events and their fields: contracts/src/core/ledger/LedgerTypes.sol in the Stratos repo.
const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168"; // 6 decimals; every notional below is in USDG units

// The production clearinghouse, and the ledger it replaced (no new
// positions after the cutover at block 136219050, 2026-12-12 09:15 UTC; both are read for every window, so a day
// spanning the cutover is complete). Open interest is in open-interest/stratos.ts.
const CLEARINGHOUSE = "0xa03F9BC9Dc818d80470cD7683E7E83fA05D2B3Ae";
const OLD_CLEARINGHOUSE = "0x36ed60Df0D038fbE54De9aFaaB29C91CA3a9c9Ab";

const OPENED = "event Opened(uint256 indexed id, address indexed account, uint32 indexed market, bool long, uint256 notional, uint256 collateral, uint256 price, uint256 subaccount, bool knockOut)";
const CLOSED = "event Closed(uint256 indexed id, address indexed account, uint32 indexed market, int256 pnl, uint256 fee, uint256 price, uint256 notional, uint256 fraction, uint256 paid)";
// A cross-margin account liquidation closes a slice of every position with a `Closed` event in the same transaction:
// those closes are liquidations, not trades, and are left out of volume.
const ACCOUNT_LIQUIDATED = "event AccountLiquidated(address indexed account, uint256 indexed sub, address indexed liquidator, uint256 fraction, int256 equity, uint256 maintenance, uint256 fee)";

const fetch = async (options: FetchOptions) => {
  const dailyVolume = options.createBalances();
  const targets = [CLEARINGHOUSE, OLD_CLEARINGHOUSE];

  const [opened, closed, accountLiquidations] = await Promise.all([
    options.getLogs({ targets, eventAbi: OPENED }),
    options.getLogs({ targets, eventAbi: CLOSED, onlyArgs: false }),
    options.getLogs({ targets, eventAbi: ACCOUNT_LIQUIDATED, onlyArgs: false }),
  ]);
  const liquidationTxs = new Set(accountLiquidations.map((l: any) => l.transactionHash.toLowerCase()));

  for (const l of opened) dailyVolume.add(USDG, l.notional);
  for (const l of closed) {
    if (liquidationTxs.has(l.transactionHash.toLowerCase())) continue;
    dailyVolume.add(USDG, l.args.notional);
  }

  return { dailyVolume };
};

const adapter: SimpleAdapter = {
  version: 2,
  pullHourly: true,
  fetch,
  chains: [CHAIN.ROBINHOOD],
  start: "2026-11-25", // first Opened on the first ledger: block 123329945, 2026-11-25 22:58 UTC
  methodology: {
    Volume: "Notional of every position opened and every position closed (fully or in part) by traders on Stratos, each trade against the pool counted once. Liquidations are not counted.",
  },
};

export default adapter;
